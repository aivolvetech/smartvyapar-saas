import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  calculateGstTaxBreakdown,
  convertUomQuantityExact,
  detectCategoryHierarchyCycle,
  parseDecimalScaled,
  validateHsnSacCode,
  validateSafeImageUrl,
  type BrandDto,
  type ProductBarcodeDto,
  type ProductCategoryDto,
  type ProductDto,
  type ProductType,
  type ProductUomDto,
  type SupplyType,
  type TaxCalculationBreakdownDto,
  type TaxRateDto,
  type TaxRoundingMode,
  type TaxType,
  type UnitCategory,
  type UnitOfMeasureDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from './standard-object-adapter.service.js';

const DEFAULT_UOMS: Array<{
  code: string;
  name: string;
  unitCategory: UnitCategory;
  decimalAllowed: boolean;
  decimalPlaces: number;
}> = [
  { code: 'PCS', name: 'Piece', unitCategory: 'COUNT', decimalAllowed: false, decimalPlaces: 0 },
  { code: 'BOX', name: 'Box', unitCategory: 'COUNT', decimalAllowed: false, decimalPlaces: 0 },
  { code: 'CASE', name: 'Case', unitCategory: 'COUNT', decimalAllowed: false, decimalPlaces: 0 },
  { code: 'CTN', name: 'Carton', unitCategory: 'COUNT', decimalAllowed: false, decimalPlaces: 0 },
  { code: 'KG', name: 'Kilogram', unitCategory: 'WEIGHT', decimalAllowed: true, decimalPlaces: 3 },
  { code: 'G', name: 'Gram', unitCategory: 'WEIGHT', decimalAllowed: true, decimalPlaces: 2 },
  { code: 'L', name: 'Litre', unitCategory: 'VOLUME', decimalAllowed: true, decimalPlaces: 3 },
  { code: 'ML', name: 'Millilitre', unitCategory: 'VOLUME', decimalAllowed: true, decimalPlaces: 2 }
];

function norm(val: string): string {
  return val.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normCode(val: string): string {
  return val.trim().toUpperCase().replace(/\s+/g, '_');
}

@Injectable()
export class MasterDataCatalogService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  // ==================== Product Categories ====================

  async listCategories(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { search?: string; activeOnly?: boolean; includeArchived?: boolean }
  ): Promise<ProductCategoryDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product_category', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Product Category');

    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1'];
    clauses.push(...this.adapter.buildScopeSqlPredicates(ctx, params));

    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      clauses.push(`(r.name ILIKE $${params.length} OR r.code ILIKE $${params.length})`);
    }

    const rows = (
      await client.query<ProductCategoryDto>(
        `SELECT r.id, r.tenant_id, r.parent_category_id, r.code, r.name, r.description, r.sort_order,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.product_category r
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.sort_order ASC, r.name ASC`,
        params
      )
    ).rows;

    return rows.map((row) => ({
      ...row,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    }));
  }

  async createCategory(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      parentCategoryId?: string | null;
      code: string;
      name: string;
      description?: string;
      sortOrder?: number;
      active?: boolean;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<ProductCategoryDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product_category', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Product Category');

    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });

    const nCode = normCode(data.code);
    const nName = norm(data.name);

    const dupCode = (
      await client.query(
        `SELECT 1 FROM sv_data.product_category WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [tenantId, nCode]
      )
    ).rowCount;
    if (dupCode) throw new ConflictException(`Category code '${nCode}' already exists`);

    if (data.parentCategoryId) {
      const parent = (
        await client.query<{ archived: boolean }>(
          `SELECT archived FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.parentCategoryId]
        )
      ).rows[0];
      if (!parent || parent.archived) {
        throw new BadRequestException('Selected parent category does not exist or is archived');
      }
    }

    const dupName = (
      await client.query(
        `SELECT 1 FROM sv_data.product_category
         WHERE tenant_id = $1 AND normalized_name = $2
           AND COALESCE(parent_category_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
           AND archived = false`,
        [tenantId, nName, data.parentCategoryId ?? null]
      )
    ).rowCount;
    if (dupName) throw new ConflictException('A sibling category with that name already exists under this parent');

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: { code: nCode, name: data.name.trim(), description: data.description ?? '' }
    });

    const created = (
      await client.query<ProductCategoryDto>(
        `INSERT INTO sv_data.product_category (
           tenant_id, parent_category_id, code, normalized_code, name, normalized_name,
           description, sort_order, organization_id, branch_id, record_type_id, owner_user_id,
           custom_data_json, active, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$12,$12)
         RETURNING id, tenant_id, parent_category_id, code, name, description, sort_order,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.parentCategoryId ?? null,
          data.code.trim(),
          nCode,
          data.name.trim(),
          nName,
          data.description?.trim() ?? '',
          data.sortOrder ?? 100,
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData),
          data.active ?? true
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'CATEGORY_CREATED','product_category',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.code, name: created.name })]
    );
    return {
      ...created,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, created.custom_data_json)
    };
  }

  async updateCategory(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    categoryId: string,
    data: {
      version: number;
      parentCategoryId?: string | null;
      code?: string;
      name?: string;
      description?: string;
      sortOrder?: number;
      active?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<ProductCategoryDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product_category', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Product Category');

    const existing = (
      await client.query<ProductCategoryDto & { normalized_code: string; normalized_name: string }>(
        `SELECT * FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, categoryId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Product category not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }

    const nextParentId =
      data.parentCategoryId !== undefined ? data.parentCategoryId : existing.parent_category_id;
    if (data.parentCategoryId !== undefined) {
      if (nextParentId) {
        const parentRow = (
          await client.query<{ archived: boolean }>(
            `SELECT archived FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2`,
            [tenantId, nextParentId]
          )
        ).rows[0];
        if (!parentRow || parentRow.archived) {
          throw new BadRequestException('Selected parent category is invalid or archived');
        }
      }
      const allCats = (
        await client.query<{ id: string; parent_category_id: string | null }>(
          `SELECT id, parent_category_id FROM sv_data.product_category WHERE tenant_id = $1 AND archived = false`,
          [tenantId]
        )
      ).rows;
      if (detectCategoryHierarchyCycle(allCats, categoryId, nextParentId)) {
        throw new ConflictException('Circular category hierarchy detected');
      }
    }

    const nextCode = data.code !== undefined ? data.code.trim() : existing.code;
    const nCode = normCode(nextCode);
    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const nName = norm(nextName);

    if (nCode !== existing.normalized_code) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.product_category WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, nCode, categoryId]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Category code '${nCode}' already exists`);
    }

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: false,
      recordTypeId: data.recordTypeId,
      existingRecordTypeId: existing.record_type_id,
      suppliedCustomData: data.customData,
      existingCustomData: existing.custom_data_json,
      mergedCoreValues: { code: nCode, name: nextName, description: data.description ?? existing.description }
    });

    const updated = (
      await client.query<ProductCategoryDto>(
        `UPDATE sv_data.product_category
         SET parent_category_id = $3,
             code = $4,
             normalized_code = $5,
             name = $6,
             normalized_name = $7,
             description = $8,
             sort_order = $9,
             active = $10,
             record_type_id = $11,
             custom_data_json = $12::jsonb,
             version = version + 1,
             updated_by = $13,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, parent_category_id, code, name, description, sort_order,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          categoryId,
          nextParentId,
          nextCode,
          nCode,
          nextName,
          nName,
          data.description !== undefined ? data.description.trim() : existing.description,
          data.sortOrder ?? existing.sort_order,
          data.active ?? existing.active,
          customPrepared.resolvedRecordTypeId,
          JSON.stringify(customPrepared.normalizedCustomData),
          ctx.userId
        ]
      )
    ).rows[0]!;

    return {
      ...updated,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json)
    };
  }

  async setCategoryArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    categoryId: string,
    archived: boolean
  ): Promise<ProductCategoryDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product_category', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Product Category');

    const existing = (
      await client.query<ProductCategoryDto>(
        `SELECT * FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, categoryId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Product category not found');
    this.adapter.assertRecordScope(ctx, existing);

    if (archived) {
      const childCount = Number(
        (
          await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM sv_data.product_category
             WHERE tenant_id = $1 AND parent_category_id = $2 AND archived = false`,
            [tenantId, categoryId]
          )
        ).rows[0]?.cnt ?? '0'
      );
      if (childCount > 0) {
        throw new ConflictException('Cannot archive category with active child categories');
      }
      const productCount = Number(
        (
          await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM sv_data.product
             WHERE tenant_id = $1 AND (category_id = $2 OR subcategory_id = $2) AND archived = false`,
            [tenantId, categoryId]
          )
        ).rows[0]?.cnt ?? '0'
      );
      if (productCount > 0) {
        throw new ConflictException('Cannot archive category referenced by active products; reassign products first');
      }
    }

    const updated = (
      await client.query<ProductCategoryDto>(
        `UPDATE sv_data.product_category
         SET archived = $3, active = CASE WHEN $3 THEN false ELSE active END,
             version = version + 1, updated_by = $4, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, parent_category_id, code, name, description, sort_order,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [tenantId, categoryId, archived, ctx.userId]
      )
    ).rows[0]!;
    return {
      ...updated,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json)
    };
  }

  // ==================== Brands ====================

  async listBrands(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { search?: string; activeOnly?: boolean; includeArchived?: boolean }
  ): Promise<BrandDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'brand', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Brand');
    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates(ctx, params)];
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      clauses.push(
        `(r.name ILIKE $${params.length} OR r.code ILIKE $${params.length} OR r.manufacturer ILIKE $${params.length})`
      );
    }
    return (
      await client.query<BrandDto>(
        `SELECT r.id, r.tenant_id, r.code, r.name, r.manufacturer, r.description,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.brand r WHERE ${clauses.join(' AND ')} ORDER BY r.name ASC`,
        params
      )
    ).rows.map((r) => ({ ...r, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, r.custom_data_json) }));
  }

  async createBrand(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      code: string;
      name: string;
      manufacturer?: string;
      description?: string;
      active?: boolean;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<BrandDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'brand', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Brand');
    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });
    const nCode = normCode(data.code);
    const nName = norm(data.name);

    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.brand WHERE tenant_id = $1 AND (normalized_code = $2 OR normalized_name = $3) AND archived = false`,
        [tenantId, nCode, nName]
      )
    ).rowCount;
    if (dup) throw new ConflictException('Brand code or name already exists');

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: { code: nCode, name: data.name.trim(), manufacturer: data.manufacturer ?? '' }
    });

    const created = (
      await client.query<BrandDto>(
        `INSERT INTO sv_data.brand (
           tenant_id, code, normalized_code, name, normalized_name, manufacturer, description,
           organization_id, branch_id, record_type_id, owner_user_id, custom_data_json, active, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$11,$11)
         RETURNING id, tenant_id, code, name, manufacturer, description, organization_id, branch_id,
                   record_type_id, owner_user_id, custom_data_json, active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.code.trim(),
          nCode,
          data.name.trim(),
          nName,
          data.manufacturer?.trim() ?? '',
          data.description?.trim() ?? '',
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData),
          data.active ?? true
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'BRAND_CREATED','brand',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.code, name: created.name })]
    );
    return { ...created, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, created.custom_data_json) };
  }

  async updateBrand(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    brandId: string,
    data: {
      version: number;
      code?: string;
      name?: string;
      manufacturer?: string;
      description?: string;
      active?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<BrandDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'brand', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Brand');
    const existing = (
      await client.query<BrandDto & { normalized_code: string; normalized_name: string }>(
        `SELECT * FROM sv_data.brand WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, brandId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Brand not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }

    const nextCode = data.code !== undefined ? data.code.trim() : existing.code;
    const nCode = normCode(nextCode);
    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const nName = norm(nextName);
    if (nCode !== existing.normalized_code || nName !== existing.normalized_name) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.brand WHERE tenant_id = $1 AND (normalized_code = $2 OR normalized_name = $3) AND archived = false AND id <> $4`,
          [tenantId, nCode, nName, brandId]
        )
      ).rowCount;
      if (dup) throw new ConflictException('Brand code or name already exists');
    }

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: false,
      recordTypeId: data.recordTypeId,
      existingRecordTypeId: existing.record_type_id,
      suppliedCustomData: data.customData,
      existingCustomData: existing.custom_data_json,
      mergedCoreValues: { code: nCode, name: nextName, manufacturer: data.manufacturer ?? existing.manufacturer }
    });

    const updated = (
      await client.query<BrandDto>(
        `UPDATE sv_data.brand
         SET code = $3, normalized_code = $4, name = $5, normalized_name = $6,
             manufacturer = $7, description = $8, active = $9, record_type_id = $10,
             custom_data_json = $11::jsonb, version = version + 1, updated_by = $12, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, code, name, manufacturer, description, organization_id, branch_id,
                   record_type_id, owner_user_id, custom_data_json, active, archived, version, created_at, updated_at`,
        [
          tenantId,
          brandId,
          nextCode,
          nCode,
          nextName,
          nName,
          data.manufacturer !== undefined ? data.manufacturer.trim() : existing.manufacturer,
          data.description !== undefined ? data.description.trim() : existing.description,
          data.active ?? existing.active,
          customPrepared.resolvedRecordTypeId,
          JSON.stringify(customPrepared.normalizedCustomData),
          ctx.userId
        ]
      )
    ).rows[0]!;
    return { ...updated, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json) };
  }

  async setBrandArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    brandId: string,
    archived: boolean
  ): Promise<BrandDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'brand', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Brand');
    const existing = (
      await client.query<BrandDto>(`SELECT * FROM sv_data.brand WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        tenantId,
        brandId
      ])
    ).rows[0];
    if (!existing) throw new NotFoundException('Brand not found');
    this.adapter.assertRecordScope(ctx, existing);

    if (archived) {
      const cnt = Number(
        (
          await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM sv_data.product WHERE tenant_id = $1 AND brand_id = $2 AND archived = false`,
            [tenantId, brandId]
          )
        ).rows[0]?.cnt ?? '0'
      );
      if (cnt > 0) throw new ConflictException('Cannot archive brand referenced by active products');
    }

    const updated = (
      await client.query<BrandDto>(
        `UPDATE sv_data.brand
         SET archived = $3, active = CASE WHEN $3 THEN false ELSE active END,
             version = version + 1, updated_by = $4, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, code, name, manufacturer, description, organization_id, branch_id,
                   record_type_id, owner_user_id, custom_data_json, active, archived, version, created_at, updated_at`,
        [tenantId, brandId, archived, ctx.userId]
      )
    ).rows[0]!;
    return { ...updated, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json) };
  }

  // ==================== Units of Measure & Conversion Engine ====================

  async listUnits(
    client: PoolClient,
    tenantId: string,
    opts?: { search?: string; activeOnly?: boolean; includeArchived?: boolean }
  ): Promise<UnitOfMeasureDto[]> {
    const params: unknown[] = [tenantId];
    const clauses = ['tenant_id = $1'];
    if (!opts?.includeArchived) clauses.push('archived = false');
    if (opts?.activeOnly) clauses.push('active = true');
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      clauses.push(`(code ILIKE $${params.length} OR name ILIKE $${params.length})`);
    }
    return (
      await client.query<UnitOfMeasureDto>(
        `SELECT id, tenant_id, code, name, unit_category, decimal_allowed, decimal_places,
                is_system, active, archived, version, created_at, updated_at
         FROM sv_data.unit_of_measure WHERE ${clauses.join(' AND ')} ORDER BY code ASC`,
        params
      )
    ).rows;
  }

  async seedDefaultUnits(client: PoolClient, tenantId: string, actorUserId: string): Promise<UnitOfMeasureDto[]> {
    for (const u of DEFAULT_UOMS) {
      await client.query(
        `INSERT INTO sv_data.unit_of_measure (
           tenant_id, code, normalized_code, name, normalized_name, unit_category,
           decimal_allowed, decimal_places, is_system, active, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,true,$9,$9)
         ON CONFLICT (tenant_id, normalized_code) WHERE archived = false DO NOTHING`,
        [tenantId, u.code, normCode(u.code), u.name, norm(u.name), u.unitCategory, u.decimalAllowed, u.decimalPlaces, actorUserId]
      );
    }
    return this.listUnits(client, tenantId, {});
  }

  async createUnit(
    client: PoolClient,
    tenantId: string,
    actorUserId: string,
    data: { code: string; name: string; unitCategory: UnitCategory; decimalAllowed?: boolean; decimalPlaces?: number }
  ): Promise<UnitOfMeasureDto> {
    const nCode = normCode(data.code);
    const nName = norm(data.name);
    const decimalAllowed = Boolean(data.decimalAllowed);
    const decimalPlaces = decimalAllowed ? Math.min(Math.max(data.decimalPlaces ?? 3, 0), 6) : 0;

    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND (normalized_code = $2 OR normalized_name = $3) AND archived = false`,
        [tenantId, nCode, nName]
      )
    ).rowCount;
    if (dup) throw new ConflictException('Unit code or name already exists');

    return (
      await client.query<UnitOfMeasureDto>(
        `INSERT INTO sv_data.unit_of_measure (
           tenant_id, code, normalized_code, name, normalized_name, unit_category,
           decimal_allowed, decimal_places, is_system, active, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,true,$9,$9)
         RETURNING id, tenant_id, code, name, unit_category, decimal_allowed, decimal_places,
                   is_system, active, archived, version, created_at, updated_at`,
        [tenantId, data.code.trim().toUpperCase(), nCode, data.name.trim(), nName, data.unitCategory, decimalAllowed, decimalPlaces, actorUserId]
      )
    ).rows[0]!;
  }

  async updateUnit(
    client: PoolClient,
    tenantId: string,
    actorUserId: string,
    uomId: string,
    data: { version: number; name?: string; decimalAllowed?: boolean; decimalPlaces?: number; active?: boolean }
  ): Promise<UnitOfMeasureDto> {
    const existing = (
      await client.query<UnitOfMeasureDto & { normalized_name: string }>(
        `SELECT * FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, uomId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Unit of measure not found');
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }
    if (data.active === false && existing.active) {
      const used = (
        await client.query(
          `SELECT 1 FROM sv_data.product
           WHERE tenant_id = $1 AND archived = false
             AND (base_uom_id = $2 OR default_sales_uom_id = $2 OR default_purchase_uom_id = $2)
           LIMIT 1`,
          [tenantId, uomId]
        )
      ).rowCount;
      if (used) throw new ConflictException('Cannot deactivate UOM used by active products');
    }

    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const nName = norm(nextName);
    if (nName !== existing.normalized_name) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND normalized_name = $2 AND archived = false AND id <> $3`,
          [tenantId, nName, uomId]
        )
      ).rowCount;
      if (dup) throw new ConflictException('Unit name already exists');
    }

    const nextDecAllowed = data.decimalAllowed ?? existing.decimal_allowed;
    const nextDecPlaces = nextDecAllowed ? (data.decimalPlaces ?? existing.decimal_places) : 0;

    return (
      await client.query<UnitOfMeasureDto>(
        `UPDATE sv_data.unit_of_measure
         SET name = $3, normalized_name = $4, decimal_allowed = $5, decimal_places = $6,
             active = $7, version = version + 1, updated_by = $8, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, code, name, unit_category, decimal_allowed, decimal_places,
                   is_system, active, archived, version, created_at, updated_at`,
        [tenantId, uomId, nextName, nName, nextDecAllowed, nextDecPlaces, data.active ?? existing.active, actorUserId]
      )
    ).rows[0]!;
  }

  async convertProductQuantity(
    client: PoolClient,
    tenantId: string,
    params: { productId: string; fromUomId: string; toUomId: string; quantity: string }
  ): Promise<{ productId: string; fromUomId: string; toUomId: string; convertedQuantity: string; baseQuantity: string }> {
    const product = (
      await client.query<{ id: string; base_uom_id: string; active: boolean; archived: boolean }>(
        `SELECT id, base_uom_id, active, archived FROM sv_data.product WHERE tenant_id = $1 AND id = $2`,
        [tenantId, params.productId]
      )
    ).rows[0];
    if (!product || product.archived) throw new NotFoundException('Product not found');

    const loadMapping = async (uomId: string) => {
      const uRow = (
        await client.query<{ code: string; decimal_allowed: boolean; decimal_places: number; active: boolean }>(
          `SELECT code, decimal_allowed, decimal_places, active FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2 AND archived = false`,
          [tenantId, uomId]
        )
      ).rows[0];
      if (!uRow || !uRow.active) throw new BadRequestException('Selected UOM is invalid or inactive');

      if (uomId === product.base_uom_id) {
        return {
          code: uRow.code,
          factor: '1.000000',
          decimalAllowed: uRow.decimal_allowed,
          decimalPlaces: uRow.decimal_places
        };
      }
      const pu = (
        await client.query<{ conversion_factor: string; active: boolean }>(
          `SELECT conversion_factor::text, active FROM sv_data.product_uom WHERE tenant_id = $1 AND product_id = $2 AND uom_id = $3`,
          [tenantId, product.id, uomId]
        )
      ).rows[0];
      if (!pu || !pu.active) {
        throw new BadRequestException('UOM is not configured or active for this product');
      }
      return {
        code: uRow.code,
        factor: pu.conversion_factor,
        decimalAllowed: uRow.decimal_allowed,
        decimalPlaces: uRow.decimal_places
      };
    };

    const from = await loadMapping(params.fromUomId);
    const to = await loadMapping(params.toUomId);
    try {
      const converted = convertUomQuantityExact({
        quantity: params.quantity,
        fromConversionFactorToBase: from.factor,
        toConversionFactorToBase: to.factor,
        toDecimalAllowed: to.decimalAllowed,
        toDecimalPlaces: to.decimalPlaces,
        fromDecimalAllowed: from.decimalAllowed,
        fromDecimalPlaces: from.decimalPlaces,
        fromUomCode: from.code,
        toUomCode: to.code
      });
      return {
        productId: product.id,
        fromUomId: params.fromUomId,
        toUomId: params.toUomId,
        ...converted
      };
    } catch (err: unknown) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Invalid UOM conversion');
    }
  }

  // ==================== Tax Rates & GST Calculation ====================

  async listTaxRates(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: { activeOnly?: boolean; includeArchived?: boolean }
  ): Promise<TaxRateDto[]> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'tax_rate', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Tax Rate');
    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates(ctx, params)];
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    return (
      await client.query<TaxRateDto>(
        `SELECT r.id, r.tenant_id, r.tax_code, r.name, r.tax_type,
                r.rate_percent::text, r.cgst_percent::text, r.sgst_percent::text, r.igst_percent::text, r.cess_percent::text,
                r.rounding_mode, r.rounding_scale, r.effective_from::text, r.effective_to::text,
                r.organization_id, r.branch_id, r.record_type_id, r.owner_user_id, r.custom_data_json,
                r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.tax_rate r WHERE ${clauses.join(' AND ')} ORDER BY r.rate_percent ASC, r.tax_code ASC`,
        params
      )
    ).rows.map((r) => ({ ...r, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, r.custom_data_json) }));
  }

  async createTaxRate(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      taxCode: string;
      name: string;
      taxType: TaxType;
      ratePercent: string;
      cgstPercent?: string;
      sgstPercent?: string;
      igstPercent?: string;
      cessPercent?: string;
      roundingMode?: TaxRoundingMode;
      roundingScale?: number;
      effectiveFrom: string;
      effectiveTo?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<TaxRateDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'tax_rate', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Tax Rate');
    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });

    const nCode = normCode(data.taxCode);
    const rate4 = parseDecimalScaled(data.ratePercent, 4);
    let cgst4: bigint;
    let sgst4: bigint;
    let igst4: bigint;
    let cess4: bigint;

    if (data.taxType !== 'GST') {
      if (rate4 !== 0n) {
        throw new BadRequestException(`${data.taxType} tax rate must have 0% GST rate`);
      }
      cgst4 = 0n;
      sgst4 = 0n;
      igst4 = 0n;
      cess4 = 0n;
    } else {
      if (rate4 < 0n || rate4 > 100n * 10000n) {
        throw new BadRequestException('GST ratePercent must be between 0 and 100');
      }
      cgst4 = data.cgstPercent !== undefined ? parseDecimalScaled(data.cgstPercent, 4) : rate4 / 2n;
      sgst4 = data.sgstPercent !== undefined ? parseDecimalScaled(data.sgstPercent, 4) : rate4 - cgst4;
      igst4 = data.igstPercent !== undefined ? parseDecimalScaled(data.igstPercent, 4) : rate4;
      cess4 = data.cessPercent !== undefined ? parseDecimalScaled(data.cessPercent, 4) : 0n;
      if (cgst4 + sgst4 !== rate4 || igst4 !== rate4) {
        throw new BadRequestException('Invalid GST split: CGST + SGST must equal ratePercent, and IGST must equal ratePercent');
      }
    }

    if (data.effectiveTo && data.effectiveTo < data.effectiveFrom) {
      throw new BadRequestException('effectiveTo cannot precede effectiveFrom');
    }

    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.tax_rate WHERE tenant_id = $1 AND normalized_code = $2 AND effective_from = $3::date AND archived = false`,
        [tenantId, nCode, data.effectiveFrom]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Tax code '${nCode}' already exists for effectiveFrom ${data.effectiveFrom}`);

    const fmt4 = (v: bigint) => `${(v / 10000n).toString()}.${(v % 10000n).toString().padStart(4, '0')}`;
    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: { tax_code: nCode, name: data.name.trim(), tax_type: data.taxType, rate_percent: fmt4(rate4) }
    });

    const created = (
      await client.query<TaxRateDto>(
        `INSERT INTO sv_data.tax_rate (
           tenant_id, tax_code, normalized_code, name, tax_type,
           rate_percent, cgst_percent, sgst_percent, igst_percent, cess_percent,
           rounding_mode, rounding_scale, effective_from, effective_to,
           organization_id, branch_id, record_type_id, owner_user_id, custom_data_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14::date,$15,$16,$17,$18,$19::jsonb,$18,$18)
         RETURNING id, tenant_id, tax_code, name, tax_type,
                   rate_percent::text, cgst_percent::text, sgst_percent::text, igst_percent::text, cess_percent::text,
                   rounding_mode, rounding_scale, effective_from::text, effective_to::text,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.taxCode.trim().toUpperCase(),
          nCode,
          data.name.trim(),
          data.taxType,
          fmt4(rate4),
          fmt4(cgst4),
          fmt4(sgst4),
          fmt4(igst4),
          fmt4(cess4),
          data.roundingMode ?? 'HALF_UP',
          data.roundingScale ?? 2,
          data.effectiveFrom,
          data.effectiveTo ?? null,
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData)
        ]
      )
    ).rows[0]!;

    return { ...created, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, created.custom_data_json) };
  }

  async updateTaxRate(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    taxId: string,
    data: { version: number; name?: string; effectiveTo?: string | null; active?: boolean; roundingMode?: TaxRoundingMode; roundingScale?: number }
  ): Promise<TaxRateDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'tax_rate', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Tax Rate');
    const existing = (
      await client.query<TaxRateDto>(`SELECT * FROM sv_data.tax_rate WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        tenantId,
        taxId
      ])
    ).rows[0];
    if (!existing) throw new NotFoundException('Tax rate not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) throw new ConflictException(`Optimistic lock conflict: expected ${existing.version}`);

    const nextEffectiveTo = data.effectiveTo !== undefined ? data.effectiveTo : existing.effective_to;
    if (nextEffectiveTo && nextEffectiveTo < existing.effective_from.slice(0, 10)) {
      throw new BadRequestException('effectiveTo cannot precede effectiveFrom');
    }

    const updated = (
      await client.query<TaxRateDto>(
        `UPDATE sv_data.tax_rate
         SET name = $3, effective_to = $4::date, active = $5, rounding_mode = $6, rounding_scale = $7,
             version = version + 1, updated_by = $8, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, tax_code, name, tax_type,
                   rate_percent::text, cgst_percent::text, sgst_percent::text, igst_percent::text, cess_percent::text,
                   rounding_mode, rounding_scale, effective_from::text, effective_to::text,
                   organization_id, branch_id, record_type_id, owner_user_id, custom_data_json,
                   active, archived, version, created_at, updated_at`,
        [
          tenantId,
          taxId,
          data.name?.trim() ?? existing.name,
          nextEffectiveTo,
          data.active ?? existing.active,
          data.roundingMode ?? existing.rounding_mode,
          data.roundingScale ?? existing.rounding_scale,
          ctx.userId
        ]
      )
    ).rows[0]!;
    return { ...updated, custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, updated.custom_data_json) };
  }

  async calculateTax(
    client: PoolClient,
    tenantId: string,
    params: { taxRateId: string; unitPrice: string; quantity?: string; taxInclusive?: boolean; supplyType: SupplyType }
  ): Promise<TaxCalculationBreakdownDto> {
    const tr = (
      await client.query<TaxRateDto>(
        `SELECT id, tax_code, tax_type, rate_percent::text, cgst_percent::text, sgst_percent::text,
                igst_percent::text, cess_percent::text, rounding_mode, rounding_scale, active, archived
         FROM sv_data.tax_rate WHERE tenant_id = $1 AND id = $2`,
        [tenantId, params.taxRateId]
      )
    ).rows[0];
    if (!tr || tr.archived || !tr.active) {
      throw new NotFoundException('Active tax rate not found');
    }
    try {
      return calculateGstTaxBreakdown({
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
        unitPrice: params.unitPrice,
        quantity: params.quantity ?? '1',
        taxInclusive: Boolean(params.taxInclusive),
        supplyType: params.supplyType
      });
    } catch (err: unknown) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Invalid tax calculation input');
    }
  }

  // ==================== Product Master ====================

  private sanitizeProductForFls(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>,
    row: ProductDto
  ): ProductDto {
    const read = (field: string) => this.adapter.isCoreFieldReadable(ctx, meta.flsMap, field);
    return {
      ...row,
      purchase_price: read('purchase_price') ? row.purchase_price : null,
      selling_price: read('selling_price') ? row.selling_price : null,
      mrp: read('mrp') ? row.mrp : null,
      min_selling_price: read('min_selling_price') ? row.min_selling_price : null,
      hsn_sac_code: read('hsn_sac_code') ? row.hsn_sac_code : null,
      primary_supplier_id: read('primary_supplier_id') && (ctx.role === 'OWNER' || ctx.role === 'ADMIN' || (ctx.allowedModules.includes('supplier_management') && ctx.effectivePermissions.includes('suppliers.read'))) ? row.primary_supplier_id : null,
      product_scheme_value: read('product_scheme_value') ? row.product_scheme_value : null,
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, row.custom_data_json)
    };
  }

  async listProducts(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    opts?: {
      search?: string;
      categoryId?: string;
      brandId?: string;
      productType?: ProductType;
      activeOnly?: boolean;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ items: ProductDto[]; total: number }> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Product');

    const params: unknown[] = [tenantId];
    const clauses = ['r.tenant_id = $1', ...this.adapter.buildScopeSqlPredicates({ ...ctx, allowedBranches: [] }, params)];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedBranches.length) {
      params.push(ctx.allowedBranches);
      clauses.push(`(r.branch_id = ANY($${params.length}::uuid[]) OR (r.branch_id IS NULL AND r.organization_id IS NOT NULL))`);
    }
    if (!opts?.includeArchived) clauses.push('r.archived = false');
    if (opts?.activeOnly) clauses.push('r.active = true');
    if (opts?.categoryId) {
      params.push(opts.categoryId);
      clauses.push(`(r.category_id = $${params.length} OR r.subcategory_id = $${params.length})`);
    }
    if (opts?.brandId) {
      params.push(opts.brandId);
      clauses.push(`r.brand_id = $${params.length}`);
    }
    if (opts?.productType) {
      params.push(opts.productType);
      clauses.push(`r.product_type = $${params.length}`);
    }
    if (opts?.search?.trim()) {
      params.push(`%${opts.search.trim()}%`);
      const pIdx = params.length;
      clauses.push(
        `(r.name ILIKE $${pIdx} OR r.product_code ILIKE $${pIdx} OR COALESCE(r.sku,'') ILIKE $${pIdx} OR COALESCE(r.primary_barcode,'') ILIKE $${pIdx})`
      );
    }

    const whereSql = clauses.join(' AND ');
    const total = Number(
      (await client.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM sv_data.product r WHERE ${whereSql}`, params)).rows[0]
        ?.cnt ?? '0'
    );

    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
    const offset = Math.max(opts?.offset ?? 0, 0);
    const listParams = [...params, limit, offset];
    const rows = (
      await client.query<ProductDto>(
        `SELECT r.id, r.tenant_id, r.product_code, r.name, r.sku, r.primary_barcode,
                r.category_id, c.name AS category_name, r.subcategory_id, sc.name AS subcategory_name,
                r.brand_id, b.name AS brand_name, r.manufacturer, r.primary_supplier_id, r.product_scheme_value, r.hsn_sac_code, r.product_type,
                r.base_uom_id, u.code AS base_uom_code, r.default_sales_uom_id, r.default_purchase_uom_id,
                r.tax_rate_id, tr.name AS tax_rate_name, r.tax_inclusive,
                r.purchase_price::text, r.selling_price::text, r.mrp::text, r.min_selling_price::text,
                r.batch_tracking, r.expiry_tracking, r.serial_tracking,
                r.min_stock_level::text, r.max_stock_level::text, r.reorder_level::text,
                r.image_url, r.description, r.organization_id, r.branch_id, r.record_type_id,
                r.owner_user_id, r.custom_data_json, r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.product r
         LEFT JOIN sv_data.product_category c ON c.tenant_id = r.tenant_id AND c.id = r.category_id
         LEFT JOIN sv_data.product_category sc ON sc.tenant_id = r.tenant_id AND sc.id = r.subcategory_id
         LEFT JOIN sv_data.brand b ON b.tenant_id = r.tenant_id AND b.id = r.brand_id
         JOIN sv_data.unit_of_measure u ON u.tenant_id = r.tenant_id AND u.id = r.base_uom_id
         LEFT JOIN sv_data.tax_rate tr ON tr.tenant_id = r.tenant_id AND tr.id = r.tax_rate_id
         WHERE ${whereSql}
         ORDER BY r.updated_at DESC, r.name ASC
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams
      )
    ).rows;

    return {
      items: rows.map((row) => this.sanitizeProductForFls(ctx, meta, row)),
      total
    };
  }

  async getProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string
  ): Promise<ProductDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Product');
    const row = (
      await client.query<ProductDto>(
        `SELECT r.id, r.tenant_id, r.product_code, r.name, r.sku, r.primary_barcode,
                r.category_id, c.name AS category_name, r.subcategory_id, sc.name AS subcategory_name,
                r.brand_id, b.name AS brand_name, r.manufacturer, r.primary_supplier_id, r.product_scheme_value, r.hsn_sac_code, r.product_type,
                r.base_uom_id, u.code AS base_uom_code, r.default_sales_uom_id, r.default_purchase_uom_id,
                r.tax_rate_id, tr.name AS tax_rate_name, r.tax_inclusive,
                r.purchase_price::text, r.selling_price::text, r.mrp::text, r.min_selling_price::text,
                r.batch_tracking, r.expiry_tracking, r.serial_tracking,
                r.min_stock_level::text, r.max_stock_level::text, r.reorder_level::text,
                r.image_url, r.description, r.organization_id, r.branch_id, r.record_type_id,
                r.owner_user_id, r.custom_data_json, r.active, r.archived, r.version, r.created_at, r.updated_at
         FROM sv_data.product r
         LEFT JOIN sv_data.product_category c ON c.tenant_id = r.tenant_id AND c.id = r.category_id
         LEFT JOIN sv_data.product_category sc ON sc.tenant_id = r.tenant_id AND sc.id = r.subcategory_id
         LEFT JOIN sv_data.brand b ON b.tenant_id = r.tenant_id AND b.id = r.brand_id
         JOIN sv_data.unit_of_measure u ON u.tenant_id = r.tenant_id AND u.id = r.base_uom_id
         LEFT JOIN sv_data.tax_rate tr ON tr.tenant_id = r.tenant_id AND tr.id = r.tax_rate_id
         WHERE r.tenant_id = $1 AND r.id = $2`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Product not found');
    this.adapter.assertProductReadScope(ctx, row);

    const [barcodes, productUoms] = await Promise.all([
      client.query<ProductBarcodeDto>(
        `SELECT pb.id, pb.tenant_id, pb.product_id, pb.uom_id, u.code AS uom_code,
                pb.barcode, pb.barcode_type, pb.is_primary, pb.active, pb.created_at, pb.updated_at
         FROM sv_data.product_barcode pb
         LEFT JOIN sv_data.unit_of_measure u ON u.tenant_id = pb.tenant_id AND u.id = pb.uom_id
         WHERE pb.tenant_id = $1 AND pb.product_id = $2 AND pb.active = true
         ORDER BY pb.is_primary DESC, pb.barcode ASC`,
        [tenantId, productId]
      ),
      client.query<ProductUomDto>(
        `SELECT pu.id, pu.tenant_id, pu.product_id, pu.uom_id, u.code AS uom_code, u.name AS uom_name,
                pu.conversion_factor::text, pu.is_base, pu.sales_allowed, pu.purchase_allowed, pu.active,
                pu.created_at, pu.updated_at
         FROM sv_data.product_uom pu
         JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
         WHERE pu.tenant_id = $1 AND pu.product_id = $2
         ORDER BY pu.is_base DESC, u.code ASC`,
        [tenantId, productId]
      )
    ]);

    return {
      ...this.sanitizeProductForFls(ctx, meta, row),
      barcodes: barcodes.rows,
      product_uoms: productUoms.rows
    };
  }

  async lookupProductByBarcode(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    rawBarcode: string
  ): Promise<ProductDto> {
    const nb = rawBarcode.trim().toLowerCase();
    if (!nb) throw new BadRequestException('Barcode is required');
    const hit = (
      await client.query<{ product_id: string }>(
        `SELECT product_id FROM sv_data.product_barcode
         WHERE tenant_id = $1 AND normalized_barcode = $2 AND active = true LIMIT 1`,
        [tenantId, nb]
      )
    ).rows[0];
    if (!hit) throw new NotFoundException(`No active product found for barcode ${rawBarcode}`);
    return this.getProduct(client, tenantId, ctx, hit.product_id);
  }

  private async validateProductRefs(
    client: PoolClient,
    tenantId: string,
    data: {
      categoryId?: string | null;
      subcategoryId?: string | null;
      brandId?: string | null;
      baseUomId: string;
      defaultSalesUomId?: string | null;
      defaultPurchaseUomId?: string | null;
      taxRateId?: string | null;
    }
  ): Promise<void> {
    if (data.categoryId) {
      const c = (
        await client.query<{ archived: boolean }>(`SELECT archived FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          data.categoryId
        ])
      ).rows[0];
      if (!c || c.archived) throw new BadRequestException('Invalid categoryId');
    }
    if (data.subcategoryId) {
      const sc = (
        await client.query<{ parent_category_id: string | null; archived: boolean }>(
          `SELECT parent_category_id, archived FROM sv_data.product_category WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.subcategoryId]
        )
      ).rows[0];
      if (!sc || sc.archived) throw new BadRequestException('Invalid subcategoryId');
      if (data.categoryId && sc.parent_category_id !== data.categoryId) {
        throw new BadRequestException('Subcategory must belong to the selected parent category');
      }
    }
    if (data.brandId) {
      const br = (
        await client.query<{ archived: boolean }>(`SELECT archived FROM sv_data.brand WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          data.brandId
        ])
      ).rows[0];
      if (!br || br.archived) throw new BadRequestException('Invalid brandId');
    }
    for (const uId of [data.baseUomId, data.defaultSalesUomId, data.defaultPurchaseUomId].filter(Boolean) as string[]) {
      const u = (
        await client.query<{ archived: boolean; active: boolean }>(
          `SELECT archived, active FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2`,
          [tenantId, uId]
        )
      ).rows[0];
      if (!u || u.archived || !u.active) throw new BadRequestException('Referenced UOM is invalid or inactive');
    }
    if (data.taxRateId) {
      const tr = (
        await client.query<{ archived: boolean }>(`SELECT archived FROM sv_data.tax_rate WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          data.taxRateId
        ])
      ).rows[0];
      if (!tr || tr.archived) throw new BadRequestException('Invalid taxRateId');
    }
  }

  private validateProductNumbersAndTracking(
    ctx: VerifiedTenantContext,
    input: {
      productType: ProductType;
      hsnSacCode?: string | null;
      purchasePrice: string;
      sellingPrice: string;
      mrp: string;
      minSellingPrice?: string | null;
      batchTracking: boolean;
      expiryTracking: boolean;
      serialTracking: boolean;
      minStockLevel: string;
      maxStockLevel?: string | null;
      reorderLevel: string;
      imageUrl?: string | null;
    }
  ): string | null {
    if (!validateHsnSacCode(input.hsnSacCode)) {
      throw new BadRequestException('HSN/SAC code must contain 4, 6, or 8 digits');
    }
    if (input.productType === 'SERVICE' && (input.batchTracking || input.expiryTracking || input.serialTracking)) {
      throw new BadRequestException('SERVICE products cannot enable batch, expiry, or serial tracking');
    }
    const pur = parseDecimalScaled(input.purchasePrice, 4);
    const sel = parseDecimalScaled(input.sellingPrice, 4);
    const mrp = parseDecimalScaled(input.mrp, 4);
    const minP = input.minSellingPrice !== undefined && input.minSellingPrice !== null ? parseDecimalScaled(input.minSellingPrice, 4) : null;
    if (pur < 0n || sel < 0n || mrp < 0n || (minP !== null && minP < 0n)) {
      throw new BadRequestException('Prices cannot be negative');
    }
    if (mrp > 0n && sel > mrp) {
      throw new BadRequestException('Selling price cannot exceed MRP');
    }
    if (minP !== null && sel < minP && !ctx.effectivePermissions.includes('pricing.override_min_price')) {
      throw new ForbiddenException('Selling price below min_selling_price requires pricing.override_min_price permission');
    }
    const minS = parseDecimalScaled(input.minStockLevel, 3);
    const reord = parseDecimalScaled(input.reorderLevel, 3);
    const maxS = input.maxStockLevel !== undefined && input.maxStockLevel !== null ? parseDecimalScaled(input.maxStockLevel, 3) : null;
    if (minS < 0n || reord < 0n || (maxS !== null && maxS < 0n)) {
      throw new BadRequestException('Stock threshold levels cannot be negative');
    }
    if (maxS !== null && maxS < minS) {
      throw new BadRequestException('maxStockLevel cannot be less than minStockLevel');
    }
    const imgRes = validateSafeImageUrl(input.imageUrl);
    if (!imgRes.valid) {
      throw new BadRequestException(imgRes.error ?? 'Invalid image URL');
    }
    return imgRes.sanitized;
  }

  private async assertPrimarySupplier(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, id: string, organizationId: string | null, branchId: string | null) {
    if (!ctx.allowedModules.includes('supplier_management') || !ctx.effectivePermissions.includes('suppliers.read')) throw new ForbiddenException('Supplier lookup requires supplier read access');
    if (!(await client.query(`SELECT 1 FROM sv_control.entitlement e JOIN sv_control.feature_catalog f ON f.code=e.feature_code WHERE e.tenant_id=$1 AND e.feature_code='supplier_management' AND e.enabled AND f.implementation_available AND (e.expires_at IS NULL OR e.expires_at>now())`, [tenantId])).rowCount) throw new ForbiddenException('Supplier entitlement unavailable');
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'supplier', ctx);
    this.adapter.assertStandardObjectAction(meta, 'read', 'Supplier');
    const supplier = (await client.query<{ organization_id: string | null; branch_id: string | null }>(
      `SELECT organization_id, branch_id FROM sv_data.supplier WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived`, [tenantId,id]
    )).rows[0];
    if (!supplier || (supplier.organization_id && supplier.organization_id !== organizationId) || (supplier.branch_id && supplier.branch_id !== branchId)) throw new BadRequestException('Supplier must be active and within product scope');
    this.adapter.assertRecordScope(ctx, supplier);
  }

  async createProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      productCode: string;
      name: string;
      sku?: string | null;
      primaryBarcode?: string | null;
      categoryId?: string | null;
      subcategoryId?: string | null;
      brandId?: string | null;
      manufacturer?: string;
      primarySupplierId?: string | null;
      productSchemeValue?: string;
      hsnSacCode?: string | null;
      productType?: ProductType;
      baseUomId: string;
      defaultSalesUomId?: string | null;
      defaultPurchaseUomId?: string | null;
      taxRateId?: string | null;
      taxInclusive?: boolean;
      purchasePrice?: string;
      sellingPrice?: string;
      mrp?: string;
      minSellingPrice?: string | null;
      batchTracking?: boolean;
      expiryTracking?: boolean;
      serialTracking?: boolean;
      minStockLevel?: string;
      maxStockLevel?: string | null;
      reorderLevel?: string;
      imageUrl?: string | null;
      description?: string;
      alternateUoms?: Array<{ uomId: string; conversionFactor: string; salesAllowed?: boolean; purchaseAllowed?: boolean }>;
      extraBarcodes?: Array<{ barcode: string; uomId?: string | null; barcodeType?: 'EAN13' | 'EAN8' | 'UPC' | 'CODE128' | 'CUSTOM' }>;
      organizationId?: string | null;
      branchId?: string | null;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<ProductDto> {
    await this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Product');

    const suppliedCoreFields = ['product_code', 'name']
      .concat(data.purchasePrice !== undefined ? ['purchase_price'] : [])
      .concat(data.sellingPrice !== undefined ? ['selling_price'] : [])
      .concat(data.mrp !== undefined ? ['mrp'] : [])
      .concat(data.minSellingPrice !== undefined ? ['min_selling_price'] : [])
      .concat(data.primarySupplierId !== undefined ? ['primary_supplier_id'] : [])
      .concat(data.productSchemeValue !== undefined ? ['product_scheme_value'] : []);
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, suppliedCoreFields);

    const scope = await this.adapter.resolveScopeAndAssert(client, tenantId, ctx, {
      organizationId: data.organizationId,
      branchId: data.branchId
    });

    if (data.primarySupplierId) await this.assertPrimarySupplier(client, tenantId, ctx, data.primarySupplierId, scope.organizationId, scope.branchId);
    const pType: ProductType = data.productType ?? 'GOODS';
    const purchasePrice = data.purchasePrice ?? '0.0000';
    const sellingPrice = data.sellingPrice ?? '0.0000';
    const mrp = data.mrp ?? '0.0000';
    const minStock = data.minStockLevel ?? '0.000';
    const reorderLevel = data.reorderLevel ?? '0.000';
    const sanitizedImage = this.validateProductNumbersAndTracking(ctx, {
      productType: pType,
      hsnSacCode: data.hsnSacCode,
      purchasePrice,
      sellingPrice,
      mrp,
      minSellingPrice: data.minSellingPrice,
      batchTracking: Boolean(data.batchTracking),
      expiryTracking: Boolean(data.expiryTracking),
      serialTracking: Boolean(data.serialTracking),
      minStockLevel: minStock,
      maxStockLevel: data.maxStockLevel,
      reorderLevel,
      imageUrl: data.imageUrl
    });

    await this.validateProductRefs(client, tenantId, {
      categoryId: data.categoryId,
      subcategoryId: data.subcategoryId,
      brandId: data.brandId,
      baseUomId: data.baseUomId,
      defaultSalesUomId: data.defaultSalesUomId,
      defaultPurchaseUomId: data.defaultPurchaseUomId,
      taxRateId: data.taxRateId
    });

    const nCode = normCode(data.productCode);
    const dupCode = (
      await client.query(
        `SELECT 1 FROM sv_data.product WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [tenantId, nCode]
      )
    ).rowCount;
    if (dupCode) throw new ConflictException(`Product code '${nCode}' already exists`);

    const allBarcodeInputs: Array<{ barcode: string; uomId: string | null; barcodeType: string; isPrimary: boolean }> = [];
    if (data.primaryBarcode?.trim()) {
      allBarcodeInputs.push({
        barcode: data.primaryBarcode.trim(),
        uomId: data.baseUomId,
        barcodeType: 'CODE128',
        isPrimary: true
      });
    }
    for (const b of data.extraBarcodes ?? []) {
      if (b.barcode.trim()) {
        allBarcodeInputs.push({
          barcode: b.barcode.trim(),
          uomId: b.uomId ?? null,
          barcodeType: b.barcodeType ?? 'CODE128',
          isPrimary: false
        });
      }
    }
    const seenBc = new Set<string>();
    for (const b of allBarcodeInputs) {
      const nb = b.barcode.trim().toLowerCase();
      if (seenBc.has(nb)) throw new BadRequestException(`Duplicate barcode '${b.barcode}' in request`);
      seenBc.add(nb);
      const existsBc = (
        await client.query(
          `SELECT 1 FROM sv_data.product_barcode WHERE tenant_id = $1 AND normalized_barcode = $2 AND active = true`,
          [tenantId, nb]
        )
      ).rowCount;
      if (existsBc) throw new ConflictException(`Barcode '${b.barcode}' is already assigned to a product`);
    }

    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: true,
      recordTypeId: data.recordTypeId,
      suppliedCustomData: data.customData,
      mergedCoreValues: {
        product_code: nCode,
        name: data.name.trim(),
        product_type: pType,
        selling_price: Number(sellingPrice),
        purchase_price: Number(purchasePrice),
        mrp: Number(mrp)
      }
    });

    const created = (
      await client.query<ProductDto>(
        `INSERT INTO sv_data.product (
           tenant_id, product_code, normalized_code, name, normalized_name, sku, primary_barcode,
           category_id, subcategory_id, brand_id, manufacturer, hsn_sac_code, product_type,
           base_uom_id, default_sales_uom_id, default_purchase_uom_id, tax_rate_id, tax_inclusive,
           purchase_price, selling_price, mrp, min_selling_price,
           batch_tracking, expiry_tracking, serial_tracking,
           min_stock_level, max_stock_level, reorder_level, image_url, description,
           organization_id, branch_id, record_type_id, owner_user_id, custom_data_json, created_by, updated_by, primary_supplier_id, product_scheme_value
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
           $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35::jsonb,$34,$34,$36,$37
         )
         RETURNING id, tenant_id, product_code, name, sku, primary_barcode, category_id, subcategory_id,
                   brand_id, manufacturer, primary_supplier_id, product_scheme_value, hsn_sac_code, product_type, base_uom_id, default_sales_uom_id,
                   default_purchase_uom_id, tax_rate_id, tax_inclusive,
                   purchase_price::text, selling_price::text, mrp::text, min_selling_price::text,
                   batch_tracking, expiry_tracking, serial_tracking,
                   min_stock_level::text, max_stock_level::text, reorder_level::text,
                   image_url, description, organization_id, branch_id, record_type_id, owner_user_id,
                   custom_data_json, active, archived, version, created_at, updated_at`,
        [
          tenantId,
          data.productCode.trim(),
          nCode,
          data.name.trim(),
          norm(data.name),
          data.sku?.trim() || null,
          allBarcodeInputs.find((b) => b.isPrimary)?.barcode ?? null,
          data.categoryId ?? null,
          data.subcategoryId ?? null,
          data.brandId ?? null,
          data.manufacturer?.trim() ?? '',
          data.hsnSacCode?.trim() || null,
          pType,
          data.baseUomId,
          data.defaultSalesUomId ?? data.baseUomId,
          data.defaultPurchaseUomId ?? data.baseUomId,
          data.taxRateId ?? null,
          Boolean(data.taxInclusive),
          purchasePrice,
          sellingPrice,
          mrp,
          data.minSellingPrice ?? null,
          Boolean(data.batchTracking),
          Boolean(data.expiryTracking),
          Boolean(data.serialTracking),
          minStock,
          data.maxStockLevel ?? null,
          reorderLevel,
          sanitizedImage,
          data.description?.trim() ?? '',
          scope.organizationId,
          scope.branchId,
          customPrepared.resolvedRecordTypeId,
          ctx.userId,
          JSON.stringify(customPrepared.normalizedCustomData),
          data.primarySupplierId ?? null,
          data.productSchemeValue?.trim() ?? ''
        ]
      )
    ).rows[0]!;

    // Always establish authoritative base unit conversion_factor = 1
    await client.query(
      `INSERT INTO sv_data.product_uom (tenant_id, product_id, uom_id, conversion_factor, is_base, sales_allowed, purchase_allowed)
       VALUES ($1,$2,$3,1.000000,true,true,true)`,
      [tenantId, created.id, data.baseUomId]
    );

    if (data.alternateUoms?.length) {
      await this.upsertProductUoms(client, tenantId, ctx, created.id, data.alternateUoms);
    }

    for (const bc of allBarcodeInputs) {
      await client.query(
        `INSERT INTO sv_data.product_barcode (tenant_id, product_id, uom_id, barcode, normalized_barcode, barcode_type, is_primary)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [tenantId, created.id, bc.uomId, bc.barcode, bc.barcode.trim().toLowerCase(), bc.barcodeType, bc.isPrimary]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'PRODUCT_CREATED','product',$3,$4::jsonb)`,
      [tenantId, ctx.userId, created.id, JSON.stringify({ code: created.product_code, name: created.name })]
    );
    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_CREATED',
      recordId: created.id,
      version: created.version,
      actorUserId: ctx.userId,
      ownerUserId: created.owner_user_id,
      beforeData: null,
      afterData: {
        name: created.name,
        product_code: created.product_code,
        selling_price: Number(created.selling_price ?? 0),
        ...customPrepared.normalizedCustomData
      },
      changedFields: Object.keys({ product_code: 1, name: 1, ...customPrepared.normalizedCustomData })
    });

    return this.getProduct(client, tenantId, ctx, created.id);
  }

  async updateProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string,
    data: {
      version: number;
      productCode?: string;
      name?: string;
      sku?: string | null;
      primaryBarcode?: string | null;
      categoryId?: string | null;
      subcategoryId?: string | null;
      brandId?: string | null;
      manufacturer?: string;
      primarySupplierId?: string | null;
      productSchemeValue?: string;
      hsnSacCode?: string | null;
      productType?: ProductType;
      defaultSalesUomId?: string | null;
      defaultPurchaseUomId?: string | null;
      taxRateId?: string | null;
      taxInclusive?: boolean;
      purchasePrice?: string;
      sellingPrice?: string;
      mrp?: string;
      minSellingPrice?: string | null;
      batchTracking?: boolean;
      expiryTracking?: boolean;
      serialTracking?: boolean;
      minStockLevel?: string;
      maxStockLevel?: string | null;
      reorderLevel?: string;
      imageUrl?: string | null;
      description?: string;
      active?: boolean;
      recordTypeId?: string | null;
      customData?: Record<string, unknown>;
    }
  ): Promise<ProductDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx);
    this.adapter.assertStandardObjectAction(meta, 'update', 'Product');

    const existing = (
      await client.query<ProductDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.product WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Product not found');
    this.adapter.assertRecordScope(ctx, existing);
    if (existing.version !== data.version) {
      throw new ConflictException(`Optimistic lock conflict: expected version ${existing.version}`);
    }

    const touchedCore: string[] = [];
    if (data.purchasePrice !== undefined) touchedCore.push('purchase_price');
    if (data.sellingPrice !== undefined) touchedCore.push('selling_price');
    if (data.mrp !== undefined) touchedCore.push('mrp');
    if (data.minSellingPrice !== undefined) touchedCore.push('min_selling_price');
    if (data.hsnSacCode !== undefined) touchedCore.push('hsn_sac_code');
    if (data.primarySupplierId !== undefined) touchedCore.push('primary_supplier_id');
    if (data.productSchemeValue !== undefined) touchedCore.push('product_scheme_value');
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, touchedCore);
    if (data.primarySupplierId) await this.assertPrimarySupplier(client, tenantId, ctx, data.primarySupplierId, existing.organization_id, existing.branch_id);

    const nextCode = data.productCode !== undefined ? data.productCode.trim() : existing.product_code;
    const nCode = normCode(nextCode);
    if (nCode !== existing.normalized_code) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.product WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, nCode, productId]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Product code '${nCode}' already exists`);
    }

    const nextType = data.productType ?? existing.product_type;
    const nextPurchase = data.purchasePrice ?? existing.purchase_price ?? '0';
    const nextSelling = data.sellingPrice ?? existing.selling_price ?? '0';
    const nextMrp = data.mrp ?? existing.mrp ?? '0';
    const nextMinSell = data.minSellingPrice !== undefined ? data.minSellingPrice : existing.min_selling_price;
    const nextBatch = data.batchTracking ?? existing.batch_tracking;
    const nextExpiry = data.expiryTracking ?? existing.expiry_tracking;
    const nextSerial = data.serialTracking ?? existing.serial_tracking;
    const nextMinS = data.minStockLevel ?? existing.min_stock_level;
    const nextMaxS = data.maxStockLevel !== undefined ? data.maxStockLevel : existing.max_stock_level;
    const nextReord = data.reorderLevel ?? existing.reorder_level;
    const nextImg = data.imageUrl !== undefined ? data.imageUrl : existing.image_url;

    const sanitizedImg = this.validateProductNumbersAndTracking(ctx, {
      productType: nextType,
      hsnSacCode: data.hsnSacCode !== undefined ? data.hsnSacCode : existing.hsn_sac_code,
      purchasePrice: nextPurchase,
      sellingPrice: nextSelling,
      mrp: nextMrp,
      minSellingPrice: nextMinSell,
      batchTracking: nextBatch,
      expiryTracking: nextExpiry,
      serialTracking: nextSerial,
      minStockLevel: nextMinS,
      maxStockLevel: nextMaxS,
      reorderLevel: nextReord,
      imageUrl: nextImg
    });

    await this.validateProductRefs(client, tenantId, {
      categoryId: data.categoryId !== undefined ? data.categoryId : existing.category_id,
      subcategoryId: data.subcategoryId !== undefined ? data.subcategoryId : existing.subcategory_id,
      brandId: data.brandId !== undefined ? data.brandId : existing.brand_id,
      baseUomId: existing.base_uom_id,
      defaultSalesUomId: data.defaultSalesUomId !== undefined ? data.defaultSalesUomId : existing.default_sales_uom_id,
      defaultPurchaseUomId: data.defaultPurchaseUomId !== undefined ? data.defaultPurchaseUomId : existing.default_purchase_uom_id,
      taxRateId: data.taxRateId !== undefined ? data.taxRateId : existing.tax_rate_id
    });

    const nextName = data.name !== undefined ? data.name.trim() : existing.name;
    const customPrepared = await this.adapter.validateCustomFieldsRecordTypeAndRules(client, tenantId, ctx, meta, {
      isCreate: false,
      recordTypeId: data.recordTypeId,
      existingRecordTypeId: existing.record_type_id,
      suppliedCustomData: data.customData,
      existingCustomData: existing.custom_data_json,
      mergedCoreValues: {
        product_code: nCode,
        name: nextName,
        product_type: nextType,
        selling_price: Number(nextSelling),
        purchase_price: Number(nextPurchase),
        mrp: Number(nextMrp)
      }
    });

    if (data.primaryBarcode !== undefined) {
      const trimmedBc = data.primaryBarcode?.trim() || null;
      if (trimmedBc) {
        const dupBc = (
          await client.query(
            `SELECT product_id FROM sv_data.product_barcode WHERE tenant_id = $1 AND normalized_barcode = $2 AND active = true`,
            [tenantId, trimmedBc.toLowerCase()]
          )
        ).rows[0];
        if (dupBc && dupBc.product_id !== productId) {
          throw new ConflictException(`Barcode '${trimmedBc}' is already assigned to another product`);
        }
        await client.query(
          `UPDATE sv_data.product_barcode SET is_primary = false, updated_at = now() WHERE tenant_id = $1 AND product_id = $2`,
          [tenantId, productId]
        );
        await client.query(
          `INSERT INTO sv_data.product_barcode (tenant_id, product_id, uom_id, barcode, normalized_barcode, barcode_type, is_primary, active)
           VALUES ($1,$2,$3,$4,$5,'CODE128',true,true)
           ON CONFLICT (tenant_id, normalized_barcode) WHERE active = true
           DO UPDATE SET is_primary = true, updated_at = now()`,
          [tenantId, productId, existing.base_uom_id, trimmedBc, trimmedBc.toLowerCase()]
        );
      }
    }

    const updated = (
      await client.query<ProductDto>(
        `UPDATE sv_data.product
         SET product_code = $3, normalized_code = $4, name = $5, normalized_name = $6,
             sku = $7, primary_barcode = COALESCE($8, primary_barcode),
             category_id = $9, subcategory_id = $10, brand_id = $11, manufacturer = $12,
             hsn_sac_code = $13, product_type = $14, default_sales_uom_id = $15, default_purchase_uom_id = $16,
             tax_rate_id = $17, tax_inclusive = $18,
             purchase_price = $19, selling_price = $20, mrp = $21, min_selling_price = $22,
             batch_tracking = $23, expiry_tracking = $24, serial_tracking = $25,
             min_stock_level = $26, max_stock_level = $27, reorder_level = $28,
             image_url = $29, description = $30, active = $31, record_type_id = $32,
             custom_data_json = $33::jsonb, primary_supplier_id = $35, product_scheme_value = $36, version = version + 1, updated_by = $34, updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [
          tenantId,
          productId,
          nextCode,
          nCode,
          nextName,
          norm(nextName),
          data.sku !== undefined ? data.sku?.trim() || null : existing.sku,
          data.primaryBarcode !== undefined ? data.primaryBarcode?.trim() || null : null,
          data.categoryId !== undefined ? data.categoryId : existing.category_id,
          data.subcategoryId !== undefined ? data.subcategoryId : existing.subcategory_id,
          data.brandId !== undefined ? data.brandId : existing.brand_id,
          data.manufacturer !== undefined ? data.manufacturer.trim() : existing.manufacturer,
          data.hsnSacCode !== undefined ? data.hsnSacCode?.trim() || null : existing.hsn_sac_code,
          nextType,
          data.defaultSalesUomId !== undefined ? data.defaultSalesUomId : existing.default_sales_uom_id,
          data.defaultPurchaseUomId !== undefined ? data.defaultPurchaseUomId : existing.default_purchase_uom_id,
          data.taxRateId !== undefined ? data.taxRateId : existing.tax_rate_id,
          data.taxInclusive ?? existing.tax_inclusive,
          nextPurchase,
          nextSelling,
          nextMrp,
          nextMinSell,
          nextBatch,
          nextExpiry,
          nextSerial,
          nextMinS,
          nextMaxS,
          nextReord,
          sanitizedImg,
          data.description !== undefined ? data.description.trim() : existing.description,
          data.active ?? existing.active,
          customPrepared.resolvedRecordTypeId,
          JSON.stringify(customPrepared.normalizedCustomData),
          ctx.userId,
          data.primarySupplierId !== undefined ? data.primarySupplierId : existing.primary_supplier_id ?? null,
          data.productSchemeValue !== undefined ? data.productSchemeValue.trim() : existing.product_scheme_value ?? ''
        ]
      )
    ).rows[0]!;

    await this.adapter.emitTrigger(client, tenantId, meta, {
      eventType: 'RECORD_UPDATED',
      recordId: updated.id,
      version: updated.version,
      actorUserId: ctx.userId,
      ownerUserId: updated.owner_user_id,
      beforeData: {
        name: existing.name,
        selling_price: Number(existing.selling_price ?? 0),
        ...existing.custom_data_json
      },
      afterData: {
        name: updated.name,
        selling_price: Number(updated.selling_price ?? 0),
        ...customPrepared.normalizedCustomData
      },
      changedFields: [...touchedCore, ...Object.keys(data.customData ?? {})]
    });

    return this.getProduct(client, tenantId, ctx, productId);
  }

  async cloneProduct(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    sourceProductId: string,
    data: { newProductCode: string; newName: string; newPrimaryBarcode?: string | null }
  ): Promise<ProductDto> {
    const src = await this.getProduct(client, tenantId, ctx, sourceProductId);
    const altUoms = (src.product_uoms ?? [])
      .filter((u) => !u.is_base && u.active)
      .map((u) => ({
        uomId: u.uom_id,
        conversionFactor: u.conversion_factor,
        salesAllowed: u.sales_allowed,
        purchaseAllowed: u.purchase_allowed
      }));

    return this.createProduct(client, tenantId, ctx, {
      productCode: data.newProductCode,
      name: data.newName,
      primaryBarcode: data.newPrimaryBarcode ?? null,
      categoryId: src.category_id,
      subcategoryId: src.subcategory_id,
      brandId: src.brand_id,
      manufacturer: src.manufacturer,
      primarySupplierId: src.primary_supplier_id ?? undefined,
      productSchemeValue: src.product_scheme_value ?? undefined,
      hsnSacCode: src.hsn_sac_code,
      productType: src.product_type,
      baseUomId: src.base_uom_id,
      defaultSalesUomId: src.default_sales_uom_id,
      defaultPurchaseUomId: src.default_purchase_uom_id,
      taxRateId: src.tax_rate_id,
      taxInclusive: src.tax_inclusive,
      purchasePrice: src.purchase_price ?? '0',
      sellingPrice: src.selling_price ?? '0',
      mrp: src.mrp ?? '0',
      minSellingPrice: src.min_selling_price,
      batchTracking: src.batch_tracking,
      expiryTracking: src.expiry_tracking,
      serialTracking: src.serial_tracking,
      minStockLevel: src.min_stock_level,
      maxStockLevel: src.max_stock_level,
      reorderLevel: src.reorder_level,
      imageUrl: src.image_url,
      description: src.description,
      alternateUoms: altUoms,
      organizationId: src.organization_id,
      branchId: src.branch_id,
      recordTypeId: src.record_type_id,
      customData: src.custom_data_json
    });
  }

  async setProductArchived(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string,
    archived: boolean
  ): Promise<ProductDto> {
    const meta = await this.adapter.resolveStandardMetadata(client, tenantId, 'product', ctx);
    this.adapter.assertStandardObjectAction(meta, 'delete', 'Product');

    const existing = (
      await client.query<ProductDto & { normalized_code: string }>(
        `SELECT * FROM sv_data.product WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Product not found');
    this.adapter.assertRecordScope(ctx, existing);

    if (!archived) {
      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.product WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false AND id <> $3`,
          [tenantId, existing.normalized_code, productId]
        )
      ).rowCount;
      if (dup) throw new ConflictException('Another active product already uses this productCode');
    }

    await client.query(
      `UPDATE sv_data.product
       SET archived = $3, active = CASE WHEN $3 THEN false ELSE true END,
           version = version + 1, updated_by = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, productId, archived, ctx.userId]
    );
    if (archived) {
      await client.query(`UPDATE sv_data.product_barcode SET active = false WHERE tenant_id = $1 AND product_id = $2`, [
        tenantId,
        productId
      ]);
      await this.adapter.emitTrigger(client, tenantId, meta, {
        eventType: 'RECORD_ARCHIVED',
        recordId: existing.id,
        version: existing.version + 1,
        actorUserId: ctx.userId,
        ownerUserId: existing.owner_user_id,
        beforeData: { name: existing.name },
        afterData: { name: existing.name, archived: true },
        changedFields: ['archived']
      });
    }
    return this.getProduct(client, tenantId, ctx, productId);
  }

  async upsertProductUoms(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string,
    mappings: Array<{ uomId: string; conversionFactor: string; salesAllowed?: boolean; purchaseAllowed?: boolean }>
  ): Promise<ProductUomDto[]> {
    const prod = (
      await client.query<{ base_uom_id: string; organization_id: string | null; branch_id: string | null }>(
        `SELECT base_uom_id, organization_id, branch_id FROM sv_data.product WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!prod) throw new NotFoundException('Product not found');
    this.adapter.assertRecordScope(ctx, prod);

    const seen = new Set<string>();
    for (const m of mappings) {
      if (seen.has(m.uomId)) throw new BadRequestException('Duplicate UOM in alternate UOM mapping');
      seen.add(m.uomId);

      const u = (
        await client.query<{ active: boolean; archived: boolean }>(
          `SELECT active, archived FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2`,
          [tenantId, m.uomId]
        )
      ).rows[0];
      if (!u || u.archived || !u.active) throw new BadRequestException('Alternate UOM does not exist or is inactive');

      const factor = parseDecimalScaled(m.conversionFactor, 6);
      if (factor <= 0n) {
        throw new BadRequestException('Conversion factor must be strictly positive');
      }
      if (m.uomId === prod.base_uom_id && factor !== 1_000_000n) {
        throw new BadRequestException('Base unit conversion factor must be exactly 1');
      }
      if (m.uomId === prod.base_uom_id) continue;

      await client.query(
        `INSERT INTO sv_data.product_uom (tenant_id, product_id, uom_id, conversion_factor, is_base, sales_allowed, purchase_allowed, active)
         VALUES ($1,$2,$3,$4,false,$5,$6,true)
         ON CONFLICT (tenant_id, product_id, uom_id)
         DO UPDATE SET conversion_factor = excluded.conversion_factor,
                       sales_allowed = excluded.sales_allowed,
                       purchase_allowed = excluded.purchase_allowed,
                       active = true,
                       updated_at = now()`,
        [tenantId, productId, m.uomId, m.conversionFactor, m.salesAllowed ?? true, m.purchaseAllowed ?? true]
      );
    }

    return (
      await client.query<ProductUomDto>(
        `SELECT pu.id, pu.tenant_id, pu.product_id, pu.uom_id, u.code AS uom_code, u.name AS uom_name,
                pu.conversion_factor::text, pu.is_base, pu.sales_allowed, pu.purchase_allowed, pu.active,
                pu.created_at, pu.updated_at
         FROM sv_data.product_uom pu
         JOIN sv_data.unit_of_measure u ON u.tenant_id = pu.tenant_id AND u.id = pu.uom_id
         WHERE pu.tenant_id = $1 AND pu.product_id = $2
         ORDER BY pu.is_base DESC, u.code ASC`,
        [tenantId, productId]
      )
    ).rows;
  }

  async replaceProductBarcodes(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    productId: string,
    barcodes: Array<{ barcode: string; uomId?: string | null; barcodeType?: 'EAN13' | 'EAN8' | 'UPC' | 'CODE128' | 'CUSTOM'; isPrimary?: boolean }>
  ): Promise<ProductBarcodeDto[]> {
    const prod = (
      await client.query<{ organization_id: string | null; branch_id: string | null }>(
        `SELECT organization_id, branch_id FROM sv_data.product WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, productId]
      )
    ).rows[0];
    if (!prod) throw new NotFoundException('Product not found');
    this.adapter.assertRecordScope(ctx, prod);

    const primaryCnt = barcodes.filter((b) => b.isPrimary).length;
    if (primaryCnt > 1) throw new BadRequestException('At most one primary barcode may be configured per product');

    const seen = new Set<string>();
    for (const b of barcodes) {
      const nb = b.barcode.trim().toLowerCase();
      if (!nb) throw new BadRequestException('Barcode value cannot be empty');
      if (seen.has(nb)) throw new BadRequestException(`Duplicate barcode '${b.barcode}'`);
      seen.add(nb);

      const other = (
        await client.query<{ product_id: string }>(
          `SELECT product_id FROM sv_data.product_barcode WHERE tenant_id = $1 AND normalized_barcode = $2 AND active = true`,
          [tenantId, nb]
        )
      ).rows[0];
      if (other && other.product_id !== productId) {
        throw new ConflictException(`Barcode '${b.barcode}' is already in use by another product`);
      }
    }

    await client.query(`DELETE FROM sv_data.product_barcode WHERE tenant_id = $1 AND product_id = $2`, [
      tenantId,
      productId
    ]);
    let primaryBarcode: string | null = null;
    for (const [idx, b] of barcodes.entries()) {
      const isPrim = b.isPrimary ?? idx === 0;
      if (isPrim) primaryBarcode = b.barcode.trim();
      await client.query(
        `INSERT INTO sv_data.product_barcode (tenant_id, product_id, uom_id, barcode, normalized_barcode, barcode_type, is_primary, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
        [
          tenantId,
          productId,
          b.uomId ?? null,
          b.barcode.trim(),
          b.barcode.trim().toLowerCase(),
          b.barcodeType ?? 'CODE128',
          isPrim
        ]
      );
    }

    await client.query(
      `UPDATE sv_data.product SET primary_barcode = $3, version = version + 1, updated_by = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, productId, primaryBarcode, ctx.userId]
    );

    return (
      await client.query<ProductBarcodeDto>(
        `SELECT pb.id, pb.tenant_id, pb.product_id, pb.uom_id, u.code AS uom_code,
                pb.barcode, pb.barcode_type, pb.is_primary, pb.active, pb.created_at, pb.updated_at
         FROM sv_data.product_barcode pb
         LEFT JOIN sv_data.unit_of_measure u ON u.tenant_id = pb.tenant_id AND u.id = pb.uom_id
         WHERE pb.tenant_id = $1 AND pb.product_id = $2 AND pb.active = true
         ORDER BY pb.is_primary DESC, pb.barcode ASC`,
        [tenantId, productId]
      )
    ).rows;
  }
}
