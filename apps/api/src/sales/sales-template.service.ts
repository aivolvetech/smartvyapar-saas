import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  formatScaledDecimal,
  parseDecimalScaled,
  type SalesOrderTemplateDetail,
  type SalesOrderTemplateSummary,
  type SalesRetailerFilterOptionsDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import type { SalesTemplateCreateInput, SalesTemplateEditInput } from './sales.schemas.js';

type SalesTemplateRow = {
  id: string;
  name: string;
  description: string;
  customer_id: string | null;
  customer_name: string | null;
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

const OUTLET_TYPE_CATALOG: Array<{ code: string; label: string }> = [
  { code: 'KIRANA', label: 'Kirana Store' },
  { code: 'GENERAL_TRADE', label: 'General Trade' },
  { code: 'MODERN_TRADE', label: 'Modern Trade' },
  { code: 'CHEMIST', label: 'Chemist / Pharmacy' },
  { code: 'HORECA', label: 'HORECA (Hotel/Restaurant/Cafe)' },
  { code: 'WHOLESALE', label: 'Wholesale Outlet' },
  { code: 'SUPERMARKET', label: 'Supermarket' },
  { code: 'INSTITUTIONAL', label: 'Institutional Buyer' },
  { code: 'OTHER', label: 'Other' }
];

@Injectable()
export class SalesTemplateService {
  constructor(
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  private isAdmin(ctx: VerifiedTenantContext) {
    return ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  }

  private assertOwnerOrAdmin(ctx: VerifiedTenantContext, row: Pick<SalesTemplateRow, 'owner_user_id'>) {
    if (!this.isAdmin(ctx) && row.owner_user_id !== ctx.userId) {
      throw new ForbiddenException(
        'Only the template owner or a tenant administrator may modify this sales template'
      );
    }
  }

  private assertScope(
    ctx: VerifiedTenantContext,
    row: Pick<SalesTemplateRow, 'organization_id' | 'branch_id' | 'warehouse_id'>
  ) {
    if (this.isAdmin(ctx)) return;
    if (row.organization_id && !ctx.allowedOrganizations.includes(row.organization_id)) {
      throw new ForbiddenException('Sales template is outside organization scope');
    }
    if (row.branch_id && !ctx.allowedBranches.includes(row.branch_id)) {
      throw new ForbiddenException('Sales template is outside branch scope');
    }
    if (row.warehouse_id && !ctx.allowedWarehouses.includes(row.warehouse_id)) {
      throw new ForbiddenException('Sales template is outside warehouse scope');
    }
  }

  private async get(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = false) {
    const row = (
      await client.query<SalesTemplateRow>(
        `SELECT t.id, t.name, t.description, t.customer_id, c.name AS customer_name,
                t.organization_id, t.branch_id, t.warehouse_id, t.visibility, t.status,
                t.owner_user_id, t.version, t.created_at::text, t.updated_at::text
         FROM sv_data.sales_order_template t
         LEFT JOIN sv_data.customer c ON (c.tenant_id, c.id) = (t.tenant_id, t.customer_id)
         WHERE t.tenant_id = $1 AND t.id = $2
           AND (t.visibility = 'SHARED' OR t.owner_user_id = $3)
         ${lock ? 'FOR UPDATE OF t' : ''}`,
        [ctx.tenantId, id, ctx.userId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Sales template not found');
    this.assertScope(ctx, row);
    const count = await client.query<{ line_count: number }>(
      'SELECT count(*)::int AS line_count FROM sv_data.sales_order_template_line WHERE tenant_id=$1 AND template_id=$2',
      [ctx.tenantId, id]
    );
    row.line_count = count.rows[0]?.line_count ?? 0;
    return row;
  }

  private async validateScopeAndLines(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: SalesTemplateCreateInput
  ) {
    this.assertScope(ctx, {
      organization_id: input.organizationId ?? null,
      branch_id: input.branchId ?? null,
      warehouse_id: input.warehouseId ?? null
    });
    if (input.warehouseId && (!input.organizationId || !input.branchId)) {
      throw new BadRequestException('A template warehouse requires organization and branch scope');
    }
    if (input.branchId && !input.organizationId) {
      throw new BadRequestException('A template branch requires organization scope');
    }
    if (input.organizationId) {
      const org = await client.query(
        'SELECT 1 FROM sv_data.organization WHERE tenant_id=$1 AND id=$2 AND active',
        [ctx.tenantId, input.organizationId]
      );
      if (!org.rowCount) throw new BadRequestException('Selected organization is inactive or unavailable');
    }
    if (input.branchId && input.organizationId) {
      const branch = await client.query(
        'SELECT 1 FROM sv_data.branch WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND active',
        [ctx.tenantId, input.branchId, input.organizationId]
      );
      if (!branch.rowCount) throw new BadRequestException('Selected branch is inactive or outside organization');
    }
    if (input.warehouseId && input.organizationId && input.branchId) {
      const warehouse = await client.query(
        'SELECT 1 FROM sv_data.warehouse WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND branch_id=$4 AND active',
        [ctx.tenantId, input.warehouseId, input.organizationId, input.branchId]
      );
      if (!warehouse.rowCount) throw new BadRequestException('Selected warehouse is inactive or outside branch');
    }
    if (input.customerId) {
      const customer = await client.query(
        `SELECT 1 FROM sv_data.customer
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
           AND ($3::uuid IS NULL OR organization_id IS NULL OR organization_id = $3)
           AND ($4::uuid IS NULL OR branch_id IS NULL OR branch_id = $4)`,
        [ctx.tenantId, input.customerId, input.organizationId ?? null, input.branchId ?? null]
      );
      if (!customer.rowCount) throw new BadRequestException('Selected customer is inactive or outside scope');
    }

    const seenPairs = new Set<string>();
    const productIds: string[] = [];
    for (const line of input.lines) {
      if (parseDecimalScaled(line.quantity, 6) <= 0n) {
        throw new BadRequestException('Every template line requires a positive quantity');
      }
      const pairKey = `${line.productId}:${line.uomId}`;
      if (seenPairs.has(pairKey)) {
        throw new BadRequestException('Template contains duplicate product and UOM rows');
      }
      seenPairs.add(pairKey);
      productIds.push(line.productId);
    }

    const uniqProductIds = [...new Set(productIds)];
    const products = await client.query<{ id: string }>(
      `SELECT id FROM sv_data.product
       WHERE tenant_id = $1 AND id = ANY($2::uuid[])
         AND active AND NOT archived AND product_type = 'GOODS'
         AND ($3::uuid IS NULL OR organization_id IS NULL OR organization_id = $3)
         AND ($4::uuid IS NULL OR branch_id IS NULL OR branch_id = $4)`,
      [ctx.tenantId, uniqProductIds, input.organizationId ?? null, input.branchId ?? null]
    );
    if (products.rowCount !== uniqProductIds.length) {
      throw new BadRequestException('Every template line must reference an active goods product in scope');
    }
    for (const line of input.lines) {
      const uom = await client.query(
        `SELECT 1 FROM sv_data.product p
         WHERE p.tenant_id = $1 AND p.id = $2 AND (
           p.base_uom_id = $3 OR EXISTS (
             SELECT 1 FROM sv_data.product_uom pu
             WHERE (pu.tenant_id, pu.product_id) = (p.tenant_id, p.id)
               AND pu.uom_id = $3 AND pu.sales_allowed AND pu.active
           )
         )`,
        [ctx.tenantId, line.productId, line.uomId]
      );
      if (!uom.rowCount) {
        throw new BadRequestException('Every template line must use a permitted sales UOM');
      }
    }
  }

  private async insertLines(
    client: PoolClient,
    tenantId: string,
    templateId: string,
    lines: SalesTemplateCreateInput['lines']
  ) {
    for (const [index, line] of lines.entries()) {
      const qtyFormatted = formatScaledDecimal(parseDecimalScaled(line.quantity, 6), 6, 6);
      await client.query(
        `INSERT INTO sv_data.sales_order_template_line
           (tenant_id, template_id, line_number, product_id, uom_id, quantity, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [tenantId, templateId, index + 1, line.productId, line.uomId, qtyFormatted, line.notes ?? '']
      );
    }
  }

  async list(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    query: { search: string; status: 'ACTIVE' | 'ARCHIVED'; customerId?: string; warehouseId?: string; offset: number; limit: number }
  ): Promise<{ items: SalesOrderTemplateSummary[]; hasMore: boolean }> {
    const rows = (
      await client.query<SalesTemplateRow & { line_count: number }>(
        `SELECT t.id, t.name, t.description, t.customer_id, c.name AS customer_name,
                t.organization_id, t.branch_id, t.warehouse_id, t.visibility, t.status,
                t.owner_user_id, t.version, t.created_at::text, t.updated_at::text,
                count(l.id)::int AS line_count
         FROM sv_data.sales_order_template t
         LEFT JOIN sv_data.customer c ON (c.tenant_id, c.id) = (t.tenant_id, t.customer_id)
         LEFT JOIN sv_data.sales_order_template_line l
           ON (l.tenant_id, l.template_id) = (t.tenant_id, t.id)
         WHERE t.tenant_id = $1 AND t.status = $2
           AND (t.visibility = 'SHARED' OR t.owner_user_id = $3)
           AND ($4::text = '' OR lower(t.name) LIKE '%' || lower($4) || '%')
           AND ($5::uuid IS NULL OR t.customer_id IS NULL OR t.customer_id = $5)
           AND ($6::uuid IS NULL OR t.warehouse_id IS NULL OR t.warehouse_id = $6)
           AND ($7::boolean OR t.organization_id IS NULL OR t.organization_id = ANY($8::uuid[]))
           AND ($7::boolean OR t.branch_id IS NULL OR t.branch_id = ANY($9::uuid[]))
           AND ($7::boolean OR t.warehouse_id IS NULL OR t.warehouse_id = ANY($10::uuid[]))
         GROUP BY t.id, c.name
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT $11 OFFSET $12`,
        [
          ctx.tenantId,
          query.status,
          ctx.userId,
          query.search,
          query.customerId ?? null,
          query.warehouseId ?? null,
          this.isAdmin(ctx),
          ctx.allowedOrganizations,
          ctx.allowedBranches,
          ctx.allowedWarehouses,
          query.limit + 1,
          query.offset
        ]
      )
    ).rows;

    return {
      items: rows.slice(0, query.limit),
      hasMore: rows.length > query.limit
    };
  }

  async detail(client: PoolClient, ctx: VerifiedTenantContext, id: string): Promise<SalesOrderTemplateDetail> {
    const template = await this.get(client, ctx, id);
    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, 'sales_order', ctx);
    const canReadPrice = this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'unit_price');
    const lines = (
      await client.query<{
        id: string;
        line_number: number;
        product_id: string;
        product_code: string;
        product_name: string;
        uom_id: string;
        uom_code: string;
        quantity: string;
        notes: string;
        current_selling_price: string | null;
        active: boolean;
        archived: boolean;
      }>(
        `SELECT l.id, l.line_number, l.product_id, p.product_code, p.name AS product_name,
                l.uom_id, u.code AS uom_code, l.quantity::text, l.notes,
                p.selling_price::text AS current_selling_price, p.active, p.archived
         FROM sv_data.sales_order_template_line l
         JOIN sv_data.product p ON (p.tenant_id, p.id) = (l.tenant_id, l.product_id)
         JOIN sv_data.unit_of_measure u ON (u.tenant_id, u.id) = (l.tenant_id, l.uom_id)
         WHERE l.tenant_id = $1 AND l.template_id = $2
         ORDER BY l.line_number`,
        [ctx.tenantId, id]
      )
    ).rows.map((line) => ({
      ...line,
      current_selling_price: canReadPrice && line.active && !line.archived ? line.current_selling_price : null
    }));

    return {
      ...template,
      line_count: lines.length,
      lines
    };
  }

  async create(client: PoolClient, ctx: VerifiedTenantContext, input: SalesTemplateCreateInput) {
    await this.validateScopeAndLines(client, ctx, input);
    try {
      const inserted = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.sales_order_template (
             tenant_id, name, description, customer_id, organization_id, branch_id, warehouse_id,
             visibility, status, owner_user_id, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9,$9,$9)
           RETURNING id`,
          [
            ctx.tenantId,
            input.name.trim(),
            input.description ?? '',
            input.customerId ?? null,
            input.organizationId ?? null,
            input.branchId ?? null,
            input.warehouseId ?? null,
            input.visibility,
            ctx.userId
          ]
        )
      ).rows[0]!;
      await this.insertLines(client, ctx.tenantId, inserted.id, input.lines);
      return this.detail(client, ctx, inserted.id);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('A sales template with this name already exists in the selected visibility scope');
      }
      throw error;
    }
  }

  async update(client: PoolClient, ctx: VerifiedTenantContext, id: string, input: SalesTemplateEditInput) {
    const existing = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, existing);
    if (existing.version !== input.version) {
      throw new ConflictException('Reload the current sales template version before saving');
    }
    if (existing.status !== 'ACTIVE') {
      throw new ConflictException('Restore the archived sales template before editing lines');
    }
    await this.validateScopeAndLines(client, ctx, input);
    try {
      await client.query(
        `UPDATE sv_data.sales_order_template
         SET name=$3, description=$4, customer_id=$5, organization_id=$6, branch_id=$7, warehouse_id=$8,
             visibility=$9, version=version+1, updated_by=$10, updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [
          ctx.tenantId,
          id,
          input.name.trim(),
          input.description ?? '',
          input.customerId ?? null,
          input.organizationId ?? null,
          input.branchId ?? null,
          input.warehouseId ?? null,
          input.visibility,
          ctx.userId
        ]
      );
      await client.query(
        'DELETE FROM sv_data.sales_order_template_line WHERE tenant_id=$1 AND template_id=$2',
        [ctx.tenantId, id]
      );
      await this.insertLines(client, ctx.tenantId, id, input.lines);
      return this.detail(client, ctx, id);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('A sales template with this name already exists in the selected visibility scope');
      }
      throw error;
    }
  }

  async clone(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    input: { name: string; visibility: 'PERSONAL' | 'SHARED' }
  ) {
    const source = await this.detail(client, ctx, id);
    return this.create(client, ctx, {
      name: input.name,
      description: source.description,
      customerId: source.customer_id,
      organizationId: source.organization_id,
      branchId: source.branch_id,
      warehouseId: source.warehouse_id,
      visibility: input.visibility,
      lines: source.lines.map((line) => ({
        productId: line.product_id,
        uomId: line.uom_id,
        quantity: line.quantity,
        notes: line.notes ?? ''
      }))
    });
  }

  async setStatus(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    status: 'ACTIVE' | 'ARCHIVED',
    version: number
  ) {
    const existing = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, existing);
    if (existing.version !== version) {
      throw new ConflictException('Reload the current sales template version');
    }
    const archiving = status === 'ARCHIVED';
    try {
      await client.query(
        `UPDATE sv_data.sales_order_template
         SET status=$3,
             archived_by=$4,
             archived_at=$5,
             updated_by=$6, version=version+1, updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [
          ctx.tenantId,
          id,
          status,
          archiving ? ctx.userId : null,
          archiving ? new Date().toISOString() : null,
          ctx.userId
        ]
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('Another active sales template already uses this name');
      }
      throw error;
    }
    return this.detail(client, ctx, id);
  }

  async remove(client: PoolClient, ctx: VerifiedTenantContext, id: string, version: number) {
    const existing = await this.get(client, ctx, id, true);
    this.assertOwnerOrAdmin(ctx, existing);
    if (existing.version !== version) {
      throw new ConflictException('Reload the current sales template version');
    }
    if (existing.status !== 'ARCHIVED') {
      throw new ConflictException('Archive the sales template before deleting it permanently');
    }
    await client.query(
      'DELETE FROM sv_data.sales_order_template WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, id]
    );
    return { deleted: true, id };
  }

  async retailerFilterOptions(
    client: PoolClient,
    ctx: VerifiedTenantContext
  ): Promise<SalesRetailerFilterOptionsDto> {
    const admin = this.isAdmin(ctx);
    const territories = (
      await client.query<{
        id: string;
        code: string;
        name: string;
        organization_id: string;
        branch_id: string;
      }>(
        `SELECT id, code, name, organization_id, branch_id
         FROM sv_data.distribution_territory
         WHERE tenant_id=$1 AND active
           AND ($2::boolean OR organization_id=ANY($3::uuid[]))
           AND ($2::boolean OR branch_id=ANY($4::uuid[]))
         ORDER BY code ASC, name ASC LIMIT 250`,
        [ctx.tenantId, admin, ctx.allowedOrganizations, ctx.allowedBranches]
      )
    ).rows;

    const routes = (
      await client.query<{
        id: string;
        territory_id: string;
        code: string;
        name: string;
        day_of_week: number | null;
        assigned_user_id: string | null;
      }>(
        `SELECT rt.id, rt.territory_id, rt.code, rt.name, rt.day_of_week, rt.assigned_user_id
         FROM sv_data.distribution_route rt
         JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (rt.tenant_id, rt.territory_id)
         WHERE rt.tenant_id=$1 AND rt.active AND tr.active
           AND ($2::boolean OR tr.organization_id=ANY($3::uuid[]))
           AND ($2::boolean OR tr.branch_id=ANY($4::uuid[]))
         ORDER BY rt.code ASC, rt.name ASC LIMIT 500`,
        [ctx.tenantId, admin, ctx.allowedOrganizations, ctx.allowedBranches]
      )
    ).rows;

    const beatPlans = (
      await client.query<{
        id: string;
        territory_id: string;
        route_id: string;
        user_id: string;
        plan_date: string;
        status: string;
      }>(
        `SELECT bp.id, rt.territory_id, bp.route_id, bp.representative_user_id AS user_id,
                bp.visit_date::text AS plan_date, bp.status
         FROM sv_data.distribution_beat_plan bp
         JOIN sv_data.distribution_route rt ON (rt.tenant_id, rt.id) = (bp.tenant_id, bp.route_id)
         JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (rt.tenant_id, rt.territory_id)
         WHERE bp.tenant_id=$1 AND bp.status <> 'CANCELLED'
           AND ($2::boolean OR tr.organization_id=ANY($3::uuid[]))
           AND ($2::boolean OR tr.branch_id=ANY($4::uuid[]))
         ORDER BY bp.visit_date DESC LIMIT 250`,
        [ctx.tenantId, admin, ctx.allowedOrganizations, ctx.allowedBranches]
      )
    ).rows;

    const salesReps = (
      await client.query<{
        user_id: string;
        display_name: string;
        territory_id: string | null;
      }>(
        `SELECT DISTINCT ON (sfa.user_id, sfa.territory_id)
                sfa.user_id,
                COALESCE(NULLIF(trim(u.display_name), ''), u.email, sfa.user_id::text) AS display_name,
                sfa.territory_id
         FROM sv_data.distribution_sales_force_assignment sfa
         JOIN sv_data.distribution_territory tr ON (tr.tenant_id, tr.id) = (sfa.tenant_id, sfa.territory_id)
         LEFT JOIN sv_auth."user" u ON u.id = sfa.user_id
         WHERE sfa.tenant_id=$1 AND tr.active
           AND sfa.effective_from <= current_date
           AND (sfa.effective_to IS NULL OR sfa.effective_to >= current_date)
           AND ($2::boolean OR tr.organization_id=ANY($3::uuid[]))
           AND ($2::boolean OR tr.branch_id=ANY($4::uuid[]))
         ORDER BY sfa.user_id, sfa.territory_id, sfa.effective_from DESC LIMIT 250`,
        [ctx.tenantId, admin, ctx.allowedOrganizations, ctx.allowedBranches]
      )
    ).rows;

    return {
      territories,
      routes,
      beatPlans,
      salesReps,
      outletTypes: OUTLET_TYPE_CATALOG
    };
  }
}
