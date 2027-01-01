import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  maskSensitiveBankAccount,
  parseDecimalScaled,
  validateIndianGstinAndPan,
  type AddressType,
  type CustomerAddressDto,
  type CustomerDto,
  type CustomerOutletType,
  type CustomerType,
  type SupplierDto,
  type SupplierProductDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from './standard-object-adapter.service.js';

function normCode(val: string): string {
  return val.trim().toUpperCase().replace(/\s+/g, '_');
}

function normName(val: string): string {
  return val.trim().toLowerCase().replace(/\s+/g, ' ');
}

@Injectable()
export class MasterDataPartyService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  // ==================== Customer Master ====================

  private sanitizeCustomerForFls(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>,
    row: CustomerDto
  ): CustomerDto {
    const read = (field: string) => this.adapter.isCoreFieldReadable(ctx, meta.flsMap, field);
    return {
      ...row,
      mobile: read('mobile') ? row.mobile : null,
      email: read('email') ? row.email : null,
      gstin: read('gstin') ? row.gstin : null,
      pan: read('pan') ? row.pan : null,
      credit_limit: read('credit_limit') ? row.credit_limit : null,
      assigned_price_book_id: read('assigned_price_book_id') ? row.assigned_price_book_id : null,
      assigned_price_book_name: read('assigned_price_book_id') ? row.assigned_price_book_name : null,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    };
  }

  async listCustomers(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: {
      search?: string;
      customerType?: CustomerType;
      outletType?: CustomerOutletType;
      territoryId?: string;
      routeId?: string;
      beatPlanId?: string;
      salesRepUserId?: string;
      organizationId?: string;
      branchId?: string;
      activeOnly?: boolean;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ items: CustomerDto[]; total: number }> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Customer');

    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates(ctx, params)];
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.customerType) {
      params.push(opts.customerType);
      clauses.push(`r.customer_type = $${params.length}`);
    }
    if (opts?.outletType) {
      params.push(opts.outletType);
      clauses.push(`r.outlet_type = $${params.length}`);
    }
    if (opts?.organizationId) {
      params.push(opts.organizationId);
      clauses.push(`(r.organization_id IS NULL OR r.organization_id = $${params.length})`);
    }
    if (opts?.branchId) {
      params.push(opts.branchId);
      clauses.push(`(r.branch_id IS NULL OR r.branch_id = $${params.length})`);
    }
    if (opts?.routeId) {
      params.push(opts.routeId);
      clauses.push(
        `EXISTS (SELECT 1 FROM sv_data.distribution_route_stop rs
                 JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (rs.tenant_id, rs.route_id)
                 WHERE rs.tenant_id = r.tenant_id AND rs.customer_id = r.id
                   AND rs.active AND rt.active AND rt.id = $${params.length})`
      );
    }
    if (opts?.territoryId) {
      params.push(opts.territoryId);
      clauses.push(
        `EXISTS (SELECT 1 FROM sv_data.distribution_route_stop rs
                 JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (rs.tenant_id, rs.route_id)
                 JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (rt.tenant_id, rt.territory_id)
                 WHERE rs.tenant_id = r.tenant_id AND rs.customer_id = r.id
                   AND rs.active AND rt.active AND tr.active AND tr.id = $${params.length})`
      );
    }
    if (opts?.beatPlanId) {
      params.push(opts.beatPlanId);
      clauses.push(
        `EXISTS (SELECT 1 FROM sv_data.distribution_beat_plan bp
                 WHERE bp.tenant_id = r.tenant_id AND bp.id = $${params.length} AND bp.status <> 'CANCELLED'
                   AND (
                     EXISTS (SELECT 1 FROM sv_data.distribution_route_stop rs
                             WHERE rs.tenant_id = r.tenant_id AND rs.route_id = bp.route_id
                               AND rs.customer_id = r.id AND rs.active)
                     OR EXISTS (SELECT 1 FROM sv_data.distribution_outlet_visit ov
                                JOIN sv_data.distribution_route_stop s2 ON (s2.tenant_id, s2.id) = (ov.tenant_id, ov.stop_id)
                                WHERE ov.tenant_id = r.tenant_id AND ov.plan_id = bp.id AND s2.customer_id = r.id)
                   ))`
      );
    }
    if (opts?.salesRepUserId) {
      params.push(opts.salesRepUserId);
      clauses.push(
        `EXISTS (SELECT 1 FROM sv_data.distribution_route_stop rs
                 JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (rs.tenant_id, rs.route_id)
                 WHERE rs.tenant_id = r.tenant_id AND rs.customer_id = r.id AND rs.active AND rt.active
                   AND (
                     rt.assigned_user_id = $${params.length}
                     OR EXISTS (
                       SELECT 1 FROM sv_data.distribution_sales_force_assignment sfa
                       WHERE sfa.tenant_id = r.tenant_id AND sfa.territory_id = rt.territory_id
                         AND sfa.user_id = $${params.length}
                         AND sfa.effective_from <= current_date
                         AND (sfa.effective_to IS NULL OR sfa.effective_to >= current_date)
                     )
                     OR EXISTS (
                       SELECT 1 FROM sv_data.distribution_beat_plan bp
                       WHERE bp.tenant_id = r.tenant_id AND bp.route_id = rt.id
                         AND bp.representative_user_id = $${params.length} AND bp.status <> 'CANCELLED'
                     )
                   ))`
      );
    }
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      const pIdx = params.length;
      clauses.push(
        `(r.name ILIKE $${pIdx} OR r.customer_code ILIKE $${pIdx} OR COALESCE(r.mobile,'') ILIKE $${pIdx} OR COALESCE(r.gstin,'') ILIKE $${pIdx})`
      );
    }
    const whereSql = clauses.join(' AND ');
    const total = Number(
      (await client.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM sv_data.customer r WHERE ${whereSql}`, params)).rows[0]
        ?.cnt ?? '0'
    );
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
    const offset = Math.max(opts?.offset ?? 0, 0);

    const rows = (
      await client.query<CustomerDto>(
        `SELECT r.id, r.tenant_id, r.customer_code, r.name, r.customer_type, r.outlet_type,
                r.parent_distributor_id,
                geo.primary_territory_id, geo.primary_territory_name,
                geo.primary_route_id, geo.primary_route_name, geo.primary_sales_rep_user_id,
                r.contact_person, r.mobile, r.email, r.gstin, r.pan,
                r.credit_limit::text, r.credit_period_days, r.payment_terms,
                r.assigned_price_book_id, pb.name AS assigned_price_book_name,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.customer r
         LEFT JOIN sv_data.price_book pb ON pb.tenant_id = r.tenant_id AND pb.id = r.assigned_price_book_id
         LEFT JOIN LATERAL (
           SELECT rt.id AS primary_route_id, rt.name AS primary_route_name,
                  tr.id AS primary_territory_id, tr.name AS primary_territory_name,
                  COALESCE(rt.assigned_user_id, (
                    SELECT sfa.user_id FROM sv_data.distribution_sales_force_assignment sfa
                    WHERE sfa.tenant_id = r.tenant_id AND sfa.territory_id = tr.id
                      AND sfa.effective_from <= current_date
                      AND (sfa.effective_to IS NULL OR sfa.effective_to >= current_date)
                    ORDER BY sfa.effective_from DESC LIMIT 1
                  )) AS primary_sales_rep_user_id
           FROM sv_data.distribution_route_stop rs
           JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (rs.tenant_id, rs.route_id) AND rt.active
           JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (rt.tenant_id, rt.territory_id) AND tr.active
           WHERE rs.tenant_id = r.tenant_id AND rs.customer_id = r.id AND rs.active
           ORDER BY rt.code ASC, rs.stop_sequence ASC
           LIMIT 1
         ) geo ON true
         WHERE ${whereSql}
         ORDER BY r.updated_at DESC, r.name ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      )
    ).rows;

    return {
      items: rows.map((row) => this.sanitizeCustomerForFls(ctx, meta, row)),
      total
    };
  }

  async getCustomer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    customerId: string
  ): Promise<CustomerDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Customer');
    const row = (
      await client.query<CustomerDto>(
        `SELECT r.id, r.tenant_id, r.customer_code, r.name, r.customer_type, r.outlet_type,
                r.parent_distributor_id,
                geo.primary_territory_id, geo.primary_territory_name,
                geo.primary_route_id, geo.primary_route_name, geo.primary_sales_rep_user_id,
                r.contact_person, r.mobile, r.email, r.gstin, r.pan,
                r.credit_limit::text, r.credit_period_days, r.payment_terms,
                r.assigned_price_book_id, pb.name AS assigned_price_book_name,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.customer r
         LEFT JOIN sv_data.price_book pb ON pb.tenant_id = r.tenant_id AND pb.id = r.assigned_price_book_id
         LEFT JOIN LATERAL (
           SELECT rt.id AS primary_route_id, rt.name AS primary_route_name,
                  tr.id AS primary_territory_id, tr.name AS primary_territory_name,
                  COALESCE(rt.assigned_user_id, (
                    SELECT sfa.user_id FROM sv_data.distribution_sales_force_assignment sfa
                    WHERE sfa.tenant_id = r.tenant_id AND sfa.territory_id = tr.id
                      AND sfa.effective_from <= current_date
                      AND (sfa.effective_to IS NULL OR sfa.effective_to >= current_date)
                    ORDER BY sfa.effective_from DESC LIMIT 1
                  )) AS primary_sales_rep_user_id
           FROM sv_data.distribution_route_stop rs
           JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (rs.tenant_id, rs.route_id) AND rt.active
           JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (rt.tenant_id, rt.territory_id) AND tr.active
           WHERE rs.tenant_id = r.tenant_id AND rs.customer_id = r.id AND rs.active
           ORDER BY rt.code ASC, rs.stop_sequence ASC
           LIMIT 1
         ) geo ON true
         WHERE r.tenant_id = $1 AND r.id = $2`,
        [tenantId, customerId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Customer not found');
    this.adapter.assertRecordScope(ctx, row);

    const addresses = (
      await client.query<CustomerAddressDto>(
        `SELECT id, tenant_id, customer_id, address_type, label, line1, line2, city, state, state_code,
                postal_code, country, is_default, active, created_at, updated_at
         FROM sv_data.customer_address
         WHERE tenant_id = $1 AND customer_id = $2 AND active = true
         ORDER BY address_type ASC, is_default DESC, created_at ASC`,
        [tenantId, customerId]
      )
    ).rows;

    return {
      ...this.sanitizeCustomerForFls(ctx, meta, row),
      addresses
    };
  }

  private async validateCustomerRefsAndHierarchy(
    client: PoolClient,
    tenantId: string,
    customerId: string | null,
    data: { parentDistributorId?: string | null; assignedPriceBookId?: string | null; gstin?: string | null; pan?: string | null; creditLimit?: string }
  ): Promise<{ gstin: string | null; pan: string | null }> {
    const gp = validateIndianGstinAndPan(data.gstin, data.pan);
    if (!gp.valid) throw new BadRequestException(gp.error ?? 'Invalid GSTIN or PAN');

    if (data.creditLimit !== undefined) {
      const lim = parseDecimalScaled(data.creditLimit, 2);
      if (lim < 0n) throw new BadRequestException('creditLimit cannot be negative');
    }

    if (data.assignedPriceBookId) {
      const pb = (
        await client.query<{ archived: boolean }>(
          `SELECT archived FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.assignedPriceBookId]
        )
      ).rows[0];
      if (!pb || pb.archived) throw new BadRequestException('Assigned price book does not exist or is archived');
    }

    if (data.parentDistributorId) {
      if (customerId && data.parentDistributorId === customerId) {
        throw new BadRequestException('Customer cannot reference itself as parent distributor');
      }
      const dist = (
        await client.query<{ customer_type: string; archived: boolean }>(
          `SELECT customer_type, archived FROM sv_data.customer WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.parentDistributorId]
        )
      ).rows[0];
      if (!dist || dist.archived || dist.customer_type !== 'DISTRIBUTOR') {
        throw new BadRequestException('parentDistributorId must reference an active DISTRIBUTOR customer');
      }
    }

    return { gstin: gp.normalizedGstin, pan: gp.normalizedPan };
  }

  async createCustomer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      customerCode: string;
      name: string;
      customerType?: CustomerType;
      outletType?: CustomerOutletType | null;
      parentDistributorId?: string | null;
      contactPerson?: string;
      mobile?: string | null;
      email?: string | null;
      gstin?: string | null;
      pan?: string | null;
      creditLimit?: string;
      creditPeriodDays?: number;
      paymentTerms?: string;
      assignedPriceBookId?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
      billingAddress?: {
        label?: string;
        line1: string;
        line2?: string;
        city?: string;
        state?: string;
        stateCode?: string | null;
        postalCode?: string;
        country?: string;
      };
      shippingAddresses?: Array<{
        label?: string;
        line1: string;
        line2?: string;
        city?: string;
        state?: string;
        stateCode?: string | null;
        postalCode?: string;
        country?: string;
        isDefault?: boolean;
      }>;
    }
  ): Promise<CustomerDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Customer');

    const touchedCore = ['customer_code', 'name']
      .concat(data.gstin !== undefined ? ['gstin'] : [])
      .concat(data.pan !== undefined ? ['pan'] : [])
      .concat(data.creditLimit !== undefined ? ['credit_limit'] : [])
      .concat(data.assignedPriceBookId !== undefined ? ['assigned_price_book_id'] : []);
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, touchedCore);

    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });

    const nCode = normCode(data.customerCode);
    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.customer WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [tenantId, nCode]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Customer code '${nCode}' already exists`);

    const { gstin, pan } = await this.validateCustomerRefsAndHierarchy(client, tenantId, null, {
      parentDistributorId: data.parentDistributorId,
      assignedPriceBookId: data.assignedPriceBookId,
      gstin: data.gstin,
      pan: data.pan,
      creditLimit: data.creditLimit
    });

    const cType: CustomerType = data.customerType ?? 'RETAILER';
    const creditLimit = data.creditLimit ?? '0.00';

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: {
        customer_code: nCode,
        name: data.name.trim(),
        customer_type: cType,
        credit_limit: Number(creditLimit)
      }
    });

    const created = (
      await client.query<CustomerDto>(
        `INSERT INTO sv_data.customer (
           tenant_id, customer_code, normalized_code, name, normalized_name, customer_type, outlet_type,
           parent_distributor_id, contact_person, mobile, email, gstin, pan,
           credit_limit, credit_period_days, payment_terms, assigned_price_book_id,
           organization_id, branch_id, record_type_id, owner_user_id, custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$21,$21)
         RETURNING id, tenant_id, customer_code, name, customer_type, outlet_type, parent_distributor_id,
                   contact_person, mobile, email, gstin, pan, credit_limit::text,
                   credit_period_days, payment_terms, assigned_price_book_id,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.customerCode.trim(),
          nCode,
          data.name.trim(),
          normName(data.name),
          cType,
          data.outletType ?? null,
          data.parentDistributorId ?? null,
          data.contactPerson?.trim() ?? '',
          data.mobile?.trim() || null,
          data.email?.trim() || null,
          gstin,
          pan,
          creditLimit,
          data.creditPeriodDays ?? 0,
          data.paymentTerms?.trim() ?? '',
          data.assignedPriceBookId ?? null,
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData)
        ]
      )
    ).rows[0]!;

    if (data.billingAddress) {
      await client.query(
        `INSERT INTO sv_data.customer_address (
           tenant_id, customer_id, address_type, label, line1, line2, city, state, state_code, postal_code, country, is_default
         ) VALUES ($1,$2,'BILLING',$3,$4,$5,$6,$7,$8,$9,$10,true)`,
        [
          tenantId,
          created.id,
          data.billingAddress.label?.trim() || 'Billing Address',
          data.billingAddress.line1.trim(),
          data.billingAddress.line2?.trim() ?? '',
          data.billingAddress.city?.trim() ?? '',
          data.billingAddress.state?.trim() ?? '',
          data.billingAddress.stateCode?.trim() || null,
          data.billingAddress.postalCode?.trim() ?? '',
          (data.billingAddress.country?.trim() || 'IN').toUpperCase().slice(0, 2)
        ]
      );
    }

    if (data.shippingAddresses?.length) {
      let hasDef = false;
      for (const [idx, sa] of data.shippingAddresses.entries()) {
        const isDef = !hasDef && (sa.isDefault ?? idx === 0);
        if (isDef) hasDef = true;
        await client.query(
          `INSERT INTO sv_data.customer_address (
             tenant_id, customer_id, address_type, label, line1, line2, city, state, state_code, postal_code, country, is_default
           ) VALUES ($1,$2,'SHIPPING',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            tenantId,
            created.id,
            sa.label?.trim() || `Shipping ${idx + 1}`,
            sa.line1.trim(),
            sa.line2?.trim() ?? '',
            sa.city?.trim() ?? '',
            sa.state?.trim() ?? '',
            sa.stateCode?.trim() || null,
            sa.postalCode?.trim() ?? '',
            (sa.country?.trim() || 'IN').toUpperCase().slice(0, 2),
            isDef
          ]
        );
      }
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'CUSTOMER_CREATED','customer',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.customer_code, name: created.name })]
    );
    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_CREATED',
      recordId: created.id,
      version: created.version,
      actorUserId: ctx.userId,
      ownerUserId: created.owner_user_id,
      beforeData: null,
      afterData: { name: created.name, customer_code: created.customer_code, ...customPrepared.normalizedCustomData },
      changedFields: touchedCore
    });

    return this.getCustomer(client, tenantId, ctx, created.id);
  }

  async updateCustomer(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    customerId: string,
    data: {
      version: number;
      customerCode?: string;
      name?: string;
      customerType?: CustomerType;
      outletType?: CustomerOutletType | null;
      parentDistributorId?: string | null;
      contactPerson?: string;
      mobile?: string | null;
      email?: string | null;
      gstin?: string | null;
      pan?: string | null;
      creditLimit?: string;
      creditPeriodDays?: number;
      paymentTerms?: string;
      assignedPriceBookId?: string | null;
      active?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<CustomerDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Customer');
    const existing = (
      await client.query<CustomerDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.customer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, customerId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Customer not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }

    const touchedCore: string[] = [];
    if (data.gstin !== undefined) touchedCore.push('gstin');
    if (data.pan !== undefined) touchedCore.push('pan');
    if (data.creditLimit !== undefined) touchedCore.push('credit_limit');
    if (data.assignedPriceBookId !== undefined) touchedCore.push('assigned_price_book_id');
    if (data.mobile !== undefined) touchedCore.push('mobile');
    if (data.email !== undefined) touchedCore.push('email');
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, touchedCore);

    const nextCode = data.customerCode !== undefined ? data.customerCode.trim() : existing.customer_code;
    const nCode = normCode(nextCode);
    if (nCode !== existing.normalized_code) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.customer WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, nCode, customerId]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Customer code '${nCode}' already exists`);
    }

    const { gstin, pan } = await this.validateCustomerRefsAndHierarchy(client, tenantId, customerId, {
      parentDistributorId:
        data.parentDistributorId !== undefined ? data.parentDistributorId : existing.parent_distributor_id,
      assignedPriceBookId:
        data.assignedPriceBookId !== undefined ? data.assignedPriceBookId : existing.assigned_price_book_id,
      gstin: data.gstin !== undefined ? data.gstin : existing.gstin,
      pan: data.pan !== undefined ? data.pan : existing.pan,
      creditLimit: data.creditLimit
    });

    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const nextType = data.customerType ?? existing.customer_type;
    const nextLimit = data.creditLimit ?? existing.credit_limit ?? '0.00';

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: false,
      recordTypeId: data.recordTypeId,
      existingRecordTypeId: existing.record_type_id,
      suppliedCustomData: data.customData,
      existingCustomData: existing.custom_data_json,
      mergedCoreValues: {
        customer_code: nCode,
        name: nextName,
        customer_type: nextType,
        credit_limit: Number(nextLimit)
      }
    });

    const updated = (
      await client.query<CustomerDto>(
        `UPDATE sv_data.customer
         SET customer_code = $3, normalized_code = $4, name = $5, normalized_name = $6,
             customer_type = $7, outlet_type = $8, parent_distributor_id = $9, contact_person = $10,
             mobile = $11, email = $12, gstin = $13, pan = $14,
             credit_limit = $15, credit_period_days = $16, payment_terms = $17,
             assigned_price_book_id = $18, active = $19, record_type_id = $20,
             custom_data_json = $21::jsonb, version = version + 1, updated_by = $22, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [
          tenantId,
          customerId,
          nextCode,
          nCode,
          nextName,
          normName(nextName),
          nextType,
          data.outletType !== undefined ? data.outletType : (existing.outlet_type ?? null),
          data.parentDistributorId !== undefined ? data.parentDistributorId : existing.parent_distributor_id,
          data.contactPerson !== undefined ? data.contactPerson.trim() : existing.contact_person,
          data.mobile !== undefined ? data.mobile?.trim() || null : existing.mobile,
          data.email !== undefined ? data.email?.trim() || null : existing.email,
          gstin,
          pan,
          nextLimit,
          data.creditPeriodDays ?? existing.credit_period_days,
          data.paymentTerms !== undefined ? data.paymentTerms.trim() : existing.payment_terms,
          data.assignedPriceBookId !== undefined ? data.assignedPriceBookId : existing.assigned_price_book_id,
          data.active ?? existing.active,
          customPrepared.resolvedRecordTypeId,
          JSON.stringify(customPrepared.normalizedCustomData),
          ctx.userId
        ]
      )
    ).rows[0]!;

    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_UPDATED',
      recordId: updated.id,
      version: updated.version,
      actorUserId: ctx.userId,
      ownerUserId: updated.owner_user_id,
      beforeData: { name: existing.name, ...existing.custom_data_json },
      afterData: { name: updated.name, ...customPrepared.normalizedCustomData },
      changedFields: [...touchedCore, ...Object.keys(data.customData ?? {})]
    });

    return this.getCustomer(client, tenantId, ctx, customerId);
  }

  async addCustomerAddress(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    customerId: string,
    data: {
      addressType: AddressType;
      label?: string;
      line1: string;
      line2?: string;
      city?: string;
      state?: string;
      stateCode?: string | null;
      postalCode?: string;
      country?: string;
      isDefault?: boolean;
    }
  ): Promise<CustomerAddressDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Customer');
    const cust = (
      await client.query<{ organization_id: string | null; branch_id: string | null }>(
        `SELECT organization_id, branch_id FROM sv_data.customer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, customerId]
      )
    ).rows[0];
    if (!cust) throw new NotFoundException('Customer not found');
    this.adapter.assertRecordScope(ctx, cust);

    if (data.isDefault) {
      await client.query(
        `UPDATE sv_data.customer_address SET is_default = false WHERE tenant_id = $1 AND customer_id = $2 AND address_type = $3`,
        [tenantId, customerId, data.addressType]
      );
    }

    return (
      await client.query<CustomerAddressDto>(
        `INSERT INTO sv_data.customer_address (
           tenant_id, customer_id, address_type, label, line1, line2, city, state, state_code, postal_code, country, is_default
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id, tenant_id, customer_id, address_type, label, line1, line2, city, state, state_code,
                   postal_code, country, is_default, active, created_at, updated_at`,
        [
          tenantId,
          customerId,
          data.addressType,
          data.label?.trim() || `${data.addressType} Address`,
          data.line1.trim(),
          data.line2?.trim() ?? '',
          data.city?.trim() ?? '',
          data.state?.trim() ?? '',
          data.stateCode?.trim() || null,
          data.postalCode?.trim() ?? '',
          (data.country?.trim() || 'IN').toUpperCase().slice(0, 2),
          Boolean(data.isDefault)
        ]
      )
    ).rows[0]!;
  }

  async removeCustomerAddress(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    customerId: string,
    addrId: string
  ): Promise<{ deleted: boolean }> {
    const cust = (
      await client.query<{ organization_id: string | null; branch_id: string | null }>(
        `SELECT organization_id, branch_id FROM sv_data.customer WHERE tenant_id = $1 AND id = $2`,
        [tenantId, customerId]
      )
    ).rows[0];
    if (!cust) throw new NotFoundException('Customer not found');
    this.adapter.assertRecordScope(ctx, cust);

    const res = await client.query(
      `UPDATE sv_data.customer_address SET active = false, is_default = false, updated_at = now()
       WHERE tenant_id = $1 AND customer_id = $2 AND id = $3 AND active = true`,
      [tenantId, customerId, addrId]
    );
    if (!res.rowCount) throw new NotFoundException('Customer address not found');
    return { deleted: true };
  }

  async setCustomerArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    customerId: string,
    archived: boolean
  ): Promise<CustomerDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Customer');
    const existing = (
      await client.query<CustomerDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.customer WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, customerId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Customer not found');
    this.adapter.assertRecordScope(ctx, existing);

    if (!archived) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.customer WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, existing.normalized_code, customerId]
        )
      ).rowCount;
      if (dup) throw new ConflictException('Another active customer already uses this customerCode');
    }

    await client.query(
      `UPDATE sv_data.customer
       SET archived = $3, active = CASE WHEN $3 THEN false ELSE true END,
           version = version + 1, updated_by = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, customerId, archived, ctx.userId]
    );
    return this.getCustomer(client, tenantId, ctx, customerId);
  }

  // ==================== Supplier Master (with Masked Sensitive Bank Details) ====================

  private sanitizeSupplierForFls(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>,
    row: SupplierDto
  ): SupplierDto {
    const read = (field: string) => this.adapter.isCoreFieldReadable(ctx, meta.flsMap, field);
    const hasBankPerm = ctx.effectivePermissions.includes('suppliers.bank_details.read');
    const canSeeFullBankNumber = hasBankPerm && read('bank_account_number');
    const canSeeMaskedBankNumber = read('bank_account_number');
    const masked = canSeeMaskedBankNumber ? maskSensitiveBankAccount(row.bank_account_number) : null;

    return {
      ...row,
      gstin: read('gstin') ? row.gstin : null,
      pan: read('pan') ? row.pan : null,
      phone: read('phone') ? row.phone : null,
      email: read('email') ? row.email : null,
      bank_account_holder: hasBankPerm && read('bank_account_holder') ? row.bank_account_holder : null,
      bank_name: hasBankPerm && read('bank_name') ? row.bank_name : null,
      bank_account_number: canSeeFullBankNumber ? row.bank_account_number : null,
      bank_account_masked: masked,
      bank_ifsc: hasBankPerm && read('bank_ifsc') ? row.bank_ifsc : null,
      bank_branch: hasBankPerm && read('bank_branch') ? row.bank_branch : null,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    };
  }

  async listSuppliers(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { search?: string; activeOnly?: boolean; includeArchived?: boolean; limit?: number; offset?: number }
  ): Promise<{ items: SupplierDto[]; total: number }> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Supplier');
    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates(ctx, params)];
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      const pIdx = params.length;
      clauses.push(
        `(r.name ILIKE $${pIdx} OR r.supplier_code ILIKE $${pIdx} OR COALESCE(r.gstin,'') ILIKE $${pIdx})`
      );
    }
    const whereSql = clauses.join(' AND ');
    const total = Number(
      (await client.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM sv_data.supplier r WHERE ${whereSql}`, params)).rows[0]
        ?.cnt ?? '0'
    );
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
    const offset = Math.max(opts?.offset ?? 0, 0);

    const rows = (
      await client.query<SupplierDto>(
        `SELECT r.id, r.tenant_id, r.supplier_code, r.name, r.contact_person, r.gstin, r.pan,
                r.phone, r.email, r.billing_address_json, r.shipping_address_json,
                r.payment_terms, r.credit_period_days,
                r.bank_account_holder, r.bank_name, r.bank_account_number, r.bank_ifsc, r.bank_branch,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.supplier r
         WHERE ${whereSql}
         ORDER BY r.updated_at DESC, r.name ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      )
    ).rows;

    return {
      items: rows.map((row) => this.sanitizeSupplierForFls(ctx, meta, row)),
      total
    };
  }

  async getSupplier(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    supplierId: string
  ): Promise<SupplierDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Supplier');
    const row = (
      await client.query<SupplierDto>(
        `SELECT r.id, r.tenant_id, r.supplier_code, r.name, r.contact_person, r.gstin, r.pan,
                r.phone, r.email, r.billing_address_json, r.shipping_address_json,
                r.payment_terms, r.credit_period_days,
                r.bank_account_holder, r.bank_name, r.bank_account_number, r.bank_ifsc, r.bank_branch,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.supplier r WHERE r.tenant_id = $1 AND r.id = $2`,
        [tenantId, supplierId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Supplier not found');
    this.adapter.assertRecordScope(ctx, row);

    const supplied = (
      await client.query<SupplierProductDto>(
        `SELECT sp.id, sp.tenant_id, sp.supplier_id, sp.product_id, p.product_code, p.name AS product_name,
                sp.supplier_sku, sp.last_quoted_price::text, sp.lead_time_days, sp.is_preferred, sp.active,
                sp.created_at, sp.updated_at
         FROM sv_data.supplier_product sp
         JOIN sv_data.product p ON p.tenant_id = sp.tenant_id AND p.id = sp.product_id
         WHERE sp.tenant_id = $1 AND sp.supplier_id = $2 AND sp.active = true
         ORDER BY sp.is_preferred DESC, p.name ASC`,
        [tenantId, supplierId]
      )
    ).rows;

    return {
      ...this.sanitizeSupplierForFls(ctx, meta, row),
      supplied_products: supplied
    };
  }

  private assertSupplierBankEditIfTouched(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>,
    data: {
      bankAccountHolder?: string | null;
      bankName?: string | null;
      bankAccountNumber?: string | null;
      bankIfsc?: string | null;
      bankBranch?: string | null;
    }
  ): void {
    const bankFields: string[] = [];
    if (data.bankAccountHolder !== undefined) bankFields.push('bank_account_holder');
    if (data.bankName !== undefined) bankFields.push('bank_name');
    if (data.bankAccountNumber !== undefined) bankFields.push('bank_account_number');
    if (data.bankIfsc !== undefined) bankFields.push('bank_ifsc');
    if (data.bankBranch !== undefined) bankFields.push('bank_branch');

    if (bankFields.length > 0) {
      if (!ctx.effectivePermissions.includes('suppliers.bank_details.edit')) {
        throw new ForbiddenException('Missing permission suppliers.bank_details.edit to modify sensitive banking details');
      }
      this.adapter.assertCoreFieldEditsPermitted(ctx, meta, bankFields);
    }
  }

  async createSupplier(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      supplierCode: string;
      name: string;
      contactPerson?: string;
      gstin?: string | null;
      pan?: string | null;
      phone?: string | null;
      email?: string | null;
      billingAddressJson?: Record<string, unknown>;
      shippingAddressJson?: Record<string, unknown>;
      paymentTerms?: string;
      creditPeriodDays?: number;
      bankAccountHolder?: string | null;
      bankName?: string | null;
      bankAccountNumber?: string | null;
      bankIfsc?: string | null;
      bankBranch?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<SupplierDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Supplier');
    this.assertSupplierBankEditIfTouched(ctx, meta, data);

    const gp = validateIndianGstinAndPan(data.gstin, data.pan);
    if (!gp.valid) throw new BadRequestException(gp.error ?? 'Invalid GSTIN or PAN');

    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });
    const nCode = normCode(data.supplierCode);
    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.supplier WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [tenantId, nCode]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Supplier code '${nCode}' already exists`);

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: { supplier_code: nCode, name: data.name.trim() }
    });

    const created = (
      await client.query<SupplierDto>(
        `INSERT INTO sv_data.supplier (
           tenant_id, supplier_code, normalized_code, name, normalized_name, contact_person,
           gstin, pan, phone, email, billing_address_json, shipping_address_json,
           payment_terms, credit_period_days, bank_account_holder, bank_name, bank_account_number,
           bank_ifsc, bank_branch, organization_id, branch_id, record_type_id, owner_user_id,
           custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$23,$23)
         RETURNING *`,
        [
          tenantId,
          data.supplierCode.trim(),
          nCode,
          data.name.trim(),
          normName(data.name),
          data.contactPerson?.trim() ?? '',
          gp.normalizedGstin,
          gp.normalizedPan,
          data.phone?.trim() || null,
          data.email?.trim() || null,
          JSON.stringify(data.billingAddressJson ?? {}),
          JSON.stringify(data.shippingAddressJson ?? {}),
          data.paymentTerms?.trim() ?? '',
          data.creditPeriodDays ?? 0,
          data.bankAccountHolder?.trim() || null,
          data.bankName?.trim() || null,
          data.bankAccountNumber?.trim() || null,
          data.bankIfsc?.trim().toUpperCase() || null,
          data.bankBranch?.trim() || null,
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData)
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'SUPPLIER_CREATED','supplier',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.supplier_code, name: created.name })]
    );
    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_CREATED',
      recordId: created.id,
      version: created.version,
      actorUserId: ctx.userId,
      ownerUserId: created.owner_user_id,
      beforeData: null,
      afterData: { name: created.name, supplier_code: created.supplier_code, ...customPrepared.normalizedCustomData },
      changedFields: ['supplier_code', 'name']
    });

    return this.getSupplier(client, tenantId, ctx, created.id);
  }

  async updateSupplier(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    supplierId: string,
    data: {
      version: number;
      supplierCode?: string;
      name?: string;
      contactPerson?: string;
      gstin?: string | null;
      pan?: string | null;
      phone?: string | null;
      email?: string | null;
      billingAddressJson?: Record<string, unknown>;
      shippingAddressJson?: Record<string, unknown>;
      paymentTerms?: string;
      creditPeriodDays?: number;
      bankAccountHolder?: string | null;
      bankName?: string | null;
      bankAccountNumber?: string | null;
      bankIfsc?: string | null;
      bankBranch?: string | null;
      active?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<SupplierDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Supplier');
    const existing = (
      await client.query<SupplierDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.supplier WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, supplierId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Supplier not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }

    this.assertSupplierBankEditIfTouched(ctx, meta, data);
    const gp = validateIndianGstinAndPan(
      data.gstin !== undefined ? data.gstin : existing.gstin,
      data.pan !== undefined ? data.pan : existing.pan
    );
    if (!gp.valid) throw new BadRequestException(gp.error ?? 'Invalid GSTIN or PAN');

    const nextCode = data.supplierCode !== undefined ? data.supplierCode.trim() : existing.supplier_code;
    const nCode = normCode(nextCode);
    if (nCode !== existing.normalized_code) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.supplier WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, nCode, supplierId]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Supplier code '${nCode}' already exists`);
    }

    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: false,
      recordTypeId: data.recordTypeId,
      existingRecordTypeId: existing.record_type_id,
      suppliedCustomData: data.customData,
      existingCustomData: existing.custom_data_json,
      mergedCoreValues: { supplier_code: nCode, name: nextName }
    });

    await client.query(
      `UPDATE sv_data.supplier
       SET supplier_code = $3, normalized_code = $4, name = $5, normalized_name = $6,
           contact_person = $7, gstin = $8, pan = $9, phone = $10, email = $11,
           billing_address_json = $12::jsonb, shipping_address_json = $13::jsonb,
           payment_terms = $14, credit_period_days = $15,
           bank_account_holder = $16, bank_name = $17, bank_account_number = $18,
           bank_ifsc = $19, bank_branch = $20, active = $21, record_type_id = $22,
           custom_data_json = $23::jsonb, version = version + 1, updated_by = $24, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [
        tenantId,
        supplierId,
        nextCode,
        nCode,
        nextName,
        normName(nextName),
        data.contactPerson !== undefined ? data.contactPerson.trim() : existing.contact_person,
        gp.normalizedGstin,
        gp.normalizedPan,
        data.phone !== undefined ? data.phone?.trim() || null : existing.phone,
        data.email !== undefined ? data.email?.trim() || null : existing.email,
        JSON.stringify(data.billingAddressJson ?? existing.billing_address_json),
        JSON.stringify(data.shippingAddressJson ?? existing.shipping_address_json),
        data.paymentTerms !== undefined ? data.paymentTerms.trim() : existing.payment_terms,
        data.creditPeriodDays ?? existing.credit_period_days,
        data.bankAccountHolder !== undefined ? data.bankAccountHolder?.trim() || null : existing.bank_account_holder,
        data.bankName !== undefined ? data.bankName?.trim() || null : existing.bank_name,
        data.bankAccountNumber !== undefined ? data.bankAccountNumber?.trim() || null : existing.bank_account_number,
        data.bankIfsc !== undefined ? data.bankIfsc?.trim().toUpperCase() || null : existing.bank_ifsc,
        data.bankBranch !== undefined ? data.bankBranch?.trim() || null : existing.bank_branch,
        data.active ?? existing.active,
        customPrepared.resolvedRecordTypeId,
        JSON.stringify(customPrepared.normalizedCustomData),
        ctx.userId
      ]
    );

    return this.getSupplier(client, tenantId, ctx, supplierId);
  }

  async setSupplierArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    supplierId: string,
    archived: boolean
  ): Promise<SupplierDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Supplier');
    const existing = (
      await client.query<SupplierDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.supplier WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, supplierId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Supplier not found');
    this.adapter.assertRecordScope(ctx, existing);

    if (!archived) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.supplier WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, existing.normalized_code, supplierId]
        )
      ).rowCount;
      if (dup) throw new ConflictException('Another active supplier already uses this supplierCode');
    }

    await client.query(
      `UPDATE sv_data.supplier
       SET archived = $3, active = CASE WHEN $3 THEN false ELSE true END,
           version = version + 1, updated_by = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, supplierId, archived, ctx.userId]
    );
    return this.getSupplier(client, tenantId, ctx, supplierId);
  }

  async upsertSuppliedProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    supplierId: string,
    productId: string,
    data: { supplierSku?: string | null; lastQuotedPrice?: string | null; leadTimeDays?: number; isPreferred?: boolean }
  ): Promise<SupplierProductDto> {
    const sup = (
      await client.query<{ organization_id: string | null; branch_id: string | null }>(
        `SELECT organization_id, branch_id FROM sv_data.supplier WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, supplierId]
      )
    ).rows[0];
    if (!sup) throw new NotFoundException('Supplier not found');
    this.adapter.assertRecordScope(ctx, sup);

    const prod = (
      await client.query<{ archived: boolean }>(`SELECT archived FROM sv_data.product WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        productId
      ])
    ).rows[0];
    if (!prod || prod.archived) throw new BadRequestException('Referenced product not found or archived');

    if (data.lastQuotedPrice !== undefined && data.lastQuotedPrice !== null) {
      const p = parseDecimalScaled(data.lastQuotedPrice, 4);
      if (p < 0n) throw new BadRequestException('lastQuotedPrice cannot be negative');
    }

    const res = (
      await client.query<SupplierProductDto>(
        `INSERT INTO sv_data.supplier_product (
           tenant_id, supplier_id, product_id, supplier_sku, last_quoted_price, lead_time_days, is_preferred, active
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
         ON CONFLICT (tenant_id, supplier_id, product_id)
         DO UPDATE SET supplier_sku = excluded.supplier_sku,
                       last_quoted_price = excluded.last_quoted_price,
                       lead_time_days = excluded.lead_time_days,
                       is_preferred = excluded.is_preferred,
                       active = true,
                       updated_at = now()
         RETURNING id, tenant_id, supplier_id, product_id, supplier_sku, last_quoted_price::text,
                   lead_time_days, is_preferred, active, created_at, updated_at`,
        [
          tenantId,
          supplierId,
          productId,
          data.supplierSku?.trim() || null,
          data.lastQuotedPrice ?? null,
          data.leadTimeDays ?? 0,
          Boolean(data.isPreferred)
        ]
      )
    ).rows[0]!;
    return res;
  }

  async removeSuppliedProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    supplierId: string,
    productId: string
  ): Promise<{ deleted: boolean }> {
    const sup = (
      await client.query<{ organization_id: string | null; branch_id: string | null }>(
        `SELECT organization_id, branch_id FROM sv_data.supplier WHERE tenant_id = $1 AND id = $2`,
        [tenantId, supplierId]
      )
    ).rows[0];
    if (!sup) throw new NotFoundException('Supplier not found');
    this.adapter.assertRecordScope(ctx, sup);

    await client.query(`DELETE FROM sv_data.supplier_product WHERE tenant_id = $1 AND supplier_id = $2 AND product_id = $3`, [
      tenantId,
      supplierId,
      productId
    ]);
    return { deleted: true };
  }
}
