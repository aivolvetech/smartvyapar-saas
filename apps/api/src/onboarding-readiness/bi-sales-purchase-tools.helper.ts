import type { PoolClient } from 'pg';
import type {
  VyaparAiChartSeries,
  VyaparAiComparisonData,
  VyaparAiKpiCard,
  VyaparAiTableData
} from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import {
  computeGrowthMetric,
  formatScaled2,
  parseScaledDecimal,
  sanitizeBusinessTextForPrompt,
  type AuthorizedBiScope,
  type ResolvedDateRange
} from './bi-date-scope.helper.js';

export interface BiToolResult {
  toolName: string;
  responseType:
    | 'KPI_SUMMARY'
    | 'DATA_TABLE'
    | 'TREND_CHART'
    | 'PERIOD_COMPARISON'
    | 'RECORD_REFERENCE'
    | 'NO_DATA';
  summaryText: string;
  metricDefinition: string;
  currencyOrUnit: string;
  includedStatuses: string[];
  returnsIncluded: boolean | null;
  sourceReports: string[];
  kpis: VyaparAiKpiCard[];
  table: VyaparAiTableData | null;
  chart: VyaparAiChartSeries | null;
  comparison: VyaparAiComparisonData | null;
  recordReferences?: Array<{
    entityType: string;
    id: string;
    codeOrNumber: string;
    label: string;
    status?: string;
    route?: string;
    date?: string;
    amount?: string;
  }>;
  rowCount: number;
}

function buildScopeParams(ctx: VerifiedTenantContext, scope: AuthorizedBiScope) {
  return {
    isAdmin: ctx.role === 'OWNER' || ctx.role === 'ADMIN',
    allowedOrgs: ctx.allowedOrganizations,
    allowedBranches: ctx.allowedBranches,
    allowedWarehouses: ctx.allowedWarehouses,
    orgId: scope.organizationId,
    branchId: scope.branchId,
    warehouseId: scope.warehouseId
  };
}

export async function executeSalesSummaryTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  currencyCode: string,
  options: {
    groupBy?: 'none' | 'branch' | 'customer' | 'product' | 'day';
    customerHint?: string | null;
    productHint?: string | null;
    limit?: number;
  }
): Promise<BiToolResult> {
  const s = buildScopeParams(ctx, scope);
  const limit = Math.min(Math.max(1, options.limit ?? 10), 25);
  const groupBy = options.groupBy ?? 'none';

  const summarySql = `
    SELECT
      count(DISTINCT sd.id) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED')::int AS invoice_count,
      coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0)::text AS gross_inclusive,
      coalesce(sum(coalesce(line_agg.taxable_sum, 0)) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0)::text AS gst_exclusive,
      coalesce(sum(coalesce(line_agg.tax_sum, 0)) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0)::text AS total_gst,
      count(DISTINCT sd.id) FILTER (WHERE sd.kind = 'RETURN' AND sd.status = 'POSTED')::int AS return_count,
      coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'RETURN' AND sd.status = 'POSTED'), 0)::text AS returns_total,
      count(DISTINCT sd.id) FILTER (WHERE sd.kind = 'CREDIT_NOTE' AND sd.status = 'POSTED')::int AS credit_note_count,
      coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'CREDIT_NOTE' AND sd.status = 'POSTED'), 0)::text AS credit_notes_total,
      count(DISTINCT sd.id) FILTER (WHERE sd.kind = 'ORDER' AND sd.status IN ('APPROVED', 'CONFIRMED', 'PARTIALLY_FULFILLED'))::int AS open_order_count,
      coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'ORDER' AND sd.status IN ('APPROVED', 'CONFIRMED', 'PARTIALLY_FULFILLED')), 0)::text AS open_order_total,
      count(DISTINCT sd.id) FILTER (WHERE sd.kind = 'ORDER' AND sd.status IN ('DRAFT', 'PENDING_APPROVAL'))::int AS draft_order_count
    FROM sv_data.sales_document sd
    LEFT JOIN LATERAL (
      SELECT
        coalesce(sum(coalesce((l.tax_snapshot->>'taxable_amount')::numeric, l.gross_amount)), 0) AS taxable_sum,
        coalesce(sum(coalesce((l.tax_snapshot->>'total_tax_amount')::numeric, 0)), 0) AS tax_sum
      FROM sv_data.sales_document_line l
      WHERE l.tenant_id = sd.tenant_id AND l.document_id = sd.id
    ) line_agg ON true
    LEFT JOIN sv_data.customer c ON c.tenant_id = sd.tenant_id AND c.id = sd.customer_id
    WHERE sd.tenant_id = $1
      AND sd.document_date BETWEEN $2::date AND $3::date
      AND ($4::boolean OR (
        sd.organization_id = ANY($5::uuid[])
        AND sd.branch_id = ANY($6::uuid[])
        AND sd.warehouse_id = ANY($7::uuid[])
      ))
      AND ($8::uuid IS NULL OR sd.organization_id = $8)
      AND ($9::uuid IS NULL OR sd.branch_id = $9)
      AND ($10::uuid IS NULL OR sd.warehouse_id = $10)
      AND ($11::text IS NULL OR lower(c.name) LIKE $11 OR lower(c.customer_code) = $12)
  `;

  const custHint = options.customerHint?.trim().toLowerCase() ?? null;
  const res = (
    await client.query<{
      invoice_count: number;
      gross_inclusive: string;
      gst_exclusive: string;
      total_gst: string;
      return_count: number;
      returns_total: string;
      credit_note_count: number;
      credit_notes_total: string;
      open_order_count: number;
      open_order_total: string;
      draft_order_count: number;
    }>(summarySql, [
      ctx.tenantId,
      range.from,
      range.to,
      s.isAdmin,
      s.allowedOrgs,
      s.allowedBranches,
      s.allowedWarehouses,
      s.orgId,
      s.branchId,
      s.warehouseId,
      custHint ? `%${custHint}%` : null,
      custHint
    ])
  ).rows[0]!;

  const gross4 = parseScaledDecimal(res.gross_inclusive, 4);
  const gstExcl4 = parseScaledDecimal(res.gst_exclusive, 4);
  const gst4 = parseScaledDecimal(res.total_gst, 4);
  const returns4 = parseScaledDecimal(res.returns_total, 4);
  const creditNotes4 = parseScaledDecimal(res.credit_notes_total, 4);
  const netSales4 = gross4 - returns4 - creditNotes4;
  const avgInvoice4 = res.invoice_count > 0 ? gross4 / BigInt(res.invoice_count) : 0n;

  const kpis: VyaparAiKpiCard[] = [
    {
      key: 'gross_sales',
      label: 'Gross Sales (Posted Invoices)',
      value: formatScaled2(gross4),
      unitOrCurrency: currencyCode
    },
    {
      key: 'net_sales',
      label: 'Net Sales (After Returns & Credit Notes)',
      value: formatScaled2(netSales4),
      unitOrCurrency: currencyCode
    },
    {
      key: 'gst_exclusive_sales',
      label: 'GST-Exclusive Taxable Sales',
      value: formatScaled2(gstExcl4),
      unitOrCurrency: currencyCode
    },
    {
      key: 'total_gst',
      label: 'GST Collected',
      value: formatScaled2(gst4),
      unitOrCurrency: currencyCode
    },
    {
      key: 'invoice_count',
      label: 'Posted Invoices',
      value: String(res.invoice_count),
      unitOrCurrency: 'invoices',
      hint: `Avg invoice: ${currencyCode} ${formatScaled2(avgInvoice4)}`
    },
    {
      key: 'sales_returns',
      label: 'Sales Returns',
      value: formatScaled2(returns4),
      unitOrCurrency: currencyCode,
      hint: `${res.return_count} posted return(s)`
    },
    {
      key: 'open_sales_orders',
      label: 'Outstanding Approved Orders (Not Revenue)',
      value: formatScaled2(parseScaledDecimal(res.open_order_total, 4)),
      unitOrCurrency: currencyCode,
      hint: `${res.open_order_count} approved/confirmed, ${res.draft_order_count} draft/pending`
    }
  ];

  let table: VyaparAiTableData | null = null;
  let chart: VyaparAiChartSeries | null = null;

  if (groupBy === 'branch') {
    const rows = (
      await client.query<{
        branch_code: string;
        branch_name: string;
        invoice_count: number;
        gross_total: string;
        returns_total: string;
      }>(
        `SELECT b.code AS branch_code, b.name AS branch_name,
                count(sd.id) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED')::int AS invoice_count,
                coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0)::text AS gross_total,
                coalesce(sum(sd.total) FILTER (WHERE sd.kind IN ('RETURN','CREDIT_NOTE') AND sd.status = 'POSTED'), 0)::text AS returns_total
         FROM sv_data.sales_document sd
         JOIN sv_data.branch b ON b.tenant_id = sd.tenant_id AND b.id = sd.branch_id
         WHERE sd.tenant_id = $1 AND sd.document_date BETWEEN $2::date AND $3::date
           AND sd.kind IN ('INVOICE','RETURN','CREDIT_NOTE') AND sd.status = 'POSTED'
           AND ($4::boolean OR (sd.organization_id = ANY($5::uuid[]) AND sd.branch_id = ANY($6::uuid[]) AND sd.warehouse_id = ANY($7::uuid[])))
           AND ($8::uuid IS NULL OR sd.organization_id = $8)
           AND ($9::uuid IS NULL OR sd.branch_id = $9)
           AND ($10::uuid IS NULL OR sd.warehouse_id = $10)
         GROUP BY b.id, b.code, b.name
         ORDER BY coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0) DESC
         LIMIT $11`,
        [ctx.tenantId, range.from, range.to, s.isAdmin, s.allowedOrgs, s.allowedBranches, s.allowedWarehouses, s.orgId, s.branchId, s.warehouseId, limit]
      )
    ).rows;
    table = {
      title: 'Branch-Wise Posted Sales',
      columns: [
        { key: 'branch', label: 'Branch' },
        { key: 'invoices', label: 'Invoices', align: 'right' },
        { key: 'gross', label: `Gross (${currencyCode})`, align: 'right' },
        { key: 'net', label: `Net (${currencyCode})`, align: 'right' }
      ],
      rows: rows.map((r) => {
        const g = parseScaledDecimal(r.gross_total, 4);
        const ret = parseScaledDecimal(r.returns_total, 4);
        return {
          branch: `${sanitizeBusinessTextForPrompt(r.branch_name)} (${sanitizeBusinessTextForPrompt(r.branch_code, 24)})`,
          invoices: r.invoice_count,
          gross: formatScaled2(g),
          net: formatScaled2(g - ret)
        };
      })
    };
  } else if (groupBy === 'customer') {
    const rows = (
      await client.query<{
        customer_code: string;
        customer_name: string;
        invoice_count: number;
        gross_total: string;
        returns_total: string;
      }>(
        `SELECT coalesce(c.customer_code, 'WALKIN') AS customer_code,
                coalesce(c.name, 'Walk-in / Unassigned') AS customer_name,
                count(sd.id) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED')::int AS invoice_count,
                coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0)::text AS gross_total,
                coalesce(sum(sd.total) FILTER (WHERE sd.kind IN ('RETURN','CREDIT_NOTE') AND sd.status = 'POSTED'), 0)::text AS returns_total
         FROM sv_data.sales_document sd
         LEFT JOIN sv_data.customer c ON c.tenant_id = sd.tenant_id AND c.id = sd.customer_id
         WHERE sd.tenant_id = $1 AND sd.document_date BETWEEN $2::date AND $3::date
           AND sd.kind IN ('INVOICE','RETURN','CREDIT_NOTE') AND sd.status = 'POSTED'
           AND ($4::boolean OR (sd.organization_id = ANY($5::uuid[]) AND sd.branch_id = ANY($6::uuid[]) AND sd.warehouse_id = ANY($7::uuid[])))
           AND ($8::uuid IS NULL OR sd.organization_id = $8)
           AND ($9::uuid IS NULL OR sd.branch_id = $9)
           AND ($10::uuid IS NULL OR sd.warehouse_id = $10)
         GROUP BY c.id, c.customer_code, c.name
         ORDER BY coalesce(sum(sd.total) FILTER (WHERE sd.kind = 'INVOICE' AND sd.status = 'POSTED'), 0) DESC
         LIMIT $11`,
        [ctx.tenantId, range.from, range.to, s.isAdmin, s.allowedOrgs, s.allowedBranches, s.allowedWarehouses, s.orgId, s.branchId, s.warehouseId, limit]
      )
    ).rows;
    table = {
      title: 'Top Customers by Posted Sales',
      columns: [
        { key: 'customer', label: 'Customer' },
        { key: 'invoices', label: 'Invoices', align: 'right' },
        { key: 'gross', label: `Gross (${currencyCode})`, align: 'right' },
        { key: 'net', label: `Net (${currencyCode})`, align: 'right' }
      ],
      rows: rows.map((r) => {
        const g = parseScaledDecimal(r.gross_total, 4);
        const ret = parseScaledDecimal(r.returns_total, 4);
        return {
          customer: `${sanitizeBusinessTextForPrompt(r.customer_name)} (${sanitizeBusinessTextForPrompt(r.customer_code, 24)})`,
          invoices: r.invoice_count,
          gross: formatScaled2(g),
          net: formatScaled2(g - ret)
        };
      })
    };
  } else if (groupBy === 'product') {
    const prodHint = options.productHint?.trim().toLowerCase() ?? null;
    const rows = (
      await client.query<{
        product_code: string;
        product_name: string;
        net_qty: string;
        net_revenue: string;
      }>(
        `SELECT p.product_code, p.name AS product_name,
                coalesce(sum(CASE WHEN sd.kind = 'RETURN' THEN -l.base_quantity ELSE l.base_quantity END), 0)::text AS net_qty,
                coalesce(sum(CASE WHEN sd.kind IN ('RETURN','CREDIT_NOTE') THEN -l.gross_amount ELSE l.gross_amount END), 0)::text AS net_revenue
         FROM sv_data.sales_document sd
         JOIN sv_data.sales_document_line l ON l.tenant_id = sd.tenant_id AND l.document_id = sd.id
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE sd.tenant_id = $1 AND sd.document_date BETWEEN $2::date AND $3::date
           AND sd.kind IN ('INVOICE','RETURN','CREDIT_NOTE') AND sd.status = 'POSTED'
           AND ($4::boolean OR (sd.organization_id = ANY($5::uuid[]) AND sd.branch_id = ANY($6::uuid[]) AND sd.warehouse_id = ANY($7::uuid[])))
           AND ($8::uuid IS NULL OR sd.organization_id = $8)
           AND ($9::uuid IS NULL OR sd.branch_id = $9)
           AND ($10::uuid IS NULL OR sd.warehouse_id = $10)
           AND ($11::text IS NULL OR lower(p.name) LIKE $11 OR lower(p.product_code) = $12)
         GROUP BY p.id, p.product_code, p.name
         ORDER BY coalesce(sum(CASE WHEN sd.kind IN ('RETURN','CREDIT_NOTE') THEN -l.gross_amount ELSE l.gross_amount END), 0) DESC
         LIMIT $13`,
        [
          ctx.tenantId,
          range.from,
          range.to,
          s.isAdmin,
          s.allowedOrgs,
          s.allowedBranches,
          s.allowedWarehouses,
          s.orgId,
          s.branchId,
          s.warehouseId,
          prodHint ? `%${prodHint}%` : null,
          prodHint,
          limit
        ]
      )
    ).rows;
    table = {
      title: `Top ${limit} Products by Net Sales`,
      columns: [
        { key: 'product', label: 'Product' },
        { key: 'qty', label: 'Net Base Qty', align: 'right' },
        { key: 'revenue', label: `Revenue (${currencyCode})`, align: 'right' }
      ],
      rows: rows.map((r) => ({
        product: `${sanitizeBusinessTextForPrompt(r.product_name)} (${sanitizeBusinessTextForPrompt(r.product_code, 32)})`,
        qty: formatScaled2(parseScaledDecimal(r.net_qty, 4)),
        revenue: formatScaled2(parseScaledDecimal(r.net_revenue, 4))
      }))
    };
  } else if (groupBy === 'day') {
    const rows = (
      await client.query<{ day: string; gross_total: string }>(
        `SELECT sd.document_date::text AS day,
                coalesce(sum(sd.total), 0)::text AS gross_total
         FROM sv_data.sales_document sd
         WHERE sd.tenant_id = $1 AND sd.document_date BETWEEN $2::date AND $3::date
           AND sd.kind = 'INVOICE' AND sd.status = 'POSTED'
           AND ($4::boolean OR (sd.organization_id = ANY($5::uuid[]) AND sd.branch_id = ANY($6::uuid[]) AND sd.warehouse_id = ANY($7::uuid[])))
           AND ($8::uuid IS NULL OR sd.organization_id = $8)
           AND ($9::uuid IS NULL OR sd.branch_id = $9)
           AND ($10::uuid IS NULL OR sd.warehouse_id = $10)
         GROUP BY sd.document_date
         ORDER BY sd.document_date ASC
         LIMIT 60`,
        [ctx.tenantId, range.from, range.to, s.isAdmin, s.allowedOrgs, s.allowedBranches, s.allowedWarehouses, s.orgId, s.branchId, s.warehouseId]
      )
    ).rows;
    chart = {
      title: 'Daily Posted Sales Trend',
      xKey: 'label',
      yKey: 'value',
      unitOrCurrency: currencyCode,
      points: rows.map((r) => {
        const val = formatScaled2(parseScaledDecimal(r.gross_total, 4));
        return { label: r.day.slice(0, 10), value: Number(val), formattedValue: `${currencyCode} ${val}` };
      })
    };
  }

  const hasAny =
    res.invoice_count > 0 || res.return_count > 0 || res.open_order_count > 0 || res.draft_order_count > 0;
  const responseType: BiToolResult['responseType'] = !hasAny
    ? 'NO_DATA'
    : chart
      ? 'TREND_CHART'
      : table
        ? 'DATA_TABLE'
        : 'KPI_SUMMARY';

  return {
    toolName: 'get_sales_summary',
    responseType,
    summaryText: !hasAny
      ? `No posted sales invoices, returns, or open orders found for ${range.label}.`
      : `For ${range.label}, posted sales invoices total ${currencyCode} ${formatScaled2(gross4)} across ${res.invoice_count} invoice(s) (GST-excl: ${currencyCode} ${formatScaled2(gstExcl4)}, GST: ${currencyCode} ${formatScaled2(gst4)}). Returns & credit notes: ${currencyCode} ${formatScaled2(returns4 + creditNotes4)}; Net Sales: ${currencyCode} ${formatScaled2(netSales4)}. Open approved sales orders (not recognized revenue): ${res.open_order_count} (${currencyCode} ${formatScaled2(parseScaledDecimal(res.open_order_total, 4))}).`,
    metricDefinition: 'Posted Sales Invoices (gross & GST breakdown) net of Posted Sales Returns & Credit Notes; Open Orders reported separately',
    currencyOrUnit: currencyCode,
    includedStatuses: ['POSTED (INVOICE, RETURN, CREDIT_NOTE)', 'APPROVED/CONFIRMED (ORDER - separate)'],
    returnsIncluded: true,
    sourceReports: ['sv_data.sales_document', 'sv_data.sales_document_line'],
    kpis,
    table,
    chart,
    comparison: null,
    rowCount: table?.rows.length ?? chart?.points.length ?? res.invoice_count
  };
}

export async function executePurchaseSummaryTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  currencyCode: string,
  options: { groupBy?: 'none' | 'supplier' | 'branch'; limit?: number }
): Promise<BiToolResult> {
  const s = buildScopeParams(ctx, scope);
  const limit = Math.min(Math.max(1, options.limit ?? 10), 25);

  const res = (
    await client.query<{
      po_count: number;
      po_total: string;
      pending_po_count: number;
      pending_po_total: string;
      receipt_count: number;
      receipt_total: string;
      invoice_count: number;
      invoice_total: string;
      return_count: number;
      return_total: string;
      debit_note_count: number;
      debit_note_total: string;
    }>(
      `SELECT
        count(*) FILTER (WHERE pd.kind = 'ORDER' AND pd.status NOT IN ('CANCELLED','DRAFT'))::int AS po_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'ORDER' AND pd.status NOT IN ('CANCELLED','DRAFT')), 0)::text AS po_total,
        count(*) FILTER (WHERE pd.kind = 'ORDER' AND pd.status IN ('APPROVED','CONFIRMED','PARTIALLY_RECEIVED'))::int AS pending_po_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'ORDER' AND pd.status IN ('APPROVED','CONFIRMED','PARTIALLY_RECEIVED')), 0)::text AS pending_po_total,
        count(*) FILTER (WHERE pd.kind = 'RECEIPT' AND pd.status = 'POSTED')::int AS receipt_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'RECEIPT' AND pd.status = 'POSTED'), 0)::text AS receipt_total,
        count(*) FILTER (WHERE pd.kind = 'INVOICE' AND pd.status = 'POSTED')::int AS invoice_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'INVOICE' AND pd.status = 'POSTED'), 0)::text AS invoice_total,
        count(*) FILTER (WHERE pd.kind = 'RETURN' AND pd.status = 'POSTED')::int AS return_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'RETURN' AND pd.status = 'POSTED'), 0)::text AS return_total,
        count(*) FILTER (WHERE pd.kind = 'DEBIT_NOTE' AND pd.status = 'POSTED')::int AS debit_note_count,
        coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'DEBIT_NOTE' AND pd.status = 'POSTED'), 0)::text AS debit_note_total
      FROM sv_data.purchase_document pd
      WHERE pd.tenant_id = $1 AND pd.document_date BETWEEN $2::date AND $3::date
        AND ($4::boolean OR (pd.organization_id = ANY($5::uuid[]) AND pd.branch_id = ANY($6::uuid[]) AND pd.warehouse_id = ANY($7::uuid[])))
        AND ($8::uuid IS NULL OR pd.organization_id = $8)
        AND ($9::uuid IS NULL OR pd.branch_id = $9)
        AND ($10::uuid IS NULL OR pd.warehouse_id = $10)`,
      [ctx.tenantId, range.from, range.to, s.isAdmin, s.allowedOrgs, s.allowedBranches, s.allowedWarehouses, s.orgId, s.branchId, s.warehouseId]
    )
  ).rows[0]!;

  const poTotal4 = parseScaledDecimal(res.po_total, 4);
  const pendingPoTotal4 = parseScaledDecimal(res.pending_po_total, 4);
  const receiptTotal4 = parseScaledDecimal(res.receipt_total, 4);
  const invTotal4 = parseScaledDecimal(res.invoice_total, 4);
  const retTotal4 = parseScaledDecimal(res.return_total, 4);
  const dnTotal4 = parseScaledDecimal(res.debit_note_total, 4);

  let table: VyaparAiTableData | null = null;
  if (options.groupBy === 'supplier') {
    const supRows = (
      await client.query<{
        supplier_code: string;
        supplier_name: string;
        po_count: number;
        invoice_count: number;
        invoiced_total: string;
        return_total: string;
      }>(
        `SELECT sup.supplier_code, sup.name AS supplier_name,
                count(pd.id) FILTER (WHERE pd.kind = 'ORDER' AND pd.status NOT IN ('CANCELLED','DRAFT'))::int AS po_count,
                count(pd.id) FILTER (WHERE pd.kind = 'INVOICE' AND pd.status = 'POSTED')::int AS invoice_count,
                coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'INVOICE' AND pd.status = 'POSTED'), 0)::text AS invoiced_total,
                coalesce(sum(pd.total) FILTER (WHERE pd.kind IN ('RETURN','DEBIT_NOTE') AND pd.status = 'POSTED'), 0)::text AS return_total
         FROM sv_data.purchase_document pd
         JOIN sv_data.supplier sup ON sup.tenant_id = pd.tenant_id AND sup.id = pd.supplier_id
         WHERE pd.tenant_id = $1 AND pd.document_date BETWEEN $2::date AND $3::date
           AND ($4::boolean OR (pd.organization_id = ANY($5::uuid[]) AND pd.branch_id = ANY($6::uuid[]) AND pd.warehouse_id = ANY($7::uuid[])))
           AND ($8::uuid IS NULL OR pd.organization_id = $8)
           AND ($9::uuid IS NULL OR pd.branch_id = $9)
           AND ($10::uuid IS NULL OR pd.warehouse_id = $10)
         GROUP BY sup.id, sup.supplier_code, sup.name
         ORDER BY coalesce(sum(pd.total) FILTER (WHERE pd.kind = 'INVOICE' AND pd.status = 'POSTED'), 0) DESC
         LIMIT $11`,
        [ctx.tenantId, range.from, range.to, s.isAdmin, s.allowedOrgs, s.allowedBranches, s.allowedWarehouses, s.orgId, s.branchId, s.warehouseId, limit]
      )
    ).rows;
    table = {
      title: 'Supplier-Wise Purchase Summary (Distinct POs vs Posted Invoices)',
      columns: [
        { key: 'supplier', label: 'Supplier' },
        { key: 'pos', label: 'POs', align: 'right' },
        { key: 'invoices', label: 'Invoices', align: 'right' },
        { key: 'invoiced', label: `Invoiced (${currencyCode})`, align: 'right' },
        { key: 'returns', label: `Returns/DN (${currencyCode})`, align: 'right' }
      ],
      rows: supRows.map((r) => ({
        supplier: `${sanitizeBusinessTextForPrompt(r.supplier_name)} (${sanitizeBusinessTextForPrompt(r.supplier_code, 24)})`,
        pos: r.po_count,
        invoices: r.invoice_count,
        invoiced: formatScaled2(parseScaledDecimal(r.invoiced_total, 4)),
        returns: formatScaled2(parseScaledDecimal(r.return_total, 4))
      }))
    };
  }

  const hasAny = res.po_count > 0 || res.receipt_count > 0 || res.invoice_count > 0 || res.return_count > 0 || res.debit_note_count > 0;
  return {
    toolName: 'get_purchase_summary',
    responseType: !hasAny ? 'NO_DATA' : table ? 'DATA_TABLE' : 'KPI_SUMMARY',
    summaryText: !hasAny
      ? `No purchase orders, goods receipts, or purchase invoices found for ${range.label}.`
      : `For ${range.label} (each stage counted separately without double-counting): Purchase Orders: ${res.po_count} (${currencyCode} ${formatScaled2(poTotal4)}, of which ${res.pending_po_count} pending receipt worth ${currencyCode} ${formatScaled2(pendingPoTotal4)}); Posted Goods Receipts (GRN): ${res.receipt_count} (${currencyCode} ${formatScaled2(receiptTotal4)}); Posted Purchase Invoices: ${res.invoice_count} (${currencyCode} ${formatScaled2(invTotal4)}); Purchase Returns: ${res.return_count} (${currencyCode} ${formatScaled2(retTotal4)}); Debit Notes: ${res.debit_note_count} (${currencyCode} ${formatScaled2(dnTotal4)}).`,
    metricDefinition: 'Distinct counts and totals across Purchase Orders, Posted Goods Receipts, Posted Purchase Invoices, Returns, and Debit Notes (never double-counted across lifecycle stages)',
    currencyOrUnit: currencyCode,
    includedStatuses: ['APPROVED/CONFIRMED/PARTIALLY_RECEIVED/FULLY_RECEIVED/CLOSED (ORDER)', 'POSTED (RECEIPT, INVOICE, RETURN, DEBIT_NOTE)'],
    returnsIncluded: false,
    sourceReports: ['sv_data.purchase_document'],
    kpis: [
      { key: 'purchase_invoices', label: 'Posted Purchase Invoices', value: formatScaled2(invTotal4), unitOrCurrency: currencyCode, hint: `${res.invoice_count} invoice(s)` },
      { key: 'goods_receipts', label: 'Posted Goods Receipts (GRN)', value: formatScaled2(receiptTotal4), unitOrCurrency: currencyCode, hint: `${res.receipt_count} GRN(s)` },
      { key: 'purchase_orders', label: 'Purchase Orders Placed', value: formatScaled2(poTotal4), unitOrCurrency: currencyCode, hint: `${res.po_count} PO(s)` },
      { key: 'pending_receipts', label: 'Pending POs / Receipts', value: formatScaled2(pendingPoTotal4), unitOrCurrency: currencyCode, hint: `${res.pending_po_count} open PO(s)` },
      { key: 'purchase_returns', label: 'Purchase Returns & Debit Notes', value: formatScaled2(retTotal4 + dnTotal4), unitOrCurrency: currencyCode, hint: `${res.return_count} returns, ${res.debit_note_count} debit notes` }
    ],
    table,
    chart: null,
    comparison: null,
    rowCount: table?.rows.length ?? res.invoice_count + res.po_count
  };
}

export async function executePeriodComparisonTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  currencyCode: string,
  domain: 'sales' | 'purchase' | 'sales_vs_purchase'
): Promise<BiToolResult> {
  const prevRange: ResolvedDateRange = {
    from: range.previousFrom,
    to: range.previousTo,
    label: range.previousLabel,
    timezone: range.timezone,
    isPartialPeriod: false,
    previousFrom: range.previousFrom,
    previousTo: range.previousTo,
    previousLabel: range.previousLabel
  };

  if (domain === 'sales_vs_purchase') {
    const [sales, purchase] = await Promise.all([
      executeSalesSummaryTool(client, ctx, scope, range, currencyCode, { groupBy: 'none' }),
      executePurchaseSummaryTool(client, ctx, scope, range, currencyCode, { groupBy: 'none' })
    ]);
    const salesGross = parseScaledDecimal(sales.kpis.find((k) => k.key === 'gross_sales')?.value, 4);
    const salesNet = parseScaledDecimal(sales.kpis.find((k) => k.key === 'net_sales')?.value, 4);
    const purInv = parseScaledDecimal(purchase.kpis.find((k) => k.key === 'purchase_invoices')?.value, 4);
    const ratioGrowth = computeGrowthMetric(salesNet, purInv);

    return {
      toolName: 'compare_business_periods',
      responseType: 'PERIOD_COMPARISON',
      summaryText: `For ${range.label}: Net Sales = ${currencyCode} ${formatScaled2(salesNet)} vs Posted Purchase Invoices = ${currencyCode} ${formatScaled2(purInv)} (Sales minus Purchases = ${currencyCode} ${formatScaled2(salesNet - purInv)}).`,
      metricDefinition: 'Posted Sales (Gross & Net) vs Posted Purchase Invoices over the same period',
      currencyOrUnit: currencyCode,
      includedStatuses: ['POSTED'],
      returnsIncluded: true,
      sourceReports: ['sv_data.sales_document', 'sv_data.purchase_document'],
      kpis: [...sales.kpis.slice(0, 2), ...purchase.kpis.slice(0, 1)],
      table: null,
      chart: null,
      comparison: {
        title: `Sales vs Purchases (${range.label})`,
        currentLabel: 'Net Posted Sales',
        previousLabel: 'Posted Purchase Invoices',
        isPartialPeriod: range.isPartialPeriod,
        partialPeriodNote: range.isPartialPeriod
          ? `Period ends at ${range.to} in ${range.timezone} (partial period to date).`
          : undefined,
        metrics: [
          {
            key: 'sales_vs_purchase',
            label: `Amount (${currencyCode})`,
            currentValue: formatScaled2(salesNet),
            previousValue: formatScaled2(purInv),
            absoluteChange: ratioGrowth.absoluteChange,
            growthPercent: ratioGrowth.growthPercent,
            zeroDenominatorNote: ratioGrowth.zeroDenominatorNote
          },
          {
            key: 'gross_sales_vs_purchase',
            label: `Gross Sales vs Purchase (${currencyCode})`,
            currentValue: formatScaled2(salesGross),
            previousValue: formatScaled2(purInv),
            ...computeGrowthMetric(salesGross, purInv)
          }
        ]
      },
      rowCount: 2
    };
  }

  const runCurrent =
    domain === 'purchase'
      ? await executePurchaseSummaryTool(client, ctx, scope, range, currencyCode, { groupBy: 'none' })
      : await executeSalesSummaryTool(client, ctx, scope, range, currencyCode, { groupBy: 'none' });
  const runPrevious =
    domain === 'purchase'
      ? await executePurchaseSummaryTool(client, ctx, scope, prevRange, currencyCode, { groupBy: 'none' })
      : await executeSalesSummaryTool(client, ctx, scope, prevRange, currencyCode, { groupBy: 'none' });

  const metrics: VyaparAiComparisonData['metrics'] = [];
  if (domain === 'purchase') {
    const cInv = parseScaledDecimal(runCurrent.kpis.find((k) => k.key === 'purchase_invoices')?.value, 4);
    const pInv = parseScaledDecimal(runPrevious.kpis.find((k) => k.key === 'purchase_invoices')?.value, 4);
    metrics.push({
      key: 'purchase_invoices',
      label: `Posted Purchase Invoices (${currencyCode})`,
      currentValue: formatScaled2(cInv),
      previousValue: formatScaled2(pInv),
      ...computeGrowthMetric(cInv, pInv)
    });
  } else {
    for (const [key, label] of [
      ['gross_sales', `Gross Sales (${currencyCode})`],
      ['net_sales', `Net Sales (${currencyCode})`],
      ['invoice_count', 'Invoice Count']
    ] as const) {
      const cVal = parseScaledDecimal(runCurrent.kpis.find((k) => k.key === key)?.value, 4);
      const pVal = parseScaledDecimal(runPrevious.kpis.find((k) => k.key === key)?.value, 4);
      metrics.push({
        key,
        label,
        currentValue: key === 'invoice_count' ? String(Number(cVal / 10000n)) : formatScaled2(cVal),
        previousValue: key === 'invoice_count' ? String(Number(pVal / 10000n)) : formatScaled2(pVal),
        ...computeGrowthMetric(cVal, pVal)
      });
    }
  }

  return {
    toolName: 'compare_business_periods',
    responseType: 'PERIOD_COMPARISON',
    summaryText: `Comparison of ${range.label} vs ${range.previousLabel}: ${metrics.map((m) => `${m.label}: ${m.currentValue} vs ${m.previousValue} (${m.growthPercent ?? m.zeroDenominatorNote ?? 'n/a'})`).join('; ')}.`,
    metricDefinition: `${domain === 'purchase' ? 'Posted Purchase Invoices' : 'Posted Sales Invoices (Gross & Net)'} period-over-period comparison`,
    currencyOrUnit: currencyCode,
    includedStatuses: ['POSTED'],
    returnsIncluded: domain === 'sales',
    sourceReports: [domain === 'purchase' ? 'sv_data.purchase_document' : 'sv_data.sales_document'],
    kpis: runCurrent.kpis.slice(0, 3),
    table: null,
    chart: null,
    comparison: {
      title: `${domain === 'purchase' ? 'Purchase' : 'Sales'} Period Comparison`,
      currentLabel: range.label,
      previousLabel: range.previousLabel,
      isPartialPeriod: range.isPartialPeriod,
      partialPeriodNote: range.isPartialPeriod
        ? `Current period is to date (${range.from} to ${range.to}), compared against full ${range.previousLabel}.`
        : undefined,
      metrics
    },
    rowCount: metrics.length
  };
}
