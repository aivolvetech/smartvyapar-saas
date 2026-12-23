import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  assertQuantityMatchesUomPrecision,
  calculateGstTaxBreakdown,
  divideBigIntWithRounding,
  formatExactScaledMinimum,
  formatScaledDecimal,
  parseDecimalScaled,
  parseExactDecimalStrict,
  type PriceBookDto,
  type PriceBookEntryDto,
  type PriceBookTierDto,
  type PriceBookType,
  type PriceResolutionSource,
  type PriceRevisionHistoryDto,
  type ResolvedPriceDto,
  type SupplyType,
  type TaxCalculationBreakdownDto,
  type TaxRateDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from './standard-object-adapter.service.js';

function normCode(val: string): string {
  return val.trim().toUpperCase().replace(/\s+/g, '_');
}

function validatePriceFloorAndMrp(
  ctx: VerifiedTenantContext,
  sellingPriceStr: string,
  mrpStr: string,
  minSellingPriceStr: string | null | undefined,
  purchasePriceStr: string
): void {
  const pur = parseDecimalScaled(purchasePriceStr, 4);
  const sel = parseDecimalScaled(sellingPriceStr, 4);
  const mrp = parseDecimalScaled(mrpStr, 4);
  const minP = minSellingPriceStr !== undefined && minSellingPriceStr !== null ? parseDecimalScaled(minSellingPriceStr, 4) : null;

  if (pur < 0n || sel < 0n || mrp < 0n || (minP !== null && minP < 0n)) {
    throw new BadRequestException('Prices cannot be negative');
  }
  if (mrp > 0n && sel > mrp) {
    throw new BadRequestException(`Selling price (${sellingPriceStr}) cannot exceed MRP (${mrpStr})`);
  }
  if (minP !== null && sel < minP && !ctx.effectivePermissions.includes('pricing.override_min_price')) {
    throw new ForbiddenException(
      `Selling price (${sellingPriceStr}) below minimum floor (${minSellingPriceStr}) requires pricing.override_min_price`
    );
  }
}

@Injectable()
export class PricingService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  async listPriceBooks(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { bookType?: PriceBookType; activeOnly?: boolean; includeArchived?: boolean }
  ): Promise<PriceBookDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Price Book');
    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates(ctx, params)];
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.bookType) {
      params.push(opts.bookType);
      clauses.push(`r.book_type = $${params.length}`);
    }
    return (
      await client.query<PriceBookDto>(
        `SELECT r.id, r.tenant_id, r.code, r.name, r.book_type, r.description, r.currency,
                r.organization_id, r.branch_id, r.effective_from::text, r.effective_to::text,
                r.priority, r.is_default, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.price_book r
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.is_default DESC, r.priority ASC, r.name ASC`,
        params
      )
    ).rows.map((r) => ({ ...r, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, r.custom_data_json) }));
  }

  async createPriceBook(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      code: string;
      name: string;
      bookType?: PriceBookType;
      description?: string;
      currency?: string;
      organizationId?: string | null;
      branchId?: string | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      priority?: number;
      isDefault?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<PriceBookDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Price Book');
    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });
    if (data.effectiveFrom && data.effectiveTo && data.effectiveTo < data.effectiveFrom) {
      throw new BadRequestException('effectiveTo cannot precede effectiveFrom');
    }

    const nCode = normCode(data.code);
    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.price_book WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [tenantId, nCode]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Price book code '${nCode}' already exists`);

    if (data.isDefault) {
      await client.query(`UPDATE sv_data.price_book SET is_default = false WHERE tenant_id = $1 AND is_default = true`, [
        tenantId
      ]);
    }

    const bType: PriceBookType = data.bookType ?? 'STANDARD';
    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: { code: nCode, name: data.name.trim(), book_type: bType }
    });

    const created = (
      await client.query<PriceBookDto>(
        `INSERT INTO sv_data.price_book (
           tenant_id, code, normalized_code, name, book_type, description, currency,
           organization_id, branch_id, effective_from, effective_to, priority, is_default,
           record_type_id, owner_user_id, custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14,$15,$16::jsonb,$15,$15)
         RETURNING id, tenant_id, code, name, book_type, description, currency,
                   organization_id, branch_id, effective_from::text, effective_to::text,
                   priority, is_default, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.code.trim(),
          nCode,
          data.name.trim(),
          bType,
          data.description?.trim() ?? '',
          (data.currency ?? 'INR').toUpperCase().slice(0, 3),
          scope.organizationId,
          scope.branchId,
          data.effectiveFrom ?? null,
          data.effectiveTo ?? null,
          data.priority ?? 100,
          Boolean(data.isDefault),
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData)
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'PRICE_BOOK_CREATED','price_book',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.code, name: created.name, bookType: bType })]
    );
    return { ...created, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, created.custom_data_json) };
  }

  async updatePriceBook(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    data: {
      version: number;
      name?: string;
      description?: string;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      priority?: number;
      isDefault?: boolean;
      active?: boolean;
    }
  ): Promise<PriceBookDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Price Book');
    const existing = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        tenantId,
        pbId
      ])
    ).rows[0];
    if (!existing) throw new NotFoundException('Price book not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) throw new ConflictException(`Optimistic lock conflict: expected ${existing.version}`);

    const effFrom = data.effectiveFrom !== undefined ? data.effectiveFrom : existing.effective_from;
    const effTo = data.effectiveTo !== undefined ? data.effectiveTo : existing.effective_to;
    if (effFrom && effTo && effTo < effFrom) throw new BadRequestException('effectiveTo cannot precede effectiveFrom');

    if (data.isDefault) {
      await client.query(
        `UPDATE sv_data.price_book SET is_default = false WHERE tenant_id = $1 AND is_default = true AND id <> $2`,
        [tenantId, pbId]
      );
    }

    const updated = (
      await client.query<PriceBookDto>(
        `UPDATE sv_data.price_book
         SET name = $3, description = $4, effective_from = $5::date, effective_to = $6::date,
             priority = $7, is_default = $8, active = $9,
             version = version + 1, updated_by = $10, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, code, name, book_type, description, currency,
                   organization_id, branch_id, effective_from::text, effective_to::text,
                   priority, is_default, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          pbId,
          data.name?.trim() ?? existing.name,
          data.description?.trim() ?? existing.description,
          effFrom,
          effTo,
          data.priority ?? existing.priority,
          data.isDefault ?? existing.is_default,
          data.active ?? existing.active,
          ctx.userId
        ]
      )
    ).rows[0]!;
    return { ...updated, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json) };
  }

  async setPriceBookArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    archived: boolean
  ): Promise<PriceBookDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Price Book');
    const existing = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        tenantId,
        pbId
      ])
    ).rows[0];
    if (!existing) throw new NotFoundException('Price book not found');
    this.adapter.assertRecordScope(ctx, existing);

    const updated = (
      await client.query<PriceBookDto>(
        `UPDATE sv_data.price_book
         SET archived = $3, active = CASE WHEN $3 THEN false ELSE active END,
             is_default = CASE WHEN $3 THEN false ELSE is_default END,
             version = version + 1, updated_by = $4, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, code, name, book_type, description, currency,
                   organization_id, branch_id, effective_from::text, effective_to::text,
                   priority, is_default, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [tenantId, pbId, archived, ctx.userId]
      )
    ).rows[0]!;
    return { ...updated, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json) };
  }

  async clonePriceBook(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    sourcePbId: string,
    data: { code: string; name: string }
  ): Promise<PriceBookDto> {
    const src = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        sourcePbId
      ])
    ).rows[0];
    if (!src || src.archived) throw new NotFoundException('Source price book not found');
    this.adapter.assertRecordScope(ctx, src);

    const cloned = await this.createPriceBook(client, tenantId, ctx, {
      code: data.code,
      name: data.name,
      bookType: src.book_type,
      description: src.description,
      currency: src.currency,
      organizationId: src.organization_id,
      branchId: src.branch_id,
      effectiveFrom: src.effective_from,
      effectiveTo: src.effective_to,
      priority: src.priority,
      isDefault: false
    });

    const entries = (
      await client.query<PriceBookEntryDto>(
        `SELECT * FROM sv_data.price_book_entry WHERE tenant_id = $1 AND price_book_id = $2 AND active = true`,
        [tenantId, sourcePbId]
      )
    ).rows;
    for (const e of entries) {
      const inserted = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.price_book_entry (
             tenant_id, price_book_id, product_id, uom_id, purchase_price, selling_price, mrp,
             min_selling_price, wholesale_price, max_discount_percent, tax_inclusive,
             effective_from, effective_to, active, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13::date,true,$14,$14)
           RETURNING id`,
          [
            tenantId,
            cloned.id,
            e.product_id,
            e.uom_id,
            e.purchase_price,
            e.selling_price,
            e.mrp,
            e.min_selling_price,
            e.wholesale_price,
            e.max_discount_percent,
            e.tax_inclusive,
            e.effective_from,
            e.effective_to,
            ctx.userId
          ]
        )
      ).rows[0]!;
      const tiers = (
        await client.query<PriceBookTierDto>(
          `SELECT * FROM sv_data.price_book_tier WHERE tenant_id = $1 AND price_book_entry_id = $2`,
          [tenantId, e.id]
        )
      ).rows;
      for (const t of tiers) {
        await client.query(
          `INSERT INTO sv_data.price_book_tier (tenant_id, price_book_entry_id, min_qty, max_qty, unit_price, discount_percent)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [tenantId, inserted.id, t.min_qty, t.max_qty, t.unit_price, t.discount_percent]
        );
      }
      await client.query(
        `INSERT INTO sv_data.price_revision_history (
           tenant_id, price_book_id, price_book_entry_id, product_id, uom_id, action, new_values_json, actor_user_id, reason
         ) VALUES ($1,$2,$3,$4,$5,'CREATED',$6::jsonb,$7,$8)`,
        [
          tenantId,
          cloned.id,
          inserted.id,
          e.product_id,
          e.uom_id,
          JSON.stringify({ sellingPrice: e.selling_price, mrp: e.mrp }),
          ctx.userId,
          `Cloned from price book ${src.code}`
        ]
      );
    }

    return cloned;
  }

  // ==================== Price Book Entries, Tiers & Revision History ====================

  async listEntries(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    opts?: { productId?: string; activeOnly?: boolean }
  ): Promise<PriceBookEntryDto[]> {
    const pb = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        pbId
      ])
    ).rows[0];
    if (!pb) throw new NotFoundException('Price book not found');
    this.adapter.assertRecordScope(ctx, pb);

    const params: unknown[] = [tenantId, pbId];
    const clauses = ['e.tenant_id = $1', 'e.price_book_id = $2'];
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`e.product_id = $${params.length}`);
    }
    if (opts?.activeOnly) clauses.push('e.active = true');

    const entries = (
      await client.query<PriceBookEntryDto>(
        `SELECT e.id, e.tenant_id, e.price_book_id, pb.code AS price_book_code, pb.name AS price_book_name,
                e.product_id, p.product_code, p.name AS product_name,
                e.uom_id, u.code AS uom_code,
                e.purchase_price::text, e.selling_price::text, e.mrp::text,
                e.min_selling_price::text, e.wholesale_price::text, e.max_discount_percent::text,
                e.tax_inclusive, e.effective_from::text, e.effective_to::text,
                e.active, e.version, e.created_at, e.updated_at
         FROM sv_data.price_book_entry e
         JOIN sv_data.price_book pb ON pb.tenant_id = e.tenant_id AND pb.id = e.price_book_id
         JOIN sv_data.product p ON p.tenant_id = e.tenant_id AND p.id = e.product_id
         LEFT JOIN sv_data.unit_of_measure u ON u.tenant_id = e.tenant_id AND u.id = e.uom_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY p.name ASC, e.effective_from DESC`,
        params
      )
    ).rows;

    if (entries.length === 0) return [];
    const entryIds = entries.map((e) => e.id);
    const tiers = (
      await client.query<PriceBookTierDto>(
        `SELECT id, tenant_id, price_book_entry_id, min_qty::text, max_qty::text,
                unit_price::text, discount_percent::text, created_at, updated_at
         FROM sv_data.price_book_tier
         WHERE tenant_id = $1 AND price_book_entry_id = ANY($2::uuid[])
         ORDER BY min_qty ASC`,
        [tenantId, entryIds]
      )
    ).rows;

    const pbMeta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    this.adapter.assertStandardObjectAction(pbMeta, 'read', 'Price Book');
    const canReadPurchase = this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'purchase_price');
    const canReadMin = this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'min_selling_price');
    const canReadWholesale = this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'wholesale_price');

    return entries.map((e) => ({
      ...e,
      purchase_price: canReadPurchase ? e.purchase_price : null,
      min_selling_price: canReadMin ? e.min_selling_price : null,
      wholesale_price: canReadWholesale ? e.wholesale_price : null,
      tiers: tiers.filter((t) => t.price_book_entry_id === e.id)
    }));
  }

  private async checkOverlap(
    client: PoolClient,
    tenantId: string,
    pbId: string,
    productId: string,
    uomId: string | null,
    effectiveFrom: string,
    effectiveTo: string | null,
    excludeEntryId?: string
  ): Promise<void> {
    const overlap = (
      await client.query(
        `SELECT 1 FROM sv_data.price_book_entry
         WHERE tenant_id = $1
           AND price_book_id = $2
           AND product_id = $3
           AND active = true
           AND (
             ($4::uuid IS NULL AND uom_id IS NULL)
             OR uom_id = $4::uuid
           )
           AND effective_from <= COALESCE($6::date, '9999-12-31'::date)
           AND COALESCE(effective_to, '9999-12-31'::date) >= $5::date
           AND ($7::uuid IS NULL OR id <> $7::uuid)
         LIMIT 1`,
        [tenantId, pbId, productId, uomId, effectiveFrom, effectiveTo, excludeEntryId ?? null]
      )
    ).rowCount;
    if (overlap) {
      throw new ConflictException(
        'Overlapping active price rule exists for this price book, product, UOM, and effective date window'
      );
    }
  }

  async createEntry(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    data: {
      productId: string;
      uomId?: string | null;
      purchasePrice?: string;
      sellingPrice: string;
      mrp?: string;
      minSellingPrice?: string | null;
      wholesalePrice?: string | null;
      maxDiscountPercent?: string;
      taxInclusive?: boolean;
      effectiveFrom: string;
      effectiveTo?: string | null;
      reason?: string;
      tiers?: Array<{ minQty: string; maxQty?: string | null; unitPrice: string; discountPercent?: string | null }>;
    }
  ): Promise<PriceBookEntryDto> {
    const pb = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        tenantId,
        pbId
      ])
    ).rows[0];
    if (!pb || pb.archived) throw new NotFoundException('Price book not found');
    this.adapter.assertRecordScope(ctx, pb);

    const prod = (
      await client.query<{ base_uom_id: string; archived: boolean }>(
        `SELECT base_uom_id, archived FROM sv_data.product WHERE tenant_id = $1 AND id = $2`,
        [tenantId, data.productId]
      )
    ).rows[0];
    if (!prod || prod.archived) throw new BadRequestException('Invalid or archived productId');

    const resolvedUomId = data.uomId ?? null;
    if (resolvedUomId && resolvedUomId !== prod.base_uom_id) {
      const pu = (
        await client.query(`SELECT 1 FROM sv_data.product_uom WHERE tenant_id = $1 AND product_id = $2 AND uom_id = $3 AND active = true`, [
          tenantId,
          data.productId,
          resolvedUomId
        ])
      ).rowCount;
      if (!pu) throw new BadRequestException('Selected UOM is not configured on target product');
    }

    if (data.effectiveTo && data.effectiveTo < data.effectiveFrom) {
      throw new BadRequestException('effectiveTo cannot precede effectiveFrom');
    }

    const purchasePrice = data.purchasePrice ?? '0.0000';
    const mrp = data.mrp ?? '0.0000';
    validatePriceFloorAndMrp(ctx, data.sellingPrice, mrp, data.minSellingPrice, purchasePrice);

    await this.checkOverlap(client, tenantId, pbId, data.productId, resolvedUomId, data.effectiveFrom, data.effectiveTo ?? null);

    const entry = (
      await client.query<PriceBookEntryDto>(
        `INSERT INTO sv_data.price_book_entry (
           tenant_id, price_book_id, product_id, uom_id, purchase_price, selling_price, mrp,
           min_selling_price, wholesale_price, max_discount_percent, tax_inclusive,
           effective_from, effective_to, active, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13::date,true,$14,$14)
         RETURNING id, tenant_id, price_book_id, product_id, uom_id,
                   purchase_price::text, selling_price::text, mrp::text,
                   min_selling_price::text, wholesale_price::text, max_discount_percent::text,
                   tax_inclusive, effective_from::text, effective_to::text, active, version, created_at, updated_at`,
        [
          tenantId,
          pbId,
          data.productId,
          resolvedUomId,
          purchasePrice,
          data.sellingPrice,
          mrp,
          data.minSellingPrice ?? null,
          data.wholesalePrice ?? null,
          data.maxDiscountPercent ?? '100.00',
          Boolean(data.taxInclusive),
          data.effectiveFrom,
          data.effectiveTo ?? null,
          ctx.userId
        ]
      )
    ).rows[0]!;

    if (data.tiers?.length) {
      await this.replaceTiersInternal(client, tenantId, ctx, entry.id, mrp, data.minSellingPrice ?? null, data.tiers);
    }

    await client.query(
      `INSERT INTO sv_data.price_revision_history (
         tenant_id, price_book_id, price_book_entry_id, product_id, uom_id, action, new_values_json, actor_user_id, reason
       ) VALUES ($1,$2,$3,$4,$5,'CREATED',$6::jsonb,$7,$8)`,
      [
        tenantId,
        pbId,
        entry.id,
        data.productId,
        resolvedUomId,
        JSON.stringify({
          sellingPrice: data.sellingPrice,
          mrp,
          minSellingPrice: data.minSellingPrice ?? null,
          effectiveFrom: data.effectiveFrom,
          effectiveTo: data.effectiveTo ?? null
        }),
        ctx.userId,
        data.reason?.trim() ?? 'Price entry created'
      ]
    );

    const list = await this.listEntries(client, tenantId, ctx, pbId, { productId: data.productId });
    return list.find((item) => item.id === entry.id)!;
  }

  async updateEntry(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    entryId: string,
    data: {
      version: number;
      purchasePrice?: string;
      sellingPrice?: string;
      mrp?: string;
      minSellingPrice?: string | null;
      wholesalePrice?: string | null;
      maxDiscountPercent?: string;
      taxInclusive?: boolean;
      effectiveFrom?: string;
      effectiveTo?: string | null;
      active?: boolean;
      reason?: string;
    }
  ): Promise<PriceBookEntryDto> {
    const pb = (
      await client.query<PriceBookDto>(`SELECT * FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        pbId
      ])
    ).rows[0];
    if (!pb) throw new NotFoundException('Price book not found');
    this.adapter.assertRecordScope(ctx, pb);

    const existing = (
      await client.query<PriceBookEntryDto>(
        `SELECT id, tenant_id, price_book_id, product_id, uom_id, purchase_price::text, selling_price::text,
                mrp::text, min_selling_price::text, wholesale_price::text, max_discount_percent::text,
                tax_inclusive, effective_from::text, effective_to::text, active, version, created_at, updated_at
         FROM sv_data.price_book_entry WHERE tenant_id = $1 AND price_book_id = $2 AND id = $3 FOR UPDATE`,
        [tenantId, pbId, entryId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Price book entry not found');
    if (existing.version !== data.version) throw new ConflictException(`Optimistic lock conflict: expected ${existing.version}`);

    const pbMeta = await this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx);
    const editedCore: string[] = [];
    if (data.purchasePrice !== undefined) editedCore.push('purchase_price');
    if (data.minSellingPrice !== undefined) editedCore.push('min_selling_price');
    if (data.wholesalePrice !== undefined) editedCore.push('wholesale_price');
    this.adapter.assertCoreFieldEditsPermitted(ctx, pbMeta, editedCore);

    const nextPur = data.purchasePrice ?? (existing.purchase_price ?? '0.0000');
    const nextSel = data.sellingPrice ?? existing.selling_price;
    const nextMrp = data.mrp ?? existing.mrp;
    const nextMin = data.minSellingPrice !== undefined ? data.minSellingPrice : existing.min_selling_price;
    const nextFrom = data.effectiveFrom ?? existing.effective_from;
    const nextTo = data.effectiveTo !== undefined ? data.effectiveTo : existing.effective_to;
    const nextActive = data.active ?? existing.active;
    if (nextTo && nextTo < nextFrom) throw new BadRequestException('effectiveTo cannot precede effectiveFrom');

    validatePriceFloorAndMrp(ctx, nextSel, nextMrp, nextMin, nextPur);
    if (nextActive) {
      await this.checkOverlap(client, tenantId, pbId, existing.product_id, existing.uom_id, nextFrom, nextTo, entryId);
    }

    await client.query(
      `UPDATE sv_data.price_book_entry
       SET purchase_price = $3, selling_price = $4, mrp = $5, min_selling_price = $6,
           wholesale_price = $7, max_discount_percent = $8, tax_inclusive = $9,
           effective_from = $10::date, effective_to = $11::date, active = $12,
           version = version + 1, updated_by = $13, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [
        tenantId,
        entryId,
        nextPur,
        nextSel,
        nextMrp,
        nextMin,
        data.wholesalePrice !== undefined ? data.wholesalePrice : existing.wholesale_price,
        data.maxDiscountPercent ?? existing.max_discount_percent,
        data.taxInclusive ?? existing.tax_inclusive,
        nextFrom,
        nextTo,
        nextActive,
        ctx.userId
      ]
    );

    await client.query(
      `INSERT INTO sv_data.price_revision_history (
         tenant_id, price_book_id, price_book_entry_id, product_id, uom_id, action, old_values_json, new_values_json, actor_user_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
      [
        tenantId,
        pbId,
        entryId,
        existing.product_id,
        existing.uom_id,
        data.active === false && existing.active ? 'DEACTIVATED' : 'UPDATED',
        JSON.stringify({ sellingPrice: existing.selling_price, mrp: existing.mrp, active: existing.active }),
        JSON.stringify({ sellingPrice: nextSel, mrp: nextMrp, active: nextActive }),
        ctx.userId,
        data.reason?.trim() ?? 'Price entry updated'
      ]
    );

    const list = await this.listEntries(client, tenantId, ctx, pbId, { productId: existing.product_id });
    return list.find((item) => item.id === entryId)!;
  }

  private async replaceTiersInternal(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    entryId: string,
    mrpStr: string,
    minSellingStr: string | null,
    tiers: Array<{ minQty: string; maxQty?: string | null; unitPrice: string; discountPercent?: string | null }>
  ): Promise<void> {
    const sorted = [...tiers].sort((a, b) => {
      const diff = parseDecimalScaled(a.minQty, 6) - parseDecimalScaled(b.minQty, 6);
      return diff < 0n ? -1 : diff > 0n ? 1 : 0;
    });
    const mrp4 = parseDecimalScaled(mrpStr, 4);
    const min4 = minSellingStr !== null ? parseDecimalScaled(minSellingStr, 4) : null;

    let prevMax: bigint | null = null;
    for (let i = 0; i < sorted.length; i += 1) {
      const t = sorted[i]!;
      const minQ = parseDecimalScaled(t.minQty, 6);
      const maxQ = t.maxQty !== undefined && t.maxQty !== null ? parseDecimalScaled(t.maxQty, 6) : null;
      const uPrice = parseDecimalScaled(t.unitPrice, 4);
      if (minQ <= 0n || uPrice < 0n || (maxQ !== null && maxQ < minQ)) {
        throw new BadRequestException('Invalid quantity tier bounds or unit price');
      }
      if (mrp4 > 0n && uPrice > mrp4) {
        throw new BadRequestException('Tier unitPrice cannot exceed MRP');
      }
      if (min4 !== null && uPrice < min4 && !ctx.effectivePermissions.includes('pricing.override_min_price')) {
        throw new ForbiddenException('Tier unitPrice below minimum selling floor requires pricing.override_min_price');
      }
      if (i > 0) {
        if (prevMax === null || minQ <= prevMax) {
          throw new ConflictException('Overlapping quantity tiers are not allowed');
        }
      }
      prevMax = maxQ;
    }

    await client.query(`DELETE FROM sv_data.price_book_tier WHERE tenant_id = $1 AND price_book_entry_id = $2`, [
      tenantId,
      entryId
    ]);
    for (const t of sorted) {
      await client.query(
        `INSERT INTO sv_data.price_book_tier (tenant_id, price_book_entry_id, min_qty, max_qty, unit_price, discount_percent)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [tenantId, entryId, t.minQty, t.maxQty ?? null, t.unitPrice, t.discountPercent ?? null]
      );
    }
  }

  async replaceEntryTiers(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    pbId: string,
    entryId: string,
    tiers: Array<{ minQty: string; maxQty?: string | null; unitPrice: string; discountPercent?: string | null }>
  ): Promise<PriceBookEntryDto> {
    const entry = (
      await client.query<PriceBookEntryDto>(
        `SELECT e.id, e.price_book_id, e.product_id, e.uom_id, e.mrp::text, e.min_selling_price::text
         FROM sv_data.price_book_entry e WHERE e.tenant_id = $1 AND e.price_book_id = $2 AND e.id = $3 FOR UPDATE`,
        [tenantId, pbId, entryId]
      )
    ).rows[0];
    if (!entry) throw new NotFoundException('Price book entry not found');

    await this.replaceTiersInternal(client, tenantId, ctx, entryId, entry.mrp, entry.min_selling_price, tiers);

    await client.query(
      `INSERT INTO sv_data.price_revision_history (
         tenant_id, price_book_id, price_book_entry_id, product_id, uom_id, action, new_values_json, actor_user_id, reason
       ) VALUES ($1,$2,$3,$4,$5,'TIER_UPDATED',$6::jsonb,$7,'Quantity tiers replaced')`,
      [tenantId, pbId, entryId, entry.product_id, entry.uom_id, JSON.stringify({ tiers }), ctx.userId]
    );

    const list = await this.listEntries(client, tenantId, ctx, pbId, { productId: entry.product_id });
    return list.find((item) => item.id === entryId)!;
  }

  async listPriceRevisions(
    client: PoolClient,
    tenantId: string,
    opts?: { productId?: string; priceBookId?: string; limit?: number }
  ): Promise<PriceRevisionHistoryDto[]> {
    const params: unknown[] = [tenantId];
    const clauses = ['tenant_id = $1'];
    if (opts?.productId) {
      params.push(opts.productId);
      clauses.push(`product_id = $${params.length}`);
    }
    if (opts?.priceBookId) {
      params.push(opts.priceBookId);
      clauses.push(`price_book_id = $${params.length}`);
    }
    params.push(Math.min(Math.max(opts?.limit ?? 50, 1), 200));
    return (
      await client.query<PriceRevisionHistoryDto>(
        `SELECT id, tenant_id, price_book_id, price_book_entry_id, product_id, uom_id, action,
                old_values_json, new_values_json, actor_user_id, reason, created_at
         FROM sv_data.price_revision_history
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC LIMIT $${params.length}`,
        params
      )
    ).rows;
  }

  // ==================== Deterministic Price Resolution Engine ====================

  async resolvePrice(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    params: {
      productId: string;
      customerId?: string | null;
      uomId?: string | null;
      quantity?: string;
      asOfDate?: string;
      organizationId?: string | null;
      branchId?: string | null;
      currency?: string;
      supplyType?: SupplyType;
      includeTaxBreakdown?: boolean;
    }
  ): Promise<ResolvedPriceDto> {
    const asOf = params.asOfDate ?? new Date().toISOString().slice(0, 10);
    const qtyStr = params.quantity ?? '1';
    let qty6: bigint;
    try {
      qty6 = parseExactDecimalStrict(qtyStr, 6);
    } catch (err: unknown) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Invalid quantity');
    }
    if (qty6 <= 0n) throw new BadRequestException('Quantity must be greater than zero');

    const [prodMeta, pbMeta, custMeta] = await Promise.all([
      this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx),
      this.adapter.resolveStandardMetadata(client, tenantId, 'price_book', ctx),
      this.adapter.resolveStandardMetadata(client, tenantId, 'customer', ctx)
    ]);
    this.adapter.assertStandardObjectAction(prodMeta, 'read', 'Product');
    this.adapter.assertStandardObjectAction(pbMeta, 'read', 'Price Book');

    // Phase 0 M10.1: Validate requested organization & branch authorization and parent-child link upfront
    const reqScope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: params.organizationId ?? null,
      branchId: params.branchId ?? null
    });

    const product = (
      await client.query<{
        id: string;
        product_code: string;
        name: string;
        base_uom_id: string;
        base_uom_code: string;
        base_decimal_allowed: boolean;
        base_decimal_places: number;
        tax_rate_id: string | null;
        tax_inclusive: boolean;
        purchase_price: string;
        selling_price: string;
        mrp: string;
        min_selling_price: string | null;
        organization_id: string | null;
        branch_id: string | null;
        active: boolean;
        archived: boolean;
      }>(
        `SELECT p.id, p.product_code, p.name, p.base_uom_id, u.code AS base_uom_code,
                u.decimal_allowed AS base_decimal_allowed, u.decimal_places AS base_decimal_places,
                p.tax_rate_id, p.tax_inclusive, p.purchase_price::text, p.selling_price::text,
                p.mrp::text, p.min_selling_price::text, p.organization_id, p.branch_id, p.active, p.archived
         FROM sv_data.product p
         JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
         WHERE p.tenant_id = $1 AND p.id = $2`,
        [tenantId, params.productId]
      )
    ).rows[0];
    if (!product || product.archived || !product.active) {
      throw new NotFoundException('Active product not found for price resolution');
    }
    this.adapter.assertProductReadScope(ctx, product);

    const targetUomId = params.uomId ?? product.base_uom_id;
    let targetUomCode = product.base_uom_code;
    let targetDecAllowed = product.base_decimal_allowed;
    let targetDecPlaces = product.base_decimal_places;
    let conversionFactor = '1.000000';
    if (targetUomId !== product.base_uom_id) {
      const pu = (
        await client.query<{
          conversion_factor: string;
          uom_code: string;
          decimal_allowed: boolean;
          decimal_places: number;
          u_active: boolean;
          active: boolean;
        }>(
          `SELECT pu.conversion_factor::text, u.code AS uom_code,
                  u.decimal_allowed, u.decimal_places, u.active AS u_active, pu.active
           FROM sv_data.product_uom pu
           JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
           WHERE pu.tenant_id = $1 AND pu.product_id = $2 AND pu.uom_id = $3 AND u.archived = false`,
          [tenantId, product.id, targetUomId]
        )
      ).rows[0];
      if (!pu || !pu.active || !pu.u_active) {
        throw new BadRequestException('Selected UOM is not configured or active on this product');
      }
      conversionFactor = pu.conversion_factor;
      targetUomCode = pu.uom_code;
      targetDecAllowed = pu.decimal_allowed;
      targetDecPlaces = pu.decimal_places;
    }

    try {
      assertQuantityMatchesUomPrecision(qtyStr, targetDecAllowed, targetDecPlaces, targetUomCode);
    } catch (err: unknown) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Incompatible UOM quantity precision');
    }

    let customerPbId: string | null = null;
    let customerType: string | null = null;
    let custOrgId: string | null = null;
    let custBranchId: string | null = null;

    if (params.customerId) {
      this.adapter.assertStandardObjectAction(custMeta, 'read', 'Customer');
      const cust = (
        await client.query<{
          assigned_price_book_id: string | null;
          customer_type: string;
          organization_id: string | null;
          branch_id: string | null;
          active: boolean;
          archived: boolean;
        }>(
          `SELECT assigned_price_book_id, customer_type, organization_id, branch_id, active, archived
           FROM sv_data.customer WHERE tenant_id = $1 AND id = $2`,
          [tenantId, params.customerId]
        )
      ).rows[0];
      if (!cust || cust.archived || !cust.active) {
        throw new NotFoundException('Active customer not found');
      }
      this.adapter.assertRecordScope(ctx, cust);
      if (reqScope.organizationId && cust.organization_id && cust.organization_id !== reqScope.organizationId) {
        throw new BadRequestException('Customer organization does not match requested organization scope');
      }
      if (reqScope.branchId && cust.branch_id && cust.branch_id !== reqScope.branchId) {
        throw new BadRequestException('Customer branch does not match requested branch scope');
      }
      customerPbId = this.adapter.isCoreFieldReadable(ctx, custMeta.flsMap, 'assigned_price_book_id')
        ? cust.assigned_price_book_id
        : null;
      customerType = cust.customer_type;
      custOrgId = cust.organization_id;
      custBranchId = cust.branch_id;
    }

    const effectiveScope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: reqScope.organizationId ?? custOrgId ?? product.organization_id ?? null,
      branchId: reqScope.branchId ?? custBranchId ?? product.branch_id ?? null
    });
    const resolvedOrgId = effectiveScope.organizationId;
    const resolvedBranchId = effectiveScope.branchId;

    let orgBaseCurrency = 'INR';
    if (resolvedOrgId) {
      const osRow = (
        await client.query<{ base_currency: string }>(
          `SELECT base_currency FROM sv_data.organization_settings WHERE tenant_id = $1 AND organization_id = $2`,
          [tenantId, resolvedOrgId]
        )
      ).rows[0];
      if (osRow?.base_currency) {
        orgBaseCurrency = osRow.base_currency.trim().toUpperCase();
      }
    }
    const targetCurrency = (params.currency?.trim().toUpperCase() || orgBaseCurrency).slice(0, 3);

    // Load active date-valid price books scoped strictly by user org/branch authorization & currency
    const pbParams: unknown[] = [tenantId, asOf, targetCurrency];
    const pbScopeClauses = this.adapter.buildScopeSqlPredicates(ctx, pbParams, 'r');
    const rawBooks = (
      await client.query<PriceBookDto>(
        `SELECT r.id, r.tenant_id, r.code, r.name, r.book_type, r.currency, r.organization_id, r.branch_id,
                r.effective_from::text, r.effective_to::text, r.priority, r.is_default, r.active, r.archived
         FROM sv_data.price_book r
         WHERE r.tenant_id = $1
           AND r.archived = false
           AND r.active = true
           AND (r.effective_from IS NULL OR r.effective_from <= $2::date)
           AND (r.effective_to IS NULL OR r.effective_to >= $2::date)
           AND upper(r.currency) = $3
           ${pbScopeClauses.length > 0 ? `AND ${pbScopeClauses.join(' AND ')}` : ''}
         ORDER BY r.priority ASC, r.updated_at DESC`,
        pbParams
      )
    ).rows;

    const isBookCompatible = (book: PriceBookDto): boolean => {
      if (book.organization_id && book.organization_id !== resolvedOrgId) return false;
      if (book.branch_id && book.branch_id !== resolvedBranchId) return false;
      if (ctx.allowedOrganizations.length > 0 && book.organization_id && !ctx.allowedOrganizations.includes(book.organization_id)) {
        return false;
      }
      if (ctx.allowedBranches.length > 0 && book.branch_id && !ctx.allowedBranches.includes(book.branch_id)) {
        return false;
      }
      return true;
    };
    const books = rawBooks.filter(isBookCompatible);

    if (customerPbId) {
      const assignedAuthorized = books.some((b) => b.id === customerPbId);
      if (!assignedAuthorized) {
        // Explicit check whether customer's price book exists in tenant but violates scope/org/branch/currency
        const existsOther = (
          await client.query<{ organization_id: string | null; branch_id: string | null; currency: string; active: boolean; archived: boolean }>(
            `SELECT organization_id, branch_id, currency, active, archived FROM sv_data.price_book WHERE tenant_id = $1 AND id = $2`,
            [tenantId, customerPbId]
          )
        ).rows[0];
        if (existsOther && existsOther.active && !existsOther.archived) {
          throw new ForbiddenException(
            'Customer-assigned price book is not authorized or compatible with requested organization, branch, or currency'
          );
        }
      }
    }

    const orderedCandidates: Array<{ book: PriceBookDto; source: PriceResolutionSource }> = [];
    const seenBookIds = new Set<string>();
    const addCandidate = (book: PriceBookDto | undefined, source: PriceResolutionSource) => {
      if (!book || seenBookIds.has(book.id)) return;
      seenBookIds.add(book.id);
      orderedCandidates.push({ book, source });
    };

    if (customerPbId) addCandidate(books.find((b) => b.id === customerPbId), 'CUSTOMER_PRICE_BOOK');
    if (resolvedBranchId) {
      for (const b of books.filter((x) => x.branch_id === resolvedBranchId)) addCandidate(b, 'BRANCH_PRICE_BOOK');
    }
    if (resolvedOrgId) {
      for (const b of books.filter((x) => x.organization_id === resolvedOrgId && !x.branch_id)) addCandidate(b, 'ORG_PRICE_BOOK');
    }
    const desiredBookType: PriceBookType | null =
      customerType === 'RETAILER'
        ? 'RETAIL'
        : customerType === 'DISTRIBUTOR'
          ? 'DISTRIBUTOR'
          : customerType === 'WHOLESALER'
            ? 'WHOLESALE'
            : null;
    if (desiredBookType) {
      for (const b of books.filter((x) => x.book_type === desiredBookType && !x.organization_id && !x.branch_id)) {
        addCandidate(b, 'TYPE_PRICE_BOOK');
      }
    }
    addCandidate(books.find((b) => b.is_default), 'DEFAULT_PRICE_BOOK');

    const findEntry = async (pbId: string, uomIdMatch: string | null, isBase: boolean) => {
      return (
        await client.query<PriceBookEntryDto>(
          `SELECT id, tenant_id, price_book_id, product_id, uom_id,
                  purchase_price::text, selling_price::text, mrp::text,
                  min_selling_price::text, wholesale_price::text, max_discount_percent::text,
                  tax_inclusive, effective_from::text, effective_to::text, active, version
           FROM sv_data.price_book_entry
           WHERE tenant_id = $1 AND price_book_id = $2 AND product_id = $3 AND active = true
             AND effective_from <= $4::date AND (effective_to IS NULL OR effective_to >= $4::date)
             AND (($5::boolean = true AND (uom_id = $6 OR uom_id IS NULL)) OR ($5::boolean = false AND uom_id = $6))
           ORDER BY CASE WHEN uom_id = $6 THEN 0 ELSE 1 END, effective_from DESC
           LIMIT 1`,
          [tenantId, pbId, product.id, asOf, isBase, uomIdMatch]
        )
      ).rows[0] ?? null;
    };

    const matchTier = async (entryId: string, matchQtyStr: string) => {
      return (
        await client.query<PriceBookTierDto>(
          `SELECT id, tenant_id, price_book_entry_id, min_qty::text, max_qty::text, unit_price::text, discount_percent::text
           FROM sv_data.price_book_tier
           WHERE tenant_id = $1 AND price_book_entry_id = $2
             AND min_qty <= $3::numeric AND (max_qty IS NULL OR max_qty >= $3::numeric)
           ORDER BY min_qty DESC LIMIT 1`,
          [tenantId, entryId, matchQtyStr]
        )
      ).rows[0] ?? null;
    };

    const mulExact4 = (priceStr: string | null, factor6Str: string): string | null => {
      if (priceStr === null) return null;
      const p4 = parseDecimalScaled(priceStr, 4);
      const f6 = parseDecimalScaled(factor6Str, 6);
      const scaled4 = divideBigIntWithRounding(p4 * f6, 1_000_000n, 'HALF_UP');
      return formatScaledDecimal(scaled4, 4, 4);
    };

    let resolved: Omit<ResolvedPriceDto, 'tax_breakdown'> | null = null;

    for (const cand of orderedCandidates) {
      // 1. Explicit target UOM match
      const explicit = await findEntry(cand.book.id, targetUomId, targetUomId === product.base_uom_id);
      if (explicit) {
        const tier = await matchTier(explicit.id, qtyStr);
        resolved = {
          product_id: product.id,
          product_code: product.product_code,
          product_name: product.name,
          uom_id: targetUomId,
          uom_code: targetUomCode,
          quantity: formatExactScaledMinimum(qty6, 6, 3),
          price_book_id: cand.book.id,
          price_book_code: cand.book.code,
          price_book_name: cand.book.name,
          price_book_entry_id: explicit.id,
          resolution_source: cand.source,
          derivation_mode: 'EXPLICIT_UOM',
          conversion_factor: conversionFactor,
          applied_tier_id: tier?.id ?? null,
          unit_selling_price: tier ? tier.unit_price : explicit.selling_price,
          mrp: explicit.mrp,
          min_selling_price: explicit.min_selling_price,
          wholesale_price: explicit.wholesale_price,
          purchase_price: explicit.purchase_price,
          tax_inclusive: explicit.tax_inclusive,
          currency: cand.book.currency,
          effective_as_of: asOf
        };
        break;
      }

      // 2. Base UOM derived fallback inside same candidate price book
      if (targetUomId !== product.base_uom_id) {
        const baseEntry = await findEntry(cand.book.id, product.base_uom_id, true);
        if (baseEntry) {
          const baseQty12 = qty6 * parseExactDecimalStrict(conversionFactor, 6);
          const baseQtyStr = formatExactScaledMinimum(baseQty12, 12, 6);
          const tier = await matchTier(baseEntry.id, baseQtyStr);
          const unitBase = tier ? tier.unit_price : baseEntry.selling_price;
          resolved = {
            product_id: product.id,
            product_code: product.product_code,
            product_name: product.name,
            uom_id: targetUomId,
            uom_code: targetUomCode,
            quantity: formatExactScaledMinimum(qty6, 6, 3),
            price_book_id: cand.book.id,
            price_book_code: cand.book.code,
            price_book_name: cand.book.name,
            price_book_entry_id: baseEntry.id,
            resolution_source: cand.source,
            derivation_mode: 'DERIVED_FROM_BASE_UOM',
            conversion_factor: conversionFactor,
            applied_tier_id: tier?.id ?? null,
            unit_selling_price: mulExact4(unitBase, conversionFactor)!,
            mrp: mulExact4(baseEntry.mrp, conversionFactor)!,
            min_selling_price: mulExact4(baseEntry.min_selling_price, conversionFactor),
            wholesale_price: mulExact4(baseEntry.wholesale_price, conversionFactor),
            purchase_price: mulExact4(baseEntry.purchase_price, conversionFactor)!,
            tax_inclusive: baseEntry.tax_inclusive,
            currency: cand.book.currency,
            effective_as_of: asOf
          };
          break;
        }
      }
    }

    if (!resolved) {
      if (targetCurrency !== orgBaseCurrency) {
        throw new BadRequestException(
          `Requested currency ${targetCurrency} does not match organization base currency ${orgBaseCurrency} and no matching price book exists`
        );
      }
      resolved = {
        product_id: product.id,
        product_code: product.product_code,
        product_name: product.name,
        uom_id: targetUomId,
        uom_code: targetUomCode,
        quantity: formatExactScaledMinimum(qty6, 6, 3),
        price_book_id: null,
        price_book_code: null,
        price_book_name: null,
        price_book_entry_id: null,
        resolution_source: 'PRODUCT_MASTER_FALLBACK',
        derivation_mode: 'MASTER_DEFAULT',
        conversion_factor: conversionFactor,
        applied_tier_id: null,
        unit_selling_price: mulExact4(product.selling_price, conversionFactor)!,
        mrp: mulExact4(product.mrp, conversionFactor)!,
        min_selling_price: mulExact4(product.min_selling_price, conversionFactor),
        wholesale_price: null,
        purchase_price: mulExact4(product.purchase_price, conversionFactor)!,
        tax_inclusive: product.tax_inclusive,
        currency: targetCurrency,
        effective_as_of: asOf
      };
    }

    // Phase 0 M10.1: Enforce Field-Level Security on sensitive pricing response fields
    const canReadPurchase =
      this.adapter.isCoreFieldReadable(ctx, prodMeta.flsMap, 'purchase_price') &&
      this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'purchase_price');
    const canReadMinSelling =
      this.adapter.isCoreFieldReadable(ctx, prodMeta.flsMap, 'min_selling_price') &&
      this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'min_selling_price');
    const canReadWholesale = this.adapter.isCoreFieldReadable(ctx, pbMeta.flsMap, 'wholesale_price');

    let taxBreakdown: TaxCalculationBreakdownDto | null = null;
    if (params.includeTaxBreakdown && product.tax_rate_id) {
      const tr = (
        await client.query<TaxRateDto>(
          `SELECT id, tax_code, tax_type, rate_percent::text, cgst_percent::text, sgst_percent::text,
                  igst_percent::text, cess_percent::text, rounding_mode, rounding_scale
           FROM sv_data.tax_rate
           WHERE tenant_id = $1 AND id = $2 AND active = true AND archived = false
             AND effective_from <= $3::date AND (effective_to IS NULL OR effective_to >= $3::date)`,
          [tenantId, product.tax_rate_id, asOf]
        )
      ).rows[0];
      if (tr) {
        taxBreakdown = calculateGstTaxBreakdown({
          taxRateId: tr.id,
          taxCode: tr.tax_code,
          taxType: tr.tax_type,
          ratePercent: tr.rate_percent,
          cgstPercent: tr.cgst_percent,
          sgstPercent: tr.sgst_percent,
          igstPercent: tr.igst_percent,
          cessPercent: tr.cess_percent,
          roundingMode: tr.rounding_mode,
          roundingScale: tr.rounding_scale,
          unitPrice: resolved.unit_selling_price,
          quantity: qtyStr,
          taxInclusive: resolved.tax_inclusive,
          supplyType: params.supplyType ?? 'INTRA_STATE'
        });
      }
    }

    return {
      ...resolved,
      purchase_price: canReadPurchase ? resolved.purchase_price : null,
      min_selling_price: canReadMinSelling ? resolved.min_selling_price : null,
      wholesale_price: canReadWholesale ? resolved.wholesale_price : null,
      tax_breakdown: taxBreakdown
    };
  }
}
