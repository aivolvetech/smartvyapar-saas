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
  type InventoryBalanceDto,
  type InventorySettingsDto,
  type StockAlertStatus,
  type StockBatchDto,
  type StockSerialDto,
  type StockSerialHistoryDto,
  type ValuationMethod,
  type WarehouseLocationDto,
  type WarehouseLocationType
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';

function normCode(val: string): string {
  return val.trim().toUpperCase().replace(/\s+/g, '-');
}

export interface WarehouseHierarchyInfo {
  warehouseId: string;
  organizationId: string;
  branchId: string;
  warehouseCode: string;
  warehouseName: string;
  locationId?: string;
  locationCode?: string;
  locationType?: WarehouseLocationType;
}

@Injectable()
export class InventoryLocationService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  canViewCosts(ctx: VerifiedTenantContext): boolean {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') {
      return ctx.effectivePermissions.includes('inventory.cost.read') || ctx.role === 'OWNER';
    }
    return ctx.effectivePermissions.includes('inventory.cost.read');
  }

  buildWarehouseScopeSql(ctx: VerifiedTenantContext, params: unknown[], alias = 'r'): string[] {
    const clauses = [...this.adapter.buildScopeSqlPredicates(ctx, params, alias)];
    if (
      ctx.role !== 'OWNER' &&
      ctx.role !== 'ADMIN' &&
      ctx.allowedWarehouses.length > 0
    ) {
      params.push(ctx.allowedWarehouses);
      clauses.push(`${alias}.warehouse_id = ANY($${params.length}::uuid[])`);
    }
    return clauses;
  }

  async assertWarehouseHierarchyAndScope(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    warehouseId: string,
    locationId?: string | null,
    opts?: { allowInactiveLocation?: boolean }
  ): Promise<WarehouseHierarchyInfo> {
    const wh = (
      await client.query<{
        id: string;
        organization_id: string;
        branch_id: string;
        code: string;
        name: string;
        active: boolean;
      }>(
        `SELECT id, organization_id, branch_id, code, name, active
         FROM sv_data.warehouse
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, warehouseId]
      )
    ).rows[0];
    if (!wh || !wh.active) {
      throw new NotFoundException('Warehouse not found or inactive');
    }

    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length > 0 && !ctx.allowedOrganizations.includes(wh.organization_id)) {
        throw new ForbiddenException('Access denied for warehouse organization scope');
      }
      if (ctx.allowedBranches.length > 0 && !ctx.allowedBranches.includes(wh.branch_id)) {
        throw new ForbiddenException('Access denied for warehouse branch scope');
      }
      if (ctx.allowedWarehouses.length > 0 && !ctx.allowedWarehouses.includes(wh.id)) {
        throw new ForbiddenException('Access denied for target warehouse scope');
      }
    }

    let resolvedLoc: { id: string; code: string; location_type: WarehouseLocationType } | undefined;
    if (locationId) {
      const loc = (
        await client.query<{
          id: string;
          warehouse_id: string;
          code: string;
          location_type: WarehouseLocationType;
          active: boolean;
        }>(
          `SELECT id, warehouse_id, code, location_type, active
           FROM sv_data.warehouse_location
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, locationId]
        )
      ).rows[0];
      if (!loc || loc.warehouse_id !== wh.id) {
        throw new BadRequestException('Storage location does not belong to the selected warehouse');
      }
      if (!loc.active && !opts?.allowInactiveLocation) {
        throw new BadRequestException('Selected storage location is inactive');
      }
      resolvedLoc = loc;
    }

    return {
      warehouseId: wh.id,
      organizationId: wh.organization_id,
      branchId: wh.branch_id,
      warehouseCode: wh.code,
      warehouseName: wh.name,
      locationId: resolvedLoc?.id,
      locationCode: resolvedLoc?.code,
      locationType: resolvedLoc?.location_type
    };
  }

  async ensureDefaultLocation(
    client: PoolClient,
    tenantId: string,
    warehouseId: string,
    actorUserId: string
  ): Promise<WarehouseLocationDto> {
    const existing = (
      await client.query<WarehouseLocationDto>(
        `SELECT l.id, l.tenant_id, l.organization_id, l.branch_id, l.warehouse_id, w.name AS warehouse_name,
                w.code AS warehouse_code, l.code, l.name, l.zone, l.rack, l.bin, l.location_type, l.is_default,
                l.record_type_id, l.owner_user_id, l.custom_data_json, l.active, l.version, l.created_at, l.updated_at
         FROM sv_data.warehouse_location l
         JOIN sv_data.warehouse w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id
         WHERE l.tenant_id = $1 AND l.warehouse_id = $2 AND l.active = true
         ORDER BY l.is_default DESC, CASE WHEN l.location_type = 'AVAILABLE' THEN 0 ELSE 1 END, l.created_at ASC
         LIMIT 1`,
        [tenantId, warehouseId]
      )
    ).rows[0];
    if (existing) return existing;

    const wh = (
      await client.query<{ organization_id: string; branch_id: string; code: string; name: string }>(
        `SELECT organization_id, branch_id, code, name FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2`,
        [tenantId, warehouseId]
      )
    ).rows[0];
    if (!wh) {
      throw new NotFoundException('Warehouse not found');
    }

    await client.query(
      `INSERT INTO sv_data.warehouse_location (
         tenant_id, organization_id, branch_id, warehouse_id, code, normalized_code, name,
         zone, rack, bin, location_type, is_default, owner_user_id, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, 'DEFAULT', 'DEFAULT', 'Default Available Storage', 'MAIN', 'R1', 'B1', 'AVAILABLE', true, $5, $5, $5)
       ON CONFLICT (tenant_id, warehouse_id, normalized_code) DO NOTHING`,
      [tenantId, wh.organization_id, wh.branch_id, warehouseId, actorUserId]
    );

    const created = (
      await client.query<WarehouseLocationDto>(
        `SELECT l.id, l.tenant_id, l.organization_id, l.branch_id, l.warehouse_id, w.name AS warehouse_name,
                w.code AS warehouse_code, l.code, l.name, l.zone, l.rack, l.bin, l.location_type, l.is_default,
                l.record_type_id, l.owner_user_id, l.custom_data_json, l.active, l.version, l.created_at, l.updated_at
         FROM sv_data.warehouse_location l
         JOIN sv_data.warehouse w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id
         WHERE l.tenant_id = $1 AND l.warehouse_id = $2 AND l.normalized_code = 'DEFAULT'`,
        [tenantId, warehouseId]
      )
    ).rows[0];
    if (!created) {
      throw new ConflictException('Unable to resolve default storage location');
    }
    return created;
  }

  // ==================== Inventory Settings & Valuation Migration ====================

  async getOrInitSettings(client: PoolClient, tenantId: string): Promise<InventorySettingsDto> {
    await client.query(
      `INSERT INTO sv_data.inventory_settings (tenant_id)
       VALUES ($1)
       ON CONFLICT (tenant_id) DO NOTHING`,
      [tenantId]
    );
    const row = (
      await client.query<InventorySettingsDto>(
        `SELECT tenant_id, default_valuation_method, valuation_locked, allow_negative_stock,
                enforce_financial_year_opening, default_reservation_expiry_hours, near_expiry_alert_days,
                updated_by, created_at, updated_at
         FROM sv_data.inventory_settings
         WHERE tenant_id = $1`,
        [tenantId]
      )
    ).rows[0];
    if (!row) {
      throw new NotFoundException('Inventory settings missing');
    }
    return row;
  }

  async updateSettings(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    payload: {
      defaultValuationMethod?: ValuationMethod;
      allowNegativeStock?: boolean;
      enforceFinancialYearOpening?: boolean;
      defaultReservationExpiryHours?: number;
      nearExpiryAlertDays?: number;
    }
  ): Promise<InventorySettingsDto> {
    await this.getOrInitSettings(client, tenantId);
    const current = (
      await client.query<InventorySettingsDto>(
        `SELECT * FROM sv_data.inventory_settings WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
      )
    ).rows[0]!;

    if (
      payload.defaultValuationMethod !== undefined &&
      payload.defaultValuationMethod !== current.default_valuation_method
    ) {
      const postedCount = Number(
        (
          await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
             FROM sv_data.inventory_transaction
             WHERE tenant_id = $1 AND status IN ('POSTED', 'REVERSED')`,
            [tenantId]
          )
        ).rows[0]?.cnt ?? '0'
      );
      if (current.valuation_locked || postedCount > 0) {
        throw new BadRequestException(
          'Valuation method is locked because posted stock transactions exist. Use the controlled valuation migration workflow instead.'
        );
      }
    }

    const updated = (
      await client.query<InventorySettingsDto>(
        `UPDATE sv_data.inventory_settings
         SET default_valuation_method = COALESCE($2::text, default_valuation_method),
             allow_negative_stock = COALESCE($3::boolean, allow_negative_stock),
             enforce_financial_year_opening = COALESCE($4::boolean, enforce_financial_year_opening),
             default_reservation_expiry_hours = COALESCE($5::integer, default_reservation_expiry_hours),
             near_expiry_alert_days = COALESCE($6::integer, near_expiry_alert_days),
             updated_by = $7,
             updated_at = now()
         WHERE tenant_id = $1
         RETURNING tenant_id, default_valuation_method, valuation_locked, allow_negative_stock,
                   enforce_financial_year_opening, default_reservation_expiry_hours, near_expiry_alert_days,
                   updated_by, created_at, updated_at`,
        [
          tenantId,
          payload.defaultValuationMethod ?? null,
          payload.allowNegativeStock ?? null,
          payload.enforceFinancialYearOpening ?? null,
          payload.defaultReservationExpiryHours ?? null,
          payload.nearExpiryAlertDays ?? null,
          ctx.userId
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.settings.updated', 'inventory_settings', $4, $3::jsonb)`,
      [tenantId, ctx.userId, JSON.stringify({ before: current, after: updated }), tenantId]
    );

    return updated;
  }

  async migrateValuationMethod(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    targetMethod: ValuationMethod,
    reason: string
  ): Promise<{ settings: InventorySettingsDto; migratedBalances: number }> {
    const cleanReason = reason.trim();
    if (cleanReason.length < 5) {
      throw new BadRequestException('A documented migration reason (min 5 chars) is required');
    }

    await this.getOrInitSettings(client, tenantId);
    const settings = (
      await client.query<InventorySettingsDto>(
        `SELECT * FROM sv_data.inventory_settings WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
      )
    ).rows[0]!;

    if (settings.default_valuation_method === targetMethod) {
      throw new BadRequestException(`Tenant valuation method is already ${targetMethod}`);
    }

    // Lock all balances for deterministic migration reconciliation
    const balances = (
      await client.query<{
        id: string;
        organization_id: string;
        branch_id: string;
        warehouse_id: string;
        location_id: string;
        product_id: string;
        batch_id: string | null;
        sellable_qty: string;
        avg_unit_cost: string;
        valuation_total: string;
      }>(
        `SELECT id, organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
                sellable_qty::text, avg_unit_cost::text, valuation_total::text
         FROM sv_data.inventory_balance
         WHERE tenant_id = $1
         ORDER BY id ASC
         FOR UPDATE`,
        [tenantId]
      )
    ).rows;

    let migratedCount = 0;
    for (const bal of balances) {
      const sellableQty6 = parseDecimalScaled(bal.sellable_qty, 6);
      if (sellableQty6 <= 0n) continue;

      if (targetMethod === 'FIFO') {
        // Check if open FIFO cost layers already match sellable_qty cleanly; if moving from MWA without open layers, seed a synthetic opening cost layer from a baseline ledger or latest inbound ledger.
        const openLayers = (
          await client.query<{ sum_qty: string; sum_val: string }>(
            `SELECT COALESCE(SUM(remaining_qty), 0)::text AS sum_qty,
                    COALESCE(SUM(remaining_qty * unit_cost), 0)::text AS sum_val
             FROM sv_data.inventory_cost_layer
             WHERE tenant_id = $1
               AND warehouse_id = $2
               AND location_id = $3
               AND product_id = $4
               AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
               AND remaining_qty > 0`,
            [tenantId, bal.warehouse_id, bal.location_id, bal.product_id, bal.batch_id]
          )
        ).rows[0];
        const openLayerQty6 = parseDecimalScaled(openLayers?.sum_qty ?? '0', 6);
        if (openLayerQty6 !== sellableQty6) {
          // Clear open partial layers and reconstruct one consolidated carryover FIFO layer from authoritative latest ledger
          await client.query(
            `UPDATE sv_data.inventory_cost_layer
             SET remaining_qty = 0, updated_at = now()
             WHERE tenant_id = $1
               AND warehouse_id = $2
               AND location_id = $3
               AND product_id = $4
               AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
               AND remaining_qty > 0`,
            [tenantId, bal.warehouse_id, bal.location_id, bal.product_id, bal.batch_id]
          );
          const srcLedger = (
            await client.query<{ id: string }>(
              `SELECT id FROM sv_data.stock_ledger
               WHERE tenant_id = $1 AND warehouse_id = $2 AND location_id = $3 AND product_id = $4
                 AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
                 AND quantity_delta > 0
               ORDER BY posted_at DESC, created_at DESC LIMIT 1`,
              [tenantId, bal.warehouse_id, bal.location_id, bal.product_id, bal.batch_id]
            )
          ).rows[0];
          if (srcLedger) {
            await client.query(
              `INSERT INTO sv_data.inventory_cost_layer (
                 tenant_id, organization_id, branch_id, warehouse_id, location_id, product_id, batch_id,
                 source_ledger_id, original_qty, remaining_qty, unit_cost, received_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$9::numeric,$10::numeric,now())`,
              [
                tenantId,
                bal.organization_id,
                bal.branch_id,
                bal.warehouse_id,
                bal.location_id,
                bal.product_id,
                bal.batch_id,
                srcLedger.id,
                bal.sellable_qty,
                bal.avg_unit_cost
              ]
            );
          }
        }
      } else {
        // Switching FIFO -> MOVING_WEIGHTED_AVERAGE: compute exact weighted average from current valuation_total or open layers
        const openLayers = (
          await client.query<{ sum_qty: string; sum_val: string }>(
            `SELECT COALESCE(SUM(remaining_qty), 0)::text AS sum_qty,
                    COALESCE(SUM(ROUND(remaining_qty * unit_cost, 4)), 0)::text AS sum_val
             FROM sv_data.inventory_cost_layer
             WHERE tenant_id = $1
               AND warehouse_id = $2
               AND location_id = $3
               AND product_id = $4
               AND (($5::uuid IS NULL AND batch_id IS NULL) OR batch_id = $5::uuid)
               AND remaining_qty > 0`,
            [tenantId, bal.warehouse_id, bal.location_id, bal.product_id, bal.batch_id]
          )
        ).rows[0];
        const totalVal4 =
          parseDecimalScaled(openLayers?.sum_qty ?? '0', 6) === sellableQty6
            ? parseDecimalScaled(openLayers?.sum_val ?? '0', 4)
            : parseDecimalScaled(bal.valuation_total, 4);
        const newAvg4 = divideBigIntWithRounding(totalVal4 * 1_000_000n, sellableQty6, 'HALF_UP');
        await client.query(
          `UPDATE sv_data.inventory_balance
           SET avg_unit_cost = $2::numeric,
               valuation_total = $3::numeric,
               version = version + 1,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $4`,
          [
            tenantId,
            formatScaledDecimal(newAvg4, 4, 4),
            formatScaledDecimal(totalVal4, 4, 4),
            bal.id
          ]
        );
      }

      await client.query(
        `INSERT INTO sv_data.inventory_valuation_history (
           tenant_id, warehouse_id, product_id, valuation_method, event_type,
           quantity, unit_cost, total_cost, valuation_after, accounting_event_json, actor_user_id
         ) VALUES ($1,$2,$3,$4,'METHOD_MIGRATION',$5::numeric,$6::numeric,0,$7::numeric,$8::jsonb,$9)`,
        [
          tenantId,
          bal.warehouse_id,
          bal.product_id,
          targetMethod,
          bal.sellable_qty,
          bal.avg_unit_cost,
          bal.valuation_total,
          JSON.stringify({
            fromMethod: settings.default_valuation_method,
            toMethod: targetMethod,
            reason: cleanReason
          }),
          ctx.userId
        ]
      );
      migratedCount += 1;
    }

    const updatedSettings = (
      await client.query<InventorySettingsDto>(
        `UPDATE sv_data.inventory_settings
         SET default_valuation_method = $2,
             updated_by = $3,
             updated_at = now()
         WHERE tenant_id = $1
         RETURNING tenant_id, default_valuation_method, valuation_locked, allow_negative_stock,
                   enforce_financial_year_opening, default_reservation_expiry_hours, near_expiry_alert_days,
                   updated_by, created_at, updated_at`,
        [tenantId, targetMethod, ctx.userId]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.valuation.migrated', 'inventory_settings', $4, $3::jsonb)`,
      [
        tenantId,
        ctx.userId,
        JSON.stringify({
          fromMethod: settings.default_valuation_method,
          toMethod: targetMethod,
          reason: cleanReason,
          migratedBalances: migratedCount
        }),
        tenantId
      ]
    );

    return { settings: updatedSettings, migratedBalances: migratedCount };
  }

  // ==================== Warehouse Locations ====================

  async listLocations(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { warehouseId?: string; locationType?: WarehouseLocationType; activeOnly?: boolean }
  ): Promise<WarehouseLocationDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'warehouse_location', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Warehouse Location');

    const params: unknown[] = [tenantId];
    const clauses = ['l.tenant_id = $1', ...this.buildWarehouseScopeSql(ctx, params, 'l')];
    if (opts?.warehouseId) {
      params.push(opts.warehouseId);
      clauses.push(`l.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.locationType) {
      params.push(opts.locationType);
      clauses.push(`l.location_type = $${params.length}::text`);
    }
    if (opts?.activeOnly) {
      clauses.push('l.active = true');
    }

    const rows = (
      await client.query<WarehouseLocationDto>(
        `SELECT l.id, l.tenant_id, l.organization_id, l.branch_id, l.warehouse_id,
                w.name AS warehouse_name, w.code AS warehouse_code,
                l.code, l.name, l.zone, l.rack, l.bin, l.location_type, l.is_default,
                l.record_type_id, l.owner_user_id, l.custom_data_json, l.active, l.version,
                l.created_at, l.updated_at
         FROM sv_data.warehouse_location l
         JOIN sv_data.warehouse w ON w.tenant_id = l.tenant_id AND w.id = l.warehouse_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY w.code ASC, l.is_default DESC, l.code ASC`,
        params
      )
    ).rows;

    return rows.map((row) => ({
      ...row,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    }));
  }

  async createLocation(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    input: {
      warehouseId: string;
      code: string;
      name: string;
      zone?: string;
      rack?: string;
      bin?: string;
      locationType?: WarehouseLocationType;
      isDefault?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<WarehouseLocationDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'warehouse_location', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Warehouse Location');

    const wh = await this.assertWarehouseHierarchyAndScope(client, tenantId, ctx, input.warehouseId);
    const code = input.code.trim().toUpperCase();
    const nCode = normCode(code);
    const locationType: WarehouseLocationType = input.locationType ?? 'AVAILABLE';
    const makeDefault = Boolean(input.isDefault && locationType === 'AVAILABLE');

    if (input.isDefault && locationType !== 'AVAILABLE') {
      throw new BadRequestException('Only AVAILABLE locations can be marked as default warehouse storage');
    }

    const dup = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.warehouse_location
         WHERE tenant_id = $1 AND warehouse_id = $2 AND normalized_code = $3`,
        [tenantId, wh.warehouseId, nCode]
      )
    ).rows[0];
    if (dup) {
      throw new ConflictException(`Location code ${code} already exists in this warehouse`);
    }

    const { resolvedRecordTypeId, normalizedCustomData } =
      await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
        isCreate: true,
        recordTypeId: input.recordTypeId,
        suppliedCustomData: input.customData,
        mergedCoreValues: {
          code,
          name: input.name.trim(),
          warehouse_id: wh.warehouseId,
          location_type: locationType
        }
      });

    if (makeDefault) {
      await client.query(
        `UPDATE sv_data.warehouse_location
         SET is_default = false, updated_by = $3, updated_at = now()
         WHERE tenant_id = $1 AND warehouse_id = $2 AND is_default = true`,
        [tenantId, wh.warehouseId, ctx.userId]
      );
    }

    const created = (
      await client.query<WarehouseLocationDto>(
        `INSERT INTO sv_data.warehouse_location (
           tenant_id, organization_id, branch_id, warehouse_id, code, normalized_code, name,
           zone, rack, bin, location_type, is_default, record_type_id, owner_user_id, custom_data_json,
           created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$14,$14)
         RETURNING id, tenant_id, organization_id, branch_id, warehouse_id, code, name, zone, rack, bin,
                   location_type, is_default, record_type_id, owner_user_id, custom_data_json, active, version,
                   created_at, updated_at`,
        [
          tenantId,
          wh.organizationId,
          wh.branchId,
          wh.warehouseId,
          code,
          nCode,
          input.name.trim(),
          (input.zone ?? '').trim(),
          (input.rack ?? '').trim(),
          (input.bin ?? '').trim(),
          locationType,
          makeDefault,
          resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(normalizedCustomData)
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'inventory.location.created', 'warehouse_location', $3, $4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code, warehouseId: wh.warehouseId, locationType })]
    );

    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_CREATED',
      recordId: created.id,
      version: created.version,
      actorUserId: ctx.userId,
      ownerUserId: created.owner_user_id,
      beforeData: null,
      afterData: { ...created, ...normalizedCustomData },
      changedFields: ['code', 'name', 'location_type']
    });

    return {
      ...created,
      warehouse_code: wh.warehouseCode,
      warehouse_name: wh.warehouseName,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, created.custom_data_json)
    };
  }

  async updateLocation(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    locationId: string,
    input: {
      name?: string;
      zone?: string;
      rack?: string;
      bin?: string;
      locationType?: WarehouseLocationType;
      isDefault?: boolean;
      active?: boolean;
      version?: number;
      customData?: Record<string, unknown>;
    }
  ): Promise<WarehouseLocationDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'warehouse_location', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Warehouse Location');

    const existing = (
      await client.query<WarehouseLocationDto & { organization_id: string; branch_id: string }>(
        `SELECT l.id, l.tenant_id, l.organization_id, l.branch_id, l.warehouse_id,
                l.code, l.name, l.zone, l.rack, l.bin, l.location_type, l.is_default,
                l.record_type_id, l.owner_user_id, l.custom_data_json, l.active, l.version,
                l.created_at, l.updated_at
         FROM sv_data.warehouse_location l
         WHERE l.tenant_id = $1 AND l.id = $2
         FOR UPDATE`,
        [tenantId, locationId]
      )
    ).rows[0];
    if (!existing) {
      throw new NotFoundException('Warehouse location not found');
    }

    const wh = await this.assertWarehouseHierarchyAndScope(
      client,
      tenantId,
      ctx,
      existing.warehouse_id,
      existing.id,
      { allowInactiveLocation: true }
    );

    if (input.version !== undefined && input.version !== existing.version) {
      throw new ConflictException('Warehouse location was modified by another request');
    }

    const nextType = input.locationType ?? existing.location_type;
    const nextDefault = input.isDefault ?? existing.is_default;
    const nextActive = input.active ?? existing.active;

    if (nextDefault && (nextType !== 'AVAILABLE' || !nextActive)) {
      throw new BadRequestException('Default location must be active and AVAILABLE');
    }

    if (nextActive === false && existing.active) {
      const activeStock = (
        await client.query<{ qty: string }>(
          `SELECT COALESCE(SUM(on_hand_qty + in_transit_qty), 0)::text AS qty
           FROM sv_data.inventory_balance
           WHERE tenant_id = $1 AND location_id = $2`,
          [tenantId, locationId]
        )
      ).rows[0];
      if (parseDecimalScaled(activeStock?.qty ?? '0', 6) > 0n) {
        throw new ConflictException('Cannot deactivate storage location while stock or in-transit balances exist');
      }
    }

    const { normalizedCustomData } =
      await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
        isCreate: false,
        existingRecordTypeId: existing.record_type_id,
        existingCustomData: existing.custom_data_json,
        suppliedCustomData: input.customData,
        mergedCoreValues: {
          ...existing,
          name: input.name?.trim() ?? existing.name,
          location_type: nextType,
          active: nextActive
        }
      });

    if (nextDefault && !existing.is_default) {
      await client.query(
        `UPDATE sv_data.warehouse_location
         SET is_default = false, updated_by = $3, updated_at = now()
         WHERE tenant_id = $1 AND warehouse_id = $2 AND is_default = true AND id <> $4`,
        [tenantId, existing.warehouse_id, ctx.userId, locationId]
      );
    }

    const updated = (
      await client.query<WarehouseLocationDto>(
        `UPDATE sv_data.warehouse_location
         SET name = $3,
             zone = $4,
             rack = $5,
             bin = $6,
             location_type = $7,
             is_default = $8,
             active = $9,
             custom_data_json = $10::jsonb,
             version = version + 1,
             updated_by = $11,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, organization_id, branch_id, warehouse_id, code, name, zone, rack, bin,
                   location_type, is_default, record_type_id, owner_user_id, custom_data_json, active, version,
                   created_at, updated_at`,
        [
          tenantId,
          locationId,
          input.name?.trim() ?? existing.name,
          input.zone !== undefined ? input.zone.trim() : existing.zone,
          input.rack !== undefined ? input.rack.trim() : existing.rack,
          input.bin !== undefined ? input.bin.trim() : existing.bin,
          nextType,
          nextDefault,
          nextActive,
          JSON.stringify(normalizedCustomData),
          ctx.userId
        ]
      )
    ).rows[0]!;

    return {
      ...updated,
      warehouse_code: wh.warehouseCode,
      warehouse_name: wh.warehouseName,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json)
    };
  }

  // ==================== Batches, Serials & FEFO Picking ====================

  async listBatches(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { productId?: string; warehouseId?: string; nearExpiryDays?: number; expiredOnly?: boolean }
  ): Promise<StockBatchDto[]> {
    const settings = await this.getOrInitSettings(client, tenantId);
    const params: unknown[] = [tenantId];
    const whClauses = this.buildWarehouseScopeSql(ctx, params, 'b');
    let extraWhClause = '';
    if (opts?.warehouseId) {
      await this.assertWarehouseHierarchyAndScope(client, tenantId, ctx, opts.warehouseId);
      params.push(opts.warehouseId);
      extraWhClause = `AND b.warehouse_id = $${params.length}::uuid`;
    }

    const batchClauses = ['sb.tenant_id = $1'];
    if (opts?.productId) {
      params.push(opts.productId);
      batchClauses.push(`sb.product_id = $${params.length}::uuid`);
    }
    if (opts?.expiredOnly) {
      batchClauses.push(`(sb.status = 'EXPIRED' OR (sb.expiry_date IS NOT NULL AND sb.expiry_date < CURRENT_DATE))`);
    } else if (opts?.nearExpiryDays !== undefined) {
      const alertDays = Math.max(1, Math.min(opts.nearExpiryDays ?? settings.near_expiry_alert_days, 3650));
      params.push(alertDays);
      batchClauses.push(
        `sb.expiry_date IS NOT NULL AND sb.expiry_date >= CURRENT_DATE AND sb.expiry_date <= CURRENT_DATE + ($${params.length}::int * INTERVAL '1 day')`
      );
    }

    return (
      await client.query<StockBatchDto>(
        `SELECT sb.id, sb.tenant_id, sb.product_id, p.product_code, p.name AS product_name,
                sb.batch_number, sb.manufacturing_date::text, sb.expiry_date::text, sb.status, sb.notes,
                COALESCE(SUM(b.available_qty), 0)::text AS available_qty,
                COALESCE(SUM(b.on_hand_qty), 0)::text AS on_hand_qty,
                sb.created_at, sb.updated_at
         FROM sv_data.stock_batch sb
         JOIN sv_data.product p ON p.tenant_id = sb.tenant_id AND p.id = sb.product_id
         LEFT JOIN sv_data.inventory_balance b ON b.tenant_id = sb.tenant_id AND b.batch_id = sb.id
           ${whClauses.length > 0 ? 'AND ' + whClauses.join(' AND ') : ''} ${extraWhClause}
         WHERE ${batchClauses.join(' AND ')}
         GROUP BY sb.id, p.product_code, p.name
         ORDER BY sb.expiry_date ASC NULLS LAST, sb.created_at ASC`,
        params
      )
    ).rows;
  }

  async recommendFefoBatches(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    params: { warehouseId: string; productId: string; requiredQty: string }
  ): Promise<Array<{
    batch_id: string | null;
    batch_number: string | null;
    location_id: string;
    location_code: string;
    expiry_date: string | null;
    available_qty: string;
    recommended_pick_qty: string;
  }>> {
    await this.assertWarehouseHierarchyAndScope(client, tenantId, ctx, params.warehouseId);
    const need6 = parseDecimalScaled(params.requiredQty, 6);
    if (need6 <= 0n) {
      throw new BadRequestException('Required quantity must be positive');
    }

    const candidates = (
      await client.query<{
        batch_id: string | null;
        batch_number: string | null;
        location_id: string;
        location_code: string;
        expiry_date: string | null;
        available_qty: string;
      }>(
        `SELECT b.batch_id, sb.batch_number, b.location_id, l.code AS location_code,
                sb.expiry_date::text AS expiry_date, b.available_qty::text AS available_qty
         FROM sv_data.inventory_balance b
         JOIN sv_data.warehouse_location l ON l.tenant_id = b.tenant_id AND l.id = b.location_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = b.tenant_id AND sb.id = b.batch_id
         WHERE b.tenant_id = $1
           AND b.warehouse_id = $2
           AND b.product_id = $3
           AND b.available_qty > 0
           AND l.active = true
           AND l.location_type = 'AVAILABLE'
           AND (sb.id IS NULL OR (sb.status = 'ACTIVE' AND (sb.expiry_date IS NULL OR sb.expiry_date >= CURRENT_DATE)))
         ORDER BY sb.expiry_date ASC NULLS LAST, b.created_at ASC`,
        [tenantId, params.warehouseId, params.productId]
      )
    ).rows;

    let rem6 = need6;
    const plan: Array<{
      batch_id: string | null;
      batch_number: string | null;
      location_id: string;
      location_code: string;
      expiry_date: string | null;
      available_qty: string;
      recommended_pick_qty: string;
    }> = [];

    for (const c of candidates) {
      if (rem6 <= 0n) break;
      const avail6 = parseDecimalScaled(c.available_qty, 6);
      if (avail6 <= 0n) continue;
      const take6 = rem6 < avail6 ? rem6 : avail6;
      plan.push({
        ...c,
        recommended_pick_qty: formatScaledDecimal(take6, 6, 6)
      });
      rem6 -= take6;
    }

    return plan;
  }

  async listSerials(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { productId?: string; warehouseId?: string; status?: string; search?: string }
  ): Promise<StockSerialDto[]> {
    const showCost = this.canViewCosts(ctx);
    const params: unknown[] = [tenantId];
    const clauses = ['s.tenant_id = $1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length > 0) {
        params.push(ctx.allowedOrganizations);
        clauses.push(`(s.organization_id IS NULL OR s.organization_id = ANY($${params.length}::uuid[]))`);
      }
      if (ctx.allowedBranches.length > 0) {
        params.push(ctx.allowedBranches);
        clauses.push(`(s.branch_id IS NULL OR s.branch_id = ANY($${params.length}::uuid[]))`);
      }
      if (ctx.allowedWarehouses.length > 0) {
        params.push(ctx.allowedWarehouses);
        clauses.push(`(s.warehouse_id IS NULL OR s.warehouse_id = ANY($${params.length}::uuid[]))`);
      }
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`s.product_id = $${params.length}::uuid`);
    }
    if (opts?.warehouseId) {
      await this.assertWarehouseHierarchyAndScope(client, tenantId, ctx, opts.warehouseId);
      params.push(opts.warehouseId);
      clauses.push(`s.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.status) {
      params.push(opts.status);
      clauses.push(`s.status = $${params.length}::text`);
    }
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      clauses.push(`(s.serial_number ILIKE $${params.length} OR p.name ILIKE $${params.length} OR p.product_code ILIKE $${params.length})`);
    }

    const rows = (
      await client.query<StockSerialDto>(
        `SELECT s.id, s.tenant_id, s.product_id, p.product_code, p.name AS product_name,
                s.serial_number, s.organization_id, s.branch_id, s.warehouse_id, w.name AS warehouse_name,
                s.location_id, l.code AS location_code, s.batch_id, sb.batch_number, s.status,
                s.unit_cost::text AS unit_cost, s.reservation_id, s.last_transaction_id,
                s.version, s.created_at, s.updated_at
         FROM sv_data.stock_serial s
         JOIN sv_data.product p ON p.tenant_id = s.tenant_id AND p.id = s.product_id
         LEFT JOIN sv_data.warehouse w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
         LEFT JOIN sv_data.warehouse_location l ON l.tenant_id = s.tenant_id AND l.id = s.location_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = s.tenant_id AND sb.id = s.batch_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY s.updated_at DESC
         LIMIT 250`,
        params
      )
    ).rows;

    return rows.map((r) => ({
      ...r,
      unit_cost: showCost ? r.unit_cost : null
    }));
  }

  async getSerialHistory(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    serialId: string
  ): Promise<StockSerialHistoryDto[]> {
    const serial = (
      await client.query<{ id: string; warehouse_id: string | null }>(
        `SELECT id, warehouse_id FROM sv_data.stock_serial WHERE tenant_id = $1 AND id = $2`,
        [tenantId, serialId]
      )
    ).rows[0];
    if (!serial) {
      throw new NotFoundException('Stock serial not found');
    }
    if (serial.warehouse_id && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedWarehouses.length > 0) {
      if (!ctx.allowedWarehouses.includes(serial.warehouse_id)) {
        throw new ForbiddenException('Access denied for serial warehouse scope');
      }
    }

    return (
      await client.query<StockSerialHistoryDto>(
        `SELECT h.id, h.tenant_id, h.serial_id, s.serial_number, h.product_id, h.ledger_id,
                h.transaction_id, t.transaction_number,
                h.from_warehouse_id, h.from_location_id, h.to_warehouse_id, h.to_location_id,
                h.from_status, h.to_status, h.actor_user_id, h.created_at
         FROM sv_data.stock_serial_history h
         JOIN sv_data.stock_serial s ON s.tenant_id = h.tenant_id AND s.id = h.serial_id
         JOIN sv_data.inventory_transaction t ON t.tenant_id = h.tenant_id AND t.id = h.transaction_id
         WHERE h.tenant_id = $1 AND h.serial_id = $2
         ORDER BY h.created_at ASC`,
        [tenantId, serialId]
      )
    ).rows;
  }

  // ==================== Real-Time Balances & Product Summary ====================

  async listBalances(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: {
      warehouseId?: string;
      locationId?: string;
      productId?: string;
      search?: string;
      lowStockOnly?: boolean;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ items: InventoryBalanceDto[]; total: number; cost_visible: boolean }> {
    const showCost = this.canViewCosts(ctx);
    const params: unknown[] = [tenantId];
    const clauses = ['b.tenant_id = $1', ...this.buildWarehouseScopeSql(ctx, params, 'b')];

    if (opts?.warehouseId) {
      await this.assertWarehouseHierarchyAndScope(client, tenantId, ctx, opts.warehouseId);
      params.push(opts.warehouseId);
      clauses.push(`b.warehouse_id = $${params.length}::uuid`);
    }
    if (opts?.locationId) {
      params.push(opts.locationId);
      clauses.push(`b.location_id = $${params.length}::uuid`);
    }
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`b.product_id = $${params.length}::uuid`);
    }
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      clauses.push(`(p.product_code ILIKE $${params.length} OR p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`);
    }
    if (opts?.lowStockOnly) {
      clauses.push(`(b.available_qty <= 0 OR (p.min_stock_level > 0 AND b.available_qty <= p.min_stock_level) OR (p.reorder_level > 0 AND b.available_qty <= p.reorder_level))`);
    }

    const total = Number(
      (
        await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM sv_data.inventory_balance b
           JOIN sv_data.product p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
           WHERE ${clauses.join(' AND ')}`,
          params
        )
      ).rows[0]?.cnt ?? '0'
    );

    const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 500);
    const offset = Math.max(opts?.offset ?? 0, 0);
    params.push(limit, offset);

    const rows = (
      await client.query<
        InventoryBalanceDto & { min_stock_level: string; reorder_level: string; max_stock_level: string | null }
      >(
        `SELECT b.id, b.tenant_id, b.organization_id, b.branch_id, b.warehouse_id,
                w.code AS warehouse_code, w.name AS warehouse_name,
                b.location_id, l.code AS location_code, l.name AS location_name, l.location_type,
                b.product_id, p.product_code, p.name AS product_name,
                u.code AS base_uom_code,
                b.batch_id, sb.batch_number, sb.expiry_date::text AS batch_expiry_date,
                b.sellable_qty::text, b.reserved_qty::text, b.available_qty::text,
                b.damaged_qty::text, b.expired_qty::text, b.quarantined_qty::text,
                b.on_hand_qty::text, b.in_transit_qty::text,
                b.avg_unit_cost::text, b.valuation_total::text, b.last_movement_at,
                p.min_stock_level::text, p.reorder_level::text, p.max_stock_level::text
         FROM sv_data.inventory_balance b
         JOIN sv_data.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
         JOIN sv_data.warehouse_location l ON l.tenant_id = b.tenant_id AND l.id = b.location_id
         JOIN sv_data.product p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
         JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
         LEFT JOIN sv_data.stock_batch sb ON sb.tenant_id = b.tenant_id AND sb.id = b.batch_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY p.product_code ASC, w.code ASC, l.code ASC
         LIMIT $${params.length - 1}::int OFFSET $${params.length}::int`,
        params
      )
    ).rows;

    const items: InventoryBalanceDto[] = rows.map((r) => {
      const status: StockAlertStatus = classifyStockLevel({
        availableQty: r.available_qty,
        minStockLevel: r.min_stock_level,
        reorderLevel: r.reorder_level,
        maxStockLevel: r.max_stock_level
      });
      return {
        id: r.id,
        tenant_id: r.tenant_id,
        organization_id: r.organization_id,
        branch_id: r.branch_id,
        warehouse_id: r.warehouse_id,
        warehouse_code: r.warehouse_code,
        warehouse_name: r.warehouse_name,
        location_id: r.location_id,
        location_code: r.location_code,
        location_name: r.location_name,
        location_type: r.location_type,
        product_id: r.product_id,
        product_code: r.product_code,
        product_name: r.product_name,
        base_uom_code: r.base_uom_code,
        batch_id: r.batch_id,
        batch_number: r.batch_number,
        batch_expiry_date: r.batch_expiry_date,
        sellable_qty: r.sellable_qty,
        reserved_qty: r.reserved_qty,
        available_qty: r.available_qty,
        damaged_qty: r.damaged_qty,
        expired_qty: r.expired_qty,
        quarantined_qty: r.quarantined_qty,
        on_hand_qty: r.on_hand_qty,
        in_transit_qty: r.in_transit_qty,
        avg_unit_cost: showCost ? r.avg_unit_cost : null,
        valuation_total: showCost ? r.valuation_total : null,
        last_movement_at: r.last_movement_at,
        stock_status: status
      };
    });

    return { items, total, cost_visible: showCost };
  }

  async getProductStockSummary(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string
  ): Promise<{
    product_id: string;
    base_uom_id: string;
    base_uom_code: string;
    total_sellable_qty: string;
    total_reserved_qty: string;
    total_available_qty: string;
    total_damaged_qty: string;
    total_expired_qty: string;
    total_quarantined_qty: string;
    total_on_hand_qty: string;
    total_in_transit_qty: string;
    total_valuation: string | null;
    stock_status: StockAlertStatus;
    alternate_equivalents: Array<{ uom_id: string; uom_code: string; converted_available_qty: string }>;
    by_warehouse: InventoryBalanceDto[];
  }> {
    const showCost = this.canViewCosts(ctx);
    const prod = (
      await client.query<{
        id: string;
        base_uom_id: string;
        base_uom_code: string;
        decimal_allowed: boolean;
        decimal_places: number;
        min_stock_level: string;
        reorder_level: string;
        max_stock_level: string | null;
      }>(
        `SELECT p.id, p.base_uom_id, u.code AS base_uom_code, u.decimal_allowed, u.decimal_places,
                p.min_stock_level::text, p.reorder_level::text, p.max_stock_level::text
         FROM sv_data.product p
         JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
         WHERE p.tenant_id = $1 AND p.id = $2`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!prod) {
      throw new NotFoundException('Product not found');
    }

    const { items } = await this.listBalances(client, tenantId, ctx, { productId, limit: 500 });
    let sell6 = 0n;
    let res6 = 0n;
    let avail6 = 0n;
    let dmg6 = 0n;
    let exp6 = 0n;
    let q6 = 0n;
    let onHand6 = 0n;
    let transit6 = 0n;
    let val4 = 0n;

    for (const row of items) {
      sell6 += parseDecimalScaled(row.sellable_qty, 6);
      res6 += parseDecimalScaled(row.reserved_qty, 6);
      avail6 += parseDecimalScaled(row.available_qty, 6);
      dmg6 += parseDecimalScaled(row.damaged_qty, 6);
      exp6 += parseDecimalScaled(row.expired_qty, 6);
      q6 += parseDecimalScaled(row.quarantined_qty, 6);
      onHand6 += parseDecimalScaled(row.on_hand_qty, 6);
      transit6 += parseDecimalScaled(row.in_transit_qty, 6);
      if (showCost && row.valuation_total !== null) {
        val4 += parseDecimalScaled(row.valuation_total, 4);
      }
    }

    const altUoms = (
      await client.query<{
        uom_id: string;
        uom_code: string;
        decimal_allowed: boolean;
        decimal_places: number;
        factor_to_base: string;
      }>(
        `SELECT pu.uom_id, u.code AS uom_code, u.decimal_allowed, u.decimal_places, pu.conversion_factor::text AS factor_to_base
         FROM sv_data.product_uom pu
         JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
         WHERE pu.tenant_id = $1 AND pu.product_id = $2 AND pu.active = true`,
        [tenantId, productId]
      )
    ).rows;

    const totalAvailStr = formatScaledDecimal(avail6, 6, 6);
    const alternateEquivalents: Array<{ uom_id: string; uom_code: string; converted_available_qty: string }> = [];
    if (avail6 > 0n) {
      for (const alt of altUoms) {
        try {
          const conv = convertUomQuantityExact({
            quantity: totalAvailStr,
            fromConversionFactorToBase: '1',
            toConversionFactorToBase: alt.factor_to_base,
            toDecimalAllowed: alt.decimal_allowed,
            toDecimalPlaces: alt.decimal_places,
            fromDecimalAllowed: true,
            fromDecimalPlaces: 6,
            fromUomCode: prod.base_uom_code,
            toUomCode: alt.uom_code
          });
          alternateEquivalents.push({
            uom_id: alt.uom_id,
            uom_code: alt.uom_code,
            converted_available_qty: conv.convertedQuantity
          });
        } catch {
          // If total base stock doesn't divide evenly into an integer alternate UOM (e.g., 7 PCS vs integer Case of 12), omit invalid fractional display.
        }
      }
    }

    const stockStatus = classifyStockLevel({
      availableQty: totalAvailStr,
      minStockLevel: prod.min_stock_level,
      reorderLevel: prod.reorder_level,
      maxStockLevel: prod.max_stock_level
    });

    return {
      product_id: productId,
      base_uom_id: prod.base_uom_id,
      base_uom_code: prod.base_uom_code,
      total_sellable_qty: formatScaledDecimal(sell6, 6, 6),
      total_reserved_qty: formatScaledDecimal(res6, 6, 6),
      total_available_qty: totalAvailStr,
      total_damaged_qty: formatScaledDecimal(dmg6, 6, 6),
      total_expired_qty: formatScaledDecimal(exp6, 6, 6),
      total_quarantined_qty: formatScaledDecimal(q6, 6, 6),
      total_on_hand_qty: formatScaledDecimal(onHand6, 6, 6),
      total_in_transit_qty: formatScaledDecimal(transit6, 6, 6),
      total_valuation: showCost ? formatScaledDecimal(val4, 4, 4) : null,
      stock_status: stockStatus,
      alternate_equivalents: alternateEquivalents,
      by_warehouse: items
    };
  }
}
