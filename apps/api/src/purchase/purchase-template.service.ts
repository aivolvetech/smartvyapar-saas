import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import type { PurchaseTemplateCreate, PurchaseTemplateEdit } from './purchase.schemas.js';

type TemplateRow = {
  id: string;
  name: string;
  description: string;
  supplier_id: string | null;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  visibility: 'PERSONAL' | 'SHARED';
  status: 'ACTIVE' | 'ARCHIVED';
  owner_user_id: string;
  version: number;
  created_at: string;
  updated_at: string;
  line_count?: number;
};

@Injectable()
export class PurchaseTemplateService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  private isAdmin(ctx: VerifiedTenantContext) {
    return ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  }

  private assertOwnerOrAdmin(ctx: VerifiedTenantContext, row: Pick<TemplateRow, 'owner_user_id'>) {
    if (!this.isAdmin(ctx) && row.owner_user_id !== ctx.userId) {
      throw new ForbiddenException('Only the template owner or an administrator may modify this purchase template');
    }
  }

  private assertScope(ctx: VerifiedTenantContext, row: Pick<TemplateRow, 'organization_id' | 'branch_id' | 'warehouse_id'>) {
    if (this.isAdmin(ctx)) return;
    if (row.organization_id && !ctx.allowedOrganizations.includes(row.organization_id)) {
      throw new ForbiddenException('Purchase template is outside organization scope');
    }
    if (row.branch_id && !ctx.allowedBranches.includes(row.branch_id)) {
      throw new ForbiddenException('Purchase template is outside branch scope');
    }
    if (row.warehouse_id && !ctx.allowedWarehouses.includes(row.warehouse_id)) {
      throw new ForbiddenException('Purchase template is outside warehouse scope');
    }
  }

  private async get(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = false) {
    const row = (await client.query<TemplateRow>(
      `SELECT t.* FROM sv_data.purchase_order_template t
       WHERE t.tenant_id = $1 AND t.id = $2
         AND (t.visibility = 'SHARED' OR t.owner_user_id = $3)
       ${lock ? 'FOR UPDATE' : ''}`,
      [ctx.tenantId, id, ctx.userId]
    )).rows[0];
    if (!row) throw new NotFoundException('Purchase template not found');
    this.assertScope(ctx, row);
    const count = await client.query<{ line_count: number }>('SELECT count(*)::int AS line_count FROM sv_data.purchase_order_template_line WHERE tenant_id=$1 AND template_id=$2', [ctx.tenantId, id]);
    row.line_count = count.rows[0]?.line_count ?? 0;
    return row;
  }

  private async validateScope(client: PoolClient, ctx: VerifiedTenantContext, input: PurchaseTemplateCreate) {
    this.assertScope(ctx, {
      organization_id: input.organizationId ?? null,
      branch_id: input.branchId ?? null,
      warehouse_id: input.warehouseId ?? null
    });
    if (input.warehouseId && (!input.organizationId || !input.branchId)) {
      throw new BadRequestException('A template warehouse requires organization and branch scope');
    }
    if (input.branchId && input.organizationId) {
      const branch = await client.query('SELECT 1 FROM sv_data.branch WHERE tenant_id=$1 AND id=$2 AND organization_id=$3', [ctx.tenantId, input.branchId, input.organizationId]);
      if (!branch.rowCount) throw new BadRequestException('Selected branch does not belong to the organization');
    }
    if (input.warehouseId && input.organizationId && input.branchId) {
      const warehouse = await client.query('SELECT 1 FROM sv_data.warehouse WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND branch_id=$4', [ctx.tenantId, input.warehouseId, input.organizationId, input.branchId]);
      if (!warehouse.rowCount) throw new BadRequestException('Selected warehouse does not belong to the branch');
    }
    const refs = [
      ['organization', input.organizationId],
      ['branch', input.branchId],
      ['warehouse', input.warehouseId],
      ['supplier', input.supplierId]
    ].filter(([, id]) => id) as Array<[string, string]>;
    for (const [kind, id] of refs) {
      const table = kind === 'organization' ? 'organization' : kind === 'branch' ? 'branch' : kind === 'warehouse' ? 'warehouse' : 'supplier';
      const found = await client.query(`SELECT 1 FROM sv_data.${table} WHERE tenant_id = $1 AND id = $2 AND ${kind === 'supplier' ? 'active AND NOT archived' : 'active'}`, [ctx.tenantId, id]);
      if (!found.rowCount) throw new BadRequestException(`Selected ${kind} is not available in this tenant`);
    }
    const productIds = [...new Set(input.lines.map((line) => line.productId))];
    const products = await client.query<{ id: string }>(
      `SELECT id FROM sv_data.product WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND active AND NOT archived AND product_type = 'GOODS'`,
      [ctx.tenantId, productIds]
    );
    if (products.rowCount !== productIds.length) throw new BadRequestException('Every template line must reference an active goods product');
    for (const line of input.lines) {
      const uom = await client.query(
        `SELECT 1 FROM sv_data.product p
         WHERE p.tenant_id = $1 AND p.id = $2 AND (p.base_uom_id = $3 OR EXISTS (
           SELECT 1 FROM sv_data.product_uom pu WHERE (pu.tenant_id, pu.product_id) = (p.tenant_id, p.id)
             AND pu.uom_id = $3 AND pu.purchase_allowed AND pu.active))`,
        [ctx.tenantId, line.productId, line.uomId]
      );
      if (!uom.rowCount) throw new BadRequestException('Every template line must use a permitted purchase UOM');
    }
  }

  async list(client: PoolClient, ctx: VerifiedTenantContext, query: { search?: string; status: string; offset: number; limit: number }) {
    const rows = (await client.query<TemplateRow>(
      `SELECT t.*, count(l.id)::int AS line_count
       FROM sv_data.purchase_order_template t
       LEFT JOIN sv_data.purchase_order_template_line l
         ON (l.tenant_id, l.template_id) = (t.tenant_id, t.id)
       WHERE t.tenant_id = $1 AND t.status = $2
         AND (t.visibility = 'SHARED' OR t.owner_user_id = $3)
         AND ($4::text = '' OR lower(t.name) LIKE '%' || lower($4) || '%')
         AND ($5::boolean OR t.organization_id IS NULL OR t.organization_id = ANY($6::uuid[]))
         AND ($5::boolean OR t.branch_id IS NULL OR t.branch_id = ANY($7::uuid[]))
         AND ($5::boolean OR t.warehouse_id IS NULL OR t.warehouse_id = ANY($8::uuid[]))
       GROUP BY t.id ORDER BY t.updated_at DESC, t.id DESC LIMIT $9 OFFSET $10`,
      [ctx.tenantId, query.status, ctx.userId, query.search ?? '', this.isAdmin(ctx), ctx.allowedOrganizations, ctx.allowedBranches, ctx.allowedWarehouses, query.limit + 1, query.offset]
    )).rows;
    return { items: rows.slice(0, query.limit), hasMore: rows.length > query.limit };
  }

  async detail(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const template = await this.get(client, ctx, id);
    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, 'purchase_order', ctx);
    const canReadCost =
      ctx.effectivePermissions.includes('purchase.cost.read') &&
      this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'unit_price');
    const lines = (await client.query<{
      id: string;
      line_number: number;
      product_id: string;
      uom_id: string;
      quantity: string;
      product_code: string;
      product_name: string;
      uom_code: string;
      current_purchase_price: string | null;
      active: boolean;
      archived: boolean;
    }>(
      `SELECT l.id, l.line_number, l.product_id, l.uom_id, l.quantity::text,
              p.product_code, p.name AS product_name, u.code AS uom_code,
              p.purchase_price::text AS current_purchase_price, p.active, p.archived
       FROM sv_data.purchase_order_template_line l
       JOIN sv_data.product p ON (p.tenant_id, p.id) = (l.tenant_id, l.product_id)
       JOIN sv_data.unit_of_measure u ON (u.tenant_id, u.id) = (l.tenant_id, l.uom_id)
       WHERE l.tenant_id = $1 AND l.template_id = $2 ORDER BY l.line_number`,
      [ctx.tenantId, id]
    )).rows.map((line) => ({
      ...line,
      current_purchase_price: canReadCost ? line.current_purchase_price : null
    }));
    return { ...template, lines };
  }

  async create(client: PoolClient, ctx: VerifiedTenantContext, input: PurchaseTemplateCreate) {
    await this.validateScope(client, ctx, input);
    try {
      const row = (await client.query<{ id: string }>(
        `INSERT INTO sv_data.purchase_order_template
          (tenant_id, name, description, supplier_id, organization_id, branch_id, warehouse_id, visibility, owner_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [ctx.tenantId, input.name, input.description ?? '', input.supplierId ?? null, input.organizationId ?? null, input.branchId ?? null, input.warehouseId ?? null, input.visibility, ctx.userId]
      )).rows[0]!;
      await this.insertLines(client, ctx.tenantId, row.id, input.lines);
      return { id: row.id };
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException('An active purchase template with this name already exists');
      }
      throw err;
    }
  }

  async update(client: PoolClient, ctx: VerifiedTenantContext, id: string, input: PurchaseTemplateEdit) {
    const current = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, current);
    if (current.status !== 'ACTIVE') throw new ConflictException('Archived templates must be restored before editing');
    if (current.version !== input.version) throw new ConflictException('Purchase template was changed by another request');
    await this.validateScope(client, ctx, input);
    try {
      await client.query(
        `UPDATE sv_data.purchase_order_template
         SET name=$3, description=$4, supplier_id=$5, organization_id=$6, branch_id=$7, warehouse_id=$8,
             visibility=$9, version=version+1, updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, id, input.name, input.description ?? '', input.supplierId ?? null, input.organizationId ?? null, input.branchId ?? null, input.warehouseId ?? null, input.visibility]
      );
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException('An active purchase template with this name already exists');
      }
      throw err;
    }
    await client.query('DELETE FROM sv_data.purchase_order_template_line WHERE tenant_id=$1 AND template_id=$2', [ctx.tenantId, id]);
    await this.insertLines(client, ctx.tenantId, id, input.lines);
    return { id };
  }

  private async insertLines(client: PoolClient, tenantId: string, templateId: string, lines: PurchaseTemplateCreate['lines']) {
    const keys = new Set<string>();
    for (const [index, line] of lines.entries()) {
      const key = `${line.productId}:${line.uomId}`;
      if (keys.has(key)) throw new BadRequestException('A product and UOM may appear only once in a template');
      keys.add(key);
      const formattedQuantity = formatScaledDecimal(parseDecimalScaled(line.quantity, 6), 6, 6);
      await client.query(
        `INSERT INTO sv_data.purchase_order_template_line (tenant_id, template_id, line_number, product_id, uom_id, quantity)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [tenantId, templateId, index + 1, line.productId, line.uomId, formattedQuantity]
      );
    }
  }

  async setStatus(client: PoolClient, ctx: VerifiedTenantContext, id: string, status: 'ACTIVE' | 'ARCHIVED', version: number) {
    const current = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, current);
    if (current.version !== version) throw new ConflictException('Purchase template was changed by another request');
    if (current.status === status) return { id };
    await client.query('UPDATE sv_data.purchase_order_template SET status=$3, version=version+1, updated_at=now() WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, id, status]);
    return { id };
  }

  async clone(client: PoolClient, ctx: VerifiedTenantContext, id: string, name: string) {
    const source = await this.detail(client, ctx, id);
    if (source.status !== 'ACTIVE') throw new ConflictException('Only active templates can be cloned');
    return this.create(client, ctx, {
      name,
      description: source.description,
      supplierId: source.supplier_id,
      organizationId: source.organization_id,
      branchId: source.branch_id,
      warehouseId: source.warehouse_id,
      visibility: source.visibility,
      lines: source.lines.map((line) => ({ productId: line.product_id, uomId: line.uom_id, quantity: line.quantity }))
    });
  }

  async remove(client: PoolClient, ctx: VerifiedTenantContext, id: string, version: number) {
    const current = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, current);
    if (current.status !== 'ARCHIVED') throw new ConflictException('Only archived templates can be deleted');
    if (current.version !== version) throw new ConflictException('Purchase template was changed by another request');
    await client.query('DELETE FROM sv_data.purchase_order_template WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, id]);
    return { id };
  }
}
