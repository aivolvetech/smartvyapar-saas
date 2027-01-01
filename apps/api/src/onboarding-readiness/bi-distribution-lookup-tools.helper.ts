import type { PoolClient } from 'pg';
import type { VyaparAiKpiCard, VyaparAiTableData } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import type { DistributionReportService } from '../distribution/distribution-report.service.js';
import type { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import {
  formatScaled2,
  parseScaledDecimal,
  sanitizeBusinessTextForPrompt,
  type AuthorizedBiScope,
  type ResolvedDateRange
} from './bi-date-scope.helper.js';
import type { BiToolResult } from './bi-sales-purchase-tools.helper.js';

export async function executeDistributionPerformanceTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  currencyCode: string,
  distReports: DistributionReportService,
  options: {
    focus?:
      | 'overview'
      | 'distributor'
      | 'retailer'
      | 'route'
      | 'outlet_coverage'
      | 'schemes'
      | 'claims'
      | 'targets'
      | 'collections';
    limit?: number;
  }
): Promise<BiToolResult> {
  const focus = options.focus ?? 'overview';
  const limit = Math.min(Math.max(1, options.limit ?? 15), 25);
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

  const [secOrdersRes, collectionsRes] = await Promise.all([
    client.query<{
      order_count: number;
      fulfilled_count: number;
      pending_count: number;
      order_total: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE status <> 'CANCELLED')::int AS order_count,
         count(*) FILTER (WHERE status = 'FULFILLED')::int AS fulfilled_count,
         count(*) FILTER (WHERE status IN ('DRAFT','SUBMITTED','APPROVED','DISPATCHED'))::int AS pending_count,
         coalesce(sum(total) FILTER (WHERE status <> 'CANCELLED'), 0)::text AS order_total
       FROM sv_data.distribution_order
       WHERE tenant_id = $1 AND order_date BETWEEN $2::date AND $3::date
         AND ($4::boolean OR (organization_id = ANY($5::uuid[]) AND branch_id = ANY($6::uuid[]) AND warehouse_id = ANY($7::uuid[])))
         AND ($8::uuid IS NULL OR organization_id = $8)
         AND ($9::uuid IS NULL OR branch_id = $9)
         AND ($10::uuid IS NULL OR warehouse_id = $10)`,
      [
        ctx.tenantId,
        range.from,
        range.to,
        isAdmin,
        ctx.allowedOrganizations,
        ctx.allowedBranches,
        ctx.allowedWarehouses,
        scope.organizationId,
        scope.branchId,
        scope.warehouseId
      ]
    ),
    client.query<{ collection_count: number; collected_total: string }>(
      `SELECT
         count(*) FILTER (WHERE status = 'POSTED')::int AS collection_count,
         coalesce(sum(amount) FILTER (WHERE status = 'POSTED'), 0)::text AS collected_total
       FROM sv_data.distribution_collection
       WHERE tenant_id = $1 AND collected_at::date BETWEEN $2::date AND $3::date
         AND ($4::boolean OR (organization_id = ANY($5::uuid[]) AND branch_id = ANY($6::uuid[])))
         AND ($7::uuid IS NULL OR organization_id = $7)
         AND ($8::uuid IS NULL OR branch_id = $8)`,
      [
        ctx.tenantId,
        range.from,
        range.to,
        isAdmin,
        ctx.allowedOrganizations,
        ctx.allowedBranches,
        scope.organizationId,
        scope.branchId
      ]
    )
  ]);

  const so = secOrdersRes.rows[0]!;
  const col = collectionsRes.rows[0]!;

  const kpis: VyaparAiKpiCard[] = [
    {
      key: 'secondary_orders',
      label: 'Secondary Distribution Orders',
      value: formatScaled2(parseScaledDecimal(so.order_total, 4)),
      unitOrCurrency: currencyCode,
      hint: `${so.order_count} order(s): ${so.fulfilled_count} fulfilled, ${so.pending_count} pending fulfilment`
    },
    {
      key: 'collections',
      label: 'Posted Distribution Collections',
      value: formatScaled2(parseScaledDecimal(col.collected_total, 4)),
      unitOrCurrency: currencyCode,
      hint: `${col.collection_count} posted collection(s)`
    }
  ];

  let table: VyaparAiTableData | null = null;
  if (focus === 'distributor' || focus === 'retailer') {
    const kind = focus === 'distributor' ? 'DISTRIBUTOR_PERFORMANCE' : 'RETAILER_PERFORMANCE';
    const report = await distReports.report(client, ctx, kind, range.from, range.to, 0, limit);
    const ids = (report.rows as Array<{ subject_id?: string }>).map((r) => r.subject_id).filter(Boolean) as string[];
    const nameMap = new Map<string, string>();
    if (ids.length > 0) {
      const partyRows = (
        await client.query<{ id: string; customer_code: string; name: string }>(
          `SELECT id, customer_code, name FROM sv_data.customer WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [ctx.tenantId, ids]
        )
      ).rows;
      for (const p of partyRows) nameMap.set(p.id, `${sanitizeBusinessTextForPrompt(p.name)} (${sanitizeBusinessTextForPrompt(p.customer_code, 24)})`);
    }
    table = {
      title: focus === 'distributor' ? 'Distributor Performance' : 'Retailer Sales Performance',
      columns: [
        { key: 'party', label: focus === 'distributor' ? 'Distributor' : 'Retailer' },
        { key: 'docs', label: 'Documents', align: 'right' },
        { key: 'qty', label: 'Qty', align: 'right' },
        { key: 'revenue', label: `Revenue (${currencyCode})`, align: 'right' }
      ],
      rows: (report.rows as Array<{ subject_id: string; document_count: number; quantity: string; revenue: string }>).map((r) => ({
        party: nameMap.get(r.subject_id) ?? r.subject_id,
        docs: r.document_count,
        qty: formatScaled2(parseScaledDecimal(r.quantity, 4)),
        revenue: formatScaled2(parseScaledDecimal(r.revenue, 4))
      }))
    };
  } else if (focus === 'route') {
    const rows = (
      await client.query<{ route_code: string; route_name: string; order_count: number; total_amount: string }>(
        `SELECT r.code AS route_code, r.name AS route_name,
                count(d.id)::int AS order_count,
                coalesce(sum(d.total), 0)::text AS total_amount
         FROM sv_data.distribution_order d
         JOIN sv_data.distribution_route r ON r.tenant_id = d.tenant_id AND r.id = d.route_id
         WHERE d.tenant_id = $1 AND d.status <> 'CANCELLED' AND d.order_date BETWEEN $2::date AND $3::date
           AND ($4::boolean OR (d.organization_id = ANY($5::uuid[]) AND d.branch_id = ANY($6::uuid[]) AND d.warehouse_id = ANY($7::uuid[])))
         GROUP BY r.id, r.code, r.name
         ORDER BY coalesce(sum(d.total), 0) DESC
         LIMIT $8`,
        [ctx.tenantId, range.from, range.to, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, limit]
      )
    ).rows;
    table = {
      title: 'Route-Wise Secondary Distribution Orders',
      columns: [
        { key: 'route', label: 'Route' },
        { key: 'orders', label: 'Orders', align: 'right' },
        { key: 'total', label: `Total (${currencyCode})`, align: 'right' }
      ],
      rows: rows.map((r) => ({
        route: `${sanitizeBusinessTextForPrompt(r.route_name)} (${sanitizeBusinessTextForPrompt(r.route_code, 24)})`,
        orders: r.order_count,
        total: formatScaled2(parseScaledDecimal(r.total_amount, 4))
      }))
    };
  } else if (focus === 'schemes') {
    const report = await distReports.report(client, ctx, 'SCHEME_UTILIZATION', range.from, range.to, 0, limit);
    table = {
      title: 'Scheme Utilization & Budgets',
      columns: [
        { key: 'scheme', label: 'Scheme' },
        { key: 'status', label: 'Status' },
        { key: 'applications', label: 'Uses', align: 'right' },
        { key: 'benefit', label: `Applied (${currencyCode})`, align: 'right' },
        { key: 'budget', label: `Budget (${currencyCode})`, align: 'right' }
      ],
      rows: (report.rows as Array<{ code: string; name: string; status: string; applications: number; applied_benefit: string; budget_amount: string | null }>).map((r) => ({
        scheme: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.code, 24)})`,
        status: r.status,
        applications: r.applications,
        benefit: formatScaled2(parseScaledDecimal(r.applied_benefit, 4)),
        budget: r.budget_amount ? formatScaled2(parseScaledDecimal(r.budget_amount, 4)) : 'Unlimited'
      }))
    };
  } else if (focus === 'claims') {
    const report = await distReports.report(client, ctx, 'CLAIMS_SETTLEMENTS', range.from, range.to, 0, limit);
    table = {
      title: 'Distribution Claims & Settlements',
      columns: [
        { key: 'date', label: 'Date' },
        { key: 'type', label: 'Type' },
        { key: 'status', label: 'Status' },
        { key: 'claimed', label: `Claimed (${currencyCode})`, align: 'right' },
        { key: 'approved', label: `Approved (${currencyCode})`, align: 'right' },
        { key: 'settled', label: `Settled (${currencyCode})`, align: 'right' }
      ],
      rows: (report.rows as Array<{ claim_date: string; claim_type: string; status: string; claimed_amount: string; approved_amount: string | null; posted_settlement: string }>).map((r) => ({
        date: String(r.claim_date).slice(0, 10),
        type: r.claim_type,
        status: r.status,
        claimed: formatScaled2(parseScaledDecimal(r.claimed_amount, 4)),
        approved: r.approved_amount ? formatScaled2(parseScaledDecimal(r.approved_amount, 4)) : '0.00',
        settled: formatScaled2(parseScaledDecimal(r.posted_settlement, 4))
      }))
    };
  } else if (focus === 'outlet_coverage') {
    const report = await distReports.report(client, ctx, 'OUTLET_COVERAGE', range.from, range.to, 0, limit);
    table = {
      title: 'Beat & Outlet Visit Coverage',
      columns: [
        { key: 'routeId', label: 'Route ID' },
        { key: 'scheduled', label: 'Scheduled', align: 'right' },
        { key: 'productive', label: 'Productive', align: 'right' },
        { key: 'missed', label: 'Missed', align: 'right' },
        { key: 'covered', label: 'Outlets Covered', align: 'right' }
      ],
      rows: (report.rows as Array<{ subject_id: string; scheduled_visits: number; productive_visits: number; missed_visits: number; covered_outlets: number }>).map((r) => ({
        routeId: r.subject_id,
        scheduled: r.scheduled_visits,
        productive: r.productive_visits,
        missed: r.missed_visits,
        covered: r.covered_outlets
      }))
    };
  } else if (focus === 'targets') {
    const tRows = (
      await client.query<{
        code: string;
        metric: string;
        subject_type: string;
        period_type: string;
        starts_on: string;
        ends_on: string;
        target_amount: string;
        status: string;
      }>(
        `SELECT code, metric, subject_type, period_type, starts_on::text, ends_on::text, target_amount::text, status
         FROM sv_data.distribution_target
         WHERE tenant_id = $1 AND starts_on <= $3::date AND ends_on >= $2::date
           AND ($4::boolean OR (organization_id = ANY($5::uuid[]) AND branch_id = ANY($6::uuid[])))
           AND ($7::uuid IS NULL OR organization_id = $7)
           AND ($8::uuid IS NULL OR branch_id = $8)
         ORDER BY starts_on DESC, code ASC
         LIMIT $9`,
        [ctx.tenantId, range.from, range.to, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, scope.organizationId, scope.branchId, limit]
      )
    ).rows;
    table = {
      title: 'Distribution Targets',
      columns: [
        { key: 'code', label: 'Target Code' },
        { key: 'metric', label: 'Metric' },
        { key: 'subject', label: 'Subject Type' },
        { key: 'status', label: 'Status' },
        { key: 'target', label: 'Target Value', align: 'right' }
      ],
      rows: tRows.map((r) => ({
        code: sanitizeBusinessTextForPrompt(r.code, 32),
        metric: r.metric,
        subject: r.subject_type,
        status: r.status,
        target: formatScaled2(parseScaledDecimal(r.target_amount, 4))
      }))
    };
  }

  return {
    toolName: 'get_distribution_performance',
    responseType: table ? (table.rows.length ? 'DATA_TABLE' : 'NO_DATA') : so.order_count > 0 || col.collection_count > 0 ? 'KPI_SUMMARY' : 'NO_DATA',
    summaryText: `Distribution summary (${range.label}): ${so.order_count} non-cancelled secondary orders totaling ${currencyCode} ${formatScaled2(parseScaledDecimal(so.order_total, 4))} (${so.fulfilled_count} fulfilled, ${so.pending_count} pending); Posted collections = ${currencyCode} ${formatScaled2(parseScaledDecimal(col.collected_total, 4))} across ${col.collection_count} receipt(s).`,
    metricDefinition: 'Authoritative Distribution Orders, Collections, Schemes, Claims, Targets, and Beat Visit metrics',
    currencyOrUnit: currencyCode,
    includedStatuses: ['NON-CANCELLED SECONDARY ORDERS', 'POSTED COLLECTIONS & SALES'],
    returnsIncluded: false,
    sourceReports: ['DistributionReportService', 'sv_data.distribution_order', 'sv_data.distribution_collection', 'sv_data.distribution_target'],
    kpis,
    table,
    chart: null,
    comparison: null,
    rowCount: table?.rows.length ?? (so.order_count + col.collection_count)
  };
}

export async function executeRecordLookupTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  currencyCode: string,
  adapter: StandardObjectAdapterService,
  options: {
    entityType: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER' | 'SALES_INVOICE' | 'SALES_ORDER' | 'PURCHASE_ORDER';
    query: string;
    limit?: number;
  }
): Promise<BiToolResult> {
  const q = options.query.trim().toLowerCase();
  if (!q) {
    return {
      toolName: 'lookup_business_record',
      responseType: 'NO_DATA',
      summaryText: 'No search term provided for record lookup.',
      metricDefinition: 'FLS-filtered master data and scoped transaction document lookup',
      currencyOrUnit: currencyCode,
      includedStatuses: ['ACTIVE', 'ALL NON-ARCHIVED'],
      returnsIncluded: null,
      sourceReports: ['MasterData / Document Lookup'],
      kpis: [],
      table: null,
      chart: null,
      comparison: null,
      recordReferences: [],
      rowCount: 0
    };
  }
  const like = `%${q}%`;
  const limit = Math.min(Math.max(1, options.limit ?? 10), 20);
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

  if (options.entityType === 'PRODUCT') {
    const prodMeta = await adapter.resolveStandardMetadata(client, ctx.tenantId, 'product', ctx);
    const canPurchasePrice = adapter.isCoreFieldReadable(ctx, prodMeta.flsMap, 'purchase_price');
    const canMinPrice = adapter.isCoreFieldReadable(ctx, prodMeta.flsMap, 'min_selling_price');
    const rows = (
      await client.query<{
        id: string;
        product_code: string;
        name: string;
        hsn_sac_code: string | null;
        selling_price: string;
        purchase_price: string;
        min_selling_price: string | null;
        mrp: string;
        active: boolean;
      }>(
        `SELECT id, product_code, name, hsn_sac_code, selling_price::text, purchase_price::text, min_selling_price::text, mrp::text, active
         FROM sv_data.product
         WHERE tenant_id = $1 AND archived = false
           AND (lower(product_code) LIKE $2 OR lower(name) LIKE $2 OR lower(coalesce(sku, '')) LIKE $2)
         ORDER BY name ASC
         LIMIT $3`,
        [ctx.tenantId, like, limit]
      )
    ).rows;
    return {
      toolName: 'lookup_business_record',
      responseType: rows.length ? 'RECORD_REFERENCE' : 'NO_DATA',
      summaryText: rows.length
        ? `Found ${rows.length} product(s) matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`
        : `No products found matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`,
      metricDefinition: 'Product master records filtered by Field-Level Security (purchase_price / min_selling_price protected)',
      currencyOrUnit: currencyCode,
      includedStatuses: ['NON-ARCHIVED'],
      returnsIncluded: null,
      sourceReports: ['sv_data.product'],
      kpis: [],
      table: rows.length
        ? {
            title: 'Matching Products',
            columns: [
              { key: 'code', label: 'Code' },
              { key: 'name', label: 'Name' },
              { key: 'sellingPrice', label: `Selling (${currencyCode})`, align: 'right' },
              ...(canPurchasePrice ? [{ key: 'purchasePrice', label: `Purchase (${currencyCode})`, align: 'right' as const }] : []),
              ...(canMinPrice ? [{ key: 'minSellingPrice', label: `Min Selling (${currencyCode})`, align: 'right' as const }] : [])
            ],
            rows: rows.map((r) => ({
              code: sanitizeBusinessTextForPrompt(r.product_code, 32),
              name: sanitizeBusinessTextForPrompt(r.name),
              sellingPrice: formatScaled2(parseScaledDecimal(r.selling_price, 4)),
              ...(canPurchasePrice ? { purchasePrice: formatScaled2(parseScaledDecimal(r.purchase_price, 4)) } : {}),
              ...(canMinPrice
                ? { minSellingPrice: r.min_selling_price ? formatScaled2(parseScaledDecimal(r.min_selling_price, 4)) : null }
                : {})
            }))
          }
        : null,
      chart: null,
      comparison: null,
      recordReferences: rows.map((r) => ({
        entityType: 'PRODUCT',
        id: r.id,
        codeOrNumber: r.product_code,
        label: sanitizeBusinessTextForPrompt(r.name),
        status: r.active ? 'ACTIVE' : 'INACTIVE',
        route: 'products',
        amount: `${currencyCode} ${formatScaled2(parseScaledDecimal(r.selling_price, 4))}`
      })),
      rowCount: rows.length
    };
  }

  if (options.entityType === 'CUSTOMER') {
    const custMeta = await adapter.resolveStandardMetadata(client, ctx.tenantId, 'customer', ctx);
    const canCreditLimit = adapter.isCoreFieldReadable(ctx, custMeta.flsMap, 'credit_limit');
    const canGstin = adapter.isCoreFieldReadable(ctx, custMeta.flsMap, 'gstin');
    const rows = (
      await client.query<{
        id: string;
        customer_code: string;
        name: string;
        customer_type: string;
        gstin: string | null;
        credit_limit: string;
        active: boolean;
      }>(
        `SELECT id, customer_code, name, customer_type, gstin, credit_limit::text, active
         FROM sv_data.customer
         WHERE tenant_id = $1 AND archived = false
           AND ($2::boolean OR (
             (organization_id IS NULL OR organization_id = ANY($3::uuid[]))
             AND (branch_id IS NULL OR branch_id = ANY($4::uuid[]))
           ))
           AND (lower(customer_code) LIKE $5 OR lower(name) LIKE $5 OR lower(coalesce(gstin, '')) = $6)
         ORDER BY name ASC
         LIMIT $7`,
        [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, like, q, limit]
      )
    ).rows;
    return {
      toolName: 'lookup_business_record',
      responseType: rows.length ? 'RECORD_REFERENCE' : 'NO_DATA',
      summaryText: rows.length
        ? `Found ${rows.length} customer(s) matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`
        : `No customers found matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`,
      metricDefinition: 'Customer master records filtered by org/branch scope & Field-Level Security',
      currencyOrUnit: currencyCode,
      includedStatuses: ['NON-ARCHIVED'],
      returnsIncluded: null,
      sourceReports: ['sv_data.customer'],
      kpis: [],
      table: rows.length
        ? {
            title: 'Matching Customers',
            columns: [
              { key: 'code', label: 'Code' },
              { key: 'name', label: 'Customer Name' },
              { key: 'type', label: 'Type' },
              ...(canGstin ? [{ key: 'gstin', label: 'GSTIN' }] : []),
              ...(canCreditLimit ? [{ key: 'creditLimit', label: `Credit Limit (${currencyCode})`, align: 'right' as const }] : [])
            ],
            rows: rows.map((r) => ({
              code: sanitizeBusinessTextForPrompt(r.customer_code, 32),
              name: sanitizeBusinessTextForPrompt(r.name),
              type: r.customer_type,
              ...(canGstin ? { gstin: r.gstin ? sanitizeBusinessTextForPrompt(r.gstin, 20) : null } : {}),
              ...(canCreditLimit ? { creditLimit: formatScaled2(parseScaledDecimal(r.credit_limit, 4)) } : {})
            }))
          }
        : null,
      chart: null,
      comparison: null,
      recordReferences: rows.map((r) => ({
        entityType: 'CUSTOMER',
        id: r.id,
        codeOrNumber: r.customer_code,
        label: sanitizeBusinessTextForPrompt(r.name),
        status: r.active ? 'ACTIVE' : 'INACTIVE',
        route: 'customers'
      })),
      rowCount: rows.length
    };
  }

  if (options.entityType === 'SUPPLIER') {
    const supMeta = await adapter.resolveStandardMetadata(client, ctx.tenantId, 'supplier', ctx);
    const canGstin = adapter.isCoreFieldReadable(ctx, supMeta.flsMap, 'gstin');
    const rows = (
      await client.query<{ id: string; supplier_code: string; name: string; gstin: string | null; active: boolean }>(
        `SELECT id, supplier_code, name, gstin, active
         FROM sv_data.supplier
         WHERE tenant_id = $1 AND archived = false
           AND ($2::boolean OR (
             (organization_id IS NULL OR organization_id = ANY($3::uuid[]))
             AND (branch_id IS NULL OR branch_id = ANY($4::uuid[]))
           ))
           AND (lower(supplier_code) LIKE $5 OR lower(name) LIKE $5)
         ORDER BY name ASC
         LIMIT $6`,
        [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, like, limit]
      )
    ).rows;
    return {
      toolName: 'lookup_business_record',
      responseType: rows.length ? 'RECORD_REFERENCE' : 'NO_DATA',
      summaryText: rows.length
        ? `Found ${rows.length} supplier(s) matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`
        : `No suppliers found matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`,
      metricDefinition: 'Supplier master records filtered by scope & FLS (bank details never exposed)',
      currencyOrUnit: currencyCode,
      includedStatuses: ['NON-ARCHIVED'],
      returnsIncluded: null,
      sourceReports: ['sv_data.supplier'],
      kpis: [],
      table: rows.length
        ? {
            title: 'Matching Suppliers',
            columns: [
              { key: 'code', label: 'Code' },
              { key: 'name', label: 'Supplier Name' },
              ...(canGstin ? [{ key: 'gstin', label: 'GSTIN' }] : [])
            ],
            rows: rows.map((r) => ({
              code: sanitizeBusinessTextForPrompt(r.supplier_code, 32),
              name: sanitizeBusinessTextForPrompt(r.name),
              ...(canGstin ? { gstin: r.gstin ? sanitizeBusinessTextForPrompt(r.gstin, 20) : null } : {})
            }))
          }
        : null,
      chart: null,
      comparison: null,
      recordReferences: rows.map((r) => ({
        entityType: 'SUPPLIER',
        id: r.id,
        codeOrNumber: r.supplier_code,
        label: sanitizeBusinessTextForPrompt(r.name),
        status: r.active ? 'ACTIVE' : 'INACTIVE',
        route: 'suppliers'
      })),
      rowCount: rows.length
    };
  }

  // Transaction document lookup (SALES_INVOICE / SALES_ORDER / PURCHASE_ORDER)
  const isPurchase = options.entityType === 'PURCHASE_ORDER';
  const tbl = isPurchase ? 'sv_data.purchase_document' : 'sv_data.sales_document';
  const partyTbl = isPurchase ? 'sv_data.supplier' : 'sv_data.customer';
  const partyCol = isPurchase ? 'supplier_id' : 'customer_id';
  const kind = options.entityType === 'SALES_INVOICE' ? 'INVOICE' : 'ORDER';
  const docRows = (
    await client.query<{
      id: string;
      number: string;
      status: string;
      document_date: string;
      total: string;
      currency: string;
      party_name: string | null;
    }>(
      `SELECT d.id, d.number, d.status, d.document_date::text, d.total::text, d.currency, p.name AS party_name
       FROM ${tbl} d
       LEFT JOIN ${partyTbl} p ON p.tenant_id = d.tenant_id AND p.id = d.${partyCol}
       WHERE d.tenant_id = $1 AND d.kind = $2
         AND ($3::boolean OR (d.organization_id = ANY($4::uuid[]) AND d.branch_id = ANY($5::uuid[]) AND d.warehouse_id = ANY($6::uuid[])))
         AND ($7::uuid IS NULL OR d.organization_id = $7)
         AND ($8::uuid IS NULL OR d.branch_id = $8)
         AND ($9::uuid IS NULL OR d.warehouse_id = $9)
         AND (lower(d.number) LIKE $10 OR lower(coalesce(p.name, '')) LIKE $10)
       ORDER BY d.document_date DESC, d.created_at DESC
       LIMIT $11`,
      [
        ctx.tenantId,
        kind,
        isAdmin,
        ctx.allowedOrganizations,
        ctx.allowedBranches,
        ctx.allowedWarehouses,
        scope.organizationId,
        scope.branchId,
        scope.warehouseId,
        like,
        limit
      ]
    )
  ).rows;

  return {
    toolName: 'lookup_business_record',
    responseType: docRows.length ? 'RECORD_REFERENCE' : 'NO_DATA',
    summaryText: docRows.length
      ? `Found ${docRows.length} matching ${options.entityType.toLowerCase().replace('_', ' ')}(s).`
      : `No ${options.entityType.toLowerCase().replace('_', ' ')} found matching "${sanitizeBusinessTextForPrompt(options.query, 40)}".`,
    metricDefinition: 'Scoped document lookup showing exact document status and total',
    currencyOrUnit: docRows[0]?.currency ?? currencyCode,
    includedStatuses: ['ALL DOCUMENT STATUSES'],
    returnsIncluded: null,
    sourceReports: [tbl],
    kpis: [],
    table: docRows.length
      ? {
          title: `Matching ${options.entityType.replace('_', ' ')}s`,
          columns: [
            { key: 'number', label: 'Number' },
            { key: 'date', label: 'Date' },
            { key: 'party', label: isPurchase ? 'Supplier' : 'Customer' },
            { key: 'status', label: 'Status' },
            { key: 'total', label: 'Total', align: 'right' }
          ],
          rows: docRows.map((r) => ({
            number: sanitizeBusinessTextForPrompt(r.number, 40),
            date: r.document_date.slice(0, 10),
            party: sanitizeBusinessTextForPrompt(r.party_name ?? 'N/A'),
            status: r.status,
            total: `${r.currency} ${formatScaled2(parseScaledDecimal(r.total, 4))}`
          }))
        }
      : null,
    chart: null,
    comparison: null,
    recordReferences: docRows.map((r) => ({
      entityType: options.entityType,
      id: r.id,
      codeOrNumber: r.number,
      label: sanitizeBusinessTextForPrompt(r.party_name ?? r.number),
      status: r.status,
      date: r.document_date.slice(0, 10),
      amount: `${r.currency} ${formatScaled2(parseScaledDecimal(r.total, 4))}`,
      route: isPurchase ? 'purchase-orders' : kind === 'INVOICE' ? 'sales-invoices' : 'sales-orders'
    })),
    rowCount: docRows.length
  };
}
