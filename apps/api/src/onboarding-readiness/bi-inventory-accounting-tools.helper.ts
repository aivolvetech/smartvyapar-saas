import type { PoolClient } from 'pg';
import type { VyaparAiKpiCard, VyaparAiTableData } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import type { AccountingService } from '../accounting/accounting.service.js';
import type { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import {
  addDaysIso,
  formatScaled2,
  parseScaledDecimal,
  sanitizeBusinessTextForPrompt,
  type AuthorizedBiScope,
  type ResolvedDateRange,
  type TenantCalendarContext
} from './bi-date-scope.helper.js';
import type { BiToolResult } from './bi-sales-purchase-tools.helper.js';

export async function executeInventorySummaryTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  calendar: TenantCalendarContext,
  inventoryOps: InventoryOperationsService,
  options: {
    focus?: 'overview' | 'warehouse' | 'low_stock' | 'out_of_stock' | 'expiring_batches' | 'movements' | 'fast_moving' | 'slow_moving' | 'transfers';
    productHint?: string | null;
    limit?: number;
  }
): Promise<BiToolResult> {
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  const canReadCost = isAdmin || ctx.effectivePermissions.includes('inventory.cost.read');
  const focus = options.focus ?? 'overview';
  const limit = Math.min(Math.max(1, options.limit ?? 15), 25);

  const [_dashboard, expiringBatchesCount] = await Promise.all([
    inventoryOps.getDashboard(
      client,
      ctx.tenantId,
      ctx,
      scope.warehouseId ?? undefined
    ),
    client
      .query<{ cnt: number }>(
        `SELECT count(DISTINCT b.id)::int AS cnt
         FROM sv_data.stock_batch b
         JOIN sv_data.inventory_balance ib ON ib.tenant_id = b.tenant_id AND ib.batch_id = b.id
         WHERE b.tenant_id = $1
           AND b.expiry_date IS NOT NULL
           AND b.expiry_date <= $2::date
           AND ib.sellable_qty > 0
           AND ($3::boolean OR (ib.organization_id = ANY($4::uuid[]) AND ib.branch_id = ANY($5::uuid[]) AND ib.warehouse_id = ANY($6::uuid[])))
           AND ($7::uuid IS NULL OR ib.warehouse_id = $7)`,
        [
          ctx.tenantId,
          addDaysIso(calendar.todayIso, 30),
          isAdmin,
          ctx.allowedOrganizations,
          ctx.allowedBranches,
          ctx.allowedWarehouses,
          scope.warehouseId
        ]
      )
      .then((r) => r.rows[0]?.cnt ?? 0)
  ]);

  const balanceAgg = (
    await client.query<{
      sellable: string;
      reserved: string;
      available: string;
      damaged: string;
      expired: string;
      quarantined: string;
      in_transit: string;
      valuation_total: string;
      low_stock_count: number;
      out_of_stock_count: number;
    }>(
      `WITH prod_bal AS (
         SELECT p.id, p.min_stock_level,
                coalesce(sum(ib.sellable_qty), 0) AS sellable_qty,
                coalesce(sum(ib.reserved_qty), 0) AS reserved_qty,
                coalesce(sum(ib.available_qty), 0) AS available_qty,
                coalesce(sum(ib.damaged_qty), 0) AS damaged_qty,
                coalesce(sum(ib.expired_qty), 0) AS expired_qty,
                coalesce(sum(ib.quarantined_qty), 0) AS quarantined_qty,
                coalesce(sum(ib.in_transit_qty), 0) AS in_transit_qty,
                coalesce(sum(ib.valuation_total), 0) AS valuation_total
         FROM sv_data.product p
         LEFT JOIN sv_data.inventory_balance ib
           ON ib.tenant_id = p.tenant_id AND ib.product_id = p.id
          AND ($2::boolean OR (ib.organization_id = ANY($3::uuid[]) AND ib.branch_id = ANY($4::uuid[]) AND ib.warehouse_id = ANY($5::uuid[])))
          AND ($6::uuid IS NULL OR ib.organization_id = $6)
          AND ($7::uuid IS NULL OR ib.branch_id = $7)
          AND ($8::uuid IS NULL OR ib.warehouse_id = $8)
         WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true AND p.product_type = 'GOODS'
         GROUP BY p.id, p.min_stock_level
       )
       SELECT
         coalesce(sum(sellable_qty), 0)::text AS sellable,
         coalesce(sum(reserved_qty), 0)::text AS reserved,
         coalesce(sum(available_qty), 0)::text AS available,
         coalesce(sum(damaged_qty), 0)::text AS damaged,
         coalesce(sum(expired_qty), 0)::text AS expired,
         coalesce(sum(quarantined_qty), 0)::text AS quarantined,
         coalesce(sum(in_transit_qty), 0)::text AS in_transit,
         coalesce(sum(valuation_total), 0)::text AS valuation_total,
         count(*) FILTER (WHERE min_stock_level > 0 AND available_qty <= min_stock_level AND available_qty > 0)::int AS low_stock_count,
         count(*) FILTER (WHERE available_qty <= 0)::int AS out_of_stock_count
       FROM prod_bal`,
      [
        ctx.tenantId,
        isAdmin,
        ctx.allowedOrganizations,
        ctx.allowedBranches,
        ctx.allowedWarehouses,
        scope.organizationId,
        scope.branchId,
        scope.warehouseId
      ]
    )
  ).rows[0]!;

  const pendingTransfers = (
    await client.query<{ open_transfers: number }>(
      `SELECT count(*)::int AS open_transfers
       FROM sv_data.stock_transfer st
       WHERE st.tenant_id = $1
         AND st.status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED')
         AND ($2::boolean OR (st.organization_id = ANY($3::uuid[]) AND (st.source_warehouse_id = ANY($4::uuid[]) OR st.dest_warehouse_id = ANY($4::uuid[]))))`,
      [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedWarehouses]
    )
  ).rows[0]?.open_transfers ?? 0;

  const kpis: VyaparAiKpiCard[] = [
    {
      key: 'available_qty',
      label: 'Available Stock Qty',
      value: formatScaled2(parseScaledDecimal(balanceAgg.available, 4)),
      unitOrCurrency: 'units',
      hint: `Sellable: ${formatScaled2(parseScaledDecimal(balanceAgg.sellable, 4))}, Reserved: ${formatScaled2(parseScaledDecimal(balanceAgg.reserved, 4))}`
    },
    ...(canReadCost
      ? [
          {
            key: 'inventory_valuation',
            label: 'Total Inventory Valuation',
            value: formatScaled2(parseScaledDecimal(balanceAgg.valuation_total, 4)),
            unitOrCurrency: calendar.currencyCode
          }
        ]
      : []),
    {
      key: 'low_stock',
      label: 'Low-Stock SKUs (Above 0, <= Min)',
      value: String(balanceAgg.low_stock_count),
      unitOrCurrency: 'SKUs'
    },
    {
      key: 'out_of_stock',
      label: 'Out-of-Stock SKUs (<= 0 Available)',
      value: String(balanceAgg.out_of_stock_count),
      unitOrCurrency: 'SKUs'
    },
    {
      key: 'expiring_batches',
      label: 'Expiring Batches (<= 30 days)',
      value: String(expiringBatchesCount),
      unitOrCurrency: 'batches'
    },
    {
      key: 'open_transfers',
      label: 'Outstanding Transfers',
      value: String(pendingTransfers),
      unitOrCurrency: 'transfers',
      hint: `In-transit qty: ${formatScaled2(parseScaledDecimal(balanceAgg.in_transit, 4))}`
    }
  ];

  let table: VyaparAiTableData | null = null;
  if (focus === 'warehouse') {
    const whRows = (
      await client.query<{
        code: string;
        name: string;
        sellable: string;
        reserved: string;
        available: string;
        valuation: string;
      }>(
        `SELECT w.code, w.name,
                coalesce(sum(ib.sellable_qty), 0)::text AS sellable,
                coalesce(sum(ib.reserved_qty), 0)::text AS reserved,
                coalesce(sum(ib.available_qty), 0)::text AS available,
                coalesce(sum(ib.valuation_total), 0)::text AS valuation
         FROM sv_data.warehouse w
         LEFT JOIN sv_data.inventory_balance ib ON ib.tenant_id = w.tenant_id AND ib.warehouse_id = w.id
         WHERE w.tenant_id = $1 AND w.active = true
           AND ($2::boolean OR (w.organization_id = ANY($3::uuid[]) AND w.branch_id = ANY($4::uuid[]) AND w.id = ANY($5::uuid[])))
           AND ($6::uuid IS NULL OR w.id = $6)
         GROUP BY w.id, w.code, w.name
         ORDER BY coalesce(sum(ib.available_qty), 0) DESC
         LIMIT $7`,
        [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, scope.warehouseId, limit]
      )
    ).rows;
    table = {
      title: 'Warehouse-Wise Stock Balance',
      columns: [
        { key: 'warehouse', label: 'Warehouse' },
        { key: 'available', label: 'Available', align: 'right' },
        { key: 'reserved', label: 'Reserved', align: 'right' },
        ...(canReadCost ? [{ key: 'valuation', label: `Valuation (${calendar.currencyCode})`, align: 'right' as const }] : [])
      ],
      rows: whRows.map((r) => ({
        warehouse: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.code, 24)})`,
        available: formatScaled2(parseScaledDecimal(r.available, 4)),
        reserved: formatScaled2(parseScaledDecimal(r.reserved, 4)),
        ...(canReadCost ? { valuation: formatScaled2(parseScaledDecimal(r.valuation, 4)) } : {})
      }))
    };
  } else if (focus === 'low_stock' || focus === 'out_of_stock') {
    const comparator = focus === 'out_of_stock' ? 'available_qty <= 0' : 'min_stock_level > 0 AND available_qty <= min_stock_level AND available_qty > 0';
    const prodRows = (
      await client.query<{ product_code: string; name: string; min_stock_level: string; available_qty: string; reserved_qty: string }>(
        `WITH prod_bal AS (
           SELECT p.product_code, p.name, p.min_stock_level,
                  coalesce(sum(ib.available_qty), 0) AS available_qty,
                  coalesce(sum(ib.reserved_qty), 0) AS reserved_qty
           FROM sv_data.product p
           LEFT JOIN sv_data.inventory_balance ib
             ON ib.tenant_id = p.tenant_id AND ib.product_id = p.id
            AND ($2::boolean OR (ib.organization_id = ANY($3::uuid[]) AND ib.branch_id = ANY($4::uuid[]) AND ib.warehouse_id = ANY($5::uuid[])))
            AND ($6::uuid IS NULL OR ib.warehouse_id = $6)
           WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true AND p.product_type = 'GOODS'
           GROUP BY p.id, p.product_code, p.name, p.min_stock_level
         )
         SELECT product_code, name, min_stock_level::text, available_qty::text, reserved_qty::text
         FROM prod_bal
         WHERE ${comparator}
         ORDER BY available_qty ASC, product_code ASC
         LIMIT $7`,
        [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, scope.warehouseId, limit]
      )
    ).rows;
    table = {
      title: focus === 'out_of_stock' ? 'Out-of-Stock Products' : 'Low-Stock Products (Below Minimum Threshold)',
      columns: [
        { key: 'product', label: 'Product' },
        { key: 'available', label: 'Available', align: 'right' },
        { key: 'reserved', label: 'Reserved', align: 'right' },
        { key: 'minLevel', label: 'Min Level', align: 'right' }
      ],
      rows: prodRows.map((r) => ({
        product: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.product_code, 32)})`,
        available: formatScaled2(parseScaledDecimal(r.available_qty, 4)),
        reserved: formatScaled2(parseScaledDecimal(r.reserved_qty, 4)),
        minLevel: formatScaled2(parseScaledDecimal(r.min_stock_level, 4))
      }))
    };
  } else if (focus === 'expiring_batches') {
    const cutoff = addDaysIso(calendar.todayIso, 60);
    const batchRows = (
      await client.query<{ product_code: string; name: string; batch_number: string; expiry_date: string; sellable_qty: string }>(
        `SELECT p.product_code, p.name, b.batch_number, b.expiry_date::text, coalesce(sum(ib.sellable_qty), 0)::text AS sellable_qty
         FROM sv_data.stock_batch b
         JOIN sv_data.product p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
         JOIN sv_data.inventory_balance ib ON ib.tenant_id = b.tenant_id AND ib.batch_id = b.id
         WHERE b.tenant_id = $1 AND b.expiry_date IS NOT NULL AND b.expiry_date <= $2::date AND ib.sellable_qty > 0
           AND ($3::boolean OR (ib.organization_id = ANY($4::uuid[]) AND ib.branch_id = ANY($5::uuid[]) AND ib.warehouse_id = ANY($6::uuid[])))
         GROUP BY p.product_code, p.name, b.batch_number, b.expiry_date
         ORDER BY b.expiry_date ASC
         LIMIT $7`,
        [ctx.tenantId, cutoff, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, limit]
      )
    ).rows;
    table = {
      title: `Batches Expiring Within 60 Days (Through ${cutoff})`,
      columns: [
        { key: 'product', label: 'Product' },
        { key: 'batch', label: 'Batch' },
        { key: 'expiryDate', label: 'Expiry Date' },
        { key: 'qty', label: 'Sellable Qty', align: 'right' }
      ],
      rows: batchRows.map((r) => ({
        product: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.product_code, 32)})`,
        batch: sanitizeBusinessTextForPrompt(r.batch_number, 40),
        expiryDate: r.expiry_date.slice(0, 10),
        qty: formatScaled2(parseScaledDecimal(r.sellable_qty, 4))
      }))
    };
  } else if (focus === 'fast_moving' || focus === 'slow_moving') {
    const orderDir = focus === 'fast_moving' ? 'DESC' : 'ASC';
    const since30 = addDaysIso(calendar.todayIso, -30);
    const moveRows = (
      await client.query<{ product_code: string; name: string; outward_qty: string }>(
        `SELECT p.product_code, p.name,
                coalesce(sum(abs(sl.quantity_delta)) FILTER (WHERE sl.quantity_delta < 0 AND sl.effective_date >= $2::date), 0)::text AS outward_qty
         FROM sv_data.product p
         LEFT JOIN sv_data.stock_ledger sl
           ON sl.tenant_id = p.tenant_id AND sl.product_id = p.id
          AND ($3::boolean OR (sl.organization_id = ANY($4::uuid[]) AND sl.branch_id = ANY($5::uuid[]) AND sl.warehouse_id = ANY($6::uuid[])))
         WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true AND p.product_type = 'GOODS'
         GROUP BY p.id, p.product_code, p.name
         ORDER BY coalesce(sum(abs(sl.quantity_delta)) FILTER (WHERE sl.quantity_delta < 0 AND sl.effective_date >= $2::date), 0) ${orderDir}
         LIMIT $7`,
        [ctx.tenantId, since30, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, limit]
      )
    ).rows;
    table = {
      title: `${focus === 'fast_moving' ? 'Fast-Moving' : 'Slow-Moving'} Products (Last 30 Days Outward)`,
      columns: [
        { key: 'product', label: 'Product' },
        { key: 'outwardQty', label: '30-Day Issued Qty', align: 'right' }
      ],
      rows: moveRows.map((r) => ({
        product: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.product_code, 32)})`,
        outwardQty: formatScaled2(parseScaledDecimal(r.outward_qty, 4))
      }))
    };
  } else if (focus === 'movements') {
    const ledgerRows = (
      await client.query<{
        product_code: string;
        name: string;
        transaction_type: string;
        quantity_delta: string;
        posted_at: string;
      }>(
        `SELECT p.product_code, p.name, sl.transaction_type, sl.quantity_delta::text, sl.posted_at::text
         FROM sv_data.stock_ledger sl
         JOIN sv_data.product p ON p.tenant_id = sl.tenant_id AND p.id = sl.product_id
         WHERE sl.tenant_id = $1
           AND ($2::boolean OR (sl.organization_id = ANY($3::uuid[]) AND sl.branch_id = ANY($4::uuid[]) AND sl.warehouse_id = ANY($5::uuid[])))
         ORDER BY sl.posted_at DESC
         LIMIT $6`,
        [ctx.tenantId, isAdmin, ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, limit]
      )
    ).rows;
    table = {
      title: 'Recent Stock Ledger Movements',
      columns: [
        { key: 'date', label: 'Timestamp' },
        { key: 'product', label: 'Product' },
        { key: 'type', label: 'Movement Type' },
        { key: 'delta', label: 'Qty Delta', align: 'right' }
      ],
      rows: ledgerRows.map((r) => ({
        date: r.posted_at.slice(0, 16),
        product: `${sanitizeBusinessTextForPrompt(r.name)} (${sanitizeBusinessTextForPrompt(r.product_code, 32)})`,
        type: r.transaction_type,
        delta: formatScaled2(parseScaledDecimal(r.quantity_delta, 4))
      }))
    };
  }

  return {
    toolName: 'get_inventory_summary',
    responseType: table ? (table.rows.length ? 'DATA_TABLE' : 'NO_DATA') : 'KPI_SUMMARY',
    summaryText: `Inventory summary: Available stock = ${formatScaled2(parseScaledDecimal(balanceAgg.available, 4))} units (Sellable ${formatScaled2(parseScaledDecimal(balanceAgg.sellable, 4))}, Reserved ${formatScaled2(parseScaledDecimal(balanceAgg.reserved, 4))}), Low-stock SKUs = ${balanceAgg.low_stock_count}, Out-of-stock SKUs = ${balanceAgg.out_of_stock_count}, Outstanding transfers = ${pendingTransfers}${canReadCost ? `, Valuation = ${calendar.currencyCode} ${formatScaled2(parseScaledDecimal(balanceAgg.valuation_total, 4))}` : ' (valuation hidden by inventory.cost.read policy)'}.`,
    metricDefinition: 'Real-time Inventory Balance projections maintained transactionally with immutable Stock Ledger',
    currencyOrUnit: canReadCost ? `${calendar.currencyCode} / Base Units` : 'Base Units',
    includedStatuses: ['ACTIVE GOODS', 'POSTED STOCK LEDGER'],
    returnsIncluded: null,
    sourceReports: ['sv_data.inventory_balance', 'sv_data.stock_ledger', 'sv_data.stock_batch'],
    kpis,
    table,
    chart: null,
    comparison: null,
    rowCount: table?.rows.length ?? kpis.length
  };
}

async function resolveDefaultBookId(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope
): Promise<{ id: string; code: string; currency: string } | null> {
  const res = await client.query<{ id: string; code: string; currency: string }>(
    `SELECT id, code, base_currency AS currency
     FROM sv_data.accounting_book
     WHERE tenant_id = $1
       AND ($2::uuid IS NULL OR organization_id = $2)
       AND ($3::boolean OR organization_id = ANY($4::uuid[]))
     ORDER BY created_at ASC
     LIMIT 1`,
    [ctx.tenantId, scope.organizationId, ctx.role === 'OWNER' || ctx.role === 'ADMIN', ctx.allowedOrganizations]
  );
  return res.rows[0] ?? null;
}

export async function executeAccountingSummaryTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  accounting: AccountingService,
  options: { focus?: 'overview' | 'cash_bank' | 'pnl' | 'balance_sheet' | 'vouchers' }
): Promise<BiToolResult> {
  const book = await resolveDefaultBookId(client, ctx, scope);
  if (!book) {
    return {
      toolName: 'get_accounting_summary',
      responseType: 'NO_DATA',
      summaryText: 'No initialized accounting book found in the authorized organization scope.',
      metricDefinition: 'Authoritative Trial Balance, P&L, Balance Sheet, Open Items & Cash/Bank Books',
      currencyOrUnit: 'INR',
      includedStatuses: ['POSTED', 'REVERSED'],
      returnsIncluded: null,
      sourceReports: ['sv_data.accounting_book'],
      kpis: [],
      table: null,
      chart: null,
      comparison: null,
      rowCount: 0
    };
  }

  const [tb, bs, arOpen, apOpen, cashRows, bankRows, voucherStats] = await Promise.all([
    accounting.trialBalance(client, ctx, book.id),
    accounting.balanceSheet(client, ctx, book.id),
    accounting.aging(client, ctx, book.id, 'CUSTOMER', range.to),
    accounting.aging(client, ctx, book.id, 'SUPPLIER', range.to),
    accounting.cashBook(client, ctx, book.id, 'CASH'),
    accounting.cashBook(client, ctx, book.id, 'BANK'),
    client.query<{
      receipt_count: number;
      payment_count: number;
      expense_count: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE voucher_type = 'RECEIPT' AND status = 'POSTED')::int AS receipt_count,
         count(*) FILTER (WHERE voucher_type = 'PAYMENT' AND status = 'POSTED')::int AS payment_count,
         count(*) FILTER (WHERE voucher_type = 'EXPENSE' AND status = 'POSTED')::int AS expense_count
       FROM sv_data.accounting_voucher
       WHERE tenant_id = $1 AND book_id = $2 AND voucher_date BETWEEN $3::date AND $4::date`,
      [ctx.tenantId, book.id, range.from, range.to]
    )
  ]);

  let incomeTotal = 0n;
  let expenseTotal = 0n;
  let cogsTotal = 0n;
  for (const row of tb as Array<{ code: string; name: string; classification: string; debit: string; credit: string }>) {
    const debit = parseScaledDecimal(row.debit, 4);
    const credit = parseScaledDecimal(row.credit, 4);
    if (row.classification === 'INCOME') {
      incomeTotal += credit - debit;
    } else if (row.classification === 'EXPENSE') {
      const exp = debit - credit;
      expenseTotal += exp;
      if (/cogs|cost of goods/i.test(row.name) || /^50/.test(row.code)) {
        cogsTotal += exp;
      }
    }
  }
  const grossProfit = incomeTotal - cogsTotal;
  const netProfit = incomeTotal - expenseTotal;

  const arTotal = arOpen.reduce((sum, item) => sum + parseScaledDecimal(item.outstanding_amount, 4), 0n);
  const apTotal = apOpen.reduce((sum, item) => sum + parseScaledDecimal(item.outstanding_amount, 4), 0n);

  let cashBalance = 0n;
  for (const r of cashRows as Array<{ debit: string; credit: string }>) {
    cashBalance += parseScaledDecimal(r.debit, 4) - parseScaledDecimal(r.credit, 4);
  }
  let bankBalance = 0n;
  for (const r of bankRows as Array<{ debit: string; credit: string }>) {
    bankBalance += parseScaledDecimal(r.debit, 4) - parseScaledDecimal(r.credit, 4);
  }
  const vs = voucherStats.rows[0] ?? { receipt_count: 0, payment_count: 0, expense_count: 0 };

  const kpis: VyaparAiKpiCard[] = [
    { key: 'revenue', label: 'Recognized Revenue (Posted Ledger)', value: formatScaled2(incomeTotal), unitOrCurrency: book.currency },
    { key: 'cogs', label: 'Cost of Goods Sold (COGS)', value: formatScaled2(cogsTotal), unitOrCurrency: book.currency },
    { key: 'gross_profit', label: 'Gross Profit', value: formatScaled2(grossProfit), unitOrCurrency: book.currency },
    { key: 'expenses', label: 'Total Expenses', value: formatScaled2(expenseTotal), unitOrCurrency: book.currency },
    { key: 'net_profit', label: 'Net Profit / (Loss)', value: formatScaled2(netProfit), unitOrCurrency: book.currency },
    { key: 'accounts_receivable', label: 'Accounts Receivable (Open)', value: formatScaled2(arTotal), unitOrCurrency: book.currency, hint: `${arOpen.length} open item(s)` },
    { key: 'accounts_payable', label: 'Accounts Payable (Open)', value: formatScaled2(apTotal), unitOrCurrency: book.currency, hint: `${apOpen.length} open item(s)` },
    { key: 'cash_bank', label: 'Cash + Bank Balance', value: formatScaled2(cashBalance + bankBalance), unitOrCurrency: book.currency, hint: `Cash: ${formatScaled2(cashBalance)}, Bank: ${formatScaled2(bankBalance)}` }
  ];

  let table: VyaparAiTableData | null = null;
  if (options.focus === 'pnl') {
    const pnlRows = (tb as Array<{ code: string; name: string; classification: string; debit: string; credit: string }>).filter(
      (r) => r.classification === 'INCOME' || r.classification === 'EXPENSE'
    );
    table = {
      title: `Profit & Loss Accounts (Book ${book.code})`,
      columns: [
        { key: 'account', label: 'Account' },
        { key: 'type', label: 'Class' },
        { key: 'amount', label: `Amount (${book.currency})`, align: 'right' }
      ],
      rows: pnlRows.slice(0, 25).map((r) => {
        const d = parseScaledDecimal(r.debit, 4);
        const c = parseScaledDecimal(r.credit, 4);
        return {
          account: `${r.code} — ${sanitizeBusinessTextForPrompt(r.name)}`,
          type: r.classification,
          amount: formatScaled2(r.classification === 'INCOME' ? c - d : d - c)
        };
      })
    };
  } else if (options.focus === 'balance_sheet') {
    table = {
      title: `Balance Sheet Summary (Book ${book.code})`,
      columns: [
        { key: 'account', label: 'Account' },
        { key: 'type', label: 'Class' },
        { key: 'balance', label: `Balance (${book.currency})`, align: 'right' }
      ],
      rows: bs.slice(0, 25).map((r) => ({
        account: `${r.code} — ${sanitizeBusinessTextForPrompt(r.name)}`,
        type: r.classification,
        balance: formatScaled2(parseScaledDecimal(r.balance, 4))
      }))
    };
  }

  return {
    toolName: 'get_accounting_summary',
    responseType: table ? 'DATA_TABLE' : 'KPI_SUMMARY',
    summaryText: `Authoritative accounting (${book.code}): Revenue = ${book.currency} ${formatScaled2(incomeTotal)}, COGS = ${book.currency} ${formatScaled2(cogsTotal)}, Gross Profit = ${book.currency} ${formatScaled2(grossProfit)}, Expenses = ${book.currency} ${formatScaled2(expenseTotal)}, Net Profit = ${book.currency} ${formatScaled2(netProfit)}. Open AR = ${book.currency} ${formatScaled2(arTotal)}, Open AP = ${book.currency} ${formatScaled2(apTotal)}, Cash = ${book.currency} ${formatScaled2(cashBalance)}, Bank = ${book.currency} ${formatScaled2(bankBalance)}. Vouchers (${range.label}): ${vs.receipt_count} posted receipts, ${vs.payment_count} posted payments, ${vs.expense_count} posted expenses.`,
    metricDefinition: 'Computed exclusively from authoritative Trial Balance, Balance Sheet, Aging Open Items, and Cash/Bank Books',
    currencyOrUnit: book.currency,
    includedStatuses: ['POSTED', 'REVERSED (offsetting reversals)', 'OPEN/PARTIALLY_ALLOCATED open items'],
    returnsIncluded: true,
    sourceReports: ['AccountingService.trialBalance', 'AccountingService.balanceSheet', 'AccountingService.aging', 'AccountingService.cashBook'],
    kpis,
    table,
    chart: null,
    comparison: null,
    rowCount: table?.rows.length ?? kpis.length
  };
}

export async function executePartyOutstandingTool(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  scope: AuthorizedBiScope,
  range: ResolvedDateRange,
  accounting: AccountingService,
  options: { partyType: 'CUSTOMER' | 'SUPPLIER'; partyHint?: string | null; overdueOnly?: boolean; limit?: number }
): Promise<BiToolResult> {
  const book = await resolveDefaultBookId(client, ctx, scope);
  if (!book) {
    return {
      toolName: 'get_party_outstanding',
      responseType: 'NO_DATA',
      summaryText: 'No initialized accounting book found in the authorized scope.',
      metricDefinition: 'Open AR/AP aging balances as of query end date',
      currencyOrUnit: 'INR',
      includedStatuses: ['OPEN', 'PARTIALLY_ALLOCATED'],
      returnsIncluded: null,
      sourceReports: ['AccountingService.aging'],
      kpis: [],
      table: null,
      chart: null,
      comparison: null,
      rowCount: 0
    };
  }

  const aging = await accounting.aging(client, ctx, book.id, options.partyType, range.to);
  const filteredAging = options.overdueOnly ? aging.filter((i) => i.days_overdue > 0) : aging;

  // Map party names from master data respecting tenant_id
  const partyIds = [
    ...new Set(
      filteredAging
        .map((i) => String((i as Record<string, unknown>).party_id ?? ''))
        .filter(Boolean)
    )
  ];
  const nameMap = new Map<string, { code: string; name: string }>();
  if (partyIds.length > 0) {
    const tbl = options.partyType === 'CUSTOMER' ? 'sv_data.customer' : 'sv_data.supplier';
    const codeCol = options.partyType === 'CUSTOMER' ? 'customer_code' : 'supplier_code';
    const partyRows = (
      await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, ${codeCol} AS code, name FROM ${tbl} WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
        [ctx.tenantId, partyIds]
      )
    ).rows;
    for (const p of partyRows) nameMap.set(p.id, { code: p.code, name: p.name });
  }

  const hint = options.partyHint?.trim().toLowerCase() ?? null;
  const byParty = new Map<string, { partyLabel: string; total: bigint; overdue: bigint; maxDays: number; count: number }>();
  let totalOutstanding = 0n;
  let totalOverdue = 0n;
  let overdueCount = 0;

  for (const item of filteredAging) {
    const partyId = String((item as Record<string, unknown>).party_id ?? '');
    const meta = nameMap.get(partyId);
    const label = meta
      ? `${sanitizeBusinessTextForPrompt(meta.name)} (${sanitizeBusinessTextForPrompt(meta.code, 24)})`
      : partyId;
    if (hint && !label.toLowerCase().includes(hint)) continue;
    const amt = parseScaledDecimal(item.outstanding_amount, 4);
    totalOutstanding += amt;
    if (item.days_overdue > 0) {
      totalOverdue += amt;
      overdueCount += 1;
    }
    const prev = byParty.get(partyId) ?? { partyLabel: label, total: 0n, overdue: 0n, maxDays: 0, count: 0 };
    prev.total += amt;
    if (item.days_overdue > 0) prev.overdue += amt;
    prev.maxDays = Math.max(prev.maxDays, item.days_overdue);
    prev.count += 1;
    byParty.set(partyId, prev);
  }

  const limit = Math.min(Math.max(1, options.limit ?? 15), 25);
  const sorted = [...byParty.values()].sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0)).slice(0, limit);

  return {
    toolName: 'get_party_outstanding',
    responseType: sorted.length === 0 ? 'NO_DATA' : 'DATA_TABLE',
    summaryText:
      sorted.length === 0
        ? `No open ${options.partyType === 'CUSTOMER' ? 'customer receivables' : 'supplier payables'} found as of ${range.to}.`
        : `${options.partyType === 'CUSTOMER' ? 'Customer Receivable' : 'Supplier Payable'} outstanding as of ${range.to}: ${book.currency} ${formatScaled2(totalOutstanding)} across ${byParty.size} party/parties (${book.currency} ${formatScaled2(totalOverdue)} overdue across ${overdueCount} open item(s)).`,
    metricDefinition: `${options.partyType} open-item balances and overdue aging computed by AccountingService.aging`,
    currencyOrUnit: book.currency,
    includedStatuses: ['OPEN', 'PARTIALLY_ALLOCATED'],
    returnsIncluded: true,
    sourceReports: ['AccountingService.aging'],
    kpis: [
      { key: 'total_outstanding', label: `Total ${options.partyType === 'CUSTOMER' ? 'Receivable' : 'Payable'}`, value: formatScaled2(totalOutstanding), unitOrCurrency: book.currency },
      { key: 'total_overdue', label: 'Overdue Amount', value: formatScaled2(totalOverdue), unitOrCurrency: book.currency, hint: `${overdueCount} overdue item(s)` }
    ],
    table:
      sorted.length === 0
        ? null
        : {
            title: `${options.partyType === 'CUSTOMER' ? 'Customer' : 'Supplier'} Outstanding Balances (As of ${range.to})`,
            columns: [
              { key: 'party', label: options.partyType === 'CUSTOMER' ? 'Customer' : 'Supplier' },
              { key: 'openItems', label: 'Items', align: 'right' },
              { key: 'outstanding', label: `Outstanding (${book.currency})`, align: 'right' },
              { key: 'overdue', label: `Overdue (${book.currency})`, align: 'right' },
              { key: 'maxDays', label: 'Max Days Overdue', align: 'right' }
            ],
            rows: sorted.map((r) => ({
              party: r.partyLabel,
              openItems: r.count,
              outstanding: formatScaled2(r.total),
              overdue: formatScaled2(r.overdue),
              maxDays: r.maxDays
            }))
          },
    chart: null,
    comparison: null,
    rowCount: sorted.length
  };
}
