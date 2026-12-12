import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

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

function roundDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

function computeLine(quantity: string, unitPrice: string, discount: string, taxRate: string) {
  const qty = scaled(quantity, 6);
  const price = scaled(unitPrice, 4);
  const discountValue = scaled(discount || '0', 4);
  const tax = scaled(taxRate || '0', 4);
  const gross = roundDiv(qty * price, 1_000_000n);
  if (discountValue > gross) throw new BadRequestException('Line discount cannot exceed gross amount');
  const net = gross - discountValue;
  const taxAmount = roundDiv(net * tax, 100n * 10000n);
  return { quantity, unitPrice, discount: money(discountValue), lineTotal: money(net + taxAmount), gross, discountValue, net, taxAmount };
}

@Injectable()
export class DistributionService {
  private assertOrgBranch(ctx: VerifiedTenantContext, organizationId: string, branchId: string) {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return;
    if (ctx.allowedOrganizations.length && !ctx.allowedOrganizations.includes(organizationId))
      throw new ForbiddenException('Organization scope denied');
    if (ctx.allowedBranches.length && !ctx.allowedBranches.includes(branchId))
      throw new ForbiddenException('Branch scope denied');
  }

  private assertWarehouse(ctx: VerifiedTenantContext, warehouseId: string) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedWarehouses.length && !ctx.allowedWarehouses.includes(warehouseId))
      throw new ForbiddenException('Warehouse scope denied');
  }

  async listTerritories(client: PoolClient, ctx: VerifiedTenantContext) {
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

  async createOrder(client: PoolClient, ctx: VerifiedTenantContext, data: {
    organizationId: string; branchId: string; warehouseId: string; retailerId: string; distributorId?: string | null; routeId?: string | null; orderDate?: string; requestedDeliveryDate?: string | null; notes?: string; lines: Array<{ productId: string; uomId: string; quantity: string; unitPrice: string; discount?: string; taxRate?: string }>;
  }) {
    this.assertOrgBranch(ctx, data.organizationId, data.branchId); this.assertWarehouse(ctx, data.warehouseId);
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
    const lineValues = data.lines.map((line) => computeLine(line.quantity, line.unitPrice, line.discount ?? '0', line.taxRate ?? '0'));
    const subtotal = lineValues.reduce((sum, line) => sum + line.gross, 0n);
    const discountTotal = lineValues.reduce((sum, line) => sum + line.discountValue, 0n);
    const taxTotal = lineValues.reduce((sum, line) => sum + line.taxAmount, 0n);
    const total = lineValues.reduce((sum, line) => sum + scaled(line.lineTotal, 4), 0n);
    const orderNumber = `DO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
    const order = (await client.query(
      `INSERT INTO sv_data.distribution_order(tenant_id,order_number,organization_id,branch_id,warehouse_id,distributor_id,retailer_id,route_id,order_date,requested_delivery_date,currency,subtotal,discount_total,tax_total,total,notes,owner_user_id,created_by,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'INR',$11,$12,$13,$14,$15,$16,$16,$16) RETURNING *`,
      [ctx.tenantId, orderNumber, data.organizationId, data.branchId, data.warehouseId, data.distributorId ?? null, data.retailerId, data.routeId ?? null, data.orderDate ?? new Date().toISOString().slice(0, 10), data.requestedDeliveryDate ?? null, money(subtotal), money(discountTotal), money(taxTotal), money(total), data.notes ?? '', ctx.userId]
    )).rows[0];
    for (let i = 0; i < data.lines.length; i++) {
      const input = data.lines[i]!; const computed = lineValues[i]!;
      await client.query(
        `INSERT INTO sv_data.distribution_order_line(tenant_id,order_id,line_number,product_id,uom_id,quantity,unit_price,discount,tax_rate,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [ctx.tenantId, order.id, i + 1, input.productId, input.uomId, input.quantity, input.unitPrice, computed.discount, input.taxRate ?? '0', computed.lineTotal]
      );
    }
    return order;
  }

  async transitionOrder(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'SUBMIT' | 'APPROVE' | 'DISPATCH' | 'FULFILL' | 'CANCEL') {
    const row = (await client.query('SELECT * FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, id])).rows[0];
    if (!row) throw new NotFoundException('Distribution order not found');
    this.assertOrgBranch(ctx, row.organization_id, row.branch_id); this.assertWarehouse(ctx, row.warehouse_id);
    if (action === 'APPROVE' && row.created_by === ctx.userId) throw new ForbiddenException('Order creator cannot approve the same order');
    const allowed: Record<string, string[]> = { SUBMIT: ['DRAFT'], APPROVE: ['SUBMITTED'], DISPATCH: ['APPROVED'], FULFILL: ['DISPATCH_READY'], CANCEL: ['DRAFT','SUBMITTED','APPROVED'] };
    if (!allowed[action]!.includes(row.status)) throw new ConflictException(`Cannot ${action.toLowerCase()} order from ${row.status}`);
    const next = action === 'SUBMIT' ? 'SUBMITTED' : action === 'APPROVE' ? 'APPROVED' : action === 'DISPATCH' ? 'DISPATCH_READY' : action === 'FULFILL' ? 'FULFILLED' : 'CANCELLED';
    return (await client.query('UPDATE sv_data.distribution_order SET status=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [ctx.tenantId, id, next, ctx.userId])).rows[0];
  }

  async listCollections(client: PoolClient, ctx: VerifiedTenantContext) {
    const params: unknown[] = [ctx.tenantId]; const clauses = ['tenant_id=$1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`branch_id=ANY($${params.length}::uuid[])`); }
    }
    return (await client.query(`SELECT * FROM sv_data.distribution_collection WHERE ${clauses.join(' AND ')} ORDER BY collection_date DESC,created_at DESC LIMIT 500`, params)).rows;
  }

  async createCollection(client: PoolClient, ctx: VerifiedTenantContext, data: { organizationId: string; branchId: string; retailerId: string; distributorId?: string | null; amount: string; method: string; reference?: string; collectionDate?: string }) {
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
    return (await client.query(
      `INSERT INTO sv_data.distribution_collection(tenant_id,organization_id,branch_id,distributor_id,retailer_id,amount,method,reference,collection_date,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [ctx.tenantId, data.organizationId, data.branchId, data.distributorId ?? null, data.retailerId, money(amount), data.method, data.reference ?? '', data.collectionDate ?? new Date().toISOString().slice(0, 10), ctx.userId]
    )).rows[0];
  }

  async reverseCollection(client: PoolClient, ctx: VerifiedTenantContext, id: string, reason: string) {
    if (reason.trim().length < 3) throw new BadRequestException('Reversal reason is required');
    const row = (await client.query('SELECT organization_id,branch_id,status FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, id])).rows[0];
    if (!row) throw new NotFoundException('Collection not found'); if (row.status !== 'POSTED') throw new ConflictException('Collection is already reversed'); this.assertOrgBranch(ctx, row.organization_id, row.branch_id);
    return (await client.query('UPDATE sv_data.distribution_collection SET status=\'REVERSED\',reversal_reason=$3,reversed_by=$4,reversed_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [ctx.tenantId, id, reason.trim(), ctx.userId])).rows[0];
  }

  async dashboard(client: PoolClient, ctx: VerifiedTenantContext) {
    const params: unknown[] = [ctx.tenantId]; const clauses = ['tenant_id=$1'];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length) { params.push(ctx.allowedOrganizations); clauses.push(`organization_id=ANY($${params.length}::uuid[])`); }
      if (ctx.allowedBranches.length) { params.push(ctx.allowedBranches); clauses.push(`branch_id=ANY($${params.length}::uuid[])`); }
    }
    const scope = clauses.join(' AND ');
    const [orders, collections, routes] = await Promise.all([
      client.query(`SELECT status,count(*)::int count,coalesce(sum(total),0)::text total FROM sv_data.distribution_order WHERE ${scope} GROUP BY status ORDER BY status`, params),
      client.query(`SELECT status,count(*)::int count,coalesce(sum(amount),0)::text total FROM sv_data.distribution_collection WHERE ${scope} GROUP BY status ORDER BY status`, params),
      client.query(`SELECT count(*)::int count FROM sv_data.distribution_route r JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id WHERE r.tenant_id=$1 AND r.active=true ${ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedOrganizations.length ? `AND t.organization_id=ANY($2::uuid[])` : ''} ${ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedBranches.length ? `AND t.branch_id=ANY($${ctx.allowedOrganizations.length ? 3 : 2}::uuid[])` : ''}`, [ctx.tenantId, ...(ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedOrganizations.length ? [ctx.allowedOrganizations] : []), ...(ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.allowedBranches.length ? [ctx.allowedBranches] : [])])
    ]);
    return { orders: orders.rows, collections: collections.rows, activeRoutes: routes.rows[0]?.count ?? 0, decimalScale: 4 };
  }
}
