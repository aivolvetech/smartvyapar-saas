import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  type PurchaseAppliedSchemeDto,
  type PurchaseAppliedSchemeHistoryDto,
  type PurchaseSchemeCommercialMode,
  type PurchaseSchemeDto,
  type PurchaseSchemePreviewBenefitDto,
  type PurchaseSchemeSlabRule,
  type PurchaseSchemeType
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import type { PurchaseSchemeCreateInput, PurchaseSchemeEditInput } from './purchase.schemas.js';

interface PurchaseSchemeRow {
  id: string;
  organization_id: string;
  branch_id: string | null;
  supplier_id: string;
  product_id: string | null;
  category_id: string | null;
  brand_id: string | null;
  uom_id: string | null;
  code: string;
  name: string;
  description: string;
  scheme_type: PurchaseSchemeType;
  commercial_mode: PurchaseSchemeCommercialMode;
  supplier_agreement_ref: string | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  starts_on: string;
  ends_on: string;
  min_quantity: string;
  min_value: string;
  discount_percent: string;
  discount_amount: string;
  per_unit_discount: string;
  promotional_unit_price: string | null;
  slab_json: PurchaseSchemeSlabRule[];
  buy_quantity: string | null;
  free_quantity: string | null;
  free_product_id: string | null;
  free_uom_id: string | null;
  maximum_benefit: string | null;
  budget_cap: string | null;
  reserved_benefit: string;
  priority: number;
  stackable: boolean;
  exclusive: boolean;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  lifecycle_status: 'INACTIVE' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const ZERO_AMOUNT = '0.0000';
const ZERO_QTY = '0.000000';

export function computePureSchemeBenefit(
  scheme: Pick<
    PurchaseSchemeRow,
    | 'id'
    | 'code'
    | 'name'
    | 'scheme_type'
    | 'commercial_mode'
    | 'status'
    | 'lifecycle_status'
    | 'starts_on'
    | 'ends_on'
    | 'uom_id'
    | 'min_quantity'
    | 'min_value'
    | 'discount_percent'
    | 'discount_amount'
    | 'per_unit_discount'
    | 'promotional_unit_price'
    | 'slab_json'
    | 'buy_quantity'
    | 'free_quantity'
    | 'free_product_id'
    | 'maximum_benefit'
    | 'budget_cap'
    | 'reserved_benefit'
  >,
  input: {
    uomId: string;
    quantity: string;
    unitPrice: string;
    documentDate: string;
  }
): PurchaseSchemePreviewBenefitDto {
  const base: Omit<PurchaseSchemePreviewBenefitDto, 'eligible' | 'previewDiscountAmount' | 'previewFreeQuantity' | 'previewNetUnitPrice'> = {
    schemeId: scheme.id,
    schemeCode: scheme.code,
    schemeName: scheme.name,
    schemeType: scheme.scheme_type,
    commercialMode: scheme.commercial_mode,
    previewFreeProductId: scheme.free_product_id,
    financialSettlementStatus: 'PENDING_FINANCIAL_APPROVAL',
    affectsPostedValuationOrGst: false
  };

  if (scheme.status !== 'APPROVED' || scheme.lifecycle_status !== 'ACTIVE') {
    return {
      ...base,
      eligible: false,
      reason: `Scheme ${scheme.code} is not approved and active`,
      previewDiscountAmount: ZERO_AMOUNT,
      previewFreeQuantity: ZERO_QTY,
      previewNetUnitPrice: formatScaledDecimal(parseDecimalScaled(input.unitPrice, 4), 4, 4)
    };
  }
  if (input.documentDate < scheme.starts_on || input.documentDate > scheme.ends_on) {
    return {
      ...base,
      eligible: false,
      reason: `Scheme ${scheme.code} is outside validity dates (${scheme.starts_on}..${scheme.ends_on})`,
      previewDiscountAmount: ZERO_AMOUNT,
      previewFreeQuantity: ZERO_QTY,
      previewNetUnitPrice: formatScaledDecimal(parseDecimalScaled(input.unitPrice, 4), 4, 4)
    };
  }
  if (scheme.uom_id && scheme.uom_id !== input.uomId) {
    return {
      ...base,
      eligible: false,
      reason: `Scheme ${scheme.code} requires a different purchase UOM`,
      previewDiscountAmount: ZERO_AMOUNT,
      previewFreeQuantity: ZERO_QTY,
      previewNetUnitPrice: formatScaledDecimal(parseDecimalScaled(input.unitPrice, 4), 4, 4)
    };
  }

  const qty6 = parseDecimalScaled(input.quantity, 6);
  const price4 = parseDecimalScaled(input.unitPrice, 4);
  const lineGross4 = divideBigIntWithRounding(qty6 * price4, 1_000_000n, 'HALF_UP');
  const minQty6 = parseDecimalScaled(scheme.min_quantity, 6);
  const minVal4 = parseDecimalScaled(scheme.min_value, 4);

  if (qty6 < minQty6) {
    return {
      ...base,
      eligible: false,
      reason: `Minimum purchase quantity ${scheme.min_quantity} not met`,
      previewDiscountAmount: ZERO_AMOUNT,
      previewFreeQuantity: ZERO_QTY,
      previewNetUnitPrice: formatScaledDecimal(price4, 4, 4)
    };
  }
  if (lineGross4 < minVal4) {
    return {
      ...base,
      eligible: false,
      reason: `Minimum purchase value ${scheme.min_value} not met`,
      previewDiscountAmount: ZERO_AMOUNT,
      previewFreeQuantity: ZERO_QTY,
      previewNetUnitPrice: formatScaledDecimal(price4, 4, 4)
    };
  }

  let discount4 = 0n;
  let freeQty6 = 0n;

  switch (scheme.scheme_type) {
    case 'PERCENT':
    case 'SUPPLIER_PRODUCT_OFFER': {
      const pct4 = parseDecimalScaled(scheme.discount_percent, 4);
      if (pct4 > 0n) {
        discount4 = divideBigIntWithRounding(lineGross4 * pct4, 1_000_000n, 'HALF_UP');
      } else {
        discount4 = parseDecimalScaled(scheme.discount_amount, 4);
      }
      break;
    }
    case 'FIXED': {
      discount4 = parseDecimalScaled(scheme.discount_amount, 4);
      break;
    }
    case 'PER_UNIT': {
      const perUnit4 = parseDecimalScaled(scheme.per_unit_discount, 4);
      discount4 = divideBigIntWithRounding(qty6 * perUnit4, 1_000_000n, 'HALF_UP');
      break;
    }
    case 'PROMOTIONAL_PRICE': {
      const promo4 = scheme.promotional_unit_price !== null ? parseDecimalScaled(scheme.promotional_unit_price, 4) : price4;
      if (promo4 < price4) {
        discount4 = divideBigIntWithRounding(qty6 * (price4 - promo4), 1_000_000n, 'HALF_UP');
      }
      break;
    }
    case 'QUANTITY_SLAB':
    case 'VALUE_SLAB': {
      const slabs = [...(Array.isArray(scheme.slab_json) ? scheme.slab_json : [])].sort((a, b) => {
        const av = parseDecimalScaled(a.minThreshold, 6);
        const bv = parseDecimalScaled(b.minThreshold, 6);
        return av < bv ? 1 : av > bv ? -1 : 0;
      });
      const metric = scheme.scheme_type === 'QUANTITY_SLAB' ? qty6 : lineGross4;
      const scale = scheme.scheme_type === 'QUANTITY_SLAB' ? 6 : 4;
      const matched = slabs.find((s) => metric >= parseDecimalScaled(s.minThreshold, scale));
      if (!matched) {
        return {
          ...base,
          eligible: false,
          reason: `Line does not qualify for any ${scheme.scheme_type} threshold`,
          previewDiscountAmount: ZERO_AMOUNT,
          previewFreeQuantity: ZERO_QTY,
          previewNetUnitPrice: formatScaledDecimal(price4, 4, 4)
        };
      }
      if (matched.discountPercent) {
        discount4 = divideBigIntWithRounding(lineGross4 * parseDecimalScaled(matched.discountPercent, 4), 1_000_000n, 'HALF_UP');
      } else if (matched.perUnitDiscount) {
        discount4 = divideBigIntWithRounding(qty6 * parseDecimalScaled(matched.perUnitDiscount, 4), 1_000_000n, 'HALF_UP');
      } else if (matched.discountAmount) {
        discount4 = parseDecimalScaled(matched.discountAmount, 4);
      }
      if (matched.freeQuantity) {
        freeQty6 = parseDecimalScaled(matched.freeQuantity, 6);
      }
      break;
    }
    case 'BUY_X_GET_Y':
    case 'FREE_PRODUCT': {
      const buy6 = scheme.buy_quantity ? parseDecimalScaled(scheme.buy_quantity, 6) : 0n;
      const get6 = scheme.free_quantity ? parseDecimalScaled(scheme.free_quantity, 6) : 0n;
      if (buy6 <= 0n || get6 <= 0n || qty6 < buy6) {
        return {
          ...base,
          eligible: false,
          reason: `Minimum buy quantity ${scheme.buy_quantity ?? '0'} not met for free goods offer`,
          previewDiscountAmount: ZERO_AMOUNT,
          previewFreeQuantity: ZERO_QTY,
          previewNetUnitPrice: formatScaledDecimal(price4, 4, 4)
        };
      }
      const bundles = qty6 / buy6;
      freeQty6 = bundles * get6;
      break;
    }
  }

  if (discount4 > lineGross4) discount4 = lineGross4;
  if (scheme.maximum_benefit !== null) {
    const max4 = parseDecimalScaled(scheme.maximum_benefit, 4);
    if (discount4 > max4) discount4 = max4;
  }
  if (scheme.budget_cap !== null) {
    const rem4 = parseDecimalScaled(scheme.budget_cap, 4) - parseDecimalScaled(scheme.reserved_benefit, 4);
    if (rem4 <= 0n && discount4 > 0n) {
      return {
        ...base,
        eligible: false,
        reason: `Supplier scheme ${scheme.code} budget cap has been exhausted`,
        previewDiscountAmount: ZERO_AMOUNT,
        previewFreeQuantity: ZERO_QTY,
        previewNetUnitPrice: formatScaledDecimal(price4, 4, 4)
      };
    }
    if (rem4 >= 0n && discount4 > rem4) discount4 = rem4;
  }

  const unitDiscount4 = qty6 > 0n ? divideBigIntWithRounding(discount4 * 1_000_000n, qty6, 'HALF_UP') : 0n;
  const netUnit4 = price4 > unitDiscount4 ? price4 - unitDiscount4 : 0n;

  return {
    ...base,
    eligible: true,
    previewDiscountAmount: formatScaledDecimal(discount4, 4, 4),
    previewFreeQuantity: formatScaledDecimal(freeQty6, 6, 6),
    previewNetUnitPrice: formatScaledDecimal(netUnit4, 4, 4)
  };
}

function mapSchemeDto(r: PurchaseSchemeRow): PurchaseSchemeDto {
  return {
    id: r.id,
    organizationId: r.organization_id,
    branchId: r.branch_id,
    supplierId: r.supplier_id,
    productId: r.product_id,
    categoryId: r.category_id,
    brandId: r.brand_id,
    uomId: r.uom_id,
    code: r.code,
    name: r.name,
    description: r.description,
    schemeType: r.scheme_type,
    commercialMode: r.commercial_mode,
    supplierAgreementRef: r.supplier_agreement_ref,
    confirmedByName: r.confirmed_by_name,
    confirmedAt: r.confirmed_at,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    minQuantity: r.min_quantity,
    minValue: r.min_value,
    discountPercent: r.discount_percent,
    discountAmount: r.discount_amount,
    perUnitDiscount: r.per_unit_discount,
    promotionalUnitPrice: r.promotional_unit_price,
    slabs: Array.isArray(r.slab_json) ? r.slab_json : [],
    buyQuantity: r.buy_quantity,
    freeQuantity: r.free_quantity,
    freeProductId: r.free_product_id,
    freeUomId: r.free_uom_id,
    maximumBenefit: r.maximum_benefit,
    budgetCap: r.budget_cap,
    reservedBenefit: r.reserved_benefit,
    priority: r.priority,
    stackable: r.stackable,
    exclusive: r.exclusive,
    status: r.status,
    lifecycleStatus: r.lifecycle_status,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

const SCHEME_SELECT_COLS = `
  id, organization_id, branch_id, supplier_id, product_id, category_id, brand_id, uom_id,
  code, name, description, scheme_type, commercial_mode, supplier_agreement_ref, confirmed_by_name,
  confirmed_at::text, starts_on::text, ends_on::text,
  min_quantity::text, min_value::text, discount_percent::text, discount_amount::text,
  per_unit_discount::text, promotional_unit_price::text, slab_json,
  buy_quantity::text, free_quantity::text, free_product_id, free_uom_id,
  maximum_benefit::text, budget_cap::text, reserved_benefit::text,
  priority, stackable, exclusive, status, lifecycle_status, version, created_by,
  created_at::text, updated_at::text`;

@Injectable()
export class PurchaseSchemeService {
  private isAdmin(ctx: VerifiedTenantContext) {
    return ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  }

  private assertOrgBranchScope(
    ctx: VerifiedTenantContext,
    organizationId: string,
    branchId: string | null
  ) {
    if (this.isAdmin(ctx)) return;
    if (!ctx.allowedOrganizations.includes(organizationId)) {
      throw new ForbiddenException('Purchase scheme is outside organization scope');
    }
    if (branchId && !ctx.allowedBranches.includes(branchId)) {
      throw new ForbiddenException('Purchase scheme is outside branch scope');
    }
  }

  private async validateSchemeReferences(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: PurchaseSchemeCreateInput
  ) {
    this.assertOrgBranchScope(ctx, input.organizationId, input.branchId ?? null);
    if (input.endsOn < input.startsOn) {
      throw new BadRequestException('Scheme end date cannot precede start date');
    }
    if (input.exclusive && input.stackable) {
      throw new BadRequestException('A purchase scheme cannot be both exclusive and stackable');
    }
    const targets = [input.productId, input.categoryId, input.brandId].filter(Boolean);
    if (targets.length > 1) {
      throw new BadRequestException('Target at most one of productId, categoryId, or brandId per scheme');
    }
    if (input.commercialMode === 'SUPPLIER_CONFIRMED' && !input.supplierAgreementRef) {
      throw new BadRequestException('Supplier-confirmed offers require supplierAgreementRef');
    }
    if (
      (input.schemeType === 'BUY_X_GET_Y' || input.schemeType === 'FREE_PRODUCT') &&
      (!input.buyQuantity || !input.freeQuantity || !input.freeProductId)
    ) {
      throw new BadRequestException(`${input.schemeType} requires buyQuantity, freeQuantity, and freeProductId`);
    }
    if (input.schemeType === 'PROMOTIONAL_PRICE' && (input.promotionalUnitPrice === undefined || input.promotionalUnitPrice === null)) {
      throw new BadRequestException('PROMOTIONAL_PRICE requires promotionalUnitPrice');
    }
    if (
      (input.schemeType === 'QUANTITY_SLAB' || input.schemeType === 'VALUE_SLAB') &&
      (!input.slabs || input.slabs.length === 0)
    ) {
      throw new BadRequestException(`${input.schemeType} requires at least one slab rule`);
    }

    const org = await client.query(
      'SELECT 1 FROM sv_data.organization WHERE tenant_id=$1 AND id=$2 AND active',
      [ctx.tenantId, input.organizationId]
    );
    if (!org.rowCount) throw new BadRequestException('Selected organization is inactive or unavailable');

    if (input.branchId) {
      const br = await client.query(
        'SELECT 1 FROM sv_data.branch WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND active',
        [ctx.tenantId, input.branchId, input.organizationId]
      );
      if (!br.rowCount) throw new BadRequestException('Selected branch does not belong to the organization');
    }

    const sup = await client.query(
      `SELECT 1 FROM sv_data.supplier
       WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
         AND (organization_id IS NULL OR organization_id = $3)
         AND ($4::uuid IS NULL OR branch_id IS NULL OR branch_id = $4)`,
      [ctx.tenantId, input.supplierId, input.organizationId, input.branchId ?? null]
    );
    if (!sup.rowCount) throw new BadRequestException('Selected supplier is inactive or outside scope');

    if (input.productId) {
      const p = await client.query(
        `SELECT 1 FROM sv_data.product
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type='GOODS'`,
        [ctx.tenantId, input.productId]
      );
      if (!p.rowCount) throw new BadRequestException('Selected scheme product is inactive or not GOODS');
    }
    if (input.freeProductId) {
      const fp = await client.query(
        `SELECT 1 FROM sv_data.product
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type='GOODS'`,
        [ctx.tenantId, input.freeProductId]
      );
      if (!fp.rowCount) throw new BadRequestException('Selected free product is inactive or not GOODS');
    }
    if (input.categoryId) {
      const c = await client.query(
        'SELECT 1 FROM sv_data.product_category WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived',
        [ctx.tenantId, input.categoryId]
      );
      if (!c.rowCount) throw new BadRequestException('Selected category is unavailable');
    }
    if (input.brandId) {
      const b = await client.query(
        'SELECT 1 FROM sv_data.brand WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived',
        [ctx.tenantId, input.brandId]
      );
      if (!b.rowCount) throw new BadRequestException('Selected brand is unavailable');
    }
    if (input.uomId) {
      const u = await client.query(
        'SELECT 1 FROM sv_data.unit_of_measure WHERE tenant_id=$1 AND id=$2 AND active',
        [ctx.tenantId, input.uomId]
      );
      if (!u.rowCount) throw new BadRequestException('Selected UOM is unavailable');
    }
    if (input.freeUomId) {
      const fu = await client.query(
        'SELECT 1 FROM sv_data.unit_of_measure WHERE tenant_id=$1 AND id=$2 AND active',
        [ctx.tenantId, input.freeUomId]
      );
      if (!fu.rowCount) throw new BadRequestException('Selected free UOM is unavailable');
    }
  }

  private async appendSchemeHistory(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    schemeId: string,
    action: string,
    oldStatus: string | null,
    newStatus: string,
    oldLifecycle: string | null,
    newLifecycle: string,
    reason: string,
    snapshot: Record<string, unknown>
  ) {
    await client.query(
      `INSERT INTO sv_data.purchase_scheme_history
        (tenant_id, scheme_id, action, old_status, new_status, old_lifecycle_status, new_lifecycle_status, reason, snapshot_json, actor_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
      [
        ctx.tenantId,
        schemeId,
        action,
        oldStatus,
        newStatus,
        oldLifecycle,
        newLifecycle,
        reason,
        JSON.stringify(snapshot),
        ctx.userId
      ]
    );
  }

  async getRow(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    lock = false
  ): Promise<PurchaseSchemeRow> {
    const row = (
      await client.query<PurchaseSchemeRow>(
        `SELECT ${SCHEME_SELECT_COLS} FROM sv_data.purchase_scheme
         WHERE tenant_id = $1 AND id = $2
         ${lock ? 'FOR UPDATE' : ''}`,
        [ctx.tenantId, id]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Purchase scheme not found');
    this.assertOrgBranchScope(ctx, row.organization_id, row.branch_id);
    return row;
  }

  async list(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    query: {
      supplierId?: string;
      organizationId?: string;
      branchId?: string;
      productId?: string;
      status?: string;
      lifecycleStatus?: string;
      search?: string;
      offset: number;
      limit: number;
    }
  ) {
    const rows = (
      await client.query<PurchaseSchemeRow>(
        `SELECT ${SCHEME_SELECT_COLS}
         FROM sv_data.purchase_scheme s
         WHERE s.tenant_id = $1
           AND ($2::uuid IS NULL OR s.supplier_id = $2)
           AND ($3::uuid IS NULL OR s.organization_id = $3)
           AND ($4::uuid IS NULL OR s.branch_id IS NULL OR s.branch_id = $4)
           AND ($5::uuid IS NULL OR s.product_id = $5)
           AND ($6::text IS NULL OR s.status = $6)
           AND ($7::text IS NULL OR s.lifecycle_status = $7)
           AND ($8::text = '' OR lower(s.code) LIKE '%' || lower($8) || '%' OR lower(s.name) LIKE '%' || lower($8) || '%')
           AND ($9::boolean OR s.organization_id = ANY($10::uuid[]))
           AND ($9::boolean OR s.branch_id IS NULL OR s.branch_id = ANY($11::uuid[]))
         ORDER BY s.priority ASC, s.updated_at DESC
         LIMIT $12 OFFSET $13`,
        [
          ctx.tenantId,
          query.supplierId ?? null,
          query.organizationId ?? null,
          query.branchId ?? null,
          query.productId ?? null,
          query.status ?? null,
          query.lifecycleStatus ?? null,
          query.search ?? '',
          this.isAdmin(ctx),
          ctx.allowedOrganizations,
          ctx.allowedBranches,
          query.limit + 1,
          query.offset
        ]
      )
    ).rows;
    return {
      items: rows.slice(0, query.limit).map(mapSchemeDto),
      hasMore: rows.length > query.limit
    };
  }

  async detail(client: PoolClient, ctx: VerifiedTenantContext, id: string): Promise<PurchaseSchemeDto> {
    return mapSchemeDto(await this.getRow(client, ctx, id));
  }

  async create(client: PoolClient, ctx: VerifiedTenantContext, input: PurchaseSchemeCreateInput) {
    await this.validateSchemeReferences(client, ctx, input);
    try {
      const inserted = (
        await client.query<PurchaseSchemeRow>(
          `INSERT INTO sv_data.purchase_scheme (
            tenant_id, organization_id, branch_id, supplier_id, product_id, category_id, brand_id, uom_id,
            code, name, description, scheme_type, commercial_mode, supplier_agreement_ref, confirmed_by_name, confirmed_at,
            starts_on, ends_on, min_quantity, min_value, discount_percent, discount_amount, per_unit_discount,
            promotional_unit_price, slab_json, buy_quantity, free_quantity, free_product_id, free_uom_id,
            maximum_benefit, budget_cap, priority, stackable, exclusive, created_by, updated_by
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,
            $9,$10,$11,$12,$13,$14,$15,$16,
            $17,$18,$19,$20,$21,$22,$23,
            $24,$25::jsonb,$26,$27,$28,$29,
            $30,$31,$32,$33,$34,$35,$35
          ) RETURNING ${SCHEME_SELECT_COLS}`,
          [
            ctx.tenantId,
            input.organizationId,
            input.branchId ?? null,
            input.supplierId,
            input.productId ?? null,
            input.categoryId ?? null,
            input.brandId ?? null,
            input.uomId ?? null,
            input.code,
            input.name,
            input.description ?? '',
            input.schemeType,
            input.commercialMode,
            input.supplierAgreementRef ?? null,
            input.confirmedByName ?? null,
            input.commercialMode === 'SUPPLIER_CONFIRMED' ? new Date().toISOString() : null,
            input.startsOn,
            input.endsOn,
            input.minQuantity ?? '0',
            input.minValue ?? '0',
            input.discountPercent ?? '0',
            input.discountAmount ?? '0',
            input.perUnitDiscount ?? '0',
            input.promotionalUnitPrice ?? null,
            JSON.stringify(input.slabs ?? []),
            input.buyQuantity ?? null,
            input.freeQuantity ?? null,
            input.freeProductId ?? null,
            input.freeUomId ?? null,
            input.maximumBenefit ?? null,
            input.budgetCap ?? null,
            input.priority,
            input.stackable,
            input.exclusive,
            ctx.userId
          ]
        )
      ).rows[0]!;

      await this.appendSchemeHistory(
        client,
        ctx,
        inserted.id,
        'CREATED',
        null,
        inserted.status,
        null,
        inserted.lifecycle_status,
        `Created ${inserted.scheme_type} supplier purchase scheme ${inserted.code}`,
        { code: inserted.code, commercialMode: inserted.commercial_mode }
      );
      return mapSchemeDto(inserted);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(`Purchase scheme code ${input.code} already exists in this organization`);
      }
      throw err;
    }
  }

  async update(client: PoolClient, ctx: VerifiedTenantContext, id: string, input: PurchaseSchemeEditInput) {
    const current = await this.getRow(client, ctx, id, true);
    if (current.version !== input.version) {
      throw new ConflictException('Purchase scheme was changed by another request');
    }
    if (current.lifecycle_status === 'ACTIVE' || current.lifecycle_status === 'CANCELLED') {
      throw new ConflictException('Deactivate active scheme or edit only while inactive/draft');
    }
    if (current.status === 'PENDING_APPROVAL') {
      throw new ConflictException('Pending-approval schemes cannot be edited directly');
    }
    await this.validateSchemeReferences(client, ctx, input);

    try {
      const updated = (
        await client.query<PurchaseSchemeRow>(
          `UPDATE sv_data.purchase_scheme
           SET organization_id=$3, branch_id=$4, supplier_id=$5, product_id=$6, category_id=$7, brand_id=$8, uom_id=$9,
               code=$10, name=$11, description=$12, scheme_type=$13, commercial_mode=$14,
               supplier_agreement_ref=$15, confirmed_by_name=$16,
               confirmed_at = CASE WHEN $14 = 'SUPPLIER_CONFIRMED' THEN coalesce(confirmed_at, now()) ELSE NULL END,
               starts_on=$17, ends_on=$18, min_quantity=$19, min_value=$20, discount_percent=$21,
               discount_amount=$22, per_unit_discount=$23, promotional_unit_price=$24, slab_json=$25::jsonb,
               buy_quantity=$26, free_quantity=$27, free_product_id=$28, free_uom_id=$29,
               maximum_benefit=$30, budget_cap=$31, priority=$32, stackable=$33, exclusive=$34,
               status='DRAFT', version=version+1, updated_by=$35, updated_at=now()
           WHERE tenant_id=$1 AND id=$2
           RETURNING ${SCHEME_SELECT_COLS}`,
          [
            ctx.tenantId,
            id,
            input.organizationId,
            input.branchId ?? null,
            input.supplierId,
            input.productId ?? null,
            input.categoryId ?? null,
            input.brandId ?? null,
            input.uomId ?? null,
            input.code,
            input.name,
            input.description ?? '',
            input.schemeType,
            input.commercialMode,
            input.supplierAgreementRef ?? null,
            input.confirmedByName ?? null,
            input.startsOn,
            input.endsOn,
            input.minQuantity ?? '0',
            input.minValue ?? '0',
            input.discountPercent ?? '0',
            input.discountAmount ?? '0',
            input.perUnitDiscount ?? '0',
            input.promotionalUnitPrice ?? null,
            JSON.stringify(input.slabs ?? []),
            input.buyQuantity ?? null,
            input.freeQuantity ?? null,
            input.freeProductId ?? null,
            input.freeUomId ?? null,
            input.maximumBenefit ?? null,
            input.budgetCap ?? null,
            input.priority,
            input.stackable,
            input.exclusive,
            ctx.userId
          ]
        )
      ).rows[0]!;

      await this.appendSchemeHistory(
        client,
        ctx,
        id,
        'UPDATED',
        current.status,
        updated.status,
        current.lifecycle_status,
        updated.lifecycle_status,
        input.reason ?? 'Updated purchase scheme terms',
        { version: updated.version }
      );
      return mapSchemeDto(updated);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(`Purchase scheme code ${input.code} already exists in this organization`);
      }
      throw err;
    }
  }

  async transition(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'ACTIVATE' | 'DEACTIVATE',
    version: number,
    reason: string
  ): Promise<PurchaseSchemeDto> {
    const current = await this.getRow(client, ctx, id, true);
    if (current.version !== version) {
      throw new ConflictException('Purchase scheme was changed by another request');
    }

    let nextStatus = current.status;
    let nextLifecycle = current.lifecycle_status;
    if (action === 'SUBMIT') {
      if (current.status !== 'DRAFT' && current.status !== 'REJECTED') {
        throw new ConflictException('Only DRAFT or REJECTED purchase schemes can be submitted');
      }
      nextStatus = 'PENDING_APPROVAL';
    } else if (action === 'APPROVE') {
      if (current.status !== 'PENDING_APPROVAL') {
        throw new ConflictException('Only PENDING_APPROVAL purchase schemes can be approved');
      }
      if (current.created_by === ctx.userId) {
        throw new ForbiddenException('Maker-checker policy prevents approving a scheme you created');
      }
      nextStatus = 'APPROVED';
    } else if (action === 'REJECT') {
      if (current.status !== 'PENDING_APPROVAL') {
        throw new ConflictException('Only PENDING_APPROVAL purchase schemes can be rejected');
      }
      nextStatus = 'REJECTED';
      nextLifecycle = 'INACTIVE';
    } else if (action === 'ACTIVATE') {
      if (current.status !== 'APPROVED') {
        throw new ConflictException('Purchase scheme must be approved before activation');
      }
      if (current.lifecycle_status === 'CANCELLED') {
        throw new ConflictException('Cancelled purchase schemes cannot be reactivated');
      }
      nextLifecycle = 'ACTIVE';
    } else if (action === 'DEACTIVATE') {
      if (current.lifecycle_status !== 'ACTIVE') {
        throw new ConflictException('Only ACTIVE purchase schemes can be deactivated');
      }
      nextLifecycle = 'INACTIVE';
    }

    const updated = (
      await client.query<PurchaseSchemeRow>(
        `UPDATE sv_data.purchase_scheme
         SET status=$3,
             lifecycle_status=$4,
             approved_by = CASE WHEN $5 IN ('APPROVED','REJECTED') THEN $6 ELSE approved_by END,
             approved_at = CASE WHEN $5 IN ('APPROVED','REJECTED') THEN now() ELSE approved_at END,
             activated_by = CASE WHEN $5 = 'ACTIVATED' THEN $6 ELSE activated_by END,
             activated_at = CASE WHEN $5 = 'ACTIVATED' THEN now() ELSE activated_at END,
             version=version+1,
             updated_by=$6,
             updated_at=now()
         WHERE tenant_id=$1 AND id=$2
         RETURNING ${SCHEME_SELECT_COLS}`,
        [ctx.tenantId, id, nextStatus, nextLifecycle, action === 'APPROVE' ? 'APPROVED' : action === 'REJECT' ? 'REJECTED' : action === 'ACTIVATE' ? 'ACTIVATED' : action, ctx.userId]
      )
    ).rows[0]!;

    const historyAction =
      action === 'SUBMIT'
        ? 'SUBMITTED'
        : action === 'APPROVE'
          ? 'APPROVED'
          : action === 'REJECT'
            ? 'REJECTED'
            : action === 'ACTIVATE'
              ? 'ACTIVATED'
              : 'DEACTIVATED';
    await this.appendSchemeHistory(
      client,
      ctx,
      id,
      historyAction,
      current.status,
      updated.status,
      current.lifecycle_status,
      updated.lifecycle_status,
      reason,
      { version: updated.version }
    );
    return mapSchemeDto(updated);
  }

  async discoverEligible(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    query: {
      organizationId: string;
      branchId?: string;
      supplierId: string;
      productId: string;
      uomId: string;
      quantity: string;
      unitPrice: string;
      documentDate: string;
    }
  ): Promise<PurchaseSchemePreviewBenefitDto[]> {
    this.assertOrgBranchScope(ctx, query.organizationId, query.branchId ?? null);
    const product = (
      await client.query<{ category_id: string | null; brand_id: string | null }>(
        `SELECT category_id, brand_id FROM sv_data.product
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived`,
        [ctx.tenantId, query.productId]
      )
    ).rows[0];
    if (!product) throw new BadRequestException('Product is not active in tenant');

    const rows = (
      await client.query<PurchaseSchemeRow>(
        `SELECT ${SCHEME_SELECT_COLS}
         FROM sv_data.purchase_scheme s
         WHERE s.tenant_id = $1
           AND s.organization_id = $2
           AND ($3::uuid IS NULL OR s.branch_id IS NULL OR s.branch_id = $3)
           AND s.supplier_id = $4
           AND s.status = 'APPROVED'
           AND s.lifecycle_status = 'ACTIVE'
           AND $5::date BETWEEN s.starts_on AND s.ends_on
           AND (
             s.product_id = $6
             OR ($7::uuid IS NOT NULL AND s.category_id = $7)
             OR ($8::uuid IS NOT NULL AND s.brand_id = $8)
             OR (s.product_id IS NULL AND s.category_id IS NULL AND s.brand_id IS NULL)
           )
         ORDER BY s.priority ASC, s.created_at ASC`,
        [
          ctx.tenantId,
          query.organizationId,
          query.branchId ?? null,
          query.supplierId,
          query.documentDate,
          query.productId,
          product.category_id,
          product.brand_id
        ]
      )
    ).rows;

    return rows
      .map((row) =>
        computePureSchemeBenefit(row, {
          uomId: query.uomId,
          quantity: query.quantity,
          unitPrice: query.unitPrice,
          documentDate: query.documentDate
        })
      )
      .filter((preview) => preview.eligible);
  }

  async previewBenefit(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      schemeId: string;
      organizationId: string;
      branchId?: string;
      supplierId: string;
      productId: string;
      uomId: string;
      quantity: string;
      unitPrice: string;
      documentDate: string;
    },
    schemeOverride?: PurchaseSchemeRow
  ): Promise<PurchaseSchemePreviewBenefitDto> {
    const scheme = schemeOverride ?? (await this.getRow(client, ctx, input.schemeId));
    const product = (
      await client.query<{ category_id: string | null; brand_id: string | null }>(
        `SELECT category_id, brand_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, input.productId]
      )
    ).rows[0];
    if (!product) throw new BadRequestException('Product not found');

    if (scheme.supplier_id !== input.supplierId) {
      return {
        ...computePureSchemeBenefit(scheme, input),
        eligible: false,
        reason: 'Scheme does not belong to selected supplier',
        previewDiscountAmount: ZERO_AMOUNT,
        previewFreeQuantity: ZERO_QTY
      };
    }
    if (scheme.organization_id !== input.organizationId || (scheme.branch_id && scheme.branch_id !== input.branchId)) {
      return {
        ...computePureSchemeBenefit(scheme, input),
        eligible: false,
        reason: 'Scheme is outside purchase organization/branch scope',
        previewDiscountAmount: ZERO_AMOUNT,
        previewFreeQuantity: ZERO_QTY
      };
    }
    const matchesTarget =
      (scheme.product_id === null && scheme.category_id === null && scheme.brand_id === null) ||
      scheme.product_id === input.productId ||
      (scheme.category_id !== null && scheme.category_id === product.category_id) ||
      (scheme.brand_id !== null && scheme.brand_id === product.brand_id);

    if (!matchesTarget) {
      return {
        ...computePureSchemeBenefit(scheme, input),
        eligible: false,
        reason: 'Product does not match scheme product, category, or brand filter',
        previewDiscountAmount: ZERO_AMOUNT,
        previewFreeQuantity: ZERO_QTY
      };
    }
    return computePureSchemeBenefit(scheme, input);
  }

  async findActiveByCode(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    code: string,
    organizationId: string,
    supplierId: string
  ): Promise<PurchaseSchemeRow | null> {
    return (
      await client.query<PurchaseSchemeRow>(
        `SELECT ${SCHEME_SELECT_COLS} FROM sv_data.purchase_scheme
         WHERE tenant_id=$1 AND organization_id=$2 AND supplier_id=$3 AND upper(code)=upper(btrim($4))
         LIMIT 1`,
        [ctx.tenantId, organizationId, supplierId, code]
      )
    ).rows[0] ?? null;
  }

  async applyToOrderLine(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string,
    lineId: string,
    schemeId: string,
    reason?: string
  ): Promise<PurchaseAppliedSchemeDto> {
    const order = (
      await client.query<{
        id: string;
        status: string;
        organization_id: string;
        branch_id: string;
        supplier_id: string;
        document_date: string;
      }>(
        `SELECT id, status, organization_id, branch_id, supplier_id, document_date::text
         FROM sv_data.purchase_document
         WHERE tenant_id=$1 AND id=$2 AND kind='ORDER' FOR UPDATE`,
        [ctx.tenantId, orderId]
      )
    ).rows[0];
    if (!order) throw new NotFoundException('Purchase order not found');
    if (order.status !== 'DRAFT') {
      throw new ConflictException('Purchase schemes may only be attached or changed on DRAFT purchase orders');
    }
    this.assertOrgBranchScope(ctx, order.organization_id, order.branch_id);

    const line = (
      await client.query<{ id: string; product_id: string; uom_id: string; quantity: string; unit_price: string }>(
        `SELECT id, product_id, uom_id, quantity::text, unit_price::text
         FROM sv_data.purchase_document_line
         WHERE tenant_id=$1 AND document_id=$2 AND id=$3 FOR UPDATE`,
        [ctx.tenantId, orderId, lineId]
      )
    ).rows[0];
    if (!line) throw new NotFoundException('Purchase order line not found');

    // Serialize concurrent scheme budget reservations deterministically
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${ctx.tenantId}:pscheme:${schemeId}`]);
    const scheme = await this.getRow(client, ctx, schemeId, true);

    const existingApplied = (
      await client.query<{ id: string; scheme_id: string; exclusive: boolean; stackable: boolean; preview_discount_amount: string }>(
        `SELECT a.id, a.scheme_id, s.exclusive, s.stackable, a.preview_discount_amount::text
         FROM sv_data.purchase_applied_scheme a
         JOIN sv_data.purchase_scheme s ON (s.tenant_id, s.id) = (a.tenant_id, a.scheme_id)
         WHERE a.tenant_id=$1 AND a.purchase_line_id=$2 AND a.status='APPLIED'`,
        [ctx.tenantId, lineId]
      )
    ).rows;

    const otherApplied = existingApplied.filter((a) => a.scheme_id !== schemeId);
    if (otherApplied.length > 0 && (scheme.exclusive || !scheme.stackable || otherApplied.some((a) => a.exclusive || !a.stackable))) {
      throw new ConflictException('Line already has a conflicting non-stackable or exclusive scheme attached');
    }

    const currentForSameScheme = existingApplied.find((a) => a.scheme_id === schemeId);
    const oldDiscount4 = currentForSameScheme ? parseDecimalScaled(currentForSameScheme.preview_discount_amount, 4) : 0n;
    const reserved4Before = parseDecimalScaled(scheme.reserved_benefit, 4);
    const adjustedReserved4 = reserved4Before > oldDiscount4 ? reserved4Before - oldDiscount4 : 0n;
    const effectiveScheme: PurchaseSchemeRow =
      oldDiscount4 > 0n
        ? { ...scheme, reserved_benefit: formatScaledDecimal(adjustedReserved4, 4, 4) }
        : scheme;

    const preview = await this.previewBenefit(
      client,
      ctx,
      {
        schemeId,
        organizationId: order.organization_id,
        branchId: order.branch_id,
        supplierId: order.supplier_id,
        productId: line.product_id,
        uomId: line.uom_id,
        quantity: line.quantity,
        unitPrice: line.unit_price,
        documentDate: order.document_date
      },
      effectiveScheme
    );
    if (!preview.eligible) {
      if (preview.reason?.includes('budget cap')) {
        throw new ConflictException(preview.reason);
      }
      throw new BadRequestException(preview.reason ?? 'Purchase scheme is not eligible for this order line');
    }

    const newDiscount4 = parseDecimalScaled(preview.previewDiscountAmount, 4);
    const delta4 = newDiscount4 - oldDiscount4;

    if (scheme.budget_cap !== null && delta4 > 0n) {
      const cap4 = parseDecimalScaled(scheme.budget_cap, 4);
      const reserved4 = parseDecimalScaled(scheme.reserved_benefit, 4);
      if (reserved4 + delta4 > cap4) {
        throw new ConflictException(`Purchase scheme ${scheme.code} budget cap exceeded under concurrent reservation`);
      }
    }

    if (delta4 !== 0n) {
      await client.query(
        `UPDATE sv_data.purchase_scheme
         SET reserved_benefit = GREATEST(0, reserved_benefit + $3::numeric), updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, schemeId, formatScaledDecimal(delta4, 4, 4)]
      );
    }

    const saved = (
      await client.query<{
        id: string;
        purchase_order_id: string;
        purchase_line_id: string;
        scheme_id: string;
        status: 'APPLIED' | 'REMOVED';
        financial_settlement_status: 'PENDING_FINANCIAL_APPROVAL' | 'SETTLED';
        preview_discount_amount: string;
        preview_free_quantity: string;
        preview_free_product_id: string | null;
        preview_net_unit_price: string;
        version: number;
        applied_at: string;
      }>(
        `INSERT INTO sv_data.purchase_applied_scheme (
          tenant_id, purchase_order_id, purchase_line_id, scheme_id, status,
          financial_settlement_status, preview_discount_amount, preview_free_quantity,
          preview_free_product_id, preview_net_unit_price, snapshot_json, applied_by
        ) VALUES ($1,$2,$3,$4,'APPLIED','PENDING_FINANCIAL_APPROVAL',$5,$6,$7,$8,$9::jsonb,$10)
        ON CONFLICT (tenant_id, purchase_line_id, scheme_id)
        DO UPDATE SET
          status='APPLIED',
          preview_discount_amount=EXCLUDED.preview_discount_amount,
          preview_free_quantity=EXCLUDED.preview_free_quantity,
          preview_free_product_id=EXCLUDED.preview_free_product_id,
          preview_net_unit_price=EXCLUDED.preview_net_unit_price,
          snapshot_json=EXCLUDED.snapshot_json,
          removed_by=NULL,
          removed_at=NULL,
          version=sv_data.purchase_applied_scheme.version + 1,
          applied_by=EXCLUDED.applied_by,
          applied_at=now()
        RETURNING id, purchase_order_id, purchase_line_id, scheme_id, status,
                  financial_settlement_status, preview_discount_amount::text, preview_free_quantity::text,
                  preview_free_product_id, preview_net_unit_price::text, version, applied_at::text`,
        [
          ctx.tenantId,
          orderId,
          lineId,
          schemeId,
          preview.previewDiscountAmount,
          preview.previewFreeQuantity,
          preview.previewFreeProductId,
          preview.previewNetUnitPrice,
          JSON.stringify(preview),
          ctx.userId
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_data.purchase_applied_scheme_history
        (tenant_id, purchase_order_id, purchase_line_id, scheme_id, event_type,
         preview_discount_amount, preview_free_quantity, reason, snapshot_json, actor_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
      [
        ctx.tenantId,
        orderId,
        lineId,
        schemeId,
        currentForSameScheme ? 'RECALCULATED' : 'APPLIED',
        preview.previewDiscountAmount,
        preview.previewFreeQuantity,
        reason ?? `Attached scheme ${scheme.code} to draft order line`,
        JSON.stringify(preview),
        ctx.userId
      ]
    );

    return {
      id: saved.id,
      purchaseOrderId: saved.purchase_order_id,
      purchaseLineId: saved.purchase_line_id,
      schemeId: saved.scheme_id,
      schemeCode: scheme.code,
      schemeName: scheme.name,
      schemeType: scheme.scheme_type,
      commercialMode: scheme.commercial_mode,
      status: saved.status,
      financialSettlementStatus: saved.financial_settlement_status,
      previewDiscountAmount: saved.preview_discount_amount,
      previewFreeQuantity: saved.preview_free_quantity,
      previewFreeProductId: saved.preview_free_product_id,
      previewNetUnitPrice: saved.preview_net_unit_price,
      version: saved.version,
      appliedAt: saved.applied_at
    };
  }

  async removeFromOrderLine(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string,
    lineId: string,
    schemeId?: string,
    reason = 'Removed by procurement user'
  ): Promise<{ removedCount: number }> {
    const order = (
      await client.query<{ status: string; organization_id: string; branch_id: string }>(
        `SELECT status, organization_id, branch_id FROM sv_data.purchase_document
         WHERE tenant_id=$1 AND id=$2 AND kind='ORDER' FOR UPDATE`,
        [ctx.tenantId, orderId]
      )
    ).rows[0];
    if (!order) throw new NotFoundException('Purchase order not found');
    if (order.status !== 'DRAFT') {
      throw new ConflictException('Purchase schemes may only be removed on DRAFT purchase orders');
    }
    this.assertOrgBranchScope(ctx, order.organization_id, order.branch_id);

    const rows = (
      await client.query<{
        id: string;
        scheme_id: string;
        preview_discount_amount: string;
        preview_free_quantity: string;
      }>(
        `SELECT id, scheme_id, preview_discount_amount::text, preview_free_quantity::text
         FROM sv_data.purchase_applied_scheme
         WHERE tenant_id=$1 AND purchase_order_id=$2 AND purchase_line_id=$3 AND status='APPLIED'
           AND ($4::uuid IS NULL OR scheme_id = $4)
         FOR UPDATE`,
        [ctx.tenantId, orderId, lineId, schemeId ?? null]
      )
    ).rows;
    if (rows.length === 0) throw new NotFoundException('No active applied scheme found on this line');

    for (const r of rows) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${ctx.tenantId}:pscheme:${r.scheme_id}`]);
      await client.query(
        `UPDATE sv_data.purchase_scheme
         SET reserved_benefit = GREATEST(0, reserved_benefit - $3::numeric), updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, r.scheme_id, r.preview_discount_amount]
      );
      await client.query(
        `UPDATE sv_data.purchase_applied_scheme
         SET status='REMOVED', removed_by=$3, removed_at=now(), version=version+1
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, r.id, ctx.userId]
      );
      await client.query(
        `INSERT INTO sv_data.purchase_applied_scheme_history
          (tenant_id, purchase_order_id, purchase_line_id, scheme_id, event_type,
           preview_discount_amount, preview_free_quantity, reason, snapshot_json, actor_user_id)
         VALUES ($1,$2,$3,$4,'REMOVED',$5,$6,$7,'{}'::jsonb,$8)`,
        [ctx.tenantId, orderId, lineId, r.scheme_id, r.preview_discount_amount, r.preview_free_quantity, reason, ctx.userId]
      );
    }

    return { removedCount: rows.length };
  }

  async recalculateOrderSchemes(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string
  ): Promise<{ recalculated: PurchaseAppliedSchemeDto[]; removedCount: number }> {
    const order = (
      await client.query<{ status: string; organization_id: string; branch_id: string }>(
        `SELECT status, organization_id, branch_id FROM sv_data.purchase_document
         WHERE tenant_id=$1 AND id=$2 AND kind='ORDER' FOR UPDATE`,
        [ctx.tenantId, orderId]
      )
    ).rows[0];
    if (!order) throw new NotFoundException('Purchase order not found');
    if (order.status !== 'DRAFT') {
      throw new ConflictException('Recalculation is permitted only while purchase order is DRAFT');
    }
    this.assertOrgBranchScope(ctx, order.organization_id, order.branch_id);

    const existing = (
      await client.query<{ purchase_line_id: string; scheme_id: string }>(
        `SELECT purchase_line_id, scheme_id FROM sv_data.purchase_applied_scheme
         WHERE tenant_id=$1 AND purchase_order_id=$2 AND status='APPLIED'`,
        [ctx.tenantId, orderId]
      )
    ).rows;

    const recalculated: PurchaseAppliedSchemeDto[] = [];
    let removedCount = 0;
    for (const item of existing) {
      try {
        recalculated.push(
          await this.applyToOrderLine(
            client,
            ctx,
            orderId,
            item.purchase_line_id,
            item.scheme_id,
            'Recalculated against latest draft quantities & scheme rules'
          )
        );
      } catch {
        const res = await this.removeFromOrderLine(
          client,
          ctx,
          orderId,
          item.purchase_line_id,
          item.scheme_id,
          'Auto-removed during recalculation after losing eligibility'
        );
        removedCount += res.removedCount;
      }
    }
    return { recalculated, removedCount };
  }

  async appliedHistory(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string
  ): Promise<{ activeSchemes: PurchaseAppliedSchemeDto[]; history: PurchaseAppliedSchemeHistoryDto[] }> {
    const order = (
      await client.query<{ organization_id: string; branch_id: string }>(
        `SELECT organization_id, branch_id FROM sv_data.purchase_document WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, orderId]
      )
    ).rows[0];
    if (!order) throw new NotFoundException('Purchase order not found');
    this.assertOrgBranchScope(ctx, order.organization_id, order.branch_id);

    const activeSchemes = (
      await client.query<{
        id: string;
        purchase_order_id: string;
        purchase_line_id: string;
        scheme_id: string;
        code: string;
        name: string;
        scheme_type: PurchaseSchemeType;
        commercial_mode: PurchaseSchemeCommercialMode;
        status: 'APPLIED' | 'REMOVED';
        financial_settlement_status: 'PENDING_FINANCIAL_APPROVAL' | 'SETTLED';
        preview_discount_amount: string;
        preview_free_quantity: string;
        preview_free_product_id: string | null;
        preview_net_unit_price: string;
        version: number;
        applied_at: string;
      }>(
        `SELECT a.id, a.purchase_order_id, a.purchase_line_id, a.scheme_id,
                s.code, s.name, s.scheme_type, s.commercial_mode, a.status,
                a.financial_settlement_status, a.preview_discount_amount::text, a.preview_free_quantity::text,
                a.preview_free_product_id, a.preview_net_unit_price::text, a.version, a.applied_at::text
         FROM sv_data.purchase_applied_scheme a
         JOIN sv_data.purchase_scheme s ON (s.tenant_id, s.id) = (a.tenant_id, a.scheme_id)
         WHERE a.tenant_id=$1 AND a.purchase_order_id=$2 AND a.status='APPLIED'
         ORDER BY a.applied_at DESC`,
        [ctx.tenantId, orderId]
      )
    ).rows.map((r) => ({
      id: r.id,
      purchaseOrderId: r.purchase_order_id,
      purchaseLineId: r.purchase_line_id,
      schemeId: r.scheme_id,
      schemeCode: r.code,
      schemeName: r.name,
      schemeType: r.scheme_type,
      commercialMode: r.commercial_mode,
      status: r.status,
      financialSettlementStatus: r.financial_settlement_status,
      previewDiscountAmount: r.preview_discount_amount,
      previewFreeQuantity: r.preview_free_quantity,
      previewFreeProductId: r.preview_free_product_id,
      previewNetUnitPrice: r.preview_net_unit_price,
      version: r.version,
      appliedAt: r.applied_at
    }));

    const history = (
      await client.query<{
        id: string;
        purchase_order_id: string;
        purchase_line_id: string;
        scheme_id: string;
        code: string;
        event_type: 'APPLIED' | 'RECALCULATED' | 'REMOVED' | 'REJECTED';
        preview_discount_amount: string;
        preview_free_quantity: string;
        reason: string;
        actor_user_id: string;
        happened_at: string;
      }>(
        `SELECT h.id, h.purchase_order_id, h.purchase_line_id, h.scheme_id, s.code,
                h.event_type, h.preview_discount_amount::text, h.preview_free_quantity::text,
                h.reason, h.actor_user_id, h.happened_at::text
         FROM sv_data.purchase_applied_scheme_history h
         JOIN sv_data.purchase_scheme s ON (s.tenant_id, s.id) = (h.tenant_id, h.scheme_id)
         WHERE h.tenant_id=$1 AND h.purchase_order_id=$2
         ORDER BY h.happened_at DESC
         LIMIT 200`,
        [ctx.tenantId, orderId]
      )
    ).rows.map((h) => ({
      id: h.id,
      purchaseOrderId: h.purchase_order_id,
      purchaseLineId: h.purchase_line_id,
      schemeId: h.scheme_id,
      schemeCode: h.code,
      eventType: h.event_type,
      previewDiscountAmount: h.preview_discount_amount,
      previewFreeQuantity: h.preview_free_quantity,
      reason: h.reason,
      actorUserId: h.actor_user_id,
      happenedAt: h.happened_at
    }));

    return { activeSchemes, history };
  }
}
