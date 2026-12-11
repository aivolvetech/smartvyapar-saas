import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  calculateMovingWeightedAverageInbound,
  calculateMovingWeightedAverageOutbound,
  consumeFifoCostLayers,
  convertUomQuantityExact,
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  parseExactDecimalStrict,
  type FifoConsumptionAllocation,
  type InventoryCostLayerDto,
  type InventoryTransactionDto,
  type InventoryTransactionLineDto,
  type InventoryTransactionStatus,
  type InventoryTransactionType,
  type InventoryValuationHistoryDto,
  type StockBucket,
  type StockLedgerDto,
  type StockSerialStatus,
  type ValuationMethod
} from '@sv/shared-types';
import { allocateDocumentNumber } from '@sv/database';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { InventoryLocationService } from './inventory-location.service.js';

export const MANUAL_INVENTORY_TX_TYPES = new Set<InventoryTransactionType>([
  'OPENING_STOCK',
  'GOODS_RECEIPT',
  'GOODS_ISSUE',
  'STOCK_ADJUSTMENT',
  'DAMAGE',
  'EXPIRY',
  'LOSS'
]);

export const RESTRICTED_DOMAIN_TX_TYPES = new Set<InventoryTransactionType>([
  'SALES_RETURN_RECEIPT',
  'PURCHASE_RETURN_ISSUE',
  'TRANSFER_DISPATCH',
  'TRANSFER_RECEIPT',
  'RESERVATION',
  'RESERVATION_RELEASE',
  'REVERSAL'
]);

export function makeBalanceKey(
  warehouseId: string,
  locationId: string,
  productId: string,
  batchId: string | null | undefined
): string {
  return `${warehouseId}:${locationId}:${productId}:${batchId ?? 'NONE'}`;
}

export interface CreateInventoryTxLineInput {
  productId: string;
  locationId?: string | null;
  batchId?: string | null;
  batchNumber?: string | null;
  manufacturingDate?: string | null;
  expiryDate?: string | null;
  inputUomId: string;
  inputQuantity: string;
  direction?: 1 | -1;
  targetBucket?: StockBucket;
  unitCost?: string;
  serialNumbers?: string[];
  reservationId?: string | null;
  notes?: string;
}

export interface CreateInventoryTxInput {
  idempotencyKey: string;
  transactionType: InventoryTransactionType;
  subType?: string | null;
  organizationId?: string | null;
  branchId?: string | null;
  warehouseId: string;
  financialYearId?: string | null;
  effectiveDate: string;
  referenceType?: string | null;
  referenceId?: string | null;
  referenceNumber?: string | null;
  reason?: string;
  remarks?: string;
  recordTypeId?: string | null;
  customData?: Record<string, unknown>;
  postImmediately?: boolean;
  lines: CreateInventoryTxLineInput[];
  internalDomainCall?: boolean;
}

interface LockedBalanceRow {
  id: string;
  balance_key: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  location_id: string;
  product_id: string;
  batch_id: string | null;
  sellable_qty: string;
  reserved_qty: string;
  available_qty: string;
  damaged_qty: string;
  expired_qty: string;
  quarantined_qty: string;
  on_hand_qty: string;
  in_transit_qty: string;
  avg_unit_cost: string;
  valuation_total: string;
}

function txTypePrefix(txType: InventoryTransactionType): string {
  switch (txType) {
    case 'OPENING_STOCK':
      return 'OPN';
    case 'GOODS_RECEIPT':
      return 'GRN';
    case 'GOODS_ISSUE':
      return 'GIS';
    case 'STOCK_ADJUSTMENT':
      return 'ADJ';
    case 'TRANSFER_DISPATCH':
      return 'TRD';
    case 'TRANSFER_RECEIPT':
      return 'TRR';
    case 'DAMAGE':
      return 'DMG';
    case 'EXPIRY':
      return 'EXP';
    case 'LOSS':
      return 'LOS';
    case 'SALES_RETURN_RECEIPT':
      return 'SRR';
    case 'PURCHASE_RETURN_ISSUE':
      return 'PRI';
    case 'REVERSAL':
      return 'REV';
    default:
      return 'INV';
  }
}

@Injectable()
export class InventoryTransactionService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(InventoryLocationService) private readonly locService: InventoryLocationService
  ) {}

  private async allocateTxNumber(
    client: PoolClient,
    tenantId: string,
    organizationId: string,
    branchId: string,
    txType: InventoryTransactionType
  ): Promise<string> {
    try {
      return await allocateDocumentNumber(client, {
        tenantId,
        organizationId,
        branchId,
        documentType: `INV_${txType}`
      });
    } catch {
      const cntRow = (
        await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sv_data.inventory_transaction WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];
      const next = Number(cntRow?.cnt ?? '0') + 1;
      const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
      return `${txTypePrefix(txType)}-${String(next).padStart(5, '0')}-${rand}`;
    }
  }

  private assertCreatePermissionForType(
    ctx: VerifiedTenantContext,
    txType: InventoryTransactionType,
    postImmediately: boolean
  ): void {
    const perms = new Set(ctx.effectivePermissions);
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return;
    if (
      txType === 'STOCK_ADJUSTMENT' ||
      txType === 'DAMAGE' ||
      txType === 'EXPIRY' ||
      txType === 'LOSS'
    ) {
      if (!perms.has('inventory.adjustment.create') && !perms.has('inventory.transaction.create')) {
        throw new ForbiddenException('Missing permission to create stock adjustments');
      }
      if (postImmediately && !perms.has('inventory.adjustment.post')) {
        throw new ForbiddenException('Missing permission to post stock adjustments');
      }
      return;
    }
    if (!perms.has('inventory.transaction.create')) {
      throw new ForbiddenException('Missing permission to create inventory transactions');
    }
    if (postImmediately) {
      if (txType === 'OPENING_STOCK' && !perms.has('inventory.opening.post')) {
        throw new ForbiddenException('Missing permission to post opening stock');
      }
      if (txType !== 'OPENING_STOCK' && !perms.has('inventory.post')) {
        throw new ForbiddenException('Missing permission to post inventory transactions');
      }
    }
  }

  private assertPostPermissionForType(
    ctx: VerifiedTenantContext,
    txType: InventoryTransactionType
  ): void {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return;
    const perms = new Set(ctx.effectivePermissions);
    if (txType === 'OPENING_STOCK') {
      if (!perms.has('inventory.opening.post')) {
        throw new ForbiddenException('Missing permission: inventory.opening.post');
      }
      return;
    }
    if (
      txType === 'STOCK_ADJUSTMENT' ||
      txType === 'DAMAGE' ||
      txType === 'EXPIRY' ||
      txType === 'LOSS'
    ) {
      if (!perms.has('inventory.adjustment.post')) {
        throw new ForbiddenException('Missing permission: inventory.adjustment.post');
      }
      return;
    }
    if (!perms.has('inventory.post')) {
      throw new ForbiddenException('Missing permission: inventory.post');
    }
  }

  private async lockOrInitBalanceRow(
    client: PoolClient,
    tenantId: string,
    coords: {
      organizationId: string;
      branchId: string;
      warehouseId: string;
      locationId: string;
      productId: string;
      batchId: string | null;
    }
  ): Promise<LockedBalanceRow> {
    const balanceKey = makeBalanceKey(
      coords.warehouseId,
      coords.locationId,
      coords.productId,
      coords.batchId
    );
    await client.query(
      `INSERT INTO sv_data.inventory_balance (
         tenant_id, balance_key, organization_id, branch_id, warehouse_id, location_id, product_id, batch_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (tenant_id, balance_key) DO NOTHING`,
      [
        tenantId,
        balanceKey,
        coords.organizationId,
        coords.branchId,
        coords.warehouseId,
        coords.locationId,
        coords.productId,
        coords.batchId
      ]
    );
    const locked = (
      await client.query<LockedBalanceRow>(
        `SELECT id, balance_key, organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
                sellable_qty::text, reserved_qty::text, available_qty::text,
                damaged_qty::text, expired_qty::text, quarantined_qty::text,
                on_hand_qty::text, in_transit_qty::text, avg_unit_cost::text, valuation_total::text
         FROM sv_data.inventory_balance
         WHERE tenant_id = $1 AND balance_key = $2
         FOR UPDATE`,
        [tenantId, balanceKey]
      )
    ).rows[0];
    if (!locked) {
      throw new ConflictException('Failed to lock inventory balance row');
    }
    return locked;
  }

  async lockOrInitExternalBalance(
    client: PoolClient,
    tenantId: string,
    coords: {
      organizationId: string;
      branchId: string;
      warehouseId: string;
      locationId: string;
      productId: string;
      batchId: string | null;
    }
  ): Promise<LockedBalanceRow> {
    return this.lockOrInitBalanceRow(client, tenantId, coords);
  }

  // ==================== Queries ====================

  async listTransactions(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: {
      warehouseId?: string;
      transactionType?: InventoryTransactionType;
      status?: InventoryTransactionStatus;
      limit?: number;
    }
  ): Promise<InventoryTransactionDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      tenantId,
      'inventory_transaction',
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'read', 'Inventory Transaction');

    const params: unknown[] = [tenantId];
    const clauses = [
      't.tenant_id = $1',
      ...this.locService.buildWarehouseScopeSql(ctx, params, 't')
    ];
    if (opts?.warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(
        client,
        tenantId,
        ctx,
        opts.warehouseId
      );
      params.push(opts.warehouseId);
      clauses.push(`t.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.transactionType) {
      params.push(opts.transactionType);
      clauses.push(`t.transaction_type = $${params.length}::text`);
    }
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`t.status = $${params.length}::text`);
    }
    const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 250);
    params.push(limit);

    const rows = (
      await client.query<InventoryTransactionDto>(
        `SELECT t.id, t.tenant_id, t.transaction_number, t.idempotency_key, t.transaction_type, t.sub_type,
                t.status, t.organization_id, t.branch_id, t.warehouse_id, w.name AS warehouse_name,
                t.financial_year_id, t.effective_date::text, t.reference_type, t.reference_id, t.reference_number,
                t.reversed_transaction_id, t.reversal_transaction_id, t.reason, t.remarks,
                t.posted_at, t.posted_by, t.record_type_id, t.owner_user_id, t.custom_data_json,
                t.version, t.created_by, t.created_at, t.updated_at
         FROM sv_data.inventory_transaction t
         JOIN sv_data.warehouse w ON w.tenant_id = t.tenant_id AND w.id = t.warehouse_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY t.created_at DESC
         LIMIT $${params.length}::int`,
        params
      )
    ).rows;

    return rows.map((row) => ({
      ...row,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    }));
  }

  async getTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string
  ): Promise<InventoryTransactionDto> {
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      tenantId,
      'inventory_transaction',
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'read', 'Inventory Transaction');
    const showCost = this.locService.canViewCosts(ctx);

    const tx = (
      await client.query<InventoryTransactionDto>(
        `SELECT t.id, t.tenant_id, t.transaction_number, t.idempotency_key, t.transaction_type, t.sub_type,
                t.status, t.organization_id, t.branch_id, t.warehouse_id, w.name AS warehouse_name,
                t.financial_year_id, t.effective_date::text, t.reference_type, t.reference_id, t.reference_number,
                t.reversed_transaction_id, t.reversal_transaction_id, t.reason, t.remarks,
                t.posted_at, t.posted_by, t.record_type_id, t.owner_user_id, t.custom_data_json,
                t.version, t.created_by, t.created_at, t.updated_at
         FROM sv_data.inventory_transaction t
         JOIN sv_data.warehouse w ON w.tenant_id = t.tenant_id AND w.id = t.warehouse_id
         WHERE t.tenant_id = $1 AND t.id = $2`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!tx) {
      throw new NotFoundException('Inventory transaction not found');
    }
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tx.warehouse_id);

    const lines = (
      await client.query<InventoryTransactionLineDto>(
        `SELECT l.id, l.tenant_id, l.transaction_id, l.line_number, l.product_id,
                p.product_code, p.name AS product_name,
                l.location_id, loc.code AS location_code, l.batch_id, sb.batch_number,
                l.input_uom_id, u.code AS input_uom_code,
                l.input_quantity::text, l.conversion_factor::text, l.base_quantity::text,
                l.direction, l.target_bucket,
                l.unit_cost::text, l.total_cost::text,
                l.serial_numbers_json, l.reservation_id, l.notes
         FROM sv_data.inventory_transaction_line l
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         JOIN sv_data.warehouse_location loc ON loc.tenant_id = l.tenant_id AND loc.id = l.location_id
         JOIN sv_data.unit_of_measure u ON u.tenant_id = l.tenant_id AND u.id = l.input_uom_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = l.tenant_id AND sb.id = l.batch_id
         WHERE l.tenant_id = $1 AND l.transaction_id = $2
         ORDER BY l.line_number ASC`,
        [tenantId, txId]
      )
    ).rows;

    return {
      ...tx,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, tx.custom_data_json),
      lines: lines.map((line) => ({
        ...line,
        serial_numbers_json: Array.isArray(line.serial_numbers_json)
          ? line.serial_numbers_json
          : [],
        unit_cost: showCost ? line.unit_cost : null,
        total_cost: showCost ? line.total_cost : null
      }))
    };
  }

  async listLedger(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: {
      warehouseId?: string;
      productId?: string;
      batchId?: string;
      transactionId?: string;
      limit?: number;
    }
  ): Promise<StockLedgerDto[]> {
    const showCost = this.locService.canViewCosts(ctx);
    const params: unknown[] = [tenantId];
    const clauses = [
      'l.tenant_id = $1',
      ...this.locService.buildWarehouseScopeSql(ctx, params, 'l')
    ];
    if (opts?.warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(
        client,
        tenantId,
        ctx,
        opts.warehouseId
      );
      params.push(opts.warehouseId);
      clauses.push(`l.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`l.product_id = $${params.length}::uuid`);
    }
    if (opts?.batchId) {
      params.push(opts.batchId);
      clauses.push(`l.batch_id = $${params.length}::uuid`);
    }
    if (opts?.transactionId) {
      params.push(opts.transactionId);
      clauses.push(`l.transaction_id = $${params.length}::uuid`);
    }
    const limit = Math.min(Math.max(opts?.limit ?? 150, 1), 500);
    params.push(limit);

    const rows = (
      await client.query<StockLedgerDto>(
        `SELECT l.id, l.tenant_id, l.transaction_id, l.transaction_line_id, l.transaction_number,
                l.transaction_type, l.organization_id, l.branch_id, l.warehouse_id, w.name AS warehouse_name,
                l.location_id, loc.code AS location_code, l.product_id, p.product_code, p.name AS product_name,
                l.batch_id, sb.batch_number, l.serial_id, ss.serial_number, l.bucket,
                l.quantity_delta::text, l.unit_cost::text, l.total_cost::text, l.balance_after::text,
                l.effective_date::text, l.posted_at, l.actor_user_id, l.reason, l.reversed_ledger_id
         FROM sv_data.stock_ledger l
         JOIN sv_data.warehouse w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id
         JOIN sv_data.warehouse_location loc ON loc.tenant_id = l.tenant_id AND loc.id = l.location_id
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = l.tenant_id AND sb.id = l.batch_id
         LEFT JOIN sv_data.stock_serial ss ON ss.tenant_id = l.tenant_id AND ss.id = l.serial_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY l.posted_at DESC, l.created_at DESC
         LIMIT $${params.length}::int`,
        params
      )
    ).rows;

    return rows.map((r) => ({
      ...r,
      unit_cost: showCost ? r.unit_cost : null,
      total_cost: showCost ? r.total_cost : null
    }));
  }

  async listCostLayers(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { warehouseId?: string; productId?: string; openOnly?: boolean }
  ): Promise<InventoryCostLayerDto[]> {
    const showCost = this.locService.canViewCosts(ctx);
    const params: unknown[] = [tenantId];
    const clauses = [
      'cl.tenant_id = $1',
      ...this.locService.buildWarehouseScopeSql(ctx, params, 'cl')
    ];
    if (opts?.warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(
        client,
        tenantId,
        ctx,
        opts.warehouseId
      );
      params.push(opts.warehouseId);
      clauses.push(`cl.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`cl.product_id = $${params.length}::uuid`);
    }
    if (opts?.openOnly) {
      clauses.push('cl.remaining_qty > 0');
    }

    const rows = (
      await client.query<InventoryCostLayerDto>(
        `SELECT cl.id, cl.tenant_id, cl.organization_id, cl.branch_id, cl.warehouse_id, cl.location_id,
                cl.product_id, p.product_code, p.name AS product_name,
                cl.batch_id, cl.source_ledger_id, cl.original_qty::text, cl.remaining_qty::text,
                cl.unit_cost::text, cl.received_at
         FROM sv_data.inventory_cost_layer cl
         JOIN sv_data.product p ON p.tenant_id = cl.tenant_id AND p.id = cl.product_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY cl.received_at ASC, cl.id ASC
         LIMIT 250`,
        params
      )
    ).rows;

    return rows.map((r) => ({
      ...r,
      unit_cost: showCost ? r.unit_cost : null
    }));
  }

  async listValuationHistory(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { warehouseId?: string; productId?: string; limit?: number }
  ): Promise<InventoryValuationHistoryDto[]> {
    const showCost = this.locService.canViewCosts(ctx);
    const params: unknown[] = [tenantId];
    const clauses = ['vh.tenant_id = $1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedWarehouses.length > 0) {
      params.push(ctx.allowedWarehouses);
      clauses.push(`(vh.warehouse_id IS NULL OR vh.warehouse_id = ANY($${params.length}::uuid[]))`);
    }
    if (opts?.warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(
        client,
        tenantId,
        ctx,
        opts.warehouseId
      );
      params.push(opts.warehouseId);
      clauses.push(`vh.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`vh.product_id = $${params.length}::uuid`);
    }
    const limit = Math.min(Math.max(opts?.limit ?? 150, 1), 300);
    params.push(limit);

    const rows = (
      await client.query<InventoryValuationHistoryDto>(
        `SELECT vh.id, vh.tenant_id, vh.ledger_id, vh.transaction_id, vh.warehouse_id,
                vh.product_id, p.product_code, p.name AS product_name,
                vh.valuation_method, vh.event_type, vh.quantity::text,
                vh.unit_cost::text, vh.total_cost::text, vh.valuation_after::text,
                vh.accounting_event_json, vh.actor_user_id, vh.created_at
         FROM sv_data.inventory_valuation_history vh
         LEFT JOIN sv_data.product p ON p.tenant_id = vh.tenant_id AND p.id = vh.product_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY vh.created_at DESC
         LIMIT $${params.length}::int`,
        params
      )
    ).rows;

    return rows.map((r) => ({
      ...r,
      unit_cost: showCost ? r.unit_cost : null,
      total_cost: showCost ? r.total_cost : null,
      valuation_after: showCost ? r.valuation_after : null,
      accounting_event_json: showCost ? r.accounting_event_json : {}
    }));
  }

  // ==================== Transaction Create, Approval & Atomic Posting ====================

  async createTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    input: CreateInventoryTxInput
  ): Promise<InventoryTransactionDto> {
    if (!input.internalDomainCall) {
      if (['PURCHASE_DOCUMENT', 'SALES_DOCUMENT'].includes(input.referenceType ?? '')) {
        throw new ForbiddenException('Purchase document references require the purchase workflow');
      }
      if (
        RESTRICTED_DOMAIN_TX_TYPES.has(input.transactionType) ||
        !MANUAL_INVENTORY_TX_TYPES.has(input.transactionType)
      ) {
        throw new ForbiddenException(
          `Transaction type ${input.transactionType} can only be posted via its dedicated workflow or authorized domain service`
        );
      }
    }

    const postImmediately = Boolean(input.postImmediately);
    this.assertCreatePermissionForType(ctx, input.transactionType, postImmediately);

    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey) {
      throw new BadRequestException('idempotencyKey is required');
    }

    const existingByIdem = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, idempotencyKey]
      )
    ).rows[0];
    if (existingByIdem) {
      return this.getTransaction(client, tenantId, ctx, existingByIdem.id);
    }

    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('At least one inventory transaction line is required');
    }

    const meta = await this.adapter.resolveStandardMetadata(
      client,
      tenantId,
      'inventory_transaction',
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'create', 'Inventory Transaction');

    const wh = await this.locService.assertWarehouseHierarchyAndScope(
      client,
      tenantId,
      ctx,
      input.warehouseId
    );
    if (input.organizationId && input.organizationId !== wh.organizationId) {
      throw new BadRequestException('Selected organization does not match warehouse organization');
    }
    if (input.branchId && input.branchId !== wh.branchId) {
      throw new BadRequestException('Selected branch does not match warehouse branch');
    }

    const settings = await this.locService.getOrInitSettings(client, tenantId);

    // Financial year enforcement for OPENING_STOCK
    let resolvedFyId = input.financialYearId ?? null;
    if (input.transactionType === 'OPENING_STOCK') {
      if (resolvedFyId) {
        const fy = (
          await client.query<{
            id: string;
            organization_id: string;
            status: string;
            starts_on: string;
            ends_on: string;
          }>(
            `SELECT id, organization_id, status, starts_on::text, ends_on::text
             FROM sv_data.financial_year
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, resolvedFyId]
          )
        ).rows[0];
        if (!fy || fy.organization_id !== wh.organizationId) {
          throw new BadRequestException('Financial year not found for organization');
        }
        if (fy.status !== 'OPEN') {
          throw new BadRequestException(
            'Opening stock cannot be posted into a closed financial year'
          );
        }
        if (input.effectiveDate < fy.starts_on || input.effectiveDate > fy.ends_on) {
          throw new BadRequestException(
            'Opening stock effective date falls outside selected financial year'
          );
        }
      } else if (settings.enforce_financial_year_opening) {
        const openFy = (
          await client.query<{ id: string; status: string }>(
            `SELECT id, status FROM sv_data.financial_year
             WHERE tenant_id = $1 AND organization_id = $2 AND status = 'OPEN'
               AND $3::date BETWEEN starts_on AND ends_on
             ORDER BY starts_on DESC LIMIT 1`,
            [tenantId, wh.organizationId, input.effectiveDate]
          )
        ).rows[0];
        if (openFy) {
          resolvedFyId = openFy.id;
        } else {
          // Verify whether a CLOSED FY covers this date -> block cleanly!
          const closedFy = (
            await client.query<{ id: string }>(
              `SELECT id FROM sv_data.financial_year
               WHERE tenant_id = $1 AND organization_id = $2 AND status <> 'OPEN'
                 AND $3::date BETWEEN starts_on AND ends_on LIMIT 1`,
              [tenantId, wh.organizationId, input.effectiveDate]
            )
          ).rows[0];
          if (closedFy) {
            throw new BadRequestException(
              'Opening stock effective date falls inside a closed financial year'
            );
          }
        }
      }
    }

    if (
      (input.transactionType === 'STOCK_ADJUSTMENT' ||
        input.transactionType === 'DAMAGE' ||
        input.transactionType === 'EXPIRY' ||
        input.transactionType === 'LOSS') &&
      (!input.reason || input.reason.trim().length < 3)
    ) {
      throw new BadRequestException(
        'Adjustment/Damage/Expiry/Loss transactions require an explicit reason'
      );
    }

    const txNumber = await this.allocateTxNumber(
      client,
      tenantId,
      wh.organizationId,
      wh.branchId,
      input.transactionType
    );

    const { resolvedRecordTypeId, normalizedCustomData } =
      await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
        isCreate: true,
        recordTypeId: input.recordTypeId,
        suppliedCustomData: input.customData,
        mergedCoreValues: {
          transaction_type: input.transactionType,
          warehouse_id: wh.warehouseId,
          effective_date: input.effectiveDate,
          reason: input.reason ?? ''
        }
      });

    const txRow = (
      await client.query<{ id: string; version: number; owner_user_id: string }>(
        `INSERT INTO sv_data.inventory_transaction (
           tenant_id, transaction_number, idempotency_key, transaction_type, sub_type, status,
           organization_id, branch_id, warehouse_id, financial_year_id, effective_date,
           reference_type, reference_id, reference_number, reason, remarks,
           record_type_id, owner_user_id, custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,'DRAFT',$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$17,$17)
         RETURNING id, version, owner_user_id`,
        [
          tenantId,
          txNumber,
          idempotencyKey,
          input.transactionType,
          input.subType ?? null,
          wh.organizationId,
          wh.branchId,
          wh.warehouseId,
          resolvedFyId,
          input.effectiveDate,
          input.referenceType ?? null,
          input.referenceId ?? null,
          input.referenceNumber ?? null,
          (input.reason ?? '').trim(),
          (input.remarks ?? '').trim(),
          resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(normalizedCustomData)
        ]
      )
    ).rows[0]!;

    const defaultLoc = await this.locService.ensureDefaultLocation(
      client,
      tenantId,
      wh.warehouseId,
      ctx.userId
    );

    for (let idx = 0; idx < input.lines.length; idx++) {
      const line = input.lines[idx]!;
      const resolvedLocationId = line.locationId ?? defaultLoc.id;
      const locInfo = await this.locService.assertWarehouseHierarchyAndScope(
        client,
        tenantId,
        ctx,
        wh.warehouseId,
        resolvedLocationId
      );

      const prod = (
        await client.query<{
          id: string;
          product_type: string;
          base_uom_id: string;
          base_uom_code: string;
          base_dec_allowed: boolean;
          base_dec_places: number;
          track_batch: boolean;
          track_expiry: boolean;
          track_serial: boolean;
          active: boolean;
          archived: boolean;
        }>(
          `SELECT p.id, p.product_type, p.base_uom_id, u.code AS base_uom_code,
                  u.decimal_allowed AS base_dec_allowed, u.decimal_places AS base_dec_places,
                  p.batch_tracking AS track_batch, p.expiry_tracking AS track_expiry, p.serial_tracking AS track_serial,
                  p.active, p.archived
           FROM sv_data.product p
           JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
           WHERE p.tenant_id = $1 AND p.id = $2`,
          [tenantId, line.productId]
        )
      ).rows[0];
      if (!prod || !prod.active || prod.archived) {
        throw new NotFoundException(`Product not found or inactive on line ${idx + 1}`);
      }
      if (prod.product_type === 'SERVICE') {
        throw new BadRequestException(
          `Service product cannot be tracked in inventory on line ${idx + 1}`
        );
      }

      // Determine direction cleanly
      let direction: 1 | -1;
      if (
        input.transactionType === 'OPENING_STOCK' ||
        input.transactionType === 'GOODS_RECEIPT' ||
        input.transactionType === 'TRANSFER_RECEIPT' ||
        input.transactionType === 'SALES_RETURN_RECEIPT'
      ) {
        direction = 1;
      } else if (
        input.transactionType === 'GOODS_ISSUE' ||
        input.transactionType === 'TRANSFER_DISPATCH' ||
        input.transactionType === 'PURCHASE_RETURN_ISSUE' ||
        input.transactionType === 'DAMAGE' ||
        input.transactionType === 'EXPIRY' ||
        input.transactionType === 'LOSS'
      ) {
        direction = -1;
      } else {
        if (line.direction !== 1 && line.direction !== -1) {
          throw new BadRequestException(
            `Stock adjustment line ${idx + 1} requires direction (1 or -1)`
          );
        }
        direction = line.direction;
      }

      // Resolve UOM factor and exact base quantity
      let fromFactor = '1';
      let srcDecAllowed = prod.base_dec_allowed;
      let srcDecPlaces = prod.base_dec_places;
      let srcUomCode = prod.base_uom_code;

      if (line.inputUomId !== prod.base_uom_id) {
        const pu = (
          await client.query<{
            factor_to_base: string;
            decimal_allowed: boolean;
            decimal_places: number;
            uom_code: string;
          }>(
            `SELECT pu.conversion_factor::text AS factor_to_base, u.decimal_allowed, u.decimal_places, u.code AS uom_code
             FROM sv_data.product_uom pu
             JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
             WHERE pu.tenant_id = $1 AND pu.product_id = $2 AND pu.uom_id = $3 AND pu.active = true`,
            [tenantId, prod.id, line.inputUomId]
          )
        ).rows[0];
        if (!pu) {
          throw new BadRequestException(
            `Selected UOM is not configured for product on line ${idx + 1}`
          );
        }
        fromFactor = pu.factor_to_base;
        srcDecAllowed = pu.decimal_allowed;
        srcDecPlaces = pu.decimal_places;
        srcUomCode = pu.uom_code;
      }

      let conv;
      try {
        conv = convertUomQuantityExact({
          quantity: line.inputQuantity,
          fromConversionFactorToBase: fromFactor,
          toConversionFactorToBase: '1',
          toDecimalAllowed: prod.base_dec_allowed,
          toDecimalPlaces: prod.base_dec_places,
          fromDecimalAllowed: srcDecAllowed,
          fromDecimalPlaces: srcDecPlaces,
          fromUomCode: srcUomCode,
          toUomCode: prod.base_uom_code
        });
      } catch (err) {
        throw new BadRequestException(
          err instanceof Error ? err.message : 'Invalid quantity or UOM precision'
        );
      }

      const baseQty6 = parseExactDecimalStrict(conv.convertedQuantity, 6);
      if (baseQty6 <= 0n) {
        throw new BadRequestException(`Quantity must be greater than zero on line ${idx + 1}`);
      }

      // Resolve batch if tracked or provided
      let resolvedBatchId: string | null = line.batchId ?? null;
      if (prod.track_batch && !resolvedBatchId && (!line.batchNumber || !line.batchNumber.trim())) {
        throw new BadRequestException(
          `Batch number is required for batch-tracked product on line ${idx + 1}`
        );
      }
      if (!resolvedBatchId && line.batchNumber && line.batchNumber.trim()) {
        const cleanBatch = line.batchNumber.trim();
        const nBatch = cleanBatch.toLowerCase();
        const existingBatch = (
          await client.query<{ id: string }>(
            `SELECT id FROM sv_data.stock_batch
             WHERE tenant_id = $1 AND product_id = $2 AND normalized_batch_number = $3`,
            [tenantId, prod.id, nBatch]
          )
        ).rows[0];
        if (existingBatch) {
          resolvedBatchId = existingBatch.id;
        } else if (direction === 1) {
          if (prod.track_expiry && !line.expiryDate) {
            throw new BadRequestException(
              `Expiry date is required for expiry-tracked product on line ${idx + 1}`
            );
          }
          const createdBatch = (
            await client.query<{ id: string }>(
              `INSERT INTO sv_data.stock_batch (
                 tenant_id, product_id, batch_number, normalized_batch_number, manufacturing_date, expiry_date, created_by
               ) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)
               RETURNING id`,
              [
                tenantId,
                prod.id,
                cleanBatch,
                nBatch,
                line.manufacturingDate ?? null,
                line.expiryDate ?? null,
                ctx.userId
              ]
            )
          ).rows[0]!;
          resolvedBatchId = createdBatch.id;
        } else {
          throw new NotFoundException(`Batch ${cleanBatch} not found for outbound line ${idx + 1}`);
        }
      } else if (resolvedBatchId) {
        const bCheck = (
          await client.query<{ id: string }>(
            `SELECT id FROM sv_data.stock_batch WHERE tenant_id = $1 AND id = $2 AND product_id = $3`,
            [tenantId, resolvedBatchId, prod.id]
          )
        ).rows[0];
        if (!bCheck) {
          throw new BadRequestException(`Batch does not belong to product on line ${idx + 1}`);
        }
      }

      if (input.transactionType === 'OPENING_STOCK') {
        const dupOpen = (
          await client.query<{ id: string }>(
            `SELECT itl.id
             FROM sv_data.inventory_transaction_line itl
             JOIN sv_data.inventory_transaction it ON it.tenant_id = itl.tenant_id AND it.id = itl.transaction_id
             WHERE itl.tenant_id = $1
               AND it.transaction_type = 'OPENING_STOCK'
               AND it.status IN ('PENDING_APPROVAL', 'APPROVED', 'POSTED')
               AND it.warehouse_id = $2
               AND itl.location_id = $3
               AND itl.product_id = $4
               AND (($5::uuid IS NULL AND itl.batch_id IS NULL) OR itl.batch_id = $5::uuid)
             LIMIT 1`,
            [tenantId, wh.warehouseId, resolvedLocationId, prod.id, resolvedBatchId]
          )
        ).rows[0];
        if (dupOpen) {
          throw new ConflictException(
            `Opening stock already initialized for this product/warehouse/location/batch scope (line ${idx + 1})`
          );
        }
      }

      // Target bucket determination
      let targetBucket: StockBucket = line.targetBucket ?? 'SELLABLE';
      if (input.transactionType === 'DAMAGE') {
        targetBucket =
          line.targetBucket === 'DAMAGED' && input.subType === 'WRITE_OFF' ? 'DAMAGED' : 'SELLABLE';
      } else if (input.transactionType === 'EXPIRY') {
        targetBucket =
          line.targetBucket === 'EXPIRED' && input.subType === 'WRITE_OFF' ? 'EXPIRED' : 'SELLABLE';
      } else if (locInfo.locationType === 'DAMAGED' && direction === 1) {
        targetBucket = 'DAMAGED';
      } else if (locInfo.locationType === 'EXPIRED' && direction === 1) {
        targetBucket = 'EXPIRED';
      } else if (locInfo.locationType === 'QUARANTINE' && direction === 1) {
        targetBucket = 'QUARANTINED';
      }

      // Serial validation
      const serials = (line.serialNumbers ?? []).map((s) => s.trim()).filter(Boolean);
      if (prod.track_serial) {
        if (baseQty6 % 1_000_000n !== 0n) {
          throw new BadRequestException(
            `Serial-tracked product requires whole integer base quantities (line ${idx + 1})`
          );
        }
        const expectedCount = Number(baseQty6 / 1_000_000n);
        const uniqueSerials = new Set(serials.map((s) => s.toLowerCase()));
        if (uniqueSerials.size !== serials.length) {
          throw new BadRequestException(`Duplicate serial numbers provided on line ${idx + 1}`);
        }
        if (serials.length !== expectedCount) {
          throw new BadRequestException(
            `Serial-tracked line ${idx + 1} requires ${expectedCount} serial number(s), got ${serials.length}`
          );
        }
      }

      // Cost validation (convert input unit cost per inputUom to baseUom unit cost if inputUom !== baseUom!)
      let baseUnitCost4 = 0n;
      let totalCost4 = 0n;
      if (direction === 1) {
        const suppliedCost =
          line.unitCost !== undefined && line.unitCost !== '' ? line.unitCost : '0';
        const inputUnitCost4 = parseExactDecimalStrict(suppliedCost, 4);
        if (inputUnitCost4 < 0n) {
          throw new BadRequestException(`Unit cost cannot be negative on line ${idx + 1}`);
        }
        const factorScaled6 = parseDecimalScaled(fromFactor, 6);
        // base_unit_cost = input_unit_cost / factor_to_base
        baseUnitCost4 =
          factorScaled6 === 1_000_000n
            ? inputUnitCost4
            : divideBigIntWithRounding(inputUnitCost4 * 1_000_000n, factorScaled6, 'HALF_UP');
        totalCost4 = divideBigIntWithRounding(baseQty6 * baseUnitCost4, 1_000_000n, 'HALF_UP');
      }

      await client.query(
        `INSERT INTO sv_data.inventory_transaction_line (
           tenant_id, transaction_id, line_number, product_id, location_id, batch_id,
           input_uom_id, input_quantity, conversion_factor, base_quantity, direction, target_bucket,
           unit_cost, total_cost, serial_numbers_json, reservation_id, notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::numeric,$10::numeric,$11,$12,$13::numeric,$14::numeric,$15::jsonb,$16,$17)`,
        [
          tenantId,
          txRow.id,
          idx + 1,
          prod.id,
          resolvedLocationId,
          resolvedBatchId,
          line.inputUomId,
          line.inputQuantity,
          fromFactor,
          conv.convertedQuantity,
          direction,
          targetBucket,
          formatScaledDecimal(baseUnitCost4, 4, 4),
          formatScaledDecimal(totalCost4, 4, 4),
          JSON.stringify(serials),
          line.reservationId ?? null,
          (line.notes ?? '').trim()
        ]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transaction.created', 'inventory_transaction', $3, $4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        txRow.id,
        JSON.stringify({
          transactionNumber: txNumber,
          transactionType: input.transactionType,
          warehouseId: wh.warehouseId
        })
      ]
    );

    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_CREATED',
      recordId: txRow.id,
      version: txRow.version,
      actorUserId: ctx.userId,
      ownerUserId: txRow.owner_user_id,
      beforeData: null,
      afterData: {
        id: txRow.id,
        transaction_number: txNumber,
        transaction_type: input.transactionType,
        status: 'DRAFT',
        warehouse_id: wh.warehouseId,
        ...normalizedCustomData
      },
      changedFields: ['transaction_type', 'warehouse_id', 'status']
    });

    if (postImmediately) {
      return this.postTransaction(client, tenantId, ctx, txRow.id, {
        internalDomainCall: input.internalDomainCall
      });
    }

    return this.getTransaction(client, tenantId, ctx, txRow.id);
  }

  async submitForApproval(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string
  ): Promise<InventoryTransactionDto> {
    const tx = (
      await client.query<{ id: string; status: string; warehouse_id: string }>(
        `SELECT id, status, warehouse_id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!tx) throw new NotFoundException('Inventory transaction not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tx.warehouse_id);
    if (tx.status !== 'DRAFT') {
      throw new ConflictException(
        `Only DRAFT transactions can be submitted for approval (current: ${tx.status})`
      );
    }
    await client.query(
      `UPDATE sv_data.inventory_transaction
       SET status = 'PENDING_APPROVAL', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, txId, ctx.userId]
    );
    return this.getTransaction(client, tenantId, ctx, txId);
  }

  async approveTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string
  ): Promise<InventoryTransactionDto> {
    const tx = (
      await client.query<{
        id: string;
        status: string;
        warehouse_id: string;
        transaction_type: InventoryTransactionType;
      }>(
        `SELECT id, status, warehouse_id, transaction_type
         FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!tx) throw new NotFoundException('Inventory transaction not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tx.warehouse_id);
    if (tx.status !== 'DRAFT' && tx.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Transaction cannot be approved from state ${tx.status}`);
    }
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      const hasApprove =
        ctx.effectivePermissions.includes('inventory.adjustment.approve') ||
        ctx.effectivePermissions.includes('inventory.post');
      if (!hasApprove) {
        throw new ForbiddenException('Missing permission to approve inventory transaction');
      }
    }
    await client.query(
      `UPDATE sv_data.inventory_transaction
       SET status = 'APPROVED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, txId, ctx.userId]
    );
    return this.getTransaction(client, tenantId, ctx, txId);
  }

  async cancelTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string
  ): Promise<InventoryTransactionDto> {
    const tx = (
      await client.query<{ id: string; status: string; warehouse_id: string }>(
        `SELECT id, status, warehouse_id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!tx) throw new NotFoundException('Inventory transaction not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tx.warehouse_id);
    if (tx.status === 'POSTED' || tx.status === 'REVERSED') {
      throw new ConflictException(
        'Posted or reversed transactions cannot be cancelled; use reversal instead'
      );
    }
    if (tx.status === 'CANCELLED') {
      return this.getTransaction(client, tenantId, ctx, txId);
    }
    await client.query(
      `UPDATE sv_data.inventory_transaction
       SET status = 'CANCELLED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, txId, ctx.userId]
    );
    return this.getTransaction(client, tenantId, ctx, txId);
  }

  /**
   * Atomically posts a DRAFT or APPROVED inventory transaction into stock_ledger, inventory_balance,
   * stock_serial, inventory_cost_layer, inventory_valuation_history, audit, and M08 outbox.
   */
  async postTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string,
    opts?: { internalDomainCall?: boolean }
  ): Promise<InventoryTransactionDto> {
    const tx = (
      await client.query<{
        id: string;
        transaction_number: string;
        transaction_type: InventoryTransactionType;
        sub_type: string | null;
        status: InventoryTransactionStatus;
        organization_id: string;
        branch_id: string;
        warehouse_id: string;
        effective_date: string;
        reason: string;
        owner_user_id: string;
        version: number;
        custom_data_json: Record<string, unknown>;
      }>(
        `SELECT id, transaction_number, transaction_type, sub_type, status, organization_id, branch_id,
                warehouse_id, effective_date::text, reason, owner_user_id, version, custom_data_json
         FROM sv_data.inventory_transaction
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!tx) {
      throw new NotFoundException('Inventory transaction not found');
    }

    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tx.warehouse_id);

    if (tx.status === 'POSTED') {
      return this.getTransaction(client, tenantId, ctx, txId);
    }
    if (tx.status !== 'DRAFT' && tx.status !== 'APPROVED') {
      throw new ConflictException(`Cannot post transaction in status ${tx.status}`);
    }

    if (!opts?.internalDomainCall) {
      this.assertPostPermissionForType(ctx, tx.transaction_type);
    }

    const settings = await this.locService.getOrInitSettings(client, tenantId);
    const valuationMethod: ValuationMethod = settings.default_valuation_method;

    // Fetch lines sorted deterministically by (warehouse, location, product, batch, line_number) to eliminate lock deadlocks
    const lines = (
      await client.query<{
        id: string;
        line_number: number;
        product_id: string;
        location_id: string;
        batch_id: string | null;
        base_quantity: string;
        direction: 1 | -1;
        target_bucket: StockBucket;
        unit_cost: string;
        total_cost: string;
        serial_numbers_json: string[];
        reservation_id: string | null;
      }>(
        `SELECT id, line_number, product_id, location_id, batch_id,
                base_quantity::text, direction, target_bucket,
                unit_cost::text, total_cost::text, serial_numbers_json, reservation_id
         FROM sv_data.inventory_transaction_line
         WHERE tenant_id = $1 AND transaction_id = $2
         ORDER BY location_id ASC, product_id ASC, COALESCE(batch_id::text, 'NONE') ASC, line_number ASC`,
        [tenantId, txId]
      )
    ).rows;

    if (lines.length === 0) {
      throw new BadRequestException('Cannot post transaction with zero lines');
    }

    const isReclassifyToDamage = tx.transaction_type === 'DAMAGE' && tx.sub_type !== 'WRITE_OFF';
    const isReclassifyToExpiry = tx.transaction_type === 'EXPIRY' && tx.sub_type !== 'WRITE_OFF';

    for (const line of lines) {
      const prod = (
        await client.query<{
          id: string;
          track_batch: boolean;
          track_expiry: boolean;
          track_serial: boolean;
        }>(
          `SELECT id, batch_tracking AS track_batch, expiry_tracking AS track_expiry, serial_tracking AS track_serial
           FROM sv_data.product WHERE tenant_id = $1 AND id = $2`,
          [tenantId, line.product_id]
        )
      ).rows[0]!;

      // Duplicate OPENING_STOCK protection at actual posting moment
      if (tx.transaction_type === 'OPENING_STOCK') {
        const alreadyPostedOpening = (
          await client.query<{ id: string }>(
            `SELECT itl.id
             FROM sv_data.inventory_transaction_line itl
             JOIN sv_data.inventory_transaction it ON it.tenant_id = itl.tenant_id AND it.id = itl.transaction_id
             WHERE itl.tenant_id = $1
               AND it.id <> $2
               AND it.transaction_type = 'OPENING_STOCK'
               AND it.status = 'POSTED'
               AND it.warehouse_id = $3
               AND itl.location_id = $4
               AND itl.product_id = $5
               AND (($6::uuid IS NULL AND itl.batch_id IS NULL) OR itl.batch_id = $6::uuid)
             LIMIT 1`,
            [tenantId, txId, tx.warehouse_id, line.location_id, line.product_id, line.batch_id]
          )
        ).rows[0];
        if (alreadyPostedOpening) {
          throw new ConflictException(
            'Opening stock already posted for this warehouse/location/product/batch'
          );
        }
      }

      // Validate batch status & expiry rules
      let batchRow: { id: string; status: string; expiry_date: string | null } | undefined;
      if (line.batch_id) {
        batchRow = (
          await client.query<{ id: string; status: string; expiry_date: string | null }>(
            `SELECT id, status, expiry_date::text FROM sv_data.stock_batch
             WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
            [tenantId, line.batch_id]
          )
        ).rows[0];
        if (!batchRow) {
          throw new NotFoundException('Referenced stock batch not found');
        }
        const isExpiredByDate =
          batchRow.expiry_date !== null &&
          batchRow.expiry_date < new Date().toISOString().slice(0, 10);
        if (
          line.direction === -1 &&
          line.target_bucket === 'SELLABLE' &&
          !isReclassifyToDamage &&
          !isReclassifyToExpiry &&
          tx.transaction_type !== 'LOSS' &&
          !(tx.transaction_type === 'STOCK_ADJUSTMENT' && tx.sub_type === 'CORRECTION')
        ) {
          if (batchRow.status === 'EXPIRED' || isExpiredByDate) {
            throw new BadRequestException('Cannot issue expired batch as sellable stock');
          }
          if (batchRow.status === 'QUARANTINED') {
            throw new BadRequestException('Cannot issue quarantined batch as sellable stock');
          }
        }
        if (line.direction === 1 && line.target_bucket === 'SELLABLE' && isExpiredByDate) {
          throw new BadRequestException(
            'Cannot receive expired batch directly into sellable stock'
          );
        }
      }

      // Lock balance row
      const bal = await this.lockOrInitBalanceRow(client, tenantId, {
        organizationId: tx.organization_id,
        branchId: tx.branch_id,
        warehouseId: tx.warehouse_id,
        locationId: line.location_id,
        productId: line.product_id,
        batchId: line.batch_id
      });

      const baseQty6 = parseDecimalScaled(line.base_quantity, 6);
      let sell6 = parseDecimalScaled(bal.sellable_qty, 6);
      let res6 = parseDecimalScaled(bal.reserved_qty, 6);
      let dmg6 = parseDecimalScaled(bal.damaged_qty, 6);
      let exp6 = parseDecimalScaled(bal.expired_qty, 6);
      let qua6 = parseDecimalScaled(bal.quarantined_qty, 6);
      let valTotal4 = parseDecimalScaled(bal.valuation_total, 4);
      let avgCost4 = parseDecimalScaled(bal.avg_unit_cost, 4);

      const serials = Array.isArray(line.serial_numbers_json) ? line.serial_numbers_json : [];

      if (line.direction === 1) {
        // INBOUND movement
        const lineUnitCost4 = parseDecimalScaled(line.unit_cost, 4);
        let appliedTotal4 = parseDecimalScaled(line.total_cost, 4);

        if (line.target_bucket === 'SELLABLE') {
          if (tx.transaction_type === 'SALES_RETURN_RECEIPT') {
            sell6 += baseQty6;
            valTotal4 += appliedTotal4;
            avgCost4 = divideBigIntWithRounding(valTotal4 * 1_000_000n, sell6, 'HALF_UP');
          } else if (valuationMethod === 'MOVING_WEIGHTED_AVERAGE') {
            const mwa = calculateMovingWeightedAverageInbound({
              existingQty: bal.sellable_qty,
              existingValuationTotal: bal.valuation_total,
              receiptQty: line.base_quantity,
              receiptUnitCost: line.unit_cost
            });
            appliedTotal4 = parseDecimalScaled(mwa.receiptTotalCost, 4);
            sell6 = parseDecimalScaled(mwa.newQty, 6);
            valTotal4 = parseDecimalScaled(mwa.newValuationTotal, 4);
            avgCost4 = parseDecimalScaled(mwa.newAvgUnitCost, 4);
          } else {
            sell6 += baseQty6;
            valTotal4 += appliedTotal4;
            avgCost4 =
              sell6 > 0n ? divideBigIntWithRounding(valTotal4 * 1_000_000n, sell6, 'HALF_UP') : 0n;
          }
        } else if (line.target_bucket === 'DAMAGED') {
          dmg6 += baseQty6;
        } else if (line.target_bucket === 'EXPIRED') {
          exp6 += baseQty6;
        } else if (line.target_bucket === 'QUARANTINED') {
          qua6 += baseQty6;
        }

        const bucketBalanceAfter =
          line.target_bucket === 'SELLABLE'
            ? sell6
            : line.target_bucket === 'DAMAGED'
              ? dmg6
              : line.target_bucket === 'EXPIRED'
                ? exp6
                : qua6;

        await client.query(
          `UPDATE sv_data.inventory_balance
           SET sellable_qty = $2::numeric,
               damaged_qty = $3::numeric,
               expired_qty = $4::numeric,
               quarantined_qty = $5::numeric,
               avg_unit_cost = $6::numeric,
               valuation_total = $7::numeric,
               last_movement_at = now(),
               version = version + 1,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $8`,
          [
            tenantId,
            formatScaledDecimal(sell6, 6, 6),
            formatScaledDecimal(dmg6, 6, 6),
            formatScaledDecimal(exp6, 6, 6),
            formatScaledDecimal(qua6, 6, 6),
            formatScaledDecimal(avgCost4, 4, 4),
            formatScaledDecimal(valTotal4, 4, 4),
            bal.id
          ]
        );

        const ledgerRow = (
          await client.query<{ id: string }>(
            `INSERT INTO sv_data.stock_ledger (
               tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
               organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
               bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,$14::numeric,$15::numeric,$16::numeric,$17::date,$18,$19)
             RETURNING id`,
            [
              tenantId,
              txId,
              line.id,
              tx.transaction_number,
              tx.transaction_type,
              tx.organization_id,
              tx.branch_id,
              tx.warehouse_id,
              line.location_id,
              line.product_id,
              line.batch_id,
              line.target_bucket,
              formatScaledDecimal(baseQty6, 6, 6),
              formatScaledDecimal(lineUnitCost4, 4, 4),
              formatScaledDecimal(appliedTotal4, 4, 4),
              formatScaledDecimal(bucketBalanceAfter, 6, 6),
              tx.effective_date,
              ctx.userId,
              tx.reason
            ]
          )
        ).rows[0]!;

        if (line.target_bucket === 'SELLABLE' && valuationMethod === 'FIFO') {
          await client.query(
            `INSERT INTO sv_data.inventory_cost_layer (
               tenant_id, organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
               source_ledger_id, original_qty, remaining_qty, unit_cost, received_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$9::numeric,$10::numeric,now())`,
            [
              tenantId,
              tx.organization_id,
              tx.branch_id,
              tx.warehouse_id,
              line.location_id,
              line.product_id,
              line.batch_id,
              ledgerRow.id,
              formatScaledDecimal(baseQty6, 6, 6),
              formatScaledDecimal(lineUnitCost4, 4, 4)
            ]
          );
        }

        if (line.target_bucket === 'SELLABLE') {
          await client.query(
            `INSERT INTO sv_data.inventory_valuation_history (
               tenant_id, ledger_id, transaction_id, warehouse_id, product_id, valuation_method, event_type,
               quantity, unit_cost, total_cost, valuation_after, accounting_event_json, actor_user_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::numeric,$10::numeric,$11::numeric,$12::jsonb,$13)`,
            [
              tenantId,
              ledgerRow.id,
              txId,
              tx.warehouse_id,
              line.product_id,
              valuationMethod,
              tx.transaction_type === 'TRANSFER_RECEIPT' ? 'TRANSFER_IN' : 'RECEIPT',
              formatScaledDecimal(baseQty6, 6, 6),
              formatScaledDecimal(lineUnitCost4, 4, 4),
              formatScaledDecimal(appliedTotal4, 4, 4),
              formatScaledDecimal(valTotal4, 4, 4),
              JSON.stringify({ readyForM105GlPosting: true, drAccountRole: 'INVENTORY_ASSET' }),
              ctx.userId
            ]
          );
        }

        // Serial inbound persistence
        if (prod.track_serial && serials.length > 0) {
          const destSerialStatus: StockSerialStatus =
            line.target_bucket === 'DAMAGED'
              ? 'DAMAGED'
              : line.target_bucket === 'EXPIRED'
                ? 'EXPIRED'
                : line.target_bucket === 'QUARANTINED'
                  ? 'QUARANTINED'
                  : 'IN_STOCK';
          for (const ser of serials) {
            const nSer = ser.toLowerCase();
            const existingSer = (
              await client.query<{
                id: string;
                status: string;
                warehouse_id: string | null;
                location_id: string | null;
              }>(
                `SELECT id, status, warehouse_id, location_id FROM sv_data.stock_serial
                 WHERE tenant_id = $1 AND product_id = $2 AND normalized_serial_number = $3 FOR UPDATE`,
                [tenantId, line.product_id, nSer]
              )
            ).rows[0];
            if (existingSer) {
              const allowInTransit =
                tx.transaction_type === 'TRANSFER_RECEIPT' && existingSer.status === 'IN_TRANSIT';
              if (
                existingSer.status !== 'ISSUED' &&
                existingSer.status !== 'LOST' &&
                !allowInTransit
              ) {
                throw new ConflictException(
                  `Serial number ${ser} is already active in inventory (${existingSer.status})`
                );
              }
              await client.query(
                `UPDATE sv_data.stock_serial
                 SET organization_id = $3, branch_id = $4, warehouse_id = $5, location_id = $6, batch_id = $7,
                     status = $8, unit_cost = $9::numeric, reservation_id = NULL, last_transaction_id = $10,
                     version = version + 1, updated_at = now()
                 WHERE tenant_id = $1 AND id = $2`,
                [
                  tenantId,
                  existingSer.id,
                  tx.organization_id,
                  tx.branch_id,
                  tx.warehouse_id,
                  line.location_id,
                  line.batch_id,
                  destSerialStatus,
                  formatScaledDecimal(lineUnitCost4, 4, 4),
                  txId
                ]
              );
              await client.query(
                `INSERT INTO sv_data.stock_serial_history (
                   tenant_id, serial_id, product_id, ledger_id, transaction_id,
                   from_warehouse_id, from_location_id, to_warehouse_id, to_location_id,
                   from_status, to_status, actor_user_id
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [
                  tenantId,
                  existingSer.id,
                  line.product_id,
                  ledgerRow.id,
                  txId,
                  existingSer.warehouse_id,
                  existingSer.location_id,
                  tx.warehouse_id,
                  line.location_id,
                  existingSer.status,
                  destSerialStatus,
                  ctx.userId
                ]
              );
            } else {
              const insertedSer = (
                await client.query<{ id: string }>(
                  `INSERT INTO sv_data.stock_serial (
                     tenant_id, product_id, serial_number, normalized_serial_number,
                     organization_id, branch_id, warehouse_id, location_id, batch_id,
                     status, unit_cost, last_transaction_id, created_by
                   ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::numeric,$12,$13)
                   RETURNING id`,
                  [
                    tenantId,
                    line.product_id,
                    ser,
                    nSer,
                    tx.organization_id,
                    tx.branch_id,
                    tx.warehouse_id,
                    line.location_id,
                    line.batch_id,
                    destSerialStatus,
                    formatScaledDecimal(lineUnitCost4, 4, 4),
                    txId,
                    ctx.userId
                  ]
                )
              ).rows[0]!;
              await client.query(
                `INSERT INTO sv_data.stock_serial_history (
                   tenant_id, serial_id, product_id, ledger_id, transaction_id,
                   to_warehouse_id, to_location_id, from_status, to_status, actor_user_id
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9)`,
                [
                  tenantId,
                  insertedSer.id,
                  line.product_id,
                  ledgerRow.id,
                  txId,
                  tx.warehouse_id,
                  line.location_id,
                  destSerialStatus,
                  ctx.userId
                ]
              );
            }
          }
        }
      } else {
        // OUTBOUND movement (or Reclassification from SELLABLE -> DAMAGED / EXPIRED)
        if (line.target_bucket === 'SELLABLE') {
          // Handle linked reservation if specified
          let resConsumed6 = 0n;
          if (line.reservation_id) {
            const rRow = (
              await client.query<{
                id: string;
                warehouse_id: string;
                location_id: string;
                product_id: string;
                batch_id: string | null;
                remaining_qty: string;
                consumed_qty: string;
                status: string;
                expires_at: string;
              }>(
                `SELECT id, warehouse_id, location_id, product_id, batch_id, remaining_qty::text, consumed_qty::text, status, expires_at::text
                 FROM sv_data.stock_reservation
                 WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
                [tenantId, line.reservation_id]
              )
            ).rows[0];
            if (!rRow || (rRow.status !== 'ACTIVE' && rRow.status !== 'PARTIALLY_CONSUMED')) {
              throw new ConflictException('Referenced stock reservation is not active');
            }
            if (new Date(rRow.expires_at).getTime() <= Date.now()) {
              throw new ConflictException('Referenced stock reservation has expired');
            }
            if (
              rRow.warehouse_id !== tx.warehouse_id ||
              rRow.location_id !== line.location_id ||
              rRow.product_id !== line.product_id ||
              (rRow.batch_id ?? null) !== (line.batch_id ?? null)
            ) {
              throw new BadRequestException('Reservation scope does not match transaction line');
            }
            const rRem6 = parseDecimalScaled(rRow.remaining_qty, 6);
            if (rRem6 < baseQty6) {
              throw new BadRequestException(
                'Transaction quantity exceeds remaining reserved quantity'
              );
            }
            resConsumed6 = baseQty6;
            const newRem6 = rRem6 - baseQty6;
            const newConsumed6 = parseDecimalScaled(rRow.consumed_qty, 6) + baseQty6;
            await client.query(
              `UPDATE sv_data.stock_reservation
               SET consumed_qty = $3::numeric,
                   remaining_qty = $4::numeric,
                   status = $5,
                   version = version + 1,
                   updated_at = now()
               WHERE tenant_id = $1 AND id = $2`,
              [
                tenantId,
                rRow.id,
                formatScaledDecimal(newConsumed6, 6, 6),
                formatScaledDecimal(newRem6, 6, 6),
                newRem6 === 0n ? 'CONSUMED' : 'PARTIALLY_CONSUMED'
              ]
            );
            res6 -= resConsumed6;
          }

          const freeSellable6 = sell6 - res6;
          const remainingUnreservedNeeded6 = baseQty6 - resConsumed6;
          if (!settings.allow_negative_stock && freeSellable6 < remainingUnreservedNeeded6) {
            throw new BadRequestException(
              `Insufficient available stock for movement on line ${line.line_number}: available ${formatScaledDecimal(freeSellable6, 6, 3)}, requested ${formatScaledDecimal(remainingUnreservedNeeded6, 6, 3)}`
            );
          }
          if (sell6 < baseQty6) {
            throw new BadRequestException(
              `Insufficient sellable stock balance on line ${line.line_number}`
            );
          }

          // Calculate outbound cost according to active valuation method
          let outUnitCost4 = 0n;
          let outTotalCost4 = 0n;
          let fifoAllocations: FifoConsumptionAllocation[] = [];

          if (valuationMethod === 'FIFO') {
            const openLayers = (
              await client.query<{
                id: string;
                remaining_qty: string;
                unit_cost: string;
                received_at: string;
              }>(
                `SELECT id, remaining_qty::text, unit_cost::text, received_at::text
                 FROM sv_data.inventory_cost_layer
                 WHERE tenant_id = $1
                   AND warehouse_id = $2
                   AND location_id = $3
                   AND product_id = $4
                   AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
                   AND remaining_qty > 0
                 ORDER BY received_at ASC, id ASC
                 FOR UPDATE`,
                [tenantId, tx.warehouse_id, line.location_id, line.product_id, line.batch_id]
              )
            ).rows;
            const fifo = consumeFifoCostLayers({
              layers: openLayers.map((l) => ({
                id: l.id,
                remainingQty: l.remaining_qty,
                unitCost: l.unit_cost,
                receivedAt: l.received_at
              })),
              requestedQty: line.base_quantity
            });
            fifoAllocations = fifo.allocations;
            outTotalCost4 = parseDecimalScaled(fifo.totalCost, 4);
            outUnitCost4 = parseDecimalScaled(fifo.weightedAvgUnitCost, 4);
            for (const alloc of fifoAllocations) {
              await client.query(
                `UPDATE sv_data.inventory_cost_layer
                 SET remaining_qty = $3::numeric, updated_at = now()
                 WHERE tenant_id = $1 AND id = $2`,
                [tenantId, alloc.costLayerId, alloc.remainingAfter]
              );
            }
            sell6 -= baseQty6;
            valTotal4 = valTotal4 > outTotalCost4 ? valTotal4 - outTotalCost4 : 0n;
            avgCost4 =
              sell6 > 0n ? divideBigIntWithRounding(valTotal4 * 1_000_000n, sell6, 'HALF_UP') : 0n;
          } else {
            const mwa = calculateMovingWeightedAverageOutbound({
              existingQty: bal.sellable_qty,
              existingValuationTotal: bal.valuation_total,
              issueQty: line.base_quantity
            });
            outUnitCost4 = parseDecimalScaled(mwa.issueUnitCost, 4);
            outTotalCost4 = parseDecimalScaled(mwa.issueTotalCost, 4);
            sell6 = parseDecimalScaled(mwa.newQty, 6);
            valTotal4 = parseDecimalScaled(mwa.newValuationTotal, 4);
            avgCost4 = parseDecimalScaled(mwa.newAvgUnitCost, 4);
          }

          if (isReclassifyToDamage) {
            dmg6 += baseQty6;
          } else if (isReclassifyToExpiry) {
            exp6 += baseQty6;
          }

          await client.query(
            `UPDATE sv_data.inventory_balance
             SET sellable_qty = $2::numeric,
                 reserved_qty = $3::numeric,
                 damaged_qty = $4::numeric,
                 expired_qty = $5::numeric,
                 avg_unit_cost = $6::numeric,
                 valuation_total = $7::numeric,
                 last_movement_at = now(),
                 version = version + 1,
                 updated_at = now()
             WHERE tenant_id = $1 AND id = $8`,
            [
              tenantId,
              formatScaledDecimal(sell6, 6, 6),
              formatScaledDecimal(res6, 6, 6),
              formatScaledDecimal(dmg6, 6, 6),
              formatScaledDecimal(exp6, 6, 6),
              formatScaledDecimal(avgCost4, 4, 4),
              formatScaledDecimal(valTotal4, 4, 4),
              bal.id
            ]
          );

          // Persist exact realized cost back onto line
          await client.query(
            `UPDATE sv_data.inventory_transaction_line
             SET unit_cost = $3::numeric, total_cost = $4::numeric
             WHERE tenant_id = $1 AND id = $2`,
            [
              tenantId,
              line.id,
              formatScaledDecimal(outUnitCost4, 4, 4),
              formatScaledDecimal(outTotalCost4, 4, 4)
            ]
          );

          const outLedger = (
            await client.query<{ id: string }>(
              `INSERT INTO sv_data.stock_ledger (
                 tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
                 organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
                 bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'SELLABLE',$12::numeric,$13::numeric,$14::numeric,$15::numeric,$16::date,$17,$18)
               RETURNING id`,
              [
                tenantId,
                txId,
                line.id,
                tx.transaction_number,
                tx.transaction_type,
                tx.organization_id,
                tx.branch_id,
                tx.warehouse_id,
                line.location_id,
                line.product_id,
                line.batch_id,
                `-${formatScaledDecimal(baseQty6, 6, 6)}`,
                formatScaledDecimal(outUnitCost4, 4, 4),
                `-${formatScaledDecimal(outTotalCost4, 4, 4)}`,
                formatScaledDecimal(sell6, 6, 6),
                tx.effective_date,
                ctx.userId,
                tx.reason
              ]
            )
          ).rows[0]!;

          for (const alloc of fifoAllocations) {
            await client.query(
              `INSERT INTO sv_data.inventory_cost_consumption (
                 tenant_id, issue_ledger_id, cost_layer_id, consumed_qty, unit_cost, total_cost
               ) VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6::numeric)`,
              [
                tenantId,
                outLedger.id,
                alloc.costLayerId,
                alloc.consumedQty,
                alloc.unitCost,
                alloc.totalCost
              ]
            );
          }

          if (isReclassifyToDamage || isReclassifyToExpiry) {
            const destBucket: StockBucket = isReclassifyToDamage ? 'DAMAGED' : 'EXPIRED';
            const destBalAfter = isReclassifyToDamage ? dmg6 : exp6;
            await client.query(
              `INSERT INTO sv_data.stock_ledger (
                 tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
                 organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
                 bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,$14::numeric,$15::numeric,$16::numeric,$17::date,$18,$19)`,
              [
                tenantId,
                txId,
                line.id,
                tx.transaction_number,
                tx.transaction_type,
                tx.organization_id,
                tx.branch_id,
                tx.warehouse_id,
                line.location_id,
                line.product_id,
                line.batch_id,
                destBucket,
                formatScaledDecimal(baseQty6, 6, 6),
                formatScaledDecimal(outUnitCost4, 4, 4),
                formatScaledDecimal(outTotalCost4, 4, 4),
                formatScaledDecimal(destBalAfter, 6, 6),
                tx.effective_date,
                ctx.userId,
                tx.reason
              ]
            );
          }

          await client.query(
            `INSERT INTO sv_data.inventory_valuation_history (
               tenant_id, ledger_id, transaction_id, warehouse_id, product_id, valuation_method, event_type,
               quantity, unit_cost, total_cost, valuation_after, accounting_event_json, actor_user_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::numeric,$10::numeric,$11::numeric,$12::jsonb,$13)`,
            [
              tenantId,
              outLedger.id,
              txId,
              tx.warehouse_id,
              line.product_id,
              valuationMethod,
              tx.transaction_type === 'TRANSFER_DISPATCH' ? 'TRANSFER_OUT' : 'ISSUE',
              `-${formatScaledDecimal(baseQty6, 6, 6)}`,
              formatScaledDecimal(outUnitCost4, 4, 4),
              `-${formatScaledDecimal(outTotalCost4, 4, 4)}`,
              formatScaledDecimal(valTotal4, 4, 4),
              JSON.stringify({
                readyForM105GlPosting: true,
                crAccountRole: 'INVENTORY_ASSET',
                reclassifiedBucket: isReclassifyToDamage
                  ? 'DAMAGED'
                  : isReclassifyToExpiry
                    ? 'EXPIRED'
                    : null
              }),
              ctx.userId
            ]
          );

          // Outbound serial handling
          if (prod.track_serial && serials.length > 0) {
            const targetSerialStatus: StockSerialStatus = isReclassifyToDamage
              ? 'DAMAGED'
              : isReclassifyToExpiry
                ? 'EXPIRED'
                : tx.transaction_type === 'LOSS'
                  ? 'LOST'
                  : tx.transaction_type === 'TRANSFER_DISPATCH'
                    ? 'IN_TRANSIT'
                    : 'ISSUED';
            for (const ser of serials) {
              const sRow = (
                await client.query<{
                  id: string;
                  warehouse_id: string | null;
                  location_id: string | null;
                  batch_id: string | null;
                  status: string;
                  reservation_id: string | null;
                }>(
                  `SELECT id, warehouse_id, location_id, batch_id, status, reservation_id
                   FROM sv_data.stock_serial
                   WHERE tenant_id = $1 AND product_id = $2 AND normalized_serial_number = $3 FOR UPDATE`,
                  [tenantId, line.product_id, ser.toLowerCase()]
                )
              ).rows[0];
              if (!sRow) {
                throw new NotFoundException(`Serial number ${ser} does not exist for product`);
              }
              const reservationMatch =
                sRow.status === 'RESERVED' &&
                line.reservation_id &&
                sRow.reservation_id === line.reservation_id;
              if (sRow.status !== 'IN_STOCK' && !reservationMatch) {
                throw new ConflictException(
                  `Serial number ${ser} is not available for issue (status: ${sRow.status})`
                );
              }
              if (
                sRow.warehouse_id !== tx.warehouse_id ||
                sRow.location_id !== line.location_id ||
                (sRow.batch_id ?? null) !== (line.batch_id ?? null)
              ) {
                throw new BadRequestException(
                  `Serial number ${ser} is not stored at the specified warehouse/location/batch`
                );
              }

              await client.query(
                `UPDATE sv_data.stock_serial
                 SET status = $3,
                     reservation_id = NULL,
                     last_transaction_id = $4,
                     version = version + 1,
                     updated_at = now()
                 WHERE tenant_id = $1 AND id = $2`,
                [tenantId, sRow.id, targetSerialStatus, txId]
              );
              await client.query(
                `INSERT INTO sv_data.stock_serial_history (
                   tenant_id, serial_id, product_id, ledger_id, transaction_id,
                   from_warehouse_id, from_location_id, to_warehouse_id, to_location_id, from_status, to_status, actor_user_id
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [
                  tenantId,
                  sRow.id,
                  line.product_id,
                  outLedger.id,
                  txId,
                  sRow.warehouse_id,
                  sRow.location_id,
                  isReclassifyToDamage || isReclassifyToExpiry ? tx.warehouse_id : null,
                  isReclassifyToDamage || isReclassifyToExpiry ? line.location_id : null,
                  sRow.status,
                  targetSerialStatus,
                  ctx.userId
                ]
              );
            }
          }
        } else {
          // Explicit write-off from DAMAGED / EXPIRED / QUARANTINED bucket
          if (line.target_bucket === 'DAMAGED') {
            if (dmg6 < baseQty6)
              throw new BadRequestException('Insufficient damaged stock for write-off');
            dmg6 -= baseQty6;
          } else if (line.target_bucket === 'EXPIRED') {
            if (exp6 < baseQty6)
              throw new BadRequestException('Insufficient expired stock for write-off');
            exp6 -= baseQty6;
          } else if (line.target_bucket === 'QUARANTINED') {
            if (qua6 < baseQty6)
              throw new BadRequestException('Insufficient quarantined stock for write-off');
            qua6 -= baseQty6;
          } else {
            throw new BadRequestException(`Unsupported outbound bucket ${line.target_bucket}`);
          }
          const balAfter =
            line.target_bucket === 'DAMAGED'
              ? dmg6
              : line.target_bucket === 'EXPIRED'
                ? exp6
                : qua6;
          await client.query(
            `UPDATE sv_data.inventory_balance
             SET damaged_qty = $2::numeric, expired_qty = $3::numeric, quarantined_qty = $4::numeric,
                 last_movement_at = now(), version = version + 1, updated_at = now()
             WHERE tenant_id = $1 AND id = $5`,
            [
              tenantId,
              formatScaledDecimal(dmg6, 6, 6),
              formatScaledDecimal(exp6, 6, 6),
              formatScaledDecimal(qua6, 6, 6),
              bal.id
            ]
          );
          await client.query(
            `INSERT INTO sv_data.stock_ledger (
               tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
               organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
               bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,0,0,$14::numeric,$15::date,$16,$17)`,
            [
              tenantId,
              txId,
              line.id,
              tx.transaction_number,
              tx.transaction_type,
              tx.organization_id,
              tx.branch_id,
              tx.warehouse_id,
              line.location_id,
              line.product_id,
              line.batch_id,
              line.target_bucket,
              `-${formatScaledDecimal(baseQty6, 6, 6)}`,
              formatScaledDecimal(balAfter, 6, 6),
              tx.effective_date,
              ctx.userId,
              tx.reason
            ]
          );
        }
      }
    }

    // Lock valuation method once at least one transaction is posted
    await client.query(
      `UPDATE sv_data.inventory_settings
       SET valuation_locked = true, updated_at = now()
       WHERE tenant_id = $1 AND valuation_locked = false`,
      [tenantId]
    );

    await client.query(
      `UPDATE sv_data.inventory_transaction
       SET status = 'POSTED', posted_at = now(), posted_by = $3, version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, txId, ctx.userId]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transaction.posted', 'inventory_transaction', $3, $4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        txId,
        JSON.stringify({
          transactionNumber: tx.transaction_number,
          transactionType: tx.transaction_type,
          valuationMethod
        })
      ]
    );

    const meta = await this.adapter.resolveStandardMetadata(
      client,
      tenantId,
      'inventory_transaction',
      ctx
    );
    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_UPDATED',
      recordId: txId,
      version: tx.version + 1,
      actorUserId: ctx.userId,
      ownerUserId: tx.owner_user_id,
      beforeData: { id: txId, status: tx.status, ...tx.custom_data_json },
      afterData: {
        id: txId,
        status: 'POSTED',
        transaction_number: tx.transaction_number,
        ...tx.custom_data_json
      },
      changedFields: ['status', 'posted_at']
    });

    return this.getTransaction(client, tenantId, ctx, txId);
  }

  /**
   * Controlled Reversal Engine: restores physical quantities, FIFO layers / MWA valuation,
   * serial states, and inserts counter ledger entries atomically.
   */
  async reverseTransaction(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    txId: string,
    reason: string,
    opts?: { internalDomainCall?: boolean }
  ): Promise<{ original: InventoryTransactionDto; reversal: InventoryTransactionDto }> {
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) {
      throw new BadRequestException('Reversal reason (minimum 3 characters) is required');
    }

    const orig = (
      await client.query<{
        id: string;
        transaction_number: string;
        transaction_type: InventoryTransactionType;
        sub_type: string | null;
        status: InventoryTransactionStatus;
        organization_id: string;
        branch_id: string;
        warehouse_id: string;
        financial_year_id: string | null;
        effective_date: string;
        reversal_transaction_id: string | null;
        reference_type: string | null;
        owner_user_id: string;
        version: number;
      }>(
        `SELECT id, transaction_number, transaction_type, sub_type, status, organization_id, branch_id,
                warehouse_id, financial_year_id, effective_date::text, reversal_transaction_id, reference_type, owner_user_id, version
         FROM sv_data.inventory_transaction
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [tenantId, txId]
      )
    ).rows[0];
    if (!orig) {
      throw new NotFoundException('Inventory transaction not found');
    }
    await this.locService.assertWarehouseHierarchyAndScope(
      client,
      tenantId,
      ctx,
      orig.warehouse_id
    );
    if (
      ['PURCHASE_DOCUMENT', 'SALES_DOCUMENT'].includes(orig.reference_type ?? '') &&
      !opts?.internalDomainCall
    ) {
      throw new ForbiddenException('Reverse purchase stock through its purchase document');
    }

    if (!opts?.internalDomainCall && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      const perms = new Set(ctx.effectivePermissions);
      const isAdj =
        orig.transaction_type === 'STOCK_ADJUSTMENT' ||
        orig.transaction_type === 'DAMAGE' ||
        orig.transaction_type === 'EXPIRY' ||
        orig.transaction_type === 'LOSS';
      if (isAdj && !perms.has('inventory.adjustment.reverse') && !perms.has('inventory.reverse')) {
        throw new ForbiddenException('Missing permission: inventory.adjustment.reverse');
      }
      if (!isAdj && !perms.has('inventory.reverse')) {
        throw new ForbiddenException('Missing permission: inventory.reverse');
      }
    }

    if (orig.status === 'REVERSED' || orig.reversal_transaction_id !== null) {
      throw new ConflictException('Transaction has already been reversed');
    }
    if (orig.status !== 'POSTED') {
      throw new ConflictException('Only POSTED inventory transactions can be reversed');
    }
    if (orig.transaction_type === 'REVERSAL') {
      throw new BadRequestException('A reversal transaction cannot itself be reversed');
    }

    const settings = await this.locService.getOrInitSettings(client, tenantId);
    const valuationMethod: ValuationMethod = settings.default_valuation_method;

    const revNumber = await this.allocateTxNumber(
      client,
      tenantId,
      orig.organization_id,
      orig.branch_id,
      'REVERSAL'
    );

    const revHeader = (
      await client.query<{ id: string }>(
        `INSERT INTO sv_data.inventory_transaction (
           tenant_id, transaction_number, idempotency_key, transaction_type, sub_type, status,
           organization_id, branch_id, warehouse_id, financial_year_id, effective_date,
           reference_type, reference_id, reference_number, reversed_transaction_id,
           reason, remarks, posted_at, posted_by, owner_user_id, created_by, updated_by
         ) VALUES ($1,$2,$3,'REVERSAL',$4,'POSTED',$5,$6,$7,$8,$9::date,'INVENTORY_TRANSACTION',$10,$11,$10,$12,$13,now(),$14,$14,$14,$14)
         RETURNING id`,
        [
          tenantId,
          revNumber,
          `REV-${orig.id}`,
          orig.transaction_type,
          orig.organization_id,
          orig.branch_id,
          orig.warehouse_id,
          orig.financial_year_id,
          new Date().toISOString().slice(0, 10),
          orig.id,
          orig.transaction_number,
          cleanReason,
          `Reversal of ${orig.transaction_number}`,
          ctx.userId
        ]
      )
    ).rows[0]!;

    const origLedgers = (
      await client.query<{
        id: string;
        transaction_line_id: string;
        location_id: string;
        product_id: string;
        batch_id: string | null;
        bucket: StockBucket;
        quantity_delta: string;
        unit_cost: string;
        total_cost: string;
      }>(
        `SELECT id, transaction_line_id, location_id, product_id, batch_id, bucket,
                quantity_delta::text, unit_cost::text, total_cost::text
         FROM sv_data.stock_ledger
         WHERE tenant_id = $1 AND transaction_id = $2
         ORDER BY location_id ASC, product_id ASC, COALESCE(batch_id::text, 'NONE') ASC, created_at ASC`,
        [tenantId, orig.id]
      )
    ).rows;

    const origLines = (
      await client.query<{
        id: string;
        line_number: number;
        product_id: string;
        location_id: string;
        batch_id: string | null;
        input_uom_id: string;
        input_quantity: string;
        conversion_factor: string;
        base_quantity: string;
        direction: 1 | -1;
        target_bucket: StockBucket;
        unit_cost: string;
        total_cost: string;
        serial_numbers_json: string[];
      }>(
        `SELECT id, line_number, product_id, location_id, batch_id, input_uom_id,
                input_quantity::text, conversion_factor::text, base_quantity::text,
                direction, target_bucket, unit_cost::text, total_cost::text, serial_numbers_json
         FROM sv_data.inventory_transaction_line
         WHERE tenant_id = $1 AND transaction_id = $2
         ORDER BY line_number ASC`,
        [tenantId, orig.id]
      )
    ).rows;

    const revLineMap = new Map<string, string>();
    for (const ol of origLines) {
      const revLine = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.inventory_transaction_line (
             tenant_id, transaction_id, line_number, product_id, location_id, batch_id,
             input_uom_id, input_quantity, conversion_factor, base_quantity, direction, target_bucket,
             unit_cost, total_cost, serial_numbers_json, notes
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9::numeric,$10::numeric,$11,$12,$13::numeric,$14::numeric,$15::jsonb,$16)
           RETURNING id`,
          [
            tenantId,
            revHeader.id,
            ol.line_number,
            ol.product_id,
            ol.location_id,
            ol.batch_id,
            ol.input_uom_id,
            ol.input_quantity,
            ol.conversion_factor,
            ol.base_quantity,
            ol.direction === 1 ? -1 : 1,
            ol.target_bucket,
            ol.unit_cost,
            ol.total_cost,
            JSON.stringify(ol.serial_numbers_json ?? []),
            `Reversal line for ${orig.transaction_number}`
          ]
        )
      ).rows[0]!;
      revLineMap.set(ol.id, revLine.id);
    }

    for (const lg of origLedgers) {
      const bal = await this.lockOrInitBalanceRow(client, tenantId, {
        organizationId: orig.organization_id,
        branchId: orig.branch_id,
        warehouseId: orig.warehouse_id,
        locationId: lg.location_id,
        productId: lg.product_id,
        batchId: lg.batch_id
      });

      const origDelta6 = parseDecimalScaled(lg.quantity_delta, 6);
      const reverseDelta6 = -origDelta6;
      const origTotalCost4 = parseDecimalScaled(lg.total_cost, 4);
      const reverseCost4 = -origTotalCost4;
      const unitCost4 = parseDecimalScaled(lg.unit_cost, 4);

      let sell6 = parseDecimalScaled(bal.sellable_qty, 6);
      const res6 = parseDecimalScaled(bal.reserved_qty, 6);
      let dmg6 = parseDecimalScaled(bal.damaged_qty, 6);
      let exp6 = parseDecimalScaled(bal.expired_qty, 6);
      let qua6 = parseDecimalScaled(bal.quarantined_qty, 6);
      let val4 = parseDecimalScaled(bal.valuation_total, 4);

      let balAfter6 = 0n;
      if (lg.bucket === 'SELLABLE') {
        sell6 += reverseDelta6;
        if (sell6 < res6) {
          throw new ConflictException(
            'Cannot reverse inbound stock that is already reserved or consumed by downstream movements'
          );
        }
        if (origDelta6 > 0n) {
          // Reversing an inbound receipt -> ensure FIFO layer wasn't already consumed!
          const layer = (
            await client.query<{ id: string; original_qty: string; remaining_qty: string }>(
              `SELECT id, original_qty::text, remaining_qty::text
               FROM sv_data.inventory_cost_layer
               WHERE tenant_id = $1 AND source_ledger_id = $2 FOR UPDATE`,
              [tenantId, lg.id]
            )
          ).rows[0];
          if (layer) {
            if (
              parseDecimalScaled(layer.remaining_qty, 6) < parseDecimalScaled(layer.original_qty, 6)
            ) {
              throw new ConflictException(
                'Cannot reverse inbound receipt because its FIFO cost layer was partially/fully consumed'
              );
            }
            await client.query(
              `UPDATE sv_data.inventory_cost_layer SET remaining_qty = 0, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
              [tenantId, layer.id]
            );
          }
          val4 = val4 >= origTotalCost4 ? val4 - origTotalCost4 : 0n;
        } else {
          // Reversing an outbound issue -> restore exact FIFO layer consumptions if FIFO was used!
          const consumptions = (
            await client.query<{ cost_layer_id: string; consumed_qty: string }>(
              `SELECT cost_layer_id, consumed_qty::text
               FROM sv_data.inventory_cost_consumption
               WHERE tenant_id = $1 AND issue_ledger_id = $2`,
              [tenantId, lg.id]
            )
          ).rows;
          for (const con of consumptions) {
            await client.query(
              `UPDATE sv_data.inventory_cost_layer
               SET remaining_qty = remaining_qty + $3::numeric, updated_at = now()
               WHERE tenant_id = $1 AND id = $2`,
              [tenantId, con.cost_layer_id, con.consumed_qty]
            );
          }
          // Notice: origTotalCost4 is negative on outbound ledger (`-cost`), so subtracting it restores `+cost`
          val4 += reverseCost4;
        }
        balAfter6 = sell6;
      } else if (lg.bucket === 'DAMAGED') {
        dmg6 += reverseDelta6;
        if (dmg6 < 0n)
          throw new ConflictException('Insufficient damaged balance to reverse movement');
        balAfter6 = dmg6;
      } else if (lg.bucket === 'EXPIRED') {
        exp6 += reverseDelta6;
        if (exp6 < 0n)
          throw new ConflictException('Insufficient expired balance to reverse movement');
        balAfter6 = exp6;
      } else if (lg.bucket === 'QUARANTINED') {
        qua6 += reverseDelta6;
        if (qua6 < 0n)
          throw new ConflictException('Insufficient quarantined balance to reverse movement');
        balAfter6 = qua6;
      }

      const avgCost4 =
        sell6 > 0n ? divideBigIntWithRounding(val4 * 1_000_000n, sell6, 'HALF_UP') : 0n;

      await client.query(
        `UPDATE sv_data.inventory_balance
         SET sellable_qty = $2::numeric, damaged_qty = $3::numeric, expired_qty = $4::numeric, quarantined_qty = $5::numeric,
             avg_unit_cost = $6::numeric, valuation_total = $7::numeric, last_movement_at = now(),
             version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $8`,
        [
          tenantId,
          formatScaledDecimal(sell6, 6, 6),
          formatScaledDecimal(dmg6, 6, 6),
          formatScaledDecimal(exp6, 6, 6),
          formatScaledDecimal(qua6, 6, 6),
          formatScaledDecimal(avgCost4, 4, 4),
          formatScaledDecimal(val4, 4, 4),
          bal.id
        ]
      );

      const revLedger = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.stock_ledger (
             tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
             organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
             bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason, reversed_ledger_id
           ) VALUES ($1,$2,$3,$4,'REVERSAL',$5,$6,$7,$8,$9,$10,$11,$12::numeric,$13::numeric,$14::numeric,$15::numeric,$16::date,$17,$18,$19)
           RETURNING id`,
          [
            tenantId,
            revHeader.id,
            revLineMap.get(lg.transaction_line_id)!,
            revNumber,
            orig.organization_id,
            orig.branch_id,
            orig.warehouse_id,
            lg.location_id,
            lg.product_id,
            lg.batch_id,
            lg.bucket,
            formatScaledDecimal(reverseDelta6, 6, 6),
            formatScaledDecimal(unitCost4, 4, 4),
            formatScaledDecimal(reverseCost4, 4, 4),
            formatScaledDecimal(balAfter6, 6, 6),
            new Date().toISOString().slice(0, 10),
            ctx.userId,
            cleanReason,
            lg.id
          ]
        )
      ).rows[0]!;

      if (lg.bucket === 'SELLABLE') {
        await client.query(
          `INSERT INTO sv_data.inventory_valuation_history (
             tenant_id, ledger_id, transaction_id, warehouse_id, product_id, valuation_method, event_type,
             quantity, unit_cost, total_cost, valuation_after, accounting_event_json, actor_user_id
           ) VALUES ($1,$2,$3,$4,$5,$6,'REVERSAL',$7::numeric,$8::numeric,$9::numeric,$10::numeric,$11::jsonb,$12)`,
          [
            tenantId,
            revLedger.id,
            revHeader.id,
            orig.warehouse_id,
            lg.product_id,
            valuationMethod,
            formatScaledDecimal(reverseDelta6, 6, 6),
            formatScaledDecimal(unitCost4, 4, 4),
            formatScaledDecimal(reverseCost4, 4, 4),
            formatScaledDecimal(val4, 4, 4),
            JSON.stringify({ reversedTransactionId: orig.id, reason: cleanReason }),
            ctx.userId
          ]
        );
      }
    }

    // Reverse any serial movements tied to original transaction
    const serHistories = (
      await client.query<{
        serial_id: string;
        product_id: string;
        from_warehouse_id: string | null;
        from_location_id: string | null;
        to_warehouse_id: string | null;
        to_location_id: string | null;
        from_status: string | null;
        to_status: string;
      }>(
        `SELECT serial_id, product_id, from_warehouse_id, from_location_id,
                to_warehouse_id, to_location_id, from_status, to_status
         FROM sv_data.stock_serial_history
         WHERE tenant_id = $1 AND transaction_id = $2
         ORDER BY created_at DESC`,
        [tenantId, orig.id]
      )
    ).rows;

    for (const sh of serHistories) {
      const currentSer = (
        await client.query<{ id: string; last_transaction_id: string | null; status: string }>(
          `SELECT id, last_transaction_id, status FROM sv_data.stock_serial
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, sh.serial_id]
        )
      ).rows[0];
      if (!currentSer) continue;
      if (currentSer.last_transaction_id && currentSer.last_transaction_id !== orig.id) {
        throw new ConflictException(
          'Cannot reverse transaction because one or more serial numbers have subsequent movements'
        );
      }
      const restoredStatus = sh.from_status ?? 'ISSUED';
      await client.query(
        `UPDATE sv_data.stock_serial
         SET warehouse_id = $3,
             location_id = $4,
             status = $5,
             last_transaction_id = $6,
             version = version + 1,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          sh.serial_id,
          sh.from_warehouse_id,
          sh.from_location_id,
          restoredStatus,
          revHeader.id
        ]
      );
      await client.query(
        `INSERT INTO sv_data.stock_serial_history (
           tenant_id, serial_id, product_id, transaction_id,
           from_warehouse_id, from_location_id, to_warehouse_id, to_location_id, from_status, to_status, actor_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          tenantId,
          sh.serial_id,
          sh.product_id,
          revHeader.id,
          sh.to_warehouse_id,
          sh.to_location_id,
          sh.from_warehouse_id,
          sh.from_location_id,
          sh.to_status,
          restoredStatus,
          ctx.userId
        ]
      );
    }

    await client.query(
      `UPDATE sv_data.inventory_transaction
       SET status = 'REVERSED',
           reversal_transaction_id = $3,
           version = version + 1,
           updated_by = $4,
           updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, orig.id, revHeader.id, ctx.userId]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transaction.reversed', 'inventory_transaction', $3, $4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        orig.id,
        JSON.stringify({
          reversalTransactionId: revHeader.id,
          reversalNumber: revNumber,
          reason: cleanReason
        })
      ]
    );

    return {
      original: await this.getTransaction(client, tenantId, ctx, orig.id),
      reversal: await this.getTransaction(client, tenantId, ctx, revHeader.id)
    };
  }
}
