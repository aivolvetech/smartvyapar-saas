import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  classifyStockLevel,
  convertUomQuantityExact,
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  parseExactDecimalStrict,
  type InventoryDashboardDto,
  type InventoryReconciliationRowDto,
  type PhysicalStockCountDto,
  type PhysicalStockCountLineDto,
  type StockReservationDto,
  type StockTransferDto,
  type StockTransferLineDto,
  type StockTransferStatus
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { InventoryLocationService } from './inventory-location.service.js';
import { InventoryTransactionService } from './inventory-transaction.service.js';

@Injectable()
export class InventoryOperationsService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(InventoryLocationService) private readonly locService: InventoryLocationService,
    @Inject(InventoryTransactionService) private readonly txService: InventoryTransactionService
  ) {}

  // ==================== Stock Reservation Engine ====================

  async listReservations(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { warehouseId?: string; productId?: string; status?: string }
  ): Promise<StockReservationDto[]> {
    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.locService.buildWarehouseScopeSql(ctx, params, 'r')];
    if (opts?.warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, opts.warehouseId);
      params.push(opts.warehouseId);
      clauses.push(`r.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`r.product_id = $${params.length}::uuid`);
    }
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`r.status = $${params.length}::text`);
    }

    return (
      await client.query<StockReservationDto>(
        `SELECT r.id, r.tenant_id, r.reservation_number, r.organization_id, r.branch_id, r.warehouse_id,
                w.name AS warehouse_name, r.location_id, loc.code AS location_code,
                r.product_id, p.product_code, p.name AS product_name,
                r.batch_id, sb.batch_number, r.serial_id, r.reference_type, r.reference_id, r.reference_number,
                r.reserved_qty::text, r.consumed_qty::text, r.remaining_qty::text, r.status,
                r.expires_at, r.created_by, r.version, r.created_at, r.updated_at
         FROM sv_data.stock_reservation r
         JOIN sv_data.warehouse w ON w.tenant_id = r.tenant_id AND w.id = r.warehouse_id
         JOIN sv_data.warehouse_location loc ON loc.tenant_id = r.tenant_id AND loc.id = r.location_id
         JOIN sv_data.product p ON p.tenant_id = r.tenant_id AND p.id = r.product_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = r.tenant_id AND sb.id = r.batch_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.created_at DESC
         LIMIT 250`,
        params
      )
    ).rows;
  }

  async createReservation(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    input: {
      warehouseId: string;
      locationId?: string | null;
      productId: string;
      batchId?: string | null;
      serialId?: string | null;
      inputUomId?: string | null;
      quantity: string;
      referenceType: string;
      referenceId?: string | null;
      referenceNumber?: string | null;
      expiresInHours?: number;
    }
  ): Promise<StockReservationDto> {
    const wh = await this.locService.assertWarehouseHierarchyAndScope(
      client,
      tenantId,
      ctx,
      input.warehouseId,
      input.locationId ?? undefined
    );
    const defaultLoc =
      input.locationId ?? (await this.locService.ensureDefaultLocation(client, tenantId, wh.warehouseId, ctx.userId)).id;
    const locInfo = await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, wh.warehouseId, defaultLoc);
    if (locInfo.locationType !== 'AVAILABLE') {
      throw new BadRequestException('Reservations can only be placed against AVAILABLE warehouse locations');
    }

    const prod = (
      await client.query<{
        id: string;
        product_type: string;
        base_uom_id: string;
        base_uom_code: string;
        decimal_allowed: boolean;
        decimal_places: number;
        active: boolean;
        archived: boolean;
      }>(
        `SELECT p.id, p.product_type, p.base_uom_id, u.code AS base_uom_code,
                u.decimal_allowed, u.decimal_places, p.active, p.archived
         FROM sv_data.product p
         JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
         WHERE p.tenant_id = $1 AND p.id = $2`,
        [tenantId, input.productId]
      )
    ).rows[0];
    if (!prod || !prod.active || prod.archived) {
      throw new NotFoundException('Product not found or inactive');
    }
    if (prod.product_type === 'SERVICE') {
      throw new BadRequestException('Service products cannot reserve physical stock');
    }

    let baseQtyStr = input.quantity;
    if (input.inputUomId && input.inputUomId !== prod.base_uom_id) {
      const pu = (
        await client.query<{ factor_to_base: string; decimal_allowed: boolean; decimal_places: number; code: string }>(
          `SELECT pu.conversion_factor::text AS factor_to_base, u.decimal_allowed, u.decimal_places, u.code
           FROM sv_data.product_uom pu
           JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
           WHERE pu.tenant_id = $1 AND pu.product_id = $2 AND pu.uom_id = $3 AND pu.active = true`,
          [tenantId, prod.id, input.inputUomId]
        )
      ).rows[0];
      if (!pu) {
        throw new BadRequestException('Input UOM is not mapped to product');
      }
      const conv = convertUomQuantityExact({
        quantity: input.quantity,
        fromConversionFactorToBase: pu.factor_to_base,
        toConversionFactorToBase: '1',
        toDecimalAllowed: prod.decimal_allowed,
        toDecimalPlaces: prod.decimal_places,
        fromDecimalAllowed: pu.decimal_allowed,
        fromDecimalPlaces: pu.decimal_places,
        fromUomCode: pu.code,
        toUomCode: prod.base_uom_code
      });
      baseQtyStr = conv.convertedQuantity;
    } else {
      const conv = convertUomQuantityExact({
        quantity: input.quantity,
        fromConversionFactorToBase: '1',
        toConversionFactorToBase: '1',
        toDecimalAllowed: prod.decimal_allowed,
        toDecimalPlaces: prod.decimal_places,
        fromDecimalAllowed: prod.decimal_allowed,
        fromDecimalPlaces: prod.decimal_places,
        fromUomCode: prod.base_uom_code,
        toUomCode: prod.base_uom_code
      });
      baseQtyStr = conv.convertedQuantity;
    }

    const reqQty6 = parseExactDecimalStrict(baseQtyStr, 6);
    if (reqQty6 <= 0n) {
      throw new BadRequestException('Reservation quantity must be positive');
    }

    if (input.batchId) {
      const bRow = (
        await client.query<{ status: string; expiry_date: string | null }>(
          `SELECT status, expiry_date::text FROM sv_data.stock_batch WHERE tenant_id = $1 AND id = $2 AND product_id = $3`,
          [tenantId, input.batchId, prod.id]
        )
      ).rows[0];
      if (!bRow) throw new NotFoundException('Batch not found for product');
      if (bRow.status === 'EXPIRED' || bRow.status === 'QUARANTINED' || (bRow.expiry_date && bRow.expiry_date < new Date().toISOString().slice(0, 10))) {
        throw new BadRequestException('Cannot reserve expired or quarantined batch stock');
      }
    }

    const bal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
      organizationId: wh.organizationId,
      branchId: wh.branchId,
      warehouseId: wh.warehouseId,
      locationId: defaultLoc,
      productId: prod.id,
      batchId: input.batchId ?? null
    });

    const sell6 = parseDecimalScaled(bal.sellable_qty, 6);
    const res6 = parseDecimalScaled(bal.reserved_qty, 6);
    const avail6 = sell6 - res6;

    if (avail6 < reqQty6) {
      throw new ConflictException(
        `Insufficient available stock to reserve: available ${formatScaledDecimal(avail6, 6, 3)}, requested ${formatScaledDecimal(reqQty6, 6, 3)}`
      );
    }

    const settings = await this.locService.getOrInitSettings(client, tenantId);
    const expiryHrs = Math.min(Math.max(input.expiresInHours ?? settings.default_reservation_expiry_hours, 1), 8760);
    const resNum = `RES-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const newRes6 = res6 + reqQty6;
    await client.query(
      `UPDATE sv_data.inventory_balance
       SET reserved_qty = $2::numeric, last_movement_at = now(), version = version + 1, updated_at = now()
       WHERE tenant_id = $1 AND id = $3`,
      [tenantId, formatScaledDecimal(newRes6, 6, 6), bal.id]
    );

    const created = (
      await client.query<StockReservationDto>(
        `INSERT INTO sv_data.stock_reservation (
           tenant_id, reservation_number, organization_id, branch_id, warehouse_id, location_id,
           product_id, batch_id, serial_id, reference_type, reference_id, reference_number,
           reserved_qty, consumed_qty, remaining_qty, status, expires_at, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,0,$13::numeric,'ACTIVE',now() + ($14::int * INTERVAL '1 hour'),$15)
         RETURNING *`,
        [
          tenantId,
          resNum,
          wh.organizationId,
          wh.branchId,
          wh.warehouseId,
          defaultLoc,
          prod.id,
          input.batchId ?? null,
          input.serialId ?? null,
          input.referenceType.trim(),
          input.referenceId ?? null,
          input.referenceNumber ?? null,
          formatScaledDecimal(reqQty6, 6, 6),
          expiryHrs,
          ctx.userId
        ]
      )
    ).rows[0]!;

    if (input.serialId) {
      if (reqQty6 !== 1_000_000n) {
        throw new BadRequestException('Serial-bound reservation requires quantity of 1');
      }
      const ser = (
        await client.query<{ id: string; status: string; warehouse_id: string | null; location_id: string | null }>(
          `SELECT id, status, warehouse_id, location_id FROM sv_data.stock_serial
           WHERE tenant_id = $1 AND id = $2 AND product_id = $3 FOR UPDATE`,
          [tenantId, input.serialId, prod.id]
        )
      ).rows[0];
      if (!ser || ser.status !== 'IN_STOCK' || ser.warehouse_id !== wh.warehouseId || ser.location_id !== defaultLoc) {
        throw new ConflictException('Selected serial is not in stock at the specified warehouse/location');
      }
      await client.query(
        `UPDATE sv_data.stock_serial SET status = 'RESERVED', reservation_id = $3, version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, ser.id, created.id]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.reservation.created', 'stock_reservation', $3, $4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ reservationNumber: resNum, qty: formatScaledDecimal(reqQty6, 6, 6) })]
    );

    return created;
  }

  async releaseReservation(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    reservationId: string,
    targetStatus: 'RELEASED' | 'EXPIRED' = 'RELEASED'
  ): Promise<StockReservationDto> {
    const resRow = (
      await client.query<StockReservationDto>(
        `SELECT * FROM sv_data.stock_reservation WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, reservationId]
      )
    ).rows[0];
    if (!resRow) throw new NotFoundException('Stock reservation not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, resRow.warehouse_id);

    if (resRow.status !== 'ACTIVE' && resRow.status !== 'PARTIALLY_CONSUMED') {
      return resRow;
    }

    const rem6 = parseDecimalScaled(resRow.remaining_qty, 6);
    if (rem6 > 0n) {
      const bal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
        organizationId: resRow.organization_id,
        branchId: resRow.branch_id,
        warehouseId: resRow.warehouse_id,
        locationId: resRow.location_id,
        productId: resRow.product_id,
        batchId: resRow.batch_id
      });
      const currentRes6 = parseDecimalScaled(bal.reserved_qty, 6);
      const nextRes6 = currentRes6 >= rem6 ? currentRes6 - rem6 : 0n;
      await client.query(
        `UPDATE sv_data.inventory_balance
         SET reserved_qty = $2::numeric, last_movement_at = now(), version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $3`,
        [tenantId, formatScaledDecimal(nextRes6, 6, 6), bal.id]
      );
    }

    if (resRow.serial_id) {
      await client.query(
        `UPDATE sv_data.stock_serial
         SET status = 'IN_STOCK', reservation_id = NULL, version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $2 AND reservation_id = $3 AND status = 'RESERVED'`,
        [tenantId, resRow.serial_id, resRow.id]
      );
    }

    const updated = (
      await client.query<StockReservationDto>(
        `UPDATE sv_data.stock_reservation
         SET remaining_qty = 0, status = $3, released_by = $4, version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [tenantId, resRow.id, targetStatus, ctx.userId]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.reservation.released', 'stock_reservation', $3, $4::jsonb)`,
      [tenantId, ctx.userId, resRow.id, JSON.stringify({ targetStatus, releasedQty: resRow.remaining_qty })]
    );

    return updated;
  }

  async expireStaleReservations(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext
  ): Promise<{ expiredCount: number; releasedIds: string[] }> {
    const stale = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.stock_reservation
         WHERE tenant_id = $1
           AND status IN ('ACTIVE', 'PARTIALLY_CONSUMED')
           AND expires_at <= now()
         ORDER BY created_at ASC`,
        [tenantId]
      )
    ).rows;
    const releasedIds: string[] = [];
    for (const row of stale) {
      try {
        await this.releaseReservation(client, tenantId, ctx, row.id, 'EXPIRED');
        releasedIds.push(row.id);
      } catch (err) {
        if (!(err instanceof ForbiddenException)) throw err;
      }
    }
    return { expiredCount: releasedIds.length, releasedIds };
  }

  // ==================== Stock Transfers (Intra-Org Warehouse-to-Warehouse) ====================

  async listTransfers(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { status?: StockTransferStatus; warehouseId?: string }
  ): Promise<StockTransferDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'stock_transfer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Stock Transfer');

    const params: unknown[] = [tenantId];
    const clauses = ['t.tenant_id = $1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length > 0) {
        params.push(ctx.allowedOrganizations);
        clauses.push(`t.organization_id = ANY($${params.length}::uuid[])`);
      }
      if (ctx.allowedWarehouses.length > 0) {
        params.push(ctx.allowedWarehouses);
        clauses.push(`(t.source_warehouse_id = ANY($${params.length}::uuid[]) OR t.dest_warehouse_id = ANY($${params.length}::uuid[]))`);
      }
    }
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`t.status = $${params.length}::text`);
    }
    if (opts?.warehouseId) {
      params.push(opts.warehouseId);
      clauses.push(`(t.source_warehouse_id = $${params.length}::uuid OR t.dest_warehouse_id = $${params.length}::uuid)`);
    }

    return (
      await client.query<StockTransferDto>(
        `SELECT t.id, t.tenant_id, t.transfer_number, t.idempotency_key, t.status, t.organization_id,
                t.source_branch_id, t.source_warehouse_id, sw.name AS source_warehouse_name,
                t.dest_branch_id, t.dest_warehouse_id, dw.name AS dest_warehouse_name,
                t.dispatch_transaction_id, t.dispatched_at, t.received_at, t.notes,
                t.record_type_id, t.owner_user_id, t.custom_data_json, t.version, t.created_at, t.updated_at
         FROM sv_data.stock_transfer t
         JOIN sv_data.warehouse sw ON sw.tenant_id = t.tenant_id AND sw.id = t.source_warehouse_id
         JOIN sv_data.warehouse dw ON dw.tenant_id = t.tenant_id AND dw.id = t.dest_warehouse_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY t.created_at DESC
         LIMIT 200`,
        params
      )
    ).rows;
  }

  async getTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string
  ): Promise<StockTransferDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'stock_transfer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Stock Transfer');
    const showCost = this.locService.canViewCosts(ctx);

    const row = (
      await client.query<StockTransferDto>(
        `SELECT t.id, t.tenant_id, t.transfer_number, t.idempotency_key, t.status, t.organization_id,
                t.source_branch_id, t.source_warehouse_id, sw.name AS source_warehouse_name,
                t.dest_branch_id, t.dest_warehouse_id, dw.name AS dest_warehouse_name,
                t.dispatch_transaction_id, t.dispatched_at, t.received_at, t.notes,
                t.record_type_id, t.owner_user_id, t.custom_data_json, t.version, t.created_at, t.updated_at
         FROM sv_data.stock_transfer t
         JOIN sv_data.warehouse sw ON sw.tenant_id = t.tenant_id AND sw.id = t.source_warehouse_id
         JOIN sv_data.warehouse dw ON dw.tenant_id = t.tenant_id AND dw.id = t.dest_warehouse_id
         WHERE t.tenant_id = $1 AND t.id = $2`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Stock transfer not found');

    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedWarehouses.length > 0) {
      if (!ctx.allowedWarehouses.includes(row.source_warehouse_id) && !ctx.allowedWarehouses.includes(row.dest_warehouse_id)) {
        throw new ForbiddenException('Access denied for transfer warehouse scope');
      }
    }

    const lines = (
      await client.query<StockTransferLineDto>(
        `SELECT l.id, l.tenant_id, l.transfer_id, l.line_number, l.product_id,
                p.product_code, p.name AS product_name,
                l.source_location_id, sl.code AS source_location_code,
                l.dest_location_id, dl.code AS dest_location_code,
                l.batch_id, sb.batch_number, l.input_uom_id, u.code AS input_uom_code,
                l.conversion_factor::text, l.requested_base_qty::text, l.dispatched_base_qty::text,
                l.received_base_qty::text, l.shortage_base_qty::text, l.damaged_base_qty::text,
                l.unit_cost::text, l.serial_numbers_json, l.dispatched_serial_numbers_json, l.received_serial_numbers_json
         FROM sv_data.stock_transfer_line l
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         JOIN sv_data.warehouse_location sl ON sl.tenant_id = l.tenant_id AND sl.id = l.source_location_id
         JOIN sv_data.warehouse_location dl ON dl.tenant_id = l.tenant_id AND dl.id = l.dest_location_id
         JOIN sv_data.unit_of_measure u ON u.tenant_id = l.tenant_id AND u.id = l.input_uom_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = l.tenant_id AND sb.id = l.batch_id
         WHERE l.tenant_id = $1 AND l.transfer_id = $2
         ORDER BY l.line_number ASC`,
        [tenantId, transferId]
      )
    ).rows;

    return {
      ...row,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json),
      lines: lines.map((l) => ({
        ...l,
        unit_cost: showCost ? l.unit_cost : null,
        serial_numbers_json: Array.isArray(l.serial_numbers_json) ? l.serial_numbers_json : [],
        dispatched_serial_numbers_json: Array.isArray(l.dispatched_serial_numbers_json) ? l.dispatched_serial_numbers_json : [],
        received_serial_numbers_json: Array.isArray(l.received_serial_numbers_json) ? l.received_serial_numbers_json : []
      }))
    };
  }

  async createTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    input: {
      idempotencyKey: string;
      sourceWarehouseId: string;
      destWarehouseId: string;
      notes?: string;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
      lines: Array<{
        productId: string;
        sourceLocationId?: string | null;
        destLocationId?: string | null;
        batchId?: string | null;
        inputUomId: string;
        quantity: string;
        serialNumbers?: string[];
      }>;
    }
  ): Promise<StockTransferDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'stock_transfer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Stock Transfer');

    const idempotencyKey = input.idempotencyKey.trim();
    const existing = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.stock_transfer WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, idempotencyKey]
      )
    ).rows[0];
    if (existing) {
      return this.getTransfer(client, tenantId, ctx, existing.id);
    }

    if (input.sourceWarehouseId === input.destWarehouseId) {
      throw new BadRequestException('Source and destination warehouses must be different');
    }
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('At least one transfer line is required');
    }

    const srcWh = await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, input.sourceWarehouseId);
    const destWh = await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, input.destWarehouseId);

    if (srcWh.organizationId !== destWh.organizationId) {
      throw new BadRequestException(
        'Cross-legal-entity transfers between different organizations are blocked until Accounting and Statutory Tax treatment are implemented'
      );
    }

    const defaultSrcLoc = await this.locService.ensureDefaultLocation(client, tenantId, srcWh.warehouseId, ctx.userId);
    const defaultDestLoc = await this.locService.ensureDefaultLocation(client, tenantId, destWh.warehouseId, ctx.userId);

    const { resolvedRecordTypeId, normalizedCustomData } =
      await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
        isCreate: true,
        recordTypeId: input.recordTypeId,
        suppliedCustomData: input.customData,
        mergedCoreValues: {
          source_warehouse_id: srcWh.warehouseId,
          dest_warehouse_id: destWh.warehouseId,
          organization_id: srcWh.organizationId
        }
      });

    const trNum = `TRF-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const header = (
      await client.query<{ id: string; version: number }>(
        `INSERT INTO sv_data.stock_transfer (
           tenant_id, transfer_number, idempotency_key, status, organization_id,
           source_branch_id, source_warehouse_id, dest_branch_id, dest_warehouse_id,
           notes, record_type_id, owner_user_id, custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,'DRAFT',$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$11,$11)
         RETURNING id, version`,
        [
          tenantId,
          trNum,
          idempotencyKey,
          srcWh.organizationId,
          srcWh.branchId,
          srcWh.warehouseId,
          destWh.branchId,
          destWh.warehouseId,
          (input.notes ?? '').trim(),
          resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(normalizedCustomData)
        ]
      )
    ).rows[0]!;

    for (let idx = 0; idx < input.lines.length; idx++) {
      const l = input.lines[idx]!;
      const srcLocId = l.sourceLocationId ?? defaultSrcLoc.id;
      const destLocId = l.destLocationId ?? defaultDestLoc.id;
      await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, srcWh.warehouseId, srcLocId);
      const destLocInfo = await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, destWh.warehouseId, destLocId);
      if (destLocInfo.locationType !== 'AVAILABLE') {
        throw new BadRequestException('Destination location for stock transfer must be an AVAILABLE storage location');
      }

      const prod = (
        await client.query<{
          id: string;
          product_type: string;
          base_uom_id: string;
          base_uom_code: string;
          decimal_allowed: boolean;
          decimal_places: number;
          track_batch: boolean;
          track_serial: boolean;
          active: boolean;
          archived: boolean;
        }>(
          `SELECT p.id, p.product_type, p.base_uom_id, u.code AS base_uom_code,
                  u.decimal_allowed, u.decimal_places, p.batch_tracking AS track_batch, p.serial_tracking AS track_serial, p.active, p.archived
           FROM sv_data.product p
           JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
           WHERE p.tenant_id = $1 AND p.id = $2`,
          [tenantId, l.productId]
        )
      ).rows[0];
      if (!prod || !prod.active || prod.archived) {
        throw new NotFoundException(`Product not found or inactive on transfer line ${idx + 1}`);
      }
      if (prod.product_type === 'SERVICE') {
        throw new BadRequestException(`Service products cannot be transferred (line ${idx + 1})`);
      }
      if (prod.track_batch && !l.batchId) {
        throw new BadRequestException(`Batch ID is required for batch-tracked product on transfer line ${idx + 1}`);
      }

      let fromFactor = '1';
      let srcDecAllowed = prod.decimal_allowed;
      let srcDecPlaces = prod.decimal_places;
      let srcUomCode = prod.base_uom_code;
      if (l.inputUomId !== prod.base_uom_id) {
        const pu = (
          await client.query<{ factor_to_base: string; decimal_allowed: boolean; decimal_places: number; code: string }>(
            `SELECT pu.conversion_factor::text AS factor_to_base, u.decimal_allowed, u.decimal_places, u.code
             FROM sv_data.product_uom pu
             JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
             WHERE pu.tenant_id = $1 AND pu.product_id = $2 AND pu.uom_id = $3 AND pu.active = true`,
            [tenantId, prod.id, l.inputUomId]
          )
        ).rows[0];
        if (!pu) throw new BadRequestException(`Invalid product UOM on transfer line ${idx + 1}`);
        fromFactor = pu.factor_to_base;
        srcDecAllowed = pu.decimal_allowed;
        srcDecPlaces = pu.decimal_places;
        srcUomCode = pu.code;
      }
      const conv = convertUomQuantityExact({
        quantity: l.quantity,
        fromConversionFactorToBase: fromFactor,
        toConversionFactorToBase: '1',
        toDecimalAllowed: prod.decimal_allowed,
        toDecimalPlaces: prod.decimal_places,
        fromDecimalAllowed: srcDecAllowed,
        fromDecimalPlaces: srcDecPlaces,
        fromUomCode: srcUomCode,
        toUomCode: prod.base_uom_code
      });
      const reqBase6 = parseExactDecimalStrict(conv.convertedQuantity, 6);
      if (reqBase6 <= 0n) {
        throw new BadRequestException(`Transfer quantity must be positive on line ${idx + 1}`);
      }

      const serials = (l.serialNumbers ?? []).map((s) => s.trim()).filter(Boolean);
      if (prod.track_serial) {
        if (reqBase6 % 1_000_000n !== 0n || Number(reqBase6 / 1_000_000n) !== serials.length) {
          throw new BadRequestException(`Serial-tracked transfer line ${idx + 1} requires exact matching serial numbers`);
        }
      }

      await client.query(
        `INSERT INTO sv_data.stock_transfer_line (
           tenant_id, transfer_id, line_number, product_id, source_location_id, dest_location_id,
           batch_id, input_uom_id, conversion_factor, requested_base_qty, serial_numbers_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10::numeric,$11::jsonb)`,
        [
          tenantId,
          header.id,
          idx + 1,
          prod.id,
          srcLocId,
          destLocId,
          l.batchId ?? null,
          l.inputUomId,
          fromFactor,
          conv.convertedQuantity,
          JSON.stringify(serials)
        ]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transfer.created', 'stock_transfer', $3, $4::jsonb)`,
      [tenantId, ctx.userId, header.id, JSON.stringify({ transferNumber: trNum, source: srcWh.warehouseId, dest: destWh.warehouseId })]
    );

    return this.getTransfer(client, tenantId, ctx, header.id);
  }

  async approveTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string
  ): Promise<StockTransferDto> {
    const row = (
      await client.query<{ id: string; status: StockTransferStatus; source_warehouse_id: string; dest_warehouse_id: string }>(
        `SELECT id, status, source_warehouse_id, dest_warehouse_id FROM sv_data.stock_transfer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Stock transfer not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, row.source_warehouse_id);
    if (row.status !== 'DRAFT' && row.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Cannot approve transfer in status ${row.status}`);
    }
    await client.query(
      `UPDATE sv_data.stock_transfer SET status = 'APPROVED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, transferId, ctx.userId]
    );
    return this.getTransfer(client, tenantId, ctx, transferId);
  }

  async cancelTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string
  ): Promise<StockTransferDto> {
    const row = (
      await client.query<{ id: string; status: StockTransferStatus; source_warehouse_id: string }>(
        `SELECT id, status, source_warehouse_id FROM sv_data.stock_transfer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Stock transfer not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, row.source_warehouse_id);
    if (row.status !== 'DRAFT' && row.status !== 'PENDING_APPROVAL' && row.status !== 'APPROVED') {
      throw new ConflictException('Transfer can only be cancelled before dispatch');
    }
    await client.query(
      `UPDATE sv_data.stock_transfer SET status = 'CANCELLED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, transferId, ctx.userId]
    );
    return this.getTransfer(client, tenantId, ctx, transferId);
  }

  async dispatchTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string,
    opts?: { effectiveDate?: string }
  ): Promise<StockTransferDto> {
    const tr = (
      await client.query<{
        id: string;
        transfer_number: string;
        status: StockTransferStatus;
        organization_id: string;
        source_branch_id: string;
        source_warehouse_id: string;
        dest_branch_id: string;
        dest_warehouse_id: string;
      }>(
        `SELECT id, transfer_number, status, organization_id, source_branch_id, source_warehouse_id,
                dest_branch_id, dest_warehouse_id
         FROM sv_data.stock_transfer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!tr) throw new NotFoundException('Stock transfer not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tr.source_warehouse_id);
    if (tr.status !== 'DRAFT' && tr.status !== 'APPROVED') {
      throw new ConflictException(`Stock transfer cannot be dispatched from status ${tr.status}`);
    }

    const rawLines = (
      await client.query<{
        id: string;
        line_number: number;
        product_id: string;
        source_location_id: string;
        dest_location_id: string;
        batch_id: string | null;
        base_uom_id: string;
        requested_base_qty: string;
        serial_numbers_json: string[];
      }>(
        `SELECT l.id, l.line_number, l.product_id, l.source_location_id, l.dest_location_id,
                l.batch_id, p.base_uom_id, l.requested_base_qty::text, l.serial_numbers_json
         FROM sv_data.stock_transfer_line l
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE l.tenant_id = $1 AND l.transfer_id = $2
         ORDER BY l.line_number ASC`,
        [tenantId, transferId]
      )
    ).rows;

    const effDate = opts?.effectiveDate ?? new Date().toISOString().slice(0, 10);
    const dispatchTx = await this.txService.createTransaction(client, tenantId, ctx, {
      idempotencyKey: `TRF-DISP-${tr.id}`,
      transactionType: 'TRANSFER_DISPATCH',
      organizationId: tr.organization_id,
      branchId: tr.source_branch_id,
      warehouseId: tr.source_warehouse_id,
      effectiveDate: effDate,
      referenceType: 'STOCK_TRANSFER',
      referenceId: tr.id,
      referenceNumber: tr.transfer_number,
      reason: `Transfer dispatch ${tr.transfer_number}`,
      postImmediately: true,
      internalDomainCall: true,
      lines: rawLines.map((l) => ({
        productId: l.product_id,
        locationId: l.source_location_id,
        batchId: l.batch_id,
        inputUomId: l.base_uom_id,
        inputQuantity: l.requested_base_qty,
        direction: -1,
        targetBucket: 'SELLABLE',
        serialNumbers: Array.isArray(l.serial_numbers_json) ? l.serial_numbers_json : []
      }))
    });

    // Fetch exact realized dispatch line costs and update destination in_transit_qty + IN_TRANSIT ledger
    const dispatchLines = (
      await client.query<{ id: string; line_number: number; unit_cost: string; base_quantity: string }>(
        `SELECT id, line_number, unit_cost::text, base_quantity::text
         FROM sv_data.inventory_transaction_line
         WHERE tenant_id = $1 AND transaction_id = $2
         ORDER BY line_number ASC`,
        [tenantId, dispatchTx.id]
      )
    ).rows;

    for (let i = 0; i < rawLines.length; i++) {
      const trLine = rawLines[i]!;
      const txLine = dispatchLines[i]!;
      await client.query(
        `UPDATE sv_data.stock_transfer_line
         SET dispatched_base_qty = $3::numeric,
             unit_cost = $4::numeric,
             dispatched_serial_numbers_json = $5::jsonb,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          trLine.id,
          trLine.requested_base_qty,
          txLine.unit_cost,
          JSON.stringify(trLine.serial_numbers_json ?? [])
        ]
      );

      const destBal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
        organizationId: tr.organization_id,
        branchId: tr.dest_branch_id,
        warehouseId: tr.dest_warehouse_id,
        locationId: trLine.dest_location_id,
        productId: trLine.product_id,
        batchId: trLine.batch_id
      });
      const newTransit6 =
        parseDecimalScaled(destBal.in_transit_qty, 6) + parseDecimalScaled(trLine.requested_base_qty, 6);
      await client.query(
        `UPDATE sv_data.inventory_balance
         SET in_transit_qty = $2::numeric, last_movement_at = now(), version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $3`,
        [tenantId, formatScaledDecimal(newTransit6, 6, 6), destBal.id]
      );

      const lineTotalCost4 = divideBigIntWithRounding(
        parseDecimalScaled(trLine.requested_base_qty, 6) * parseDecimalScaled(txLine.unit_cost, 4),
        1_000_000n,
        'HALF_UP'
      );
      await client.query(
        `INSERT INTO sv_data.stock_ledger (
           tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
           organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
           bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
         ) VALUES ($1,$2,$3,$4,'TRANSFER_DISPATCH',$5,$6,$7,$8,$9,$10,'IN_TRANSIT',$11::numeric,$12::numeric,$13::numeric,$14::numeric,$15::date,$16,$17)`,
        [
          tenantId,
          dispatchTx.id,
          txLine.id,
          dispatchTx.transaction_number,
          tr.organization_id,
          tr.dest_branch_id,
          tr.dest_warehouse_id,
          trLine.dest_location_id,
          trLine.product_id,
          trLine.batch_id,
          trLine.requested_base_qty,
          txLine.unit_cost,
          formatScaledDecimal(lineTotalCost4, 4, 4),
          formatScaledDecimal(newTransit6, 6, 6),
          effDate,
          ctx.userId,
          `In-transit dispatch ${tr.transfer_number}`
        ]
      );
    }

    await client.query(
      `UPDATE sv_data.stock_transfer
       SET status = 'DISPATCHED', dispatch_transaction_id = $3, dispatched_at = now(), dispatched_by = $4,
           version = version + 1, updated_by = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, transferId, dispatchTx.id, ctx.userId]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transfer.dispatched', 'stock_transfer', $3, $4::jsonb)`,
      [tenantId, ctx.userId, transferId, JSON.stringify({ dispatchTransactionId: dispatchTx.id })]
    );

    return this.getTransfer(client, tenantId, ctx, transferId);
  }

  async receiveTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string,
    payload: {
      receiptKey?: string;
      effectiveDate?: string;
      notes?: string;
      lines: Array<{
        lineId: string;
        receiveQty: string;
        shortageQty?: string;
        damagedQty?: string;
        destLocationId?: string | null;
        serialNumbers?: string[];
        damagedSerialNumbers?: string[];
      }>;
    }
  ): Promise<StockTransferDto> {
    const tr = (
      await client.query<{
        id: string;
        transfer_number: string;
        status: StockTransferStatus;
        organization_id: string;
        dest_branch_id: string;
        dest_warehouse_id: string;
      }>(
        `SELECT id, transfer_number, status, organization_id, dest_branch_id, dest_warehouse_id
         FROM sv_data.stock_transfer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!tr) throw new NotFoundException('Stock transfer not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tr.dest_warehouse_id);

    if (tr.status === 'RECEIVED') {
      throw new ConflictException('Stock transfer has already been fully received');
    }
    if (tr.status !== 'DISPATCHED' && tr.status !== 'PARTIALLY_RECEIVED') {
      throw new ConflictException(`Cannot receive transfer in status ${tr.status}`);
    }
    if (!payload.lines || payload.lines.length === 0) {
      throw new BadRequestException('At least one receipt line is required');
    }

    const effDate = payload.effectiveDate ?? new Date().toISOString().slice(0, 10);
    const rKey =
      payload.receiptKey?.trim() ||
      `TRF-RCV-${tr.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    // Build internal receipt transaction lines
    const txLines: Array<{
      productId: string;
      locationId: string;
      batchId: string | null;
      inputUomId: string;
      inputQuantity: string;
      direction: 1;
      targetBucket: 'SELLABLE' | 'DAMAGED';
      unitCost: string;
      serialNumbers: string[];
    }> = [];

    const transitAdjustments: Array<{
      trLineId: string;
      productId: string;
      destLocationId: string;
      batchId: string | null;
      unitCost: string;
      accountedDelta6: bigint;
      nextRecv6: bigint;
      nextShort6: bigint;
      nextDmg6: bigint;
      allRecvSerials: string[];
    }> = [];

    for (const item of payload.lines) {
      const trLine = (
        await client.query<{
          id: string;
          product_id: string;
          dest_location_id: string;
          batch_id: string | null;
          base_uom_id: string;
          track_serial: boolean;
          dispatched_base_qty: string;
          received_base_qty: string;
          shortage_base_qty: string;
          damaged_base_qty: string;
          unit_cost: string;
          dispatched_serial_numbers_json: string[];
          received_serial_numbers_json: string[];
        }>(
          `SELECT l.id, l.product_id, l.dest_location_id, l.batch_id, p.base_uom_id, p.serial_tracking AS track_serial,
                  l.dispatched_base_qty::text, l.received_base_qty::text, l.shortage_base_qty::text,
                  l.damaged_base_qty::text, l.unit_cost::text,
                  l.dispatched_serial_numbers_json, l.received_serial_numbers_json
           FROM sv_data.stock_transfer_line l
           JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE l.tenant_id = $1 AND l.transfer_id = $2 AND l.id = $3 FOR UPDATE`,
          [tenantId, transferId, item.lineId]
        )
      ).rows[0];
      if (!trLine) {
        throw new NotFoundException(`Transfer line ${item.lineId} not found`);
      }

      const recv6 = parseExactDecimalStrict(item.receiveQty, 6);
      const short6 = parseExactDecimalStrict(item.shortageQty ?? '0', 6);
      const dmg6 = parseExactDecimalStrict(item.damagedQty ?? '0', 6);
      if (recv6 < 0n || short6 < 0n || dmg6 < 0n || recv6 + short6 + dmg6 === 0n) {
        throw new BadRequestException('Receipt quantities must be non-negative and total > 0');
      }

      const disp6 = parseDecimalScaled(trLine.dispatched_base_qty, 6);
      const prevRecv6 = parseDecimalScaled(trLine.received_base_qty, 6);
      const prevShort6 = parseDecimalScaled(trLine.shortage_base_qty, 6);
      const prevDmg6 = parseDecimalScaled(trLine.damaged_base_qty, 6);
      const remaining6 = disp6 - (prevRecv6 + prevShort6 + prevDmg6);
      const accounted6 = recv6 + short6 + dmg6;
      if (accounted6 > remaining6) {
        throw new BadRequestException(
          `Receipt + shortage + damaged quantity exceeds remaining in-transit quantity (${formatScaledDecimal(remaining6, 6, 3)})`
        );
      }

      const destLocId = item.destLocationId ?? trLine.dest_location_id;
      await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tr.dest_warehouse_id, destLocId);

      const recvSerials = (item.serialNumbers ?? []).map((s) => s.trim()).filter(Boolean);
      const dmgSerials = (item.damagedSerialNumbers ?? []).map((s) => s.trim()).filter(Boolean);
      const alreadySerials = new Set(
        (Array.isArray(trLine.received_serial_numbers_json) ? trLine.received_serial_numbers_json : []).map((s) => s.toLowerCase())
      );
      const dispSerials = new Set(
        (Array.isArray(trLine.dispatched_serial_numbers_json) ? trLine.dispatched_serial_numbers_json : []).map((s) => s.toLowerCase())
      );

      if (trLine.track_serial) {
        if (recv6 % 1_000_000n !== 0n || Number(recv6 / 1_000_000n) !== recvSerials.length) {
          throw new BadRequestException('Received serial count must match received quantity');
        }
        if (dmg6 % 1_000_000n !== 0n || Number(dmg6 / 1_000_000n) !== dmgSerials.length) {
          throw new BadRequestException('Damaged serial count must match damaged quantity');
        }
        for (const s of [...recvSerials, ...dmgSerials]) {
          if (!dispSerials.has(s.toLowerCase())) {
            throw new BadRequestException(`Serial ${s} was not dispatched on this transfer`);
          }
          if (alreadySerials.has(s.toLowerCase())) {
            throw new ConflictException(`Serial ${s} has already been received`);
          }
        }
      }

      if (recv6 > 0n) {
        txLines.push({
          productId: trLine.product_id,
          locationId: destLocId,
          batchId: trLine.batch_id,
          inputUomId: trLine.base_uom_id,
          inputQuantity: formatScaledDecimal(recv6, 6, 6),
          direction: 1,
          targetBucket: 'SELLABLE',
          unitCost: trLine.unit_cost,
          serialNumbers: recvSerials
        });
      }
      if (dmg6 > 0n) {
        txLines.push({
          productId: trLine.product_id,
          locationId: destLocId,
          batchId: trLine.batch_id,
          inputUomId: trLine.base_uom_id,
          inputQuantity: formatScaledDecimal(dmg6, 6, 6),
          direction: 1,
          targetBucket: 'DAMAGED',
          unitCost: trLine.unit_cost,
          serialNumbers: dmgSerials
        });
      }

      const combinedReceivedSerials = [
        ...(Array.isArray(trLine.received_serial_numbers_json) ? trLine.received_serial_numbers_json : []),
        ...recvSerials,
        ...dmgSerials
      ];

      transitAdjustments.push({
        trLineId: trLine.id,
        productId: trLine.product_id,
        destLocationId: trLine.dest_location_id,
        batchId: trLine.batch_id,
        unitCost: trLine.unit_cost,
        accountedDelta6: accounted6,
        nextRecv6: prevRecv6 + recv6,
        nextShort6: prevShort6 + short6,
        nextDmg6: prevDmg6 + dmg6,
        allRecvSerials: combinedReceivedSerials
      });
    }

    let receiptTxId: string | null = null;
    let receiptTxNumber = `SHORT-${tr.transfer_number}`;
    if (txLines.length > 0) {
      const receiptTx = await this.txService.createTransaction(client, tenantId, ctx, {
        idempotencyKey: rKey,
        transactionType: 'TRANSFER_RECEIPT',
        organizationId: tr.organization_id,
        branchId: tr.dest_branch_id,
        warehouseId: tr.dest_warehouse_id,
        effectiveDate: effDate,
        referenceType: 'STOCK_TRANSFER',
        referenceId: tr.id,
        referenceNumber: tr.transfer_number,
        reason: payload.notes?.trim() || `Transfer receipt ${tr.transfer_number}`,
        postImmediately: true,
        internalDomainCall: true,
        lines: txLines
      });
      receiptTxId = receiptTx.id;
      receiptTxNumber = receiptTx.transaction_number;
    }

    for (const adj of transitAdjustments) {
      const destBal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
        organizationId: tr.organization_id,
        branchId: tr.dest_branch_id,
        warehouseId: tr.dest_warehouse_id,
        locationId: adj.destLocationId,
        productId: adj.productId,
        batchId: adj.batchId
      });
      const currentTransit6 = parseDecimalScaled(destBal.in_transit_qty, 6);
      const nextTransit6 = currentTransit6 >= adj.accountedDelta6 ? currentTransit6 - adj.accountedDelta6 : 0n;
      await client.query(
        `UPDATE sv_data.inventory_balance
         SET in_transit_qty = $2::numeric, last_movement_at = now(), version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND id = $3`,
        [tenantId, formatScaledDecimal(nextTransit6, 6, 6), destBal.id]
      );

      if (receiptTxId) {
        const anyLine = (
          await client.query<{ id: string }>(
            `SELECT id FROM sv_data.inventory_transaction_line WHERE tenant_id = $1 AND transaction_id = $2 LIMIT 1`,
            [tenantId, receiptTxId]
          )
        ).rows[0]!;
        await client.query(
          `INSERT INTO sv_data.stock_ledger (
             tenant_id, transaction_id, transaction_line_id, transaction_number, transaction_type,
             organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
             bucket, quantity_delta, unit_cost, total_cost, balance_after, effective_date, actor_user_id, reason
           ) VALUES ($1,$2,$3,$4,'TRANSFER_RECEIPT',$5,$6,$7,$8,$9,$10,'IN_TRANSIT',$11::numeric,$12::numeric,0,$13::numeric,$14::date,$15,$16)`,
          [
            tenantId,
            receiptTxId,
            anyLine.id,
            receiptTxNumber,
            tr.organization_id,
            tr.dest_branch_id,
            tr.dest_warehouse_id,
            adj.destLocationId,
            adj.productId,
            adj.batchId,
            `-${formatScaledDecimal(adj.accountedDelta6, 6, 6)}`,
            adj.unitCost,
            formatScaledDecimal(nextTransit6, 6, 6),
            effDate,
            ctx.userId,
            `Clear in-transit for ${tr.transfer_number}`
          ]
        );
      }

      await client.query(
        `UPDATE sv_data.stock_transfer_line
         SET received_base_qty = $3::numeric,
             shortage_base_qty = $4::numeric,
             damaged_base_qty = $5::numeric,
             received_serial_numbers_json = $6::jsonb,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          adj.trLineId,
          formatScaledDecimal(adj.nextRecv6, 6, 6),
          formatScaledDecimal(adj.nextShort6, 6, 6),
          formatScaledDecimal(adj.nextDmg6, 6, 6),
          JSON.stringify(adj.allRecvSerials)
        ]
      );
    }

    const allLinesAfter = (
      await client.query<{
        dispatched_base_qty: string;
        received_base_qty: string;
        shortage_base_qty: string;
        damaged_base_qty: string;
      }>(
        `SELECT dispatched_base_qty::text, received_base_qty::text, shortage_base_qty::text, damaged_base_qty::text
         FROM sv_data.stock_transfer_line WHERE tenant_id = $1 AND transfer_id = $2`,
        [tenantId, transferId]
      )
    ).rows;

    const fullyAccounted = allLinesAfter.every((l) => {
      const d = parseDecimalScaled(l.dispatched_base_qty, 6);
      const a =
        parseDecimalScaled(l.received_base_qty, 6) +
        parseDecimalScaled(l.shortage_base_qty, 6) +
        parseDecimalScaled(l.damaged_base_qty, 6);
      return a >= d;
    });

    await client.query(
      `UPDATE sv_data.stock_transfer
       SET status = $3,
           received_at = CASE WHEN $3 = 'RECEIVED' THEN now() ELSE received_at END,
           received_by = CASE WHEN $3 = 'RECEIVED' THEN $4 ELSE received_by END,
           version = version + 1,
           updated_by = $4,
           updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, transferId, fullyAccounted ? 'RECEIVED' : 'PARTIALLY_RECEIVED', ctx.userId]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.transfer.received', 'stock_transfer', $3, $4::jsonb)`,
      [tenantId, ctx.userId, transferId, JSON.stringify({ status: fullyAccounted ? 'RECEIVED' : 'PARTIALLY_RECEIVED', receiptTxId })]
    );

    return this.getTransfer(client, tenantId, ctx, transferId);
  }

  async reverseTransfer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    transferId: string,
    reason: string
  ): Promise<StockTransferDto> {
    const tr = (
      await client.query<{
        id: string;
        transfer_number: string;
        status: StockTransferStatus;
        organization_id: string;
        dest_branch_id: string;
        dest_warehouse_id: string;
        dispatch_transaction_id: string | null;
      }>(
        `SELECT id, transfer_number, status, organization_id, dest_branch_id, dest_warehouse_id, dispatch_transaction_id
         FROM sv_data.stock_transfer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, transferId]
      )
    ).rows[0];
    if (!tr) throw new NotFoundException('Stock transfer not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, tr.dest_warehouse_id);

    if (tr.status !== 'DISPATCHED' && tr.status !== 'PARTIALLY_RECEIVED' && tr.status !== 'RECEIVED') {
      throw new ConflictException(`Cannot reverse transfer in status ${tr.status}`);
    }

    const receiptTxs = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.inventory_transaction
         WHERE tenant_id = $1 AND reference_type = 'STOCK_TRANSFER' AND reference_id = $2
           AND transaction_type = 'TRANSFER_RECEIPT' AND status = 'POSTED'`,
        [tenantId, tr.id]
      )
    ).rows;

    for (const rtx of receiptTxs) {
      await this.txService.reverseTransaction(client, tenantId, ctx, rtx.id, reason, { internalDomainCall: true });
    }

    // Clear any remaining in_transit_qty for this transfer on dest balances
    const trLines = (
      await client.query<{
        product_id: string;
        dest_location_id: string;
        batch_id: string | null;
        dispatched_base_qty: string;
        received_base_qty: string;
        shortage_base_qty: string;
        damaged_base_qty: string;
      }>(
        `SELECT product_id, dest_location_id, batch_id, dispatched_base_qty::text,
                received_base_qty::text, shortage_base_qty::text, damaged_base_qty::text
         FROM sv_data.stock_transfer_line WHERE tenant_id = $1 AND transfer_id = $2`,
        [tenantId, tr.id]
      )
    ).rows;

    for (const l of trLines) {
      const remTransit6 =
        parseDecimalScaled(l.dispatched_base_qty, 6) -
        (parseDecimalScaled(l.received_base_qty, 6) +
          parseDecimalScaled(l.shortage_base_qty, 6) +
          parseDecimalScaled(l.damaged_base_qty, 6));
      if (remTransit6 > 0n) {
        const destBal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
          organizationId: tr.organization_id,
          branchId: tr.dest_branch_id,
          warehouseId: tr.dest_warehouse_id,
          locationId: l.dest_location_id,
          productId: l.product_id,
          batchId: l.batch_id
        });
        const curT6 = parseDecimalScaled(destBal.in_transit_qty, 6);
        const nxtT6 = curT6 >= remTransit6 ? curT6 - remTransit6 : 0n;
        await client.query(
          `UPDATE sv_data.inventory_balance SET in_transit_qty = $2::numeric, version = version + 1, updated_at = now()
           WHERE tenant_id = $1 AND id = $3`,
          [tenantId, formatScaledDecimal(nxtT6, 6, 6), destBal.id]
        );
      }
    }

    if (tr.dispatch_transaction_id) {
      await this.txService.reverseTransaction(client, tenantId, ctx, tr.dispatch_transaction_id, reason, {
        internalDomainCall: true
      });
    }

    await client.query(
      `UPDATE sv_data.stock_transfer SET status = 'REVERSED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, tr.id, ctx.userId]
    );

    return this.getTransfer(client, tenantId, ctx, tr.id);
  }

  // ==================== Physical Stock Count & Cycle Counting ====================

  async listCounts(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    warehouseId?: string
  ): Promise<PhysicalStockCountDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'physical_stock_count', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Physical Stock Count');

    const params: unknown[] = [tenantId];
    const clauses = ['c.tenant_id = $1', ...this.locService.buildWarehouseScopeSql(ctx, params, 'c')];
    if (warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, warehouseId);
      params.push(warehouseId);
      clauses.push(`c.warehouse_id = $${params.length}::uuid`);
    }

    return (
      await client.query<PhysicalStockCountDto>(
        `SELECT c.id, c.tenant_id, c.count_number, c.status, c.organization_id, c.branch_id,
                c.warehouse_id, w.name AS warehouse_name, c.location_id, c.snapshot_at,
                c.adjustment_transaction_id, c.notes, c.record_type_id, c.owner_user_id,
                c.custom_data_json, c.version, c.created_at, c.updated_at
         FROM sv_data.physical_stock_count c
         JOIN sv_data.warehouse w ON w.tenant_id = c.tenant_id AND w.id = c.warehouse_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY c.created_at DESC LIMIT 150`,
        params
      )
    ).rows;
  }

  async getCount(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    countId: string
  ): Promise<PhysicalStockCountDto> {
    const showCost = this.locService.canViewCosts(ctx);
    const row = (
      await client.query<PhysicalStockCountDto>(
        `SELECT c.id, c.tenant_id, c.count_number, c.status, c.organization_id, c.branch_id,
                c.warehouse_id, w.name AS warehouse_name, c.location_id, c.snapshot_at,
                c.adjustment_transaction_id, c.notes, c.record_type_id, c.owner_user_id,
                c.custom_data_json, c.version, c.created_at, c.updated_at
         FROM sv_data.physical_stock_count c
         JOIN sv_data.warehouse w ON w.tenant_id = c.tenant_id AND w.id = c.warehouse_id
         WHERE c.tenant_id = $1 AND c.id = $2`,
        [tenantId, countId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Physical stock count not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, row.warehouse_id);

    const lines = (
      await client.query<PhysicalStockCountLineDto>(
        `SELECT l.id, l.tenant_id, l.count_id, l.product_id, p.product_code, p.name AS product_name,
                l.location_id, loc.code AS location_code, l.batch_id, sb.batch_number,
                l.expected_qty::text, l.counted_qty::text, l.variance_qty::text, l.unit_cost::text,
                l.recount_required, l.notes
         FROM sv_data.physical_stock_count_line l
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         JOIN sv_data.warehouse_location loc ON loc.tenant_id = l.tenant_id AND loc.id = l.location_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = l.tenant_id AND sb.id = l.batch_id
         WHERE l.tenant_id = $1 AND l.count_id = $2
         ORDER BY p.product_code ASC, loc.code ASC`,
        [tenantId, countId]
      )
    ).rows;

    return {
      ...row,
      lines: lines.map((l) => ({
        ...l,
        unit_cost: showCost ? l.unit_cost : null
      }))
    };
  }

  async createCount(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    input: { warehouseId: string; locationId?: string | null; productIds?: string[]; notes?: string }
  ): Promise<PhysicalStockCountDto> {
    const wh = await this.locService.assertWarehouseHierarchyAndScope(
      client,
      tenantId,
      ctx,
      input.warehouseId,
      input.locationId ?? undefined
    );
    const cntNum = `CNT-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

    const header = (
      await client.query<{ id: string }>(
        `INSERT INTO sv_data.physical_stock_count (
           tenant_id, count_number, status, organization_id, branch_id, warehouse_id, location_id,
           snapshot_at, notes, owner_user_id, created_by, updated_by
         ) VALUES ($1,$2,'COUNTING',$3,$4,$5,$6,now(),$7,$8,$8,$8)
         RETURNING id`,
        [
          tenantId,
          cntNum,
          wh.organizationId,
          wh.branchId,
          wh.warehouseId,
          input.locationId ?? null,
          (input.notes ?? '').trim(),
          ctx.userId
        ]
      )
    ).rows[0]!;

    const params: unknown[] = [tenantId, wh.warehouseId];
    const clauses = ['b.tenant_id = $1', 'b.warehouse_id = $2'];
    if (input.locationId) {
      params.push(input.locationId);
      clauses.push(`b.location_id = $${params.length}::uuid`);
    }
    if (input.productIds && input.productIds.length > 0) {
      params.push(input.productIds);
      clauses.push(`b.product_id = ANY($${params.length}::uuid[])`);
    }

    const balRows = (
      await client.query<{
        product_id: string;
        location_id: string;
        batch_id: string | null;
        sellable_qty: string;
        avg_unit_cost: string;
      }>(
        `SELECT b.product_id, b.location_id, b.batch_id, b.sellable_qty::text, b.avg_unit_cost::text
         FROM sv_data.inventory_balance b
         WHERE ${clauses.join(' AND ')}`,
        params
      )
    ).rows;

    for (const br of balRows) {
      await client.query(
        `INSERT INTO sv_data.physical_stock_count_line (
           tenant_id, count_id, product_id, location_id, batch_id, expected_qty, unit_cost
         ) VALUES ($1,$2,$3,$4,$5,$6::numeric,$7::numeric)`,
        [tenantId, header.id, br.product_id, br.location_id, br.batch_id, br.sellable_qty, br.avg_unit_cost]
      );
    }

    return this.getCount(client, tenantId, ctx, header.id);
  }

  async recordCountLines(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    countId: string,
    lines: Array<{ lineId: string; countedQty: string; recountRequired?: boolean; notes?: string }>
  ): Promise<PhysicalStockCountDto> {
    const hdr = (
      await client.query<{ id: string; status: string; warehouse_id: string }>(
        `SELECT id, status, warehouse_id FROM sv_data.physical_stock_count WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, countId]
      )
    ).rows[0];
    if (!hdr) throw new NotFoundException('Physical stock count not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, hdr.warehouse_id);
    if (hdr.status !== 'DRAFT' && hdr.status !== 'COUNTING') {
      throw new ConflictException(`Cannot record counts in status ${hdr.status}`);
    }

    for (const item of lines) {
      const line = (
        await client.query<{ id: string; expected_qty: string }>(
          `SELECT id, expected_qty::text FROM sv_data.physical_stock_count_line
           WHERE tenant_id = $1 AND count_id = $2 AND id = $3 FOR UPDATE`,
          [tenantId, countId, item.lineId]
        )
      ).rows[0];
      if (!line) throw new NotFoundException(`Count line ${item.lineId} not found`);

      const counted6 = parseExactDecimalStrict(item.countedQty, 6);
      if (counted6 < 0n) throw new BadRequestException('Counted quantity cannot be negative');
      const expected6 = parseDecimalScaled(line.expected_qty, 6);
      const variance6 = counted6 - expected6;

      await client.query(
        `UPDATE sv_data.physical_stock_count_line
         SET counted_qty = $3::numeric,
             variance_qty = $4::numeric,
             recount_required = $5,
             notes = COALESCE($6::text, notes),
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          line.id,
          formatScaledDecimal(counted6, 6, 6),
          formatScaledDecimal(variance6, 6, 6),
          Boolean(item.recountRequired),
          item.notes ?? null
        ]
      );
    }

    return this.getCount(client, tenantId, ctx, countId);
  }

  async approveCount(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    countId: string
  ): Promise<PhysicalStockCountDto> {
    const hdr = (
      await client.query<{ id: string; status: string; warehouse_id: string }>(
        `SELECT id, status, warehouse_id FROM sv_data.physical_stock_count WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, countId]
      )
    ).rows[0];
    if (!hdr) throw new NotFoundException('Physical stock count not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, hdr.warehouse_id);
    if (hdr.status !== 'COUNTING' && hdr.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Cannot approve physical stock count in status ${hdr.status}`);
    }
    const uncounted = (
      await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM sv_data.physical_stock_count_line
         WHERE tenant_id = $1 AND count_id = $2 AND (counted_qty IS NULL OR recount_required = true)`,
        [tenantId, countId]
      )
    ).rows[0];
    if (Number(uncounted?.cnt ?? '0') > 0) {
      throw new BadRequestException('All count lines must be counted and resolved from recount before approval');
    }

    await client.query(
      `UPDATE sv_data.physical_stock_count SET status = 'APPROVED', version = version + 1, updated_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, countId, ctx.userId]
    );
    return this.getCount(client, tenantId, ctx, countId);
  }

  async postCountAdjustment(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    countId: string
  ): Promise<PhysicalStockCountDto> {
    const hdr = (
      await client.query<{
        id: string;
        count_number: string;
        status: string;
        organization_id: string;
        branch_id: string;
        warehouse_id: string;
        snapshot_at: string;
        adjustment_transaction_id: string | null;
      }>(
        `SELECT id, count_number, status, organization_id, branch_id, warehouse_id,
                snapshot_at::text, adjustment_transaction_id
         FROM sv_data.physical_stock_count WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, countId]
      )
    ).rows[0];
    if (!hdr) throw new NotFoundException('Physical stock count not found');
    await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, hdr.warehouse_id);

    if (hdr.adjustment_transaction_id !== null || hdr.status === 'COMPLETED') {
      throw new ConflictException('Adjustment has already been posted for this physical stock count');
    }
    if (hdr.status !== 'APPROVED') {
      throw new ConflictException('Physical stock count must be APPROVED before posting adjustment');
    }

    const lines = (
      await client.query<{
        id: string;
        product_id: string;
        base_uom_id: string;
        location_id: string;
        batch_id: string | null;
        expected_qty: string;
        counted_qty: string | null;
        unit_cost: string;
      }>(
        `SELECT l.id, l.product_id, p.base_uom_id, l.location_id, l.batch_id,
                l.expected_qty::text, l.counted_qty::text, l.unit_cost::text
         FROM sv_data.physical_stock_count_line l
         JOIN sv_data.product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE l.tenant_id = $1 AND l.count_id = $2`,
        [tenantId, countId]
      )
    ).rows;

    const adjLines: Array<{
      productId: string;
      locationId: string;
      batchId: string | null;
      inputUomId: string;
      inputQuantity: string;
      direction: 1 | -1;
      targetBucket: 'SELLABLE';
      unitCost: string;
    }> = [];

    for (const l of lines) {
      if (l.counted_qty === null) continue;
      // Reconcile concurrent movements occurred between snapshot_at and posting time
      const postSnapRow = (
        await client.query<{ interim_delta: string }>(
          `SELECT COALESCE(SUM(quantity_delta), 0)::text AS interim_delta
           FROM sv_data.stock_ledger
           WHERE tenant_id = $1 AND warehouse_id = $2 AND location_id = $3 AND product_id = $4
             AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
             AND bucket = 'SELLABLE'
             AND posted_at > $6::timestamptz`,
          [tenantId, hdr.warehouse_id, l.location_id, l.product_id, l.batch_id, hdr.snapshot_at]
        )
      ).rows[0];
      const interim6 = parseDecimalScaled(postSnapRow?.interim_delta ?? '0', 6);
      const snapshotVar6 = parseDecimalScaled(l.counted_qty, 6) - parseDecimalScaled(l.expected_qty, 6);
      // Applying only the snapshot variance cleanly shifts current balance by the true physical discrepancy without losing interim receipts/issues!
      if (snapshotVar6 === 0n) continue;

      const curBal = await this.txService.lockOrInitExternalBalance(client, tenantId, {
        organizationId: hdr.organization_id,
        branchId: hdr.branch_id,
        warehouseId: hdr.warehouse_id,
        locationId: l.location_id,
        productId: l.product_id,
        batchId: l.batch_id
      });
      if (snapshotVar6 < 0n && parseDecimalScaled(curBal.sellable_qty, 6) + snapshotVar6 < parseDecimalScaled(curBal.reserved_qty, 6)) {
        throw new ConflictException(
          `Cannot apply negative count variance (${formatScaledDecimal(snapshotVar6, 6, 3)}) because interim movements (${formatScaledDecimal(interim6, 6, 3)}) reduced sellable balance below required adjustment`
        );
      }

      adjLines.push({
        productId: l.product_id,
        locationId: l.location_id,
        batchId: l.batch_id,
        inputUomId: l.base_uom_id,
        inputQuantity: formatScaledDecimal(snapshotVar6 > 0n ? snapshotVar6 : -snapshotVar6, 6, 6),
        direction: snapshotVar6 > 0n ? 1 : -1,
        targetBucket: 'SELLABLE',
        unitCost: l.unit_cost
      });
    }

    let adjTxId: string | null = null;
    if (adjLines.length > 0) {
      const adjTx = await this.txService.createTransaction(client, tenantId, ctx, {
        idempotencyKey: `CNT-ADJ-${hdr.id}`,
        transactionType: 'STOCK_ADJUSTMENT',
        subType: 'PHYSICAL_COUNT_VARIANCE',
        organizationId: hdr.organization_id,
        branchId: hdr.branch_id,
        warehouseId: hdr.warehouse_id,
        effectiveDate: new Date().toISOString().slice(0, 10),
        referenceType: 'PHYSICAL_STOCK_COUNT',
        referenceId: hdr.id,
        referenceNumber: hdr.count_number,
        reason: `Physical stock count variance ${hdr.count_number}`,
        postImmediately: true,
        internalDomainCall: true,
        lines: adjLines
      });
      adjTxId = adjTx.id;
    }

    await client.query(
      `UPDATE sv_data.physical_stock_count
       SET status = 'COMPLETED',
           adjustment_transaction_id = $3,
           version = version + 1,
           updated_by = $4,
           updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, hdr.id, adjTxId, ctx.userId]
    );

    return this.getCount(client, tenantId, ctx, hdr.id);
  }

  // ==================== Dashboard, Alerts & Reconciliation ====================

  async getDashboard(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    warehouseId?: string
  ): Promise<InventoryDashboardDto> {
    const settings = await this.locService.getOrInitSettings(client, tenantId);
    const showCost = this.locService.canViewCosts(ctx);
    const { items: balances } = await this.locService.listBalances(client, tenantId, ctx, {
      warehouseId,
      limit: 500
    });

    const skuSet = new Set<string>();
    const prodAgg = new Map<
      string,
      {
        code: string;
        name: string;
        avail6: bigint;
        minLvl: string;
        reorderLvl: string;
        maxLvl: string | null;
      }
    >();

    let onHand6 = 0n;
    let avail6 = 0n;
    let res6 = 0n;
    let transit6 = 0n;
    let dmg6 = 0n;
    let exp6 = 0n;
    let qua6 = 0n;
    let val4 = 0n;

    for (const b of balances) {
      skuSet.add(b.product_id);
      onHand6 += parseDecimalScaled(b.on_hand_qty, 6);
      avail6 += parseDecimalScaled(b.available_qty, 6);
      res6 += parseDecimalScaled(b.reserved_qty, 6);
      transit6 += parseDecimalScaled(b.in_transit_qty, 6);
      dmg6 += parseDecimalScaled(b.damaged_qty, 6);
      exp6 += parseDecimalScaled(b.expired_qty, 6);
      qua6 += parseDecimalScaled(b.quarantined_qty, 6);
      if (showCost && b.valuation_total !== null) {
        val4 += parseDecimalScaled(b.valuation_total, 4);
      }

      const prev = prodAgg.get(b.product_id);
      if (prev) {
        prev.avail6 += parseDecimalScaled(b.available_qty, 6);
      } else {
        prodAgg.set(b.product_id, {
          code: b.product_code ?? '',
          name: b.product_name ?? '',
          avail6: parseDecimalScaled(b.available_qty, 6),
          minLvl: '0',
          reorderLvl: '0',
          maxLvl: null
        });
      }
    }

    // Fetch thresholds cleanly from sv_data.product
    const prodIds = Array.from(prodAgg.keys());
    if (prodIds.length > 0) {
      const pRows = (
        await client.query<{ id: string; min_stock_level: string; reorder_level: string; max_stock_level: string | null }>(
          `SELECT id, min_stock_level::text, reorder_level::text, max_stock_level::text
           FROM sv_data.product WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [tenantId, prodIds]
        )
      ).rows;
      for (const pr of pRows) {
        const agg = prodAgg.get(pr.id);
        if (agg) {
          agg.minLvl = pr.min_stock_level;
          agg.reorderLvl = pr.reorder_level;
          agg.maxLvl = pr.max_stock_level;
        }
      }
    }

    const lowStockAlerts: InventoryDashboardDto['low_stock_alerts'] = [];
    let lowCount = 0;
    let outCount = 0;
    for (const [productId, agg] of prodAgg.entries()) {
      const availStr = formatScaledDecimal(agg.avail6, 6, 6);
      const st = classifyStockLevel({
        availableQty: availStr,
        minStockLevel: agg.minLvl,
        reorderLevel: agg.reorderLvl,
        maxStockLevel: agg.maxLvl
      });
      if (st === 'OUT_OF_STOCK') {
        outCount += 1;
        lowStockAlerts.push({
          product_id: productId,
          product_code: agg.code,
          product_name: agg.name,
          total_available_qty: availStr,
          min_stock_level: agg.minLvl,
          reorder_level: agg.reorderLvl,
          status: st
        });
      } else if (st === 'LOW_STOCK' || st === 'REORDER') {
        lowCount += 1;
        lowStockAlerts.push({
          product_id: productId,
          product_code: agg.code,
          product_name: agg.name,
          total_available_qty: availStr,
          min_stock_level: agg.minLvl,
          reorder_level: agg.reorderLvl,
          status: st
        });
      }
    }

    const nearBatches = await this.locService.listBatches(client, tenantId, ctx, {
      warehouseId,
      nearExpiryDays: settings.near_expiry_alert_days
    });
    const expBatches = await this.locService.listBatches(client, tenantId, ctx, {
      warehouseId,
      expiredOnly: true
    });

    const todayMs = Date.now();
    const expiryAlerts: InventoryDashboardDto['expiry_alerts'] = [
      ...expBatches.map((b) => ({
        batch_id: b.id,
        product_id: b.product_id,
        product_code: b.product_code ?? '',
        product_name: b.product_name ?? '',
        batch_number: b.batch_number,
        expiry_date: b.expiry_date ?? '',
        days_remaining: b.expiry_date ? Math.floor((new Date(b.expiry_date).getTime() - todayMs) / 86_400_000) : 0,
        available_qty: b.available_qty ?? '0',
        is_expired: true
      })),
      ...nearBatches.map((b) => ({
        batch_id: b.id,
        product_id: b.product_id,
        product_code: b.product_code ?? '',
        product_name: b.product_name ?? '',
        batch_number: b.batch_number,
        expiry_date: b.expiry_date ?? '',
        days_remaining: b.expiry_date ? Math.ceil((new Date(b.expiry_date).getTime() - todayMs) / 86_400_000) : 0,
        available_qty: b.available_qty ?? '0',
        is_expired: false
      }))
    ];

    const activeResCnt = Number(
      (
        await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sv_data.stock_reservation
           WHERE tenant_id = $1 AND status IN ('ACTIVE', 'PARTIALLY_CONSUMED')`,
          [tenantId]
        )
      ).rows[0]?.cnt ?? '0'
    );
    const openTrCnt = Number(
      (
        await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sv_data.stock_transfer
           WHERE tenant_id = $1 AND status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED')`,
          [tenantId]
        )
      ).rows[0]?.cnt ?? '0'
    );

    return {
      settings,
      cost_visible: showCost,
      summary: {
        total_skus_with_stock: skuSet.size,
        total_on_hand_qty: formatScaledDecimal(onHand6, 6, 6),
        total_available_qty: formatScaledDecimal(avail6, 6, 6),
        total_reserved_qty: formatScaledDecimal(res6, 6, 6),
        total_in_transit_qty: formatScaledDecimal(transit6, 6, 6),
        total_damaged_qty: formatScaledDecimal(dmg6, 6, 6),
        total_expired_qty: formatScaledDecimal(exp6, 6, 6),
        total_quarantined_qty: formatScaledDecimal(qua6, 6, 6),
        total_valuation: showCost ? formatScaledDecimal(val4, 4, 4) : null,
        low_stock_count: lowCount,
        out_of_stock_count: outCount,
        near_expiry_count: nearBatches.length,
        expired_batch_count: expBatches.length,
        active_reservations_count: activeResCnt,
        open_transfers_count: openTrCnt
      },
      low_stock_alerts: lowStockAlerts,
      expiry_alerts: expiryAlerts
    };
  }

  async getReconciliationReport(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    warehouseId?: string
  ): Promise<InventoryReconciliationRowDto[]> {
    const showCost = this.locService.canViewCosts(ctx);
    const settings = await this.locService.getOrInitSettings(client, tenantId);
    const params: unknown[] = [tenantId];
    const clauses = ['b.tenant_id = $1', ...this.locService.buildWarehouseScopeSql(ctx, params, 'b')];
    if (warehouseId) {
      await this.locService.assertWarehouseHierarchyAndScope(client, tenantId, ctx, warehouseId);
      params.push(warehouseId);
      clauses.push(`b.warehouse_id = $${params.length}::uuid`);
    }

    const rows = (
      await client.query<{
        balance_key: string;
        warehouse_id: string;
        warehouse_name: string;
        location_id: string;
        location_code: string;
        product_id: string;
        product_code: string;
        product_name: string;
        batch_id: string | null;
        batch_number: string | null;
        balance_on_hand_qty: string;
        ledger_sum_qty: string;
        balance_valuation_total: string;
        fifo_open_layers_total: string;
      }>(
        `SELECT b.balance_key, b.warehouse_id, w.name AS warehouse_name,
                b.location_id, loc.code AS location_code,
                b.product_id, p.product_code, p.name AS product_name,
                b.batch_id, sb.batch_number,
                b.on_hand_qty::text AS balance_on_hand_qty,
                COALESCE((
                  SELECT SUM(l.quantity_delta)
                  FROM sv_data.stock_ledger l
                  WHERE l.tenant_id = b.tenant_id
                    AND l.warehouse_id = b.warehouse_id
                    AND l.location_id = b.location_id
                    AND l.product_id = b.product_id
                    AND ((b.batch_id IS NULL AND l.batch_id IS NULL) OR l.batch_id = b.batch_id)
                    AND l.bucket IN ('SELLABLE', 'DAMAGED', 'EXPIRED', 'QUARANTINED')
                ), 0)::text AS ledger_sum_qty,
                b.valuation_total::text AS balance_valuation_total,
                COALESCE((
                  SELECT SUM(ROUND(cl.remaining_qty * cl.unit_cost, 4))
                  FROM sv_data.inventory_cost_layer cl
                  WHERE cl.tenant_id = b.tenant_id
                    AND cl.warehouse_id = b.warehouse_id
                    AND cl.location_id = b.location_id
                    AND cl.product_id = b.product_id
                    AND ((b.batch_id IS NULL AND cl.batch_id IS NULL) OR cl.batch_id = b.batch_id)
                    AND cl.remaining_qty > 0
                ), 0)::text AS fifo_open_layers_total
         FROM sv_data.inventory_balance b
         JOIN sv_data.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
         JOIN sv_data.warehouse_location loc ON loc.tenant_id = b.tenant_id AND loc.id = b.location_id
         JOIN sv_data.product p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = b.tenant_id AND sb.id = b.batch_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY p.product_code ASC, w.code ASC, loc.code ASC`,
        params
      )
    ).rows;

    return rows.map((r) => {
      const balQty6 = parseDecimalScaled(r.balance_on_hand_qty, 6);
      const ledQty6 = parseDecimalScaled(r.ledger_sum_qty, 6);
      const qtyVar6 = balQty6 - ledQty6;

      const balVal4 = parseDecimalScaled(r.balance_valuation_total, 4);
      const fifoVal4 = parseDecimalScaled(r.fifo_open_layers_total, 4);
      const valVar4 = settings.default_valuation_method === 'FIFO' ? balVal4 - fifoVal4 : 0n;

      return {
        balance_key: r.balance_key,
        warehouse_id: r.warehouse_id,
        warehouse_name: r.warehouse_name,
        location_id: r.location_id,
        location_code: r.location_code,
        product_id: r.product_id,
        product_code: r.product_code,
        product_name: r.product_name,
        batch_id: r.batch_id,
        batch_number: r.batch_number,
        balance_on_hand_qty: r.balance_on_hand_qty,
        ledger_sum_qty: r.ledger_sum_qty,
        qty_variance: formatScaledDecimal(qtyVar6, 6, 6),
        balance_valuation_total: showCost ? r.balance_valuation_total : null,
        fifo_open_layers_total: showCost && settings.default_valuation_method === 'FIFO' ? r.fifo_open_layers_total : null,
        valuation_variance: showCost ? formatScaledDecimal(valVar4, 4, 4) : null,
        reconciled: qtyVar6 === 0n && valVar4 === 0n
      };
    });
  }
}
