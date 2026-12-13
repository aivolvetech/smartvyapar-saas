import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { AccountingService } from '../accounting/accounting.service.js';
import { FinancialEventProcessorService } from '../accounting/financial-event-processor.service.js';
import { SalesDocumentService } from '../sales/sales-document.service.js';
import { SalesPostingService } from '../sales/sales-posting.service.js';
import type { SaleInput, DeriveInput } from '../sales/sales.schemas.js';

type DistributionOrderLineInput = {
  productId: string;
  uomId: string;
  quantity: string;
  unitPrice?: string;
  discount?: string;
  taxRate?: string;
};

type DistributionOrderInput = {
  organizationId: string;
  branchId: string;
  warehouseId: string;
  retailerId: string;
  distributorId?: string | null;
  routeId?: string | null;
  orderDate?: string;
  requestedDeliveryDate?: string | null;
  notes?: string;
  lines: DistributionOrderLineInput[];
};

type DecimalScale = 4 | 6;

function scaled(value: string, scale: DecimalScale): bigint {
  const raw = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new BadRequestException('Decimal value is invalid');
  const [whole = '0', fraction = ''] = raw.split('.');
  if (fraction.length > scale) throw new BadRequestException(`Decimal supports at most ${scale} places`);
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0');
}

function money(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 10000n;
  const fraction = (abs % 10000n).toString().padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

@Injectable()
export class DistributionService {
  constructor(
    @Inject(SalesDocumentService) private readonly salesDocs: SalesDocumentService,
    @Inject(SalesPostingService) private readonly salesPosting: SalesPostingService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(FinancialEventProcessorService) private readonly eventProcessor: FinancialEventProcessorService
  ) {}

  private requirePermission(ctx: VerifiedTenantContext, permission: string) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.effectivePermissions.includes(permission))
      throw new ForbiddenException(`Missing permission: ${permission}`);
  }

  private async requireSalesPermission(ctx: VerifiedTenantContext, permission: string) {
    this.requirePermission(ctx, permission);
  }
  private assertOrgBranch(ctx: VerifiedTenantContext, organizationId: string, branchId: string) {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return;
    if (!ctx.allowedOrganizations.includes(organizationId))
      throw new ForbiddenException('Organization scope denied');
    if (!ctx.allowedBranches.includes(branchId))
      throw new ForbiddenException('Branch scope denied');
  }

  private assertWarehouse(ctx: VerifiedTenantContext, warehouseId: string) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedWarehouses.includes(warehouseId))
      throw new ForbiddenException('Warehouse scope denied');
  }

  private emptyBranchScope(ctx: VerifiedTenantContext) {
    return ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedBranches.length === 0;
  }

  async hierarchyLevels(client: PoolClient, ctx: VerifiedTenantContext, organizationId: string) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedOrganizations.includes(organizationId))
      throw new ForbiddenException('Organization scope denied');
    return (await client.query(
      `SELECT id,organization_id,code,position,active FROM sv_data.distribution_hierarchy_level
       WHERE tenant_id=$1 AND organization_id=$2 ORDER BY position`, [ctx.tenantId, organizationId]
    )).rows;
  }

  async configureHierarchyLevel(client: PoolClient, ctx: VerifiedTenantContext, input: { organizationId: string; code: string; position: number; active: boolean }) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedOrganizations.includes(input.organizationId))
      throw new ForbiddenException('Organization scope denied');
    const org = (await client.query('SELECT id FROM sv_data.organization WHERE tenant_id=$1 AND id=$2 AND active', [ctx.tenantId, input.organizationId])).rows[0];
    if (!org) throw new NotFoundException('Organization not found');
    try {
      return (await client.query(
        `INSERT INTO sv_data.distribution_hierarchy_level(tenant_id,organization_id,code,position,active,created_by)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [ctx.tenantId, input.organizationId, input.code, input.position, input.active, ctx.userId]
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Hierarchy level or position already exists');
      throw error;
    }
  }

  async hierarchyNodes(client: PoolClient, ctx: VerifiedTenantContext, organizationId: string) {
    if (this.emptyBranchScope(ctx)) return [];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedOrganizations.includes(organizationId))
      throw new ForbiddenException('Organization scope denied');
    return (await client.query(
      `SELECT n.id,n.organization_id,n.branch_id,n.customer_id,n.code,n.name,n.status,n.effective_from,n.effective_to,
              l.code level_code,l.position,a.parent_node_id,a.territory_id,a.warehouse_id,a.effective_from assignment_from
       FROM sv_data.distribution_hierarchy_node n
       JOIN sv_data.distribution_hierarchy_level l ON l.tenant_id=n.tenant_id AND l.id=n.level_id
       LEFT JOIN LATERAL (
         SELECT parent_node_id,territory_id,warehouse_id,effective_from FROM sv_data.distribution_hierarchy_assignment x
         WHERE x.tenant_id=n.tenant_id AND x.node_id=n.id AND x.effective_from<=current_date
           AND (x.effective_to IS NULL OR x.effective_to>=current_date)
         ORDER BY x.effective_from DESC LIMIT 1
       ) a ON true
       WHERE n.tenant_id=$1 AND n.organization_id=$2 AND ($3::boolean OR n.branch_id=ANY($4::uuid[]))
       ORDER BY l.position,n.name LIMIT 500`,
      [ctx.tenantId, organizationId, ctx.role === 'OWNER' || ctx.role === 'ADMIN', ctx.allowedBranches]
    )).rows;
  }

  async createHierarchyNode(client: PoolClient, ctx: VerifiedTenantContext, input: { organizationId: string; branchId: string; levelId: string; customerId?: string | null; code: string; name: string; effectiveFrom: string; effectiveTo?: string | null }) {
    this.assertOrgBranch(ctx, input.organizationId, input.branchId);
    const branch = (await client.query('SELECT id FROM sv_data.branch WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND active', [ctx.tenantId, input.branchId, input.organizationId])).rows[0];
    const level = (await client.query<{ code: string }>('SELECT code FROM sv_data.distribution_hierarchy_level WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND active', [ctx.tenantId, input.levelId, input.organizationId])).rows[0];
    if (!branch || !level) throw new BadRequestException('Active branch and hierarchy level are required in the same organization');
    if (level.code === 'COMPANY' && input.customerId) throw new BadRequestException('Company hierarchy node cannot be linked to a customer');
    if (level.code !== 'COMPANY' && !input.customerId) throw new BadRequestException('Hierarchy party node requires a customer master');
    if (input.customerId) {
      const customer = (await client.query<{ customer_type: string; organization_id: string | null; branch_id: string | null }>(
        'SELECT customer_type,organization_id,branch_id FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived', [ctx.tenantId, input.customerId]
      )).rows[0];
      if (!customer || (customer.organization_id && customer.organization_id !== input.organizationId) || (customer.branch_id && customer.branch_id !== input.branchId))
        throw new BadRequestException('Customer master is inactive or outside the hierarchy scope');
      const accepted: Record<string, string[]> = {
        DISTRIBUTOR: ['DISTRIBUTOR'], SUB_DISTRIBUTOR: ['DISTRIBUTOR'], WHOLESALER: ['WHOLESALER'],
        RETAILER: ['RETAILER'], OUTLET: ['RETAILER'], CF_AGENT: ['BUSINESS'], SUPER_STOCKIST: ['BUSINESS', 'DISTRIBUTOR']
      };
      if (!accepted[level.code]?.includes(customer.customer_type)) throw new BadRequestException('Customer type does not match hierarchy level');
    }
    try {
      const node = (await client.query(
        `INSERT INTO sv_data.distribution_hierarchy_node(tenant_id,organization_id,branch_id,level_id,customer_id,code,name,effective_from,effective_to,created_by,updated_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING *`,
        [ctx.tenantId, input.organizationId, input.branchId, input.levelId, input.customerId ?? null, input.code.trim().toUpperCase(), input.name.trim(), input.effectiveFrom, input.effectiveTo ?? null, ctx.userId]
      )).rows[0];
      await client.query(
        `INSERT INTO sv_data.distribution_hierarchy_status_history(tenant_id,node_id,old_status,new_status,reason,actor_user_id)
         VALUES($1,$2,NULL,'ACTIVE','Hierarchy node onboarded',$3)`, [ctx.tenantId, node.id, ctx.userId]
      );
      return node;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Hierarchy code or customer is already assigned');
      throw error;
    }
  }

  async assignHierarchyNode(client: PoolClient, ctx: VerifiedTenantContext, nodeId: string, input: { parentNodeId?: string | null; territoryId?: string | null; warehouseId?: string | null; effectiveFrom: string; effectiveTo?: string | null; reason: string }) {
    const node = (await client.query<{ organization_id: string; branch_id: string; status: string; position: number }>(
      `SELECT n.organization_id,n.branch_id,n.status,l.position FROM sv_data.distribution_hierarchy_node n
       JOIN sv_data.distribution_hierarchy_level l ON l.tenant_id=n.tenant_id AND l.id=n.level_id
       WHERE n.tenant_id=$1 AND n.id=$2 FOR UPDATE OF n`, [ctx.tenantId, nodeId]
    )).rows[0];
    if (!node) throw new NotFoundException('Hierarchy node not found');
    this.assertOrgBranch(ctx, node.organization_id, node.branch_id);
    if (node.status !== 'ACTIVE') throw new ConflictException('Suspended hierarchy node cannot be reassigned');
    if (node.position === 1 && input.parentNodeId) throw new BadRequestException('Root hierarchy node cannot have a parent');
    if (node.position !== 1 && !input.parentNodeId) throw new BadRequestException('Non-root hierarchy node requires a parent');
    if (input.parentNodeId) {
      const parent = (await client.query<{ organization_id: string; status: string; position: number }>(
        `SELECT n.organization_id,n.status,l.position FROM sv_data.distribution_hierarchy_node n
         JOIN sv_data.distribution_hierarchy_level l ON l.tenant_id=n.tenant_id AND l.id=n.level_id
         WHERE n.tenant_id=$1 AND n.id=$2`, [ctx.tenantId, input.parentNodeId]
      )).rows[0];
      if (!parent || parent.organization_id !== node.organization_id || parent.status !== 'ACTIVE' || parent.position >= node.position)
        throw new BadRequestException('Parent must be an active higher hierarchy level in the same organization');
    }
    if (input.territoryId) {
      const territory = (await client.query('SELECT id FROM sv_data.distribution_territory WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND branch_id=$4 AND active', [ctx.tenantId, input.territoryId, node.organization_id, node.branch_id])).rows[0];
      if (!territory) throw new BadRequestException('Territory is outside the node branch');
    }
    if (input.warehouseId) {
      this.assertWarehouse(ctx, input.warehouseId);
      const warehouse = (await client.query('SELECT id FROM sv_data.warehouse WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND branch_id=$4 AND active', [ctx.tenantId, input.warehouseId, node.organization_id, node.branch_id])).rows[0];
      if (!warehouse) throw new BadRequestException('Warehouse is outside the node branch');
    }
    try {
      return (await client.query(
        `INSERT INTO sv_data.distribution_hierarchy_assignment(tenant_id,node_id,parent_node_id,territory_id,warehouse_id,effective_from,effective_to,reason,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [ctx.tenantId, nodeId, input.parentNodeId ?? null, input.territoryId ?? null, input.warehouseId ?? null, input.effectiveFrom, input.effectiveTo ?? null, input.reason.trim(), ctx.userId]
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Hierarchy assignment already exists on this date');
      throw error;
    }
  }

  async hierarchyAssignments(client: PoolClient, ctx: VerifiedTenantContext, nodeId: string) {
    const node = (await client.query<{ organization_id: string; branch_id: string }>('SELECT organization_id,branch_id FROM sv_data.distribution_hierarchy_node WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, nodeId])).rows[0];
    if (!node) throw new NotFoundException('Hierarchy node not found');
    this.assertOrgBranch(ctx, node.organization_id, node.branch_id);
    return (await client.query('SELECT * FROM sv_data.distribution_hierarchy_assignment WHERE tenant_id=$1 AND node_id=$2 ORDER BY effective_from DESC LIMIT 500', [ctx.tenantId, nodeId])).rows;
  }

  async setHierarchyStatus(client: PoolClient, ctx: VerifiedTenantContext, nodeId: string, status: 'ACTIVE' | 'SUSPENDED', reason: string) {
    const node = (await client.query<{ organization_id: string; branch_id: string; status: string }>('SELECT organization_id,branch_id,status FROM sv_data.distribution_hierarchy_node WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, nodeId])).rows[0];
    if (!node) throw new NotFoundException('Hierarchy node not found');
    this.assertOrgBranch(ctx, node.organization_id, node.branch_id);
    if (node.status === status) throw new ConflictException('Hierarchy node already has this status');
    const updated = (await client.query('UPDATE sv_data.distribution_hierarchy_node SET status=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [ctx.tenantId, nodeId, status, ctx.userId])).rows[0];
    await client.query('INSERT INTO sv_data.distribution_hierarchy_status_history(tenant_id,node_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)', [ctx.tenantId, nodeId, node.status, status, reason.trim(), ctx.userId]);
    return updated;
  }

  async authorizeHierarchyProduct(client: PoolClient, ctx: VerifiedTenantContext, nodeId: string, input: { productId: string; effectiveFrom: string; effectiveTo?: string | null }) {
    const node = (await client.query<{ organization_id: string; branch_id: string }>('SELECT organization_id,branch_id FROM sv_data.distribution_hierarchy_node WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, nodeId])).rows[0];
    if (!node) throw new NotFoundException('Hierarchy node not found');
    this.assertOrgBranch(ctx, node.organization_id, node.branch_id);
    const product = (await client.query('SELECT id FROM sv_data.product WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)', [ctx.tenantId, input.productId, node.organization_id, node.branch_id])).rows[0];
    if (!product) throw new BadRequestException('Product is inactive or outside the hierarchy scope');
    try {
      return (await client.query(
        `INSERT INTO sv_data.distribution_product_authorization(tenant_id,node_id,product_id,effective_from,effective_to,created_by)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [ctx.tenantId, nodeId, input.productId, input.effectiveFrom, input.effectiveTo ?? null, ctx.userId]
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Product authorization already exists for this effective date');
      throw error;
    }
  }

  async listTerritories(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return [];
    const params: unknown[] = [ctx.tenantId];
    const clauses = ['t.tenant_id=$1', 't.active=true'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`t.organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`t.branch_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(`SELECT t.* FROM sv_data.distribution_territory t WHERE ${clauses.join(' AND ')} ORDER BY t.name`, params)).rows;
  }

  async createTerritory(client: PoolClient, ctx: VerifiedTenantContext, data: { organizationId: string; branchId: string; code: string; name: string; description?: string }) {
    this.assertOrgBranch(ctx, data.organizationId, data.branchId);
    try {
      return (await client.query(
        `INSERT INTO sv_data.distribution_territory(tenant_id,organization_id,branch_id,code,name,description,owner_user_id,created_by,updated_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$7,$7) RETURNING *`,
        [ctx.tenantId, data.organizationId, data.branchId, data.code.trim().toUpperCase(), data.name.trim(), data.description ?? '', ctx.userId]
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Territory code already exists');
      throw error;
    }
  }

  async listRoutes(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return [];
    const params: unknown[] = [ctx.tenantId];
    const clauses = ['r.tenant_id=$1', 'r.active=true'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`t.organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`t.branch_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(
      `SELECT r.*,t.code territory_code,t.name territory_name,t.organization_id,t.branch_id
       FROM sv_data.distribution_route r JOIN sv_data.distribution_territory t ON(t.tenant_id=r.tenant_id AND t.id=r.territory_id)
       WHERE ${clauses.join(' AND ')} ORDER BY t.name,r.name`, params
    )).rows;
  }

  async createRoute(client: PoolClient, ctx: VerifiedTenantContext, data: { territoryId: string; code: string; name: string; dayOfWeek?: number; assignedUserId?: string | null }) {
    const territory = (await client.query('SELECT organization_id,branch_id FROM sv_data.distribution_territory WHERE tenant_id=$1 AND id=$2 AND active=true', [ctx.tenantId, data.territoryId])).rows[0];
    if (!territory) throw new NotFoundException('Territory not found');
    this.assertOrgBranch(ctx, territory.organization_id, territory.branch_id);
    return (await client.query(
      `INSERT INTO sv_data.distribution_route(tenant_id,territory_id,code,name,day_of_week,assigned_user_id,created_by,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
      [ctx.tenantId, data.territoryId, data.code.trim().toUpperCase(), data.name.trim(), data.dayOfWeek ?? null, data.assignedUserId ?? null, ctx.userId]
    )).rows[0];
  }

  async listStops(client: PoolClient, ctx: VerifiedTenantContext, routeId?: string) {
    if (this.emptyBranchScope(ctx)) return [];
    const params: unknown[] = [ctx.tenantId];
    const clauses = ['s.tenant_id=$1', 's.active=true'];
    if (routeId) { params.push(routeId); clauses.push(`s.route_id=$${params.length}`); }
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`t.organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`t.branch_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(
      `SELECT s.*,r.code route_code,r.name route_name,c.customer_code,c.name customer_name,c.customer_type
       FROM sv_data.distribution_route_stop s JOIN sv_data.distribution_route r ON(r.tenant_id=s.tenant_id AND r.id=s.route_id)
       JOIN sv_data.distribution_territory t ON(t.tenant_id=r.tenant_id AND t.id=r.territory_id)
       JOIN sv_data.customer c ON(c.tenant_id=s.tenant_id AND c.id=s.customer_id)
       WHERE ${clauses.join(' AND ')} ORDER BY r.name,s.stop_sequence`, params
    )).rows;
  }

  async addStop(client: PoolClient, ctx: VerifiedTenantContext, data: { routeId: string; customerId: string; stopSequence: number; visitFrequencyDays?: number }) {
    const route = (await client.query('SELECT t.organization_id,t.branch_id FROM sv_data.distribution_route r JOIN sv_data.distribution_territory t ON(t.tenant_id=r.tenant_id AND t.id=r.territory_id) WHERE r.tenant_id=$1 AND r.id=$2 AND r.active=true', [ctx.tenantId, data.routeId])).rows[0];
    if (!route) throw new NotFoundException('Route not found');
    this.assertOrgBranch(ctx, route.organization_id, route.branch_id);
    const customer = (await client.query('SELECT customer_type,organization_id,branch_id,archived FROM sv_data.customer WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, data.customerId])).rows[0];
    if (!customer || customer.archived || customer.customer_type !== 'RETAILER') throw new BadRequestException('Route stops require an active RETAILER customer');
    if ((customer.organization_id && customer.organization_id !== route.organization_id) || (customer.branch_id && customer.branch_id !== route.branch_id))
      throw new BadRequestException('Retailer is outside the route organization or branch');
    return (await client.query(
      `INSERT INTO sv_data.distribution_route_stop(tenant_id,route_id,customer_id,stop_sequence,visit_frequency_days) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [ctx.tenantId, data.routeId, data.customerId, data.stopSequence, data.visitFrequencyDays ?? 7]
    )).rows[0];
  }

  async listOrders(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx) || (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedWarehouses.length)) return [];
    const params: unknown[] = [ctx.tenantId];
    const clauses = ['o.tenant_id=$1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`o.organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`o.branch_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedWarehouses.length) { params.push(ctx.allowedWarehouses); clauses.push(`o.warehouse_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(
      `SELECT o.*,r.code route_code,c.name retailer_name,d.name distributor_name FROM sv_data.distribution_order o
       LEFT JOIN sv_data.distribution_route r ON(r.tenant_id=o.tenant_id AND r.id=o.route_id)
       JOIN sv_data.customer c ON(c.tenant_id=o.tenant_id AND c.id=o.retailer_id)
       LEFT JOIN sv_data.customer d ON(d.tenant_id=o.tenant_id AND d.id=o.distributor_id)
       WHERE ${clauses.join(' AND ')} ORDER BY o.created_at DESC LIMIT 500`, params
    )).rows;
  }

  async createOrder(client: PoolClient, ctx: VerifiedTenantContext, data: DistributionOrderInput) {
    this.assertOrgBranch(ctx, data.organizationId, data.branchId); this.assertWarehouse(ctx, data.warehouseId);
    this.requirePermission(ctx, 'sales.order.create');
    const retailer = (await client.query('SELECT customer_type,parent_distributor_id,organization_id,branch_id,archived FROM sv_data.customer WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, data.retailerId])).rows[0];
    if (!retailer || retailer.archived || retailer.customer_type !== 'RETAILER') throw new BadRequestException('Distribution orders require an active RETAILER customer');
    if ((retailer.organization_id && retailer.organization_id !== data.organizationId) || (retailer.branch_id && retailer.branch_id !== data.branchId))
      throw new BadRequestException('Retailer is outside the order organization or branch');
    if (data.distributorId) {
      const distributor = (await client.query('SELECT customer_type,organization_id,branch_id,archived FROM sv_data.customer WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, data.distributorId])).rows[0];
      if (!distributor || distributor.archived || distributor.customer_type !== 'DISTRIBUTOR') throw new BadRequestException('Distributor must be an active DISTRIBUTOR customer');
      if ((distributor.organization_id && distributor.organization_id !== data.organizationId) || (distributor.branch_id && distributor.branch_id !== data.branchId))
        throw new BadRequestException('Distributor is outside the order organization or branch');
      if (retailer.parent_distributor_id && retailer.parent_distributor_id !== data.distributorId) throw new BadRequestException('Retailer is assigned to a different distributor');
    }
    if (data.routeId) {
      const route = (await client.query(
        `SELECT t.organization_id,t.branch_id FROM sv_data.distribution_route r
         JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
         WHERE r.tenant_id=$1 AND r.id=$2 AND r.active=true`, [ctx.tenantId, data.routeId]
      )).rows[0];
      if (!route) throw new BadRequestException('Route not found');
      if (route.organization_id !== data.organizationId || route.branch_id !== data.branchId)
        throw new BadRequestException('Route is outside the order organization or branch');
    }
    if (!data.lines.length) throw new BadRequestException('At least one order line is required');
    for (const line of data.lines) scaled(line.quantity, 6);
    const orderNumber = `DO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
    const customerAddress = (await client.query<{ state_code: string }>(
      `SELECT state_code FROM sv_data.customer_address WHERE tenant_id=$1 AND customer_id=$2 AND active AND is_default ORDER BY address_type='SHIPPING' DESC LIMIT 1`,
      [ctx.tenantId, data.retailerId]
    )).rows[0]?.state_code;
    const organization = (await client.query<{ gstin: string | null }>(
      'SELECT gstin FROM sv_data.organization WHERE tenant_id=$1 AND id=$2 AND active',
      [ctx.tenantId, data.organizationId]
    )).rows[0];
    const placeOfSupply = customerAddress ?? organization?.gstin?.slice(0, 2);
    if (!placeOfSupply) throw new BadRequestException('Configure a customer address or organization GST state before capturing a distribution order');
    const saleInput: SaleInput = {
      organizationId: data.organizationId,
      branchId: data.branchId,
      warehouseId: data.warehouseId,
      customerId: data.retailerId,
      documentDate: data.orderDate ?? new Date().toISOString().slice(0, 10),
      expectedDeliveryDate: data.requestedDeliveryDate ?? undefined,
      reference: orderNumber,
      source: 'INTEGRATION',
      placeOfSupply,
      documentDiscount: '0',
      freight: '0',
      additionalCharges: '0',
      rounding: '0',
      remarks: data.notes ?? '',
      lines: data.lines.map((line) => ({
        productId: line.productId,
        uomId: line.uomId,
        quantity: line.quantity,
        unitPrice: line.unitPrice || undefined,
        unitDiscount: line.discount || undefined
      }))
    };
    const prepared = await this.salesDocs.prepare(client, ctx, saleInput, 'ORDER');
    const salesOrder = await this.salesDocs.insert(client, ctx, 'ORDER', saleInput, prepared);
    const taxTotal = prepared.lines.reduce((sum, line) => sum + scaled(String(line.tax_snapshot.total_tax_amount), 4), 0n);
    const subtotal = prepared.lines.reduce((sum, line) => sum + scaled(String(line.gross_amount), 4) - scaled(String(line.tax_snapshot.total_tax_amount), 4), 0n);
    const discountTotal = prepared.lines.reduce((sum, line) => sum + scaled(String(line.product_snapshot.documentDiscount ?? '0'), 4), 0n);
    const total = scaled(prepared.total, 4);
    const order = (await client.query(
      `INSERT INTO sv_data.distribution_order(tenant_id,order_number,organization_id,branch_id,warehouse_id,distributor_id,retailer_id,route_id,sales_document_id,order_date,requested_delivery_date,currency,subtotal,discount_total,tax_total,total,notes,owner_user_id,created_by,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'INR',$12,$13,$14,$15,$16,$17,$17,$17) RETURNING *`,
      [ctx.tenantId, orderNumber, data.organizationId, data.branchId, data.warehouseId, data.distributorId ?? null, data.retailerId, data.routeId ?? null, salesOrder.id, saleInput.documentDate, data.requestedDeliveryDate ?? null, money(subtotal), money(discountTotal), money(taxTotal), money(total), data.notes ?? '', ctx.userId]
    )).rows[0];
    for (let i = 0; i < prepared.lines.length; i++) {
      const input = data.lines[i]!; const computed = prepared.lines[i]!;
      await client.query(
        `INSERT INTO sv_data.distribution_order_line(tenant_id,order_id,line_number,product_id,uom_id,quantity,unit_price,discount,tax_rate,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [ctx.tenantId, order.id, i + 1, input.productId, input.uomId, input.quantity, computed.unit_price, computed.unit_discount, money(scaled(String(computed.tax_snapshot.cgst_percent), 4) + scaled(String(computed.tax_snapshot.sgst_percent), 4) + scaled(String(computed.tax_snapshot.igst_percent), 4) + scaled(String(computed.tax_snapshot.cess_percent), 4)), computed.gross_amount]
      );
    }
    return order;
  }

  private async salesOrder(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = true) {
    const row = (await client.query<{ sales_document_id: string | null }>(
      'SELECT sales_document_id FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row?.sales_document_id) throw new ConflictException('Distribution order is not linked to a sales order');
    return this.salesDocs.document(client, ctx, row.sales_document_id, lock);
  }

  private async salesLines(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    return this.salesDocs.lines(client, ctx.tenantId, id);
  }

  private async transitionSalesOrder(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'SUBMIT' | 'APPROVE' | 'CONFIRM' | 'CANCEL', reason?: string) {
    const d = await this.salesOrder(client, ctx, id, true);
    const permission = action === 'APPROVE' ? 'sales.approve' : 'sales.order.edit';
    await this.requireSalesPermission(ctx, permission);
    await this.salesPosting.action(client, ctx, d.id, action, d.version, reason);
    return this.salesDocs.document(client, ctx, d.id, true);
  }

  private async reserveSalesOrder(client: PoolClient, ctx: VerifiedTenantContext, salesOrderId: string) {
    const d = await this.salesOrder(client, ctx, salesOrderId, true);
    this.requirePermission(ctx, 'inventory.transaction.create');
    const lines = await this.salesLines(client, ctx, d.id);
    const input: DeriveInput = {
      idempotencyKey: `distribution-reserve:${salesOrderId}`,
      documentDate: d.document_date,
      remarks: 'Distribution dispatch reservation',
      lines: lines.map((line) => ({ sourceLineId: line.id, quantity: line.quantity }))
    };
    await this.salesPosting.reserve(client, ctx, d.id, input);
  }

  private async fulfilSalesOrder(client: PoolClient, ctx: VerifiedTenantContext, distributionOrderId: string, row: { sales_document_id: string; order_date: string }) {
    const order = await this.salesDocs.document(client, ctx, row.sales_document_id, true);
    const orderLines = await this.salesLines(client, ctx, order.id);
    const deliveryInput: DeriveInput = {
      idempotencyKey: `distribution-delivery:${distributionOrderId}`,
      documentDate: row.order_date,
      remarks: 'Distribution delivery',
      lines: orderLines.map((line) => ({ sourceLineId: line.id, quantity: line.quantity }))
    };
    const deliveryId = await this.salesPosting.derive(client, ctx, order.id, 'DELIVERY', deliveryInput);
    const delivery = await this.salesDocs.document(client, ctx, deliveryId, true);
    await this.salesPosting.post(client, ctx, deliveryId, { version: delivery.version, payments: [] });
    const postedDelivery = await this.salesDocs.document(client, ctx, deliveryId, true);
    const deliveryLines = await this.salesLines(client, ctx, deliveryId);
    const invoiceInput: DeriveInput = {
      idempotencyKey: `distribution-invoice:${distributionOrderId}`,
      documentDate: row.order_date,
      remarks: 'Distribution sales invoice',
      lines: deliveryLines.map((line) => ({ sourceLineId: line.id, quantity: line.quantity }))
    };
    const invoiceId = await this.salesPosting.derive(client, ctx, deliveryId, 'INVOICE', invoiceInput);
    const invoice = await this.salesDocs.document(client, ctx, invoiceId, true);
    await this.salesPosting.post(client, ctx, invoiceId, { version: invoice.version, payments: [] });
    const postedInvoice = await this.salesDocs.document(client, ctx, invoiceId, true);
    return { delivery: postedDelivery, invoice: postedInvoice };
  }

  async transitionOrder(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'SUBMIT' | 'APPROVE' | 'DISPATCH' | 'FULFILL' | 'CANCEL', reason = 'Distribution order cancelled') {
    const row = (await client.query('SELECT * FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, id])).rows[0];
    if (!row) throw new NotFoundException('Distribution order not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id); this.assertWarehouse(ctx, row.warehouse_id);
    if (action === 'APPROVE' && row.created_by === ctx.userId) throw new ForbiddenException('Order creator cannot approve the same order');
    const allowed: Record<string, string[]> = { SUBMIT: ['DRAFT'], APPROVE: ['SUBMITTED'], DISPATCH: ['APPROVED'], FULFILL: ['DISPATCH_READY'], CANCEL: ['DRAFT','SUBMITTED','APPROVED'] };
    if (!allowed[action]!.includes(row.status)) throw new ConflictException(`Cannot ${action.toLowerCase()} order from ${row.status}`);
    if (action === 'SUBMIT') await this.transitionSalesOrder(client, ctx, id, 'SUBMIT');
    if (action === 'APPROVE') await this.transitionSalesOrder(client, ctx, id, 'APPROVE');
    if (action === 'DISPATCH') {
      await this.transitionSalesOrder(client, ctx, id, 'CONFIRM');
      await this.reserveSalesOrder(client, ctx, id);
    }
    if (action === 'FULFILL') {
      const result = await this.fulfilSalesOrder(client, ctx, id, row);
      return (await client.query(
        `UPDATE sv_data.distribution_order SET status='FULFILLED',delivery_document_id=$3,invoice_document_id=$4,updated_by=$5,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [ctx.tenantId, id, result.delivery.id, result.invoice.id, ctx.userId]
      )).rows[0];
    }
    if (action === 'CANCEL') await this.transitionSalesOrder(client, ctx, id, 'CANCEL', reason);
    const next = action === 'SUBMIT' ? 'SUBMITTED' : action === 'APPROVE' ? 'APPROVED' : action === 'DISPATCH' ? 'DISPATCH_READY' : 'CANCELLED';
    return (await client.query('UPDATE sv_data.distribution_order SET status=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [ctx.tenantId, id, next, ctx.userId])).rows[0];
  }

  async listCollections(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return [];
    const params: unknown[] = [ctx.tenantId]; const clauses = ['tenant_id=$1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`branch_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(`SELECT * FROM sv_data.distribution_collection WHERE ${clauses.join(' AND ')} ORDER BY collection_date DESC,created_at DESC LIMIT 500`, params)).rows;
  }

  async createCollection(client: PoolClient, ctx: VerifiedTenantContext, data: { organizationId: string; branchId: string; retailerId: string; distributorId?: string | null; amount: string; method: string; reference?: string; collectionDate?: string; invoiceId?: string | null }) {
    this.assertOrgBranch(ctx, data.organizationId, data.branchId); const amount = scaled(data.amount, 4); if (amount <= 0n) throw new BadRequestException('Collection amount must be positive');
    const retailer = (await client.query('SELECT customer_type,parent_distributor_id,organization_id,branch_id,archived FROM sv_data.customer WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, data.retailerId])).rows[0];
    if (!retailer || retailer.archived || retailer.customer_type !== 'RETAILER') throw new BadRequestException('Collections require an active RETAILER customer');
    if ((retailer.organization_id && retailer.organization_id !== data.organizationId) || (retailer.branch_id && retailer.branch_id !== data.branchId))
      throw new BadRequestException('Retailer is outside the collection organization or branch');
    if (data.distributorId) {
      const distributor = (await client.query('SELECT customer_type,organization_id,branch_id,archived FROM sv_data.customer WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, data.distributorId])).rows[0];
      if (!distributor || distributor.archived || distributor.customer_type !== 'DISTRIBUTOR') throw new BadRequestException('Distributor must be an active DISTRIBUTOR customer');
      if ((distributor.organization_id && distributor.organization_id !== data.organizationId) || (distributor.branch_id && distributor.branch_id !== data.branchId))
        throw new BadRequestException('Distributor is outside the collection organization or branch');
      if (retailer.parent_distributor_id && retailer.parent_distributor_id !== data.distributorId) throw new BadRequestException('Retailer is assigned to a different distributor');
    }
    const invoiceId = data.invoiceId ?? null;
    if (invoiceId) {
      const invoice = await this.salesDocs.document(client, ctx, invoiceId, false);
      if (invoice.kind !== 'INVOICE' || invoice.status !== 'POSTED' || invoice.customer_id !== data.retailerId || invoice.organization_id !== data.organizationId || invoice.branch_id !== data.branchId)
        throw new ConflictException('Collection invoice must be a posted invoice for the selected retailer and branch');
    }
    if (data.method !== 'CASH') {
      // A manual UPI, cheque or transfer reference is evidence of a claim, not
      // verified bank settlement. Keep it visible and pending without a GL entry.
      return (await client.query(
        `INSERT INTO sv_data.distribution_collection(tenant_id,organization_id,branch_id,distributor_id,retailer_id,sales_invoice_id,amount,method,reference,collection_date,status,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING_ACCOUNTING',$11) RETURNING *`,
        [ctx.tenantId, data.organizationId, data.branchId, data.distributorId ?? null, data.retailerId, invoiceId, money(amount), data.method, data.reference ?? '', data.collectionDate ?? new Date().toISOString().slice(0, 10), ctx.userId]
      )).rows[0];
    }
    const accounting = (await client.query<{ book_id: string; period_id: string }>(
      `SELECT b.id book_id,p.id period_id FROM sv_data.accounting_book b JOIN sv_data.accounting_period p ON(p.tenant_id=b.tenant_id AND p.book_id=b.id AND p.status='OPEN' AND $3::date BETWEEN p.starts_on AND p.ends_on)
       WHERE b.tenant_id=$1 AND b.organization_id=$2 AND b.active ORDER BY p.starts_on DESC LIMIT 1`,
      [ctx.tenantId, data.organizationId, data.collectionDate ?? new Date().toISOString().slice(0, 10)]
    )).rows[0];
    if (!accounting) throw new ConflictException('Initialize an open accounting book and period before recording a distribution collection');
    const accounts = (await client.query<{ id: string; control_type: string | null }>(
      'SELECT id,control_type FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 AND control_type IN (\'AR\',\'CASH\',\'BANK\') AND active',
      [ctx.tenantId, accounting.book_id]
    )).rows;
    const ar = accounts.find((a) => a.control_type === 'AR')?.id;
    const cashOrBank = accounts.find((a) => a.control_type === 'CASH')?.id;
    if (!ar || !cashOrBank) throw new ConflictException('Accounting chart is missing the required AR and cash/bank control accounts');
    const voucher = await this.accounting.createVoucher(client, ctx, {
      bookId: accounting.book_id,
      organizationId: data.organizationId,
      branchId: data.branchId,
      periodId: accounting.period_id,
      voucherType: 'RECEIPT',
      voucherDate: data.collectionDate ?? new Date().toISOString().slice(0, 10),
      partyType: 'CUSTOMER',
      partyId: data.retailerId,
      paymentMethod: data.method,
      referenceNumber: data.reference ?? undefined,
      narration: 'Distribution customer collection',
      lines: [
        { accountId: cashOrBank, debit: money(amount) },
        { accountId: ar, credit: money(amount), partyType: 'CUSTOMER', partyId: data.retailerId }
      ]
    });
    return (await client.query(
      `INSERT INTO sv_data.distribution_collection(tenant_id,organization_id,branch_id,distributor_id,retailer_id,sales_invoice_id,accounting_voucher_id,amount,method,reference,collection_date,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING_ACCOUNTING',$12) RETURNING *`,
      [ctx.tenantId, data.organizationId, data.branchId, data.distributorId ?? null, data.retailerId, invoiceId, voucher.voucherId, money(amount), data.method, data.reference ?? '', data.collectionDate ?? new Date().toISOString().slice(0, 10), ctx.userId]
    )).rows[0];
  }

  async approveCollection(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const row = (await client.query<{ organization_id: string; branch_id: string; accounting_voucher_id: string | null; status: string }>(
      'SELECT organization_id,branch_id,accounting_voucher_id,status FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Collection not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    if (!row.accounting_voucher_id || row.status !== 'PENDING_ACCOUNTING') throw new ConflictException('Collection has no verified cash receipt voucher to approve');
    this.requirePermission(ctx, 'accounting.journal.approve');
    return this.accounting.approveVoucher(client, ctx, row.accounting_voucher_id);
  }

  async postCollection(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const row = (await client.query<{ organization_id: string; branch_id: string; accounting_voucher_id: string | null; status: string; sales_invoice_id: string | null }>(
      'SELECT organization_id,branch_id,accounting_voucher_id,status,sales_invoice_id FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Collection not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    if (!row.accounting_voucher_id || row.status !== 'PENDING_ACCOUNTING') throw new ConflictException('Collection has no verified cash receipt voucher to post');
    this.requirePermission(ctx, 'accounting.voucher.post');
    const posted = await this.accounting.postVoucher(client, ctx, row.accounting_voucher_id);
    let allocationId: string | null = null;
    if (row.sales_invoice_id) {
      // Invoice journals are source events and may not yet have been processed by
      // the worker. Process them in the same transaction before creating the
      // receipt allocation, so a collection never becomes POSTED without an
      // authoritative invoice open item.
      await this.eventProcessor.processPending(client, ctx, 100, row.sales_invoice_id);
      allocationId = await this.allocateCollectionInternal(client, ctx, row.accounting_voucher_id, row.sales_invoice_id);
    }
    const updated = (await client.query(
      `UPDATE sv_data.distribution_collection SET status='POSTED',accounting_allocation_id=COALESCE($3,accounting_allocation_id) WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenantId, id, allocationId]
    )).rows[0];
    return { ...updated, voucher: posted, allocationId };
  }

  private async allocateCollectionInternal(client: PoolClient, ctx: VerifiedTenantContext, voucherId: string, invoiceId: string) {
    const source = (await client.query<{ id: string }>(
      `SELECT i.id FROM sv_data.accounting_open_item i WHERE i.tenant_id=$1 AND i.document_type='RECEIPT' AND i.document_id=$2 AND i.status <> 'REVERSED' ORDER BY i.id DESC LIMIT 1`,
      [ctx.tenantId, voucherId]
    )).rows[0];
    const target = (await client.query<{ id: string }>(
      `SELECT i.id FROM sv_data.accounting_open_item i WHERE i.tenant_id=$1 AND i.document_type='INVOICE_POSTED' AND i.document_id=$2 AND i.status <> 'REVERSED' ORDER BY i.id DESC LIMIT 1`,
      [ctx.tenantId, invoiceId]
    )).rows[0];
    if (!source || !target) throw new ConflictException('Process the sales invoice accounting event before allocating this collection');
    const voucherLine = (await client.query<{ amount: string }>(
      `SELECT original_amount::text amount FROM sv_data.accounting_open_item WHERE tenant_id=$1 AND id=$2`, [ctx.tenantId, source.id]
    )).rows[0];
    const allocation = await this.accounting.allocate(client, ctx, source.id, target.id, voucherLine?.amount ?? '0', 'Distribution collection allocation');
    if (!allocation) throw new ConflictException('Accounting allocation was not created');
    return allocation.id;
  }

  async allocateCollection(client: PoolClient, ctx: VerifiedTenantContext, id: string, invoiceId: string, amount: string) {
    const row = (await client.query<{ organization_id: string; branch_id: string; accounting_voucher_id: string | null; retailer_id: string; status: string }>(
      'SELECT organization_id,branch_id,accounting_voucher_id,retailer_id,status FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Collection not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    if (row.status !== 'POSTED' || !row.accounting_voucher_id) throw new ConflictException('Post the collection before allocating it');
    const invoice = await this.salesDocs.document(client, ctx, invoiceId, false);
    if (invoice.kind !== 'INVOICE' || invoice.status !== 'POSTED' || invoice.customer_id !== row.retailer_id) throw new ConflictException('Invoice is not eligible for this collection');
    const allocationId = await this.allocateCollectionByAmount(client, ctx, row.accounting_voucher_id, invoiceId, amount);
    await client.query('UPDATE sv_data.distribution_collection SET sales_invoice_id=$3,accounting_allocation_id=$4 WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, id, invoiceId, allocationId]);
    return { id: allocationId, collectionId: id, invoiceId, amount };
  }

  private async allocateCollectionByAmount(client: PoolClient, ctx: VerifiedTenantContext, voucherId: string, invoiceId: string, amount: string) {
    const source = (await client.query<{ id: string }>(`SELECT id FROM sv_data.accounting_open_item WHERE tenant_id=$1 AND document_type='RECEIPT' AND document_id=$2 AND status <> 'REVERSED' ORDER BY id DESC LIMIT 1`, [ctx.tenantId, voucherId])).rows[0];
    const target = (await client.query<{ id: string }>(`SELECT id FROM sv_data.accounting_open_item WHERE tenant_id=$1 AND document_type='INVOICE_POSTED' AND document_id=$2 AND status <> 'REVERSED' ORDER BY id DESC LIMIT 1`, [ctx.tenantId, invoiceId])).rows[0];
    if (!source || !target) throw new ConflictException('Process the sales invoice accounting event before allocating this collection');
    const allocation = await this.accounting.allocate(client, ctx, source.id, target.id, amount, 'Distribution collection allocation');
    if (!allocation) throw new ConflictException('Accounting allocation was not created');
    return allocation.id;
  }

  async returnOrder(client: PoolClient, ctx: VerifiedTenantContext, id: string, input: { documentDate: string; idempotencyKey: string; reason: string; lines: Array<{ sourceLineId: string; quantity: string; locationId?: string; batchId?: string }> }) {
    if (input.reason.trim().length < 3) throw new BadRequestException('Return reason is required');
    const row = (await client.query<{ organization_id: string; branch_id: string; status: string; invoice_document_id: string | null; return_document_id: string | null }>(
      'SELECT organization_id,branch_id,status,invoice_document_id,return_document_id FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Distribution order not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    if (row.status !== 'FULFILLED' || !row.invoice_document_id) throw new ConflictException('Return requires a fulfilled distribution order with a posted invoice');
    if (row.return_document_id) throw new ConflictException('Distribution order already has a return');
    this.requirePermission(ctx, 'sales.return');
    const returnInput = { idempotencyKey: input.idempotencyKey, documentDate: input.documentDate, remarks: input.reason, lines: input.lines };
    const returnId = await this.salesPosting.derive(client, ctx, row.invoice_document_id, 'RETURN', returnInput as DeriveInput, 'SELLABLE');
    const returnDraft = await this.salesDocs.document(client, ctx, returnId, true);
    await this.salesPosting.action(client, ctx, returnId, 'SUBMIT', returnDraft.version);
    return (await client.query(
      `UPDATE sv_data.distribution_order SET return_document_id=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenantId, id, returnId, ctx.userId]
    )).rows[0];
  }

  async completeReturn(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const row = (await client.query<{ organization_id: string; branch_id: string; status: string; return_document_id: string | null; credit_note_id: string | null }>(
      'SELECT organization_id,branch_id,status,return_document_id,credit_note_id FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Distribution order not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    if (row.status !== 'FULFILLED' || !row.return_document_id)
      throw new ConflictException('Prepare the distribution return before approval and posting');
    this.requirePermission(ctx, 'sales.return');
    const returnDraft = await this.salesDocs.document(client, ctx, row.return_document_id, true);
    if (returnDraft.status === 'PENDING_APPROVAL') {
      await this.salesPosting.action(client, ctx, row.return_document_id, 'APPROVE', returnDraft.version);
      const returnApproved = await this.salesDocs.document(client, ctx, row.return_document_id, true);
      await this.salesPosting.post(client, ctx, row.return_document_id, { version: returnApproved.version, payments: [] });
    } else if (returnDraft.status !== 'POSTED') {
      throw new ConflictException(`Return is ${returnDraft.status}; approval is required before posting`);
    }
    let creditId = row.credit_note_id;
    if (!creditId) {
      const creditInput: DeriveInput = {
        idempotencyKey: `distribution-credit:${id}`,
        documentDate: returnDraft.document_date,
        remarks: 'Distribution return credit note',
        lines: (await this.salesLines(client, ctx, row.return_document_id)).map((line) => ({ sourceLineId: line.id, quantity: line.quantity }))
      };
      creditId = await this.salesPosting.derive(client, ctx, row.return_document_id, 'CREDIT_NOTE', creditInput);
      const creditDraft = await this.salesDocs.document(client, ctx, creditId, true);
      await this.salesPosting.action(client, ctx, creditId, 'SUBMIT', creditDraft.version);
      await client.query('UPDATE sv_data.distribution_order SET credit_note_id=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, id, creditId, ctx.userId]);
      return this.salesDocs.document(client, ctx, creditId, false);
    }
    const creditDraft = await this.salesDocs.document(client, ctx, creditId, true);
    if (creditDraft.status === 'PENDING_APPROVAL') {
      await this.salesPosting.action(client, ctx, creditId, 'APPROVE', creditDraft.version);
      const creditApproved = await this.salesDocs.document(client, ctx, creditId, true);
      await this.salesPosting.post(client, ctx, creditId, { version: creditApproved.version, payments: [] });
    }
    return this.salesDocs.document(client, ctx, creditId, false);
  }

  async reverseCollection(client: PoolClient, ctx: VerifiedTenantContext, id: string, reason: string) {
    if (reason.trim().length < 3) throw new BadRequestException('Reversal reason is required');
    const row = (await client.query<{ organization_id: string; branch_id: string; status: string; accounting_voucher_id: string | null; accounting_allocation_id: string | null }>(
      'SELECT organization_id,branch_id,status,accounting_voucher_id,accounting_allocation_id FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    )).rows[0];
    if (!row) throw new NotFoundException('Collection not found');
    if (row.status !== 'POSTED' || !row.accounting_voucher_id) throw new ConflictException('Only an accounting-posted collection can be reversed');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    this.requirePermission(ctx, 'accounting.journal.reverse');
    const allocations = (await client.query<{ id: string }>(
      `SELECT a.id FROM sv_data.accounting_allocation a
       JOIN sv_data.accounting_open_item i ON i.tenant_id=a.tenant_id AND i.id=a.source_open_item_id
       WHERE a.tenant_id=$1 AND i.document_type='RECEIPT' AND i.document_id=$2 AND a.status='POSTED'
       ORDER BY a.id FOR UPDATE OF a`,
      [ctx.tenantId, row.accounting_voucher_id]
    )).rows;
    for (const allocation of allocations) await this.accounting.reverseAllocation(client, ctx, allocation.id, reason);
    const reversal = await this.accounting.reverseVoucher(client, ctx, row.accounting_voucher_id, reason);
    return (await client.query(
      `UPDATE sv_data.distribution_collection SET status='REVERSED',reversal_reason=$3,reversed_by=$4,reversed_at=now(),reversal_journal_id=$5 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenantId, id, reason.trim(), ctx.userId, reversal.reversalJournalId]
    )).rows[0];
  }

  async dashboard(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return { orders: [], collections: [], activeRoutes: 0, decimalScale: 4 };
    const restricted = ctx.role !== 'OWNER' && ctx.role !== 'ADMIN';
    const params: unknown[] = restricted ? [ctx.tenantId, ctx.allowedOrganizations, ctx.allowedBranches] : [ctx.tenantId];
    const branchScope = restricted ? ' AND organization_id=ANY($2::uuid[]) AND branch_id=ANY($3::uuid[])' : '';
    const orderScope = restricted ? `${branchScope} AND warehouse_id=ANY($4::uuid[])` : '';
    const orderParams = restricted ? [...params, ctx.allowedWarehouses] : params;
    const [orders, collections, routes] = await Promise.all([
      client.query(`SELECT status,count(*)::int count,coalesce(sum(total),0)::text total FROM sv_data.distribution_order WHERE tenant_id=$1${orderScope} GROUP BY status ORDER BY status`, orderParams),
      client.query(`SELECT status,count(*)::int count,coalesce(sum(amount),0)::text total FROM sv_data.distribution_collection WHERE tenant_id=$1${branchScope} GROUP BY status ORDER BY status`, params),
      client.query(`SELECT count(*)::int count FROM sv_data.distribution_route r JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id WHERE r.tenant_id=$1 AND r.active=true${restricted ? ' AND t.organization_id=ANY($2::uuid[]) AND t.branch_id=ANY($3::uuid[])' : ''}`, params)
    ]);
    return { orders: orders.rows, collections: collections.rows, activeRoutes: routes.rows[0]?.count ?? 0, decimalScale: 4 };
  }
}
