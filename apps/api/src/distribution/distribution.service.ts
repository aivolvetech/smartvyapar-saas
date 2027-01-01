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
import { PurchaseOrderService } from '../purchase/purchase-order.service.js';
import type { SaleInput, DeriveInput } from '../sales/sales.schemas.js';
import type { SalesAvailableSchemeDto } from '@sv/shared-types';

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

type DistributionSchemeInput = {
  organizationId: string; branchId: string; code: string; name: string;
  schemeType: 'PERCENT' | 'FIXED' | 'QUANTITY_SLAB' | 'VALUE_SLAB' | 'BUY_X_GET_Y' | 'FREE_PRODUCT';
  channel: 'PRIMARY' | 'SECONDARY' | 'BOTH'; productId?: string | null; categoryId?: string | null; brandId?: string | null;
  distributorId?: string | null; retailerId?: string | null; startsOn: string; endsOn: string;
  priority: number; exclusive: boolean; stackable: boolean; discountPercent: string; discountAmount: string;
  minQuantity: string; minValue: string; buyQuantity?: string | null; freeQuantity?: string | null;
  freeProductId?: string | null; maximumBenefit?: string | null; budgetAmount?: string | null;
};

type SchemeRow = {
  id: string; organization_id: string; branch_id: string; code: string; name: string; scheme_type: string;
  channel?: 'PRIMARY' | 'SECONDARY' | 'BOTH'; starts_on?: string; ends_on?: string;
  product_id: string | null; category_id: string | null; brand_id: string | null;
  distributor_id: string | null; retailer_id: string | null; priority: number; exclusive: boolean; stackable: boolean;
  discount_percent: string; discount_amount: string; min_quantity: string; min_value: string;
  buy_quantity: string | null; free_quantity: string | null; free_product_id: string | null;
  maximum_benefit: string | null; budget_amount: string | null; reserved_benefit: string;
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

function six(value: bigint): string {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 1000000n}.${(abs % 1000000n).toString().padStart(6, '0')}`;
}

function signedSix(value: string): bigint {
  return value.startsWith('-') ? -scaled(value.slice(1), 6) : scaled(value, 6);
}

function roundedPositiveDivide(value: bigint, divisor: bigint): bigint {
  return (value + divisor / 2n) / divisor;
}

@Injectable()
export class DistributionService {
  constructor(
    @Inject(SalesDocumentService) private readonly salesDocs: SalesDocumentService,
    @Inject(SalesPostingService) private readonly salesPosting: SalesPostingService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(FinancialEventProcessorService) private readonly eventProcessor: FinancialEventProcessorService,
    @Inject(PurchaseOrderService) private readonly purchaseOrders: PurchaseOrderService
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

  async listTargets(client: PoolClient, ctx: VerifiedTenantContext, offset = 0, limit = 200, from?: string, to?: string) {
    if (this.emptyBranchScope(ctx)) return [];
    const rows = (await client.query<{ id: string }>(`SELECT id FROM sv_data.distribution_target
      WHERE tenant_id=$1 AND ($2::boolean OR (organization_id=ANY($3::uuid[]) AND branch_id=ANY($4::uuid[])))
      AND ($5::date IS NULL OR ends_on >= $5::date) AND ($6::date IS NULL OR starts_on <= $6::date)
      ORDER BY starts_on DESC,code LIMIT $7 OFFSET $8`, [ctx.tenantId, ctx.role === 'OWNER' || ctx.role === 'ADMIN',
      ctx.allowedOrganizations, ctx.allowedBranches, from ?? null, to ?? null, limit, offset])).rows;
    const result = [];
    for (const row of rows) result.push(await this.targetDetail(client, ctx, row.id));
    return result;
  }

  async createTarget(client: PoolClient, ctx: VerifiedTenantContext, input: {
    organizationId: string; branchId: string; code: string; metric: string; subjectType: string; subjectId: string;
    periodType: string; startsOn: string; endsOn: string; targetAmount: string;
  }) {
    this.assertOrgBranch(ctx, input.organizationId, input.branchId);
    if (scaled(input.targetAmount, 6) <= 0n) throw new BadRequestException('Target must be positive');
    if (input.endsOn < input.startsOn) throw new BadRequestException('Target dates are reversed');
    const starts = new Date(`${input.startsOn}T00:00:00Z`);
    const ends = new Date(`${input.endsOn}T00:00:00Z`);
    if (!Number.isFinite(starts.getTime()) || !Number.isFinite(ends.getTime())) throw new BadRequestException('Target dates are invalid');
    const days = Math.round((ends.getTime()-starts.getTime())/86400000)+1;
    const periodValid = input.periodType === 'DAILY' ? days===1 : input.periodType === 'WEEKLY' ? days===7 :
      input.periodType === 'MONTHLY' ? days>=28 && days<=31 : input.periodType === 'QUARTERLY' ? days>=89 && days<=92 :
      days>=365 && days<=366;
    if (!periodValid) throw new BadRequestException('Target dates do not match period type');
    const subjectTable: Record<string, { table: string; scope: string }> = {
      REPRESENTATIVE: { table: 'sv_control.membership', scope: '' },
      DISTRIBUTOR: { table: 'sv_data.customer', scope: 'AND (organization_id IS NULL OR organization_id=$3) AND customer_type=\'DISTRIBUTOR\'' },
      RETAILER: { table: 'sv_data.customer', scope: 'AND (organization_id IS NULL OR organization_id=$3) AND customer_type=\'RETAILER\'' },
      TERRITORY: { table: 'sv_data.distribution_territory', scope: 'AND organization_id=$3 AND branch_id=$4' },
      PRODUCT: { table: 'sv_data.product', scope: 'AND (organization_id IS NULL OR organization_id=$3)' },
      CATEGORY: { table: 'sv_data.product_category', scope: 'AND (organization_id IS NULL OR organization_id=$3)' },
      BRAND: { table: 'sv_data.brand', scope: 'AND (organization_id IS NULL OR organization_id=$3)' }
    };
    const subject = subjectTable[input.subjectType];
    if (!subject) throw new BadRequestException('Target subject is invalid');
    if (['OUTLET_COVERAGE','PRODUCTIVE_VISIT'].includes(input.metric) && !['REPRESENTATIVE','TERRITORY'].includes(input.subjectType))
      throw new BadRequestException('Visit targets require a representative or territory');
    if (input.metric === 'COLLECTION' && ['PRODUCT','CATEGORY','BRAND'].includes(input.subjectType))
      throw new BadRequestException('Collection targets cannot use a product grouping');
    const subjectIdColumn = input.subjectType === 'REPRESENTATIVE' ? 'user_id' : 'id';
    const subjectParams = input.subjectType === 'REPRESENTATIVE' ? [ctx.tenantId,input.subjectId] :
      input.subjectType === 'TERRITORY' ? [ctx.tenantId,input.subjectId,input.organizationId,input.branchId] :
      [ctx.tenantId,input.subjectId,input.organizationId];
    const active = input.subjectType === 'REPRESENTATIVE' || input.subjectType === 'TERRITORY' ? '' : 'AND active AND NOT archived';
    const exists = (await client.query(`SELECT 1 FROM ${subject.table} WHERE tenant_id=$1 AND ${subjectIdColumn}=$2 ${subject.scope} ${active} LIMIT 1`,subjectParams)).rowCount;
    if (!exists) throw new BadRequestException('Target subject does not exist in organization');
    if (input.subjectType === 'REPRESENTATIVE') {
      const branchMember = (await client.query(`SELECT 1 FROM sv_data.user_branch_assignment WHERE tenant_id=$1 AND user_id=$2 AND branch_id=$3 AND active`,
        [ctx.tenantId,input.subjectId,input.branchId])).rowCount;
      if (!branchMember) throw new BadRequestException('Representative is not assigned to the branch');
    }
    try {
      const row = (await client.query(`INSERT INTO sv_data.distribution_target
        (tenant_id,organization_id,branch_id,code,metric,subject_type,subject_id,period_type,starts_on,ends_on,target_amount,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [ctx.tenantId,input.organizationId,input.branchId,
        input.code,input.metric,input.subjectType,input.subjectId,input.periodType,input.startsOn,input.endsOn,input.targetAmount,ctx.userId])).rows[0];
      await client.query(`INSERT INTO sv_data.distribution_target_history(tenant_id,target_id,new_status,reason,actor_user_id)
        VALUES($1,$2,'DRAFT','Target created',$3)`, [ctx.tenantId,row.id,ctx.userId]);
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Target code already exists');
      throw error;
    }
  }

  private async scopedTarget(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = false) {
    const row = (await client.query<{ id: string; organization_id: string; branch_id: string; created_by: string; status: string;
      metric: string; subject_type: string; subject_id: string; starts_on: string; ends_on: string; target_amount: string }>(
      `SELECT *,starts_on::text,ends_on::text,target_amount::text FROM sv_data.distribution_target WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`,
      [ctx.tenantId,id])).rows[0];
    if (!row) throw new NotFoundException('Target not found');
    this.assertOrgBranch(ctx,row.organization_id,row.branch_id);
    return row;
  }

  async transitionTarget(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL', reason: string) {
    const row = await this.scopedTarget(client,ctx,id,true);
    const allowed: Record<string,string[]> = { SUBMIT: ['DRAFT'], APPROVE: ['SUBMITTED'], REJECT: ['SUBMITTED'], CANCEL: ['DRAFT','SUBMITTED','APPROVED'] };
    if (!allowed[action]!.includes(row.status)) throw new ConflictException('Target transition is invalid');
    if (action === 'APPROVE' && row.created_by === ctx.userId) throw new ForbiddenException('Target creator cannot approve own target');
    const next = { SUBMIT: 'SUBMITTED', APPROVE: 'APPROVED', REJECT: 'REJECTED', CANCEL: 'CANCELLED' }[action]!;
    const updated = (await client.query(`UPDATE sv_data.distribution_target SET status=$3,
      approved_by=CASE WHEN $3='APPROVED' THEN $4 ELSE approved_by END,
      approved_at=CASE WHEN $3='APPROVED' THEN now() ELSE approved_at END,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId,id,next,ctx.userId])).rows[0];
    await client.query(`INSERT INTO sv_data.distribution_target_history(tenant_id,target_id,old_status,new_status,reason,actor_user_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [ctx.tenantId,id,row.status,next,reason.trim(),ctx.userId]);
    return updated;
  }

  async targetDetail(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const target = await this.scopedTarget(client,ctx,id);
    const { metric, subject_type: subject, subject_id: subjectId } = target;
    let actual = '0';
    if (['QUANTITY','REVENUE'].includes(metric)) {
      const filter = subject === 'REPRESENTATIVE' ? 'r.assigned_user_id=$6' : subject === 'DISTRIBUTOR' ? 'd.distributor_id=$6' :
        subject === 'RETAILER' ? 'd.retailer_id=$6' : subject === 'TERRITORY' ? 'r.territory_id=$6' :
        subject === 'PRODUCT' ? 'l.product_id=$6' : subject === 'CATEGORY' ? 'p.category_id=$6' : 'p.brand_id=$6';
      const measure = metric === 'QUANTITY' ? 'l.base_quantity' : `(l.gross_amount-coalesce((l.tax_snapshot->>'total_tax_amount')::numeric,0))`;
      const row = (await client.query<{ actual: string }>(`SELECT coalesce(sum(CASE WHEN s.kind='RETURN' THEN -1 ELSE 1 END * ${measure}),0)::text actual
        FROM sv_data.distribution_order d
        JOIN sv_data.sales_document s ON s.tenant_id=d.tenant_id AND s.id IN (d.invoice_document_id,d.return_document_id)
        JOIN sv_data.sales_document_line l ON l.tenant_id=s.tenant_id AND l.document_id=s.id
        JOIN sv_data.product p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
        LEFT JOIN sv_data.distribution_route r ON r.tenant_id=d.tenant_id AND r.id=d.route_id
        WHERE d.tenant_id=$1 AND d.organization_id=$2 AND d.branch_id=$3 AND s.status='POSTED'
        AND s.document_date BETWEEN $4::date AND $5::date AND ${filter}`, [ctx.tenantId,target.organization_id,target.branch_id,target.starts_on,target.ends_on,subjectId])).rows[0];
      actual = row?.actual ?? '0';
    } else if (metric === 'COLLECTION') {
      const filter = subject === 'DISTRIBUTOR' ? 'c.distributor_id=$6' : subject === 'RETAILER' ? 'c.retailer_id=$6' :
        subject === 'TERRITORY' ? 'r.territory_id=$6' : 'r.assigned_user_id=$6';
      const row = (await client.query<{ actual: string }>(`SELECT coalesce(sum(c.amount),0)::text actual FROM sv_data.distribution_collection c
        LEFT JOIN sv_data.distribution_order d ON d.tenant_id=c.tenant_id AND d.invoice_document_id=c.sales_invoice_id
        LEFT JOIN sv_data.distribution_route r ON r.tenant_id=d.tenant_id AND r.id=d.route_id
        WHERE c.tenant_id=$1 AND c.organization_id=$2 AND c.branch_id=$3 AND c.status='POSTED'
        AND c.collection_date BETWEEN $4::date AND $5::date AND ${filter}`, [ctx.tenantId,target.organization_id,target.branch_id,target.starts_on,target.ends_on,subjectId])).rows[0];
      actual = row?.actual ?? '0';
    } else {
      const filter = subject === 'REPRESENTATIVE' ? 'b.representative_user_id=$6' : 'r.territory_id=$6';
      const measure = metric === 'OUTLET_COVERAGE' ? 'count(DISTINCT stop.customer_id)' : 'count(v.id)';
      const row = (await client.query<{ actual: string }>(`SELECT ${measure}::text actual FROM sv_data.distribution_outlet_visit v
        JOIN sv_data.distribution_beat_plan b ON b.tenant_id=v.tenant_id AND b.id=v.plan_id
        JOIN sv_data.distribution_route_stop stop ON stop.tenant_id=v.tenant_id AND stop.id=v.stop_id
        JOIN sv_data.distribution_route r ON r.tenant_id=b.tenant_id AND r.id=b.route_id
        JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
        WHERE v.tenant_id=$1 AND t.organization_id=$2 AND t.branch_id=$3 AND v.status='PRODUCTIVE'
        AND b.visit_date BETWEEN $4::date AND $5::date AND ${filter}`, [ctx.tenantId,target.organization_id,target.branch_id,target.starts_on,target.ends_on,subjectId])).rows[0];
      actual = row?.actual ?? '0';
    }
    const actual6 = signedSix(actual);
    const target6 = scaled(target.target_amount,6);
    const percent4 = actual6 < 0n ? -roundedPositiveDivide(-actual6 * 1000000n,target6) : roundedPositiveDivide(actual6 * 1000000n,target6);
    return { ...target,actual: six(actual6),achievementPercent: money(percent4),remaining: six(target6>actual6 ? target6-actual6 : 0n) };
  }

  private async stockPolicy(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = false) {
    const row = (await client.query<{ id: string; organization_id: string; branch_id: string; warehouse_id: string; product_id: string;
      supplier_id: string; max_stock: string; safety_stock: string; reorder_level: string; reorder_quantity: string; supplier_lead_days: number; active: boolean }>(
      `SELECT *,max_stock::text,reorder_level::text,reorder_quantity::text FROM sv_data.distribution_stock_policy
       WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [ctx.tenantId,id])).rows[0];
    if (!row) throw new NotFoundException('Stock policy not found');
    this.assertOrgBranch(ctx,row.organization_id,row.branch_id);
    this.assertWarehouse(ctx,row.warehouse_id);
    return row;
  }

  async stockPolicies(client: PoolClient, ctx: VerifiedTenantContext, offset = 0, limit = 200) {
    if (this.emptyBranchScope(ctx)) return [];
    const rows = (await client.query<{ id: string }>(`SELECT id FROM sv_data.distribution_stock_policy WHERE tenant_id=$1
      AND ($2::boolean OR (organization_id=ANY($3::uuid[]) AND branch_id=ANY($4::uuid[]) AND warehouse_id=ANY($5::uuid[])))
      ORDER BY updated_at DESC LIMIT $6 OFFSET $7`, [ctx.tenantId,ctx.role==='OWNER'||ctx.role==='ADMIN',
      ctx.allowedOrganizations,ctx.allowedBranches,ctx.allowedWarehouses,limit,offset])).rows;
    const result = [];
    for (const row of rows) result.push(await this.stockPolicyView(client,ctx,row.id));
    return result;
  }

  async createStockPolicy(client: PoolClient, ctx: VerifiedTenantContext, input: { organizationId: string; branchId: string; warehouseId: string;
    productId: string; supplierId: string; minStock: string; maxStock: string; safetyStock: string; reorderLevel: string;
    reorderQuantity: string; supplierLeadDays: number }) {
    this.assertOrgBranch(ctx,input.organizationId,input.branchId);
    this.assertWarehouse(ctx,input.warehouseId);
    const warehouse = (await client.query<{ organization_id: string; branch_id: string }>(
      'SELECT organization_id,branch_id FROM sv_data.warehouse WHERE tenant_id=$1 AND id=$2 AND active', [ctx.tenantId,input.warehouseId])).rows[0];
    if (!warehouse || warehouse.organization_id!==input.organizationId || warehouse.branch_id!==input.branchId)
      throw new BadRequestException('Warehouse hierarchy does not match policy');
    const product = (await client.query(`SELECT 1 FROM sv_data.product WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type='GOODS'
      AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)`, [ctx.tenantId,input.productId,input.organizationId,input.branchId])).rowCount;
    const supplier = (await client.query(`SELECT 1 FROM sv_data.supplier WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
      AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)`, [ctx.tenantId,input.supplierId,input.organizationId,input.branchId])).rowCount;
    if (!product || !supplier) throw new BadRequestException('Active product and supplier are required in scope');
    if (scaled(input.maxStock,6)<scaled(input.minStock,6) || scaled(input.maxStock,6)<scaled(input.safetyStock,6) ||
      scaled(input.maxStock,6)<scaled(input.reorderLevel,6)) throw new BadRequestException('Maximum stock must cover all thresholds');
    try {
      return (await client.query(`INSERT INTO sv_data.distribution_stock_policy
        (tenant_id,organization_id,branch_id,warehouse_id,product_id,supplier_id,min_stock,max_stock,safety_stock,reorder_level,reorder_quantity,supplier_lead_days,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [ctx.tenantId,input.organizationId,input.branchId,input.warehouseId,input.productId,input.supplierId,input.minStock,input.maxStock,
          input.safetyStock,input.reorderLevel,input.reorderQuantity,input.supplierLeadDays,ctx.userId])).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code==='23505') throw new ConflictException('Warehouse product stock policy already exists');
      throw error;
    }
  }

  async stockPolicyView(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const policy = await this.stockPolicy(client,ctx,id);
    const stock = (await client.query<{ available: string; sellable: string; last_movement: string | null }>(`SELECT
      coalesce(sum(available_qty),0)::text available,coalesce(sum(sellable_qty),0)::text sellable,
      max(last_movement_at)::text last_movement FROM sv_data.inventory_balance
      WHERE tenant_id=$1 AND warehouse_id=$2 AND product_id=$3`, [ctx.tenantId,policy.warehouse_id,policy.product_id])).rows[0]!;
    const expiry = (await client.query<{ at_risk: string }>(`SELECT coalesce(sum(b.sellable_qty),0)::text at_risk
      FROM sv_data.inventory_balance b JOIN sv_data.stock_batch batch ON batch.tenant_id=b.tenant_id AND batch.id=b.batch_id
      WHERE b.tenant_id=$1 AND b.warehouse_id=$2 AND b.product_id=$3 AND batch.expiry_date BETWEEN current_date AND current_date+30`,
      [ctx.tenantId,policy.warehouse_id,policy.product_id])).rows[0]!;
    const available = scaled(stock.available,6);
    const shortage = available<scaled(policy.reorder_level,6);
    const needed = scaled(policy.max_stock,6)>available ? scaled(policy.max_stock,6)-available : 0n;
    const fixed = scaled(policy.reorder_quantity,6);
    return { ...policy,availableQuantity:six(available),sellableQuantity:six(scaled(stock.sellable,6)),
      shortage, suggestedQuantity:six(shortage ? (fixed>needed ? fixed : needed) : 0n),
      expiryRiskQuantity:six(scaled(expiry.at_risk,6)),slowMoving:!!stock.last_movement && Date.now()-new Date(stock.last_movement).getTime()>90*86400000 };
  }

  async createReplenishment(client: PoolClient, ctx: VerifiedTenantContext, policyId: string) {
    const policy = await this.stockPolicy(client,ctx,policyId,true);
    if (!policy.active) throw new ConflictException('Stock policy is inactive');
    const view = await this.stockPolicyView(client,ctx,policyId);
    if (!view.shortage || scaled(view.suggestedQuantity,6)<=0n) throw new ConflictException('Stock is above the reorder threshold');
    const open = (await client.query(`SELECT 1 FROM sv_data.distribution_replenishment WHERE tenant_id=$1 AND policy_id=$2
      AND status IN ('PENDING_APPROVAL','APPROVED')`, [ctx.tenantId,policyId])).rowCount;
    if (open) throw new ConflictException('Open suggestion already exists');
    const inPurchase = (await client.query(`SELECT 1 FROM sv_data.distribution_replenishment s JOIN sv_data.purchase_document p
      ON p.tenant_id=s.tenant_id AND p.id=s.purchase_order_id WHERE s.tenant_id=$1 AND s.policy_id=$2
      AND s.status='CONVERTED' AND p.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','CONFIRMED','PARTIALLY_RECEIVED') LIMIT 1`,
      [ctx.tenantId,policyId])).rowCount;
    if (inPurchase) throw new ConflictException('An active purchase order already covers this stock policy');
    let row;
    try {
      row = (await client.query(`INSERT INTO sv_data.distribution_replenishment
        (tenant_id,policy_id,quantity,observed_available,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *`,
        [ctx.tenantId,policyId,view.suggestedQuantity,view.availableQuantity,ctx.userId])).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code==='23505') throw new ConflictException('Open suggestion already exists');
      throw error;
    }
    await client.query(`INSERT INTO sv_data.distribution_replenishment_history(tenant_id,suggestion_id,new_status,reason,actor_user_id)
      VALUES($1,$2,'PENDING_APPROVAL','Stock shortage suggestion',$3)`, [ctx.tenantId,row.id,ctx.userId]);
    return row;
  }

  async replenishments(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return [];
    return (await client.query(`SELECT s.*,p.organization_id,p.branch_id,p.warehouse_id,p.product_id,p.supplier_id FROM sv_data.distribution_replenishment s
      JOIN sv_data.distribution_stock_policy p ON p.tenant_id=s.tenant_id AND p.id=s.policy_id
      WHERE s.tenant_id=$1 AND ($2::boolean OR (p.organization_id=ANY($3::uuid[]) AND p.branch_id=ANY($4::uuid[]) AND p.warehouse_id=ANY($5::uuid[])))
      ORDER BY s.created_at DESC LIMIT 200`, [ctx.tenantId,ctx.role==='OWNER'||ctx.role==='ADMIN',ctx.allowedOrganizations,ctx.allowedBranches,ctx.allowedWarehouses])).rows;
  }

  async transitionReplenishment(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'APPROVE'|'REJECT'|'CANCEL'|'CONVERT', reason: string) {
    const suggestion = (await client.query<{ id: string; policy_id: string; status: string; created_by: string; quantity: string }>(
      'SELECT id,policy_id,status,created_by,quantity::text FROM sv_data.distribution_replenishment WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId,id])).rows[0];
    if (!suggestion) throw new NotFoundException('Replenishment suggestion not found');
    const policy = await this.stockPolicy(client,ctx,suggestion.policy_id);
    const next = action==='CONVERT' ? 'CONVERTED' : action==='APPROVE' ? 'APPROVED' : action==='REJECT' ? 'REJECTED' : 'CANCELLED';
    if ((action==='CONVERT' && suggestion.status!=='APPROVED') || (action!=='CONVERT' && suggestion.status!=='PENDING_APPROVAL'))
      throw new ConflictException('Replenishment transition is invalid');
    if (action==='APPROVE' && suggestion.created_by===ctx.userId) throw new ForbiddenException('Suggestion creator cannot approve own request');
    let orderId: string | null = null;
    if (action==='CONVERT') {
      this.requirePermission(ctx,'purchase.order.create');
      const product = (await client.query<{ default_purchase_uom_id: string | null; base_uom_id: string; purchase_price: string }>(
        `SELECT default_purchase_uom_id,base_uom_id,purchase_price::text FROM sv_data.product WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived`,
        [ctx.tenantId,policy.product_id])).rows[0];
      if (!product) throw new ConflictException('Product is no longer active');
      const today = new Date();
      const date = today.toISOString().slice(0,10);
      const delivery = new Date(today.getTime()+policy.supplier_lead_days*86400000).toISOString().slice(0,10);
      orderId = await this.purchaseOrders.saveOrder(client,ctx,{ organizationId:policy.organization_id,branchId:policy.branch_id,
        warehouseId:policy.warehouse_id,supplierId:policy.supplier_id,documentDate:date,expectedDeliveryDate:delivery,
        remarks:`Approved replenishment ${id}`,lines:[{productId:policy.product_id,uomId:product.base_uom_id,
          quantity:suggestion.quantity,unitPrice:product.purchase_price}] });
    }
    const updated = (await client.query(`UPDATE sv_data.distribution_replenishment SET status=$3,
      purchase_order_id=COALESCE($4,purchase_order_id),approved_by=CASE WHEN $3='APPROVED' THEN $5 ELSE approved_by END,
      approved_at=CASE WHEN $3='APPROVED' THEN now() ELSE approved_at END,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId,id,next,orderId,ctx.userId])).rows[0];
    await client.query(`INSERT INTO sv_data.distribution_replenishment_history(tenant_id,suggestion_id,old_status,new_status,reason,actor_user_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [ctx.tenantId,id,suggestion.status,next,reason.trim(),ctx.userId]);
    return updated;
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

  async listSchemes(client: PoolClient, ctx: VerifiedTenantContext, organizationId: string) {
    if (this.emptyBranchScope(ctx)) return [];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.allowedOrganizations.includes(organizationId)) throw new ForbiddenException('Organization scope denied');
    return (await client.query(`SELECT * FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND organization_id=$2
      AND ($3::boolean OR branch_id=ANY($4::uuid[])) ORDER BY created_at DESC LIMIT 500`,
      [ctx.tenantId, organizationId, ctx.role === 'OWNER' || ctx.role === 'ADMIN', ctx.allowedBranches])).rows;
  }

  async createScheme(client: PoolClient, ctx: VerifiedTenantContext, input: DistributionSchemeInput) {
    this.assertOrgBranch(ctx, input.organizationId, input.branchId);
    if (input.startsOn > input.endsOn) throw new BadRequestException('Scheme end date precedes start date');
    if (input.exclusive && input.stackable) throw new BadRequestException('Exclusive scheme cannot stack');
    const percent = scaled(input.discountPercent, 4); const fixed = scaled(input.discountAmount, 4);
    const free = input.schemeType === 'BUY_X_GET_Y' || input.schemeType === 'FREE_PRODUCT';
    if (free) {
      if (!input.freeProductId || !input.buyQuantity || !input.freeQuantity || scaled(input.buyQuantity, 6) <= 0n || scaled(input.freeQuantity, 6) <= 0n)
        throw new BadRequestException('Free goods schemes require product and positive buy/free quantities');
      if (percent !== 0n || fixed !== 0n) throw new BadRequestException('Free goods scheme cannot also specify a discount');
    } else if (percent <= 0n && fixed <= 0n) throw new BadRequestException('Discount scheme requires a positive benefit');
    if (percent > 0n && fixed > 0n) throw new BadRequestException('Select percentage or fixed discount, not both');
    if (percent > 1000000n) throw new BadRequestException('Scheme percentage cannot exceed 100');
    if (input.schemeType === 'PERCENT' && percent === 0n) throw new BadRequestException('Percentage scheme requires a percentage');
    if (input.schemeType === 'FIXED' && fixed === 0n) throw new BadRequestException('Fixed scheme requires an amount');
    if (input.schemeType === 'QUANTITY_SLAB' && scaled(input.minQuantity, 6) <= 0n) throw new BadRequestException('Quantity slab requires a positive threshold');
    if (input.schemeType === 'VALUE_SLAB' && scaled(input.minValue, 4) <= 0n) throw new BadRequestException('Value slab requires a positive threshold');
    const scope = (await client.query('SELECT 1 FROM sv_data.branch WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND active', [ctx.tenantId, input.branchId, input.organizationId])).rowCount;
    if (!scope) throw new BadRequestException('Active branch is required in the scheme organization');
    for (const productId of [input.productId, input.freeProductId]) {
      if (!productId) continue;
      const product = (await client.query('SELECT 1 FROM sv_data.product WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type=\'GOODS\' AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)', [ctx.tenantId, productId, input.organizationId, input.branchId])).rowCount;
      if (!product) throw new BadRequestException('Scheme product is inactive or outside organization/branch');
    }
    for (const [table, masterId] of [['product_category', input.categoryId], ['brand', input.brandId]] as const) {
      if (!masterId) continue;
      const master = (await client.query(`SELECT 1 FROM sv_data.${table} WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)`, [ctx.tenantId, masterId, input.organizationId, input.branchId])).rowCount;
      if (!master) throw new BadRequestException('Scheme category or brand is outside organization/branch');
    }
    for (const [party, partyType] of [[input.distributorId, 'DISTRIBUTOR'], [input.retailerId, 'RETAILER']] as const) {
      if (!party) continue;
      const member = (await client.query('SELECT 1 FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND customer_type=$5 AND active AND NOT archived AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)', [ctx.tenantId, party, input.organizationId, input.branchId, partyType])).rowCount;
      if (!member) throw new BadRequestException('Scheme party is outside organization/branch');
    }
    try {
      const scheme = (await client.query(`INSERT INTO sv_data.distribution_scheme
        (tenant_id,organization_id,branch_id,code,name,scheme_type,channel,product_id,category_id,brand_id,distributor_id,retailer_id,
         starts_on,ends_on,priority,exclusive,stackable,discount_percent,discount_amount,min_quantity,min_value,buy_quantity,free_quantity,
         free_product_id,maximum_benefit,budget_amount,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING *`,
        [ctx.tenantId, input.organizationId, input.branchId, input.code.trim().toUpperCase(), input.name.trim(), input.schemeType, input.channel,
         input.productId ?? null, input.categoryId ?? null, input.brandId ?? null, input.distributorId ?? null, input.retailerId ?? null,
         input.startsOn, input.endsOn, input.priority, input.exclusive, input.stackable, input.discountPercent, input.discountAmount,
         input.minQuantity, input.minValue, input.buyQuantity ?? null, input.freeQuantity ?? null, input.freeProductId ?? null,
         input.maximumBenefit ?? null, input.budgetAmount ?? null, ctx.userId])).rows[0];
      await client.query(`INSERT INTO sv_data.distribution_scheme_history(tenant_id,scheme_id,old_status,new_status,reason,actor_user_id)
        VALUES($1,$2,NULL,'DRAFT','Scheme created',$3)`, [ctx.tenantId, scheme.id, ctx.userId]);
      return scheme;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Scheme code already exists');
      throw error;
    }
  }

  async transitionScheme(client: PoolClient, ctx: VerifiedTenantContext, schemeId: string, action: 'SUBMIT' | 'APPROVE' | 'ACTIVATE' | 'EXPIRE' | 'CANCEL', reason: string) {
    const scheme = (await client.query<{ organization_id: string; branch_id: string; status: string; created_by: string; starts_on: string; ends_on: string }>(
      'SELECT organization_id,branch_id,status,created_by,starts_on::text,ends_on::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, schemeId]
    )).rows[0];
    if (!scheme) throw new NotFoundException('Scheme not found');
    this.assertOrgBranch(ctx, scheme.organization_id, scheme.branch_id);
    const allowed: Record<string, string[]> = { SUBMIT: ['DRAFT'], APPROVE: ['PENDING_APPROVAL'], ACTIVATE: ['APPROVED'], EXPIRE: ['ACTIVE'], CANCEL: ['DRAFT','PENDING_APPROVAL','APPROVED','ACTIVE'] };
    if (!allowed[action]!.includes(scheme.status)) throw new ConflictException('Scheme transition is invalid');
    if (action === 'APPROVE' && scheme.created_by === ctx.userId) throw new ForbiddenException('Scheme creator cannot approve own scheme');
    if (action === 'ACTIVATE' && (scheme.ends_on < new Date().toISOString().slice(0, 10))) throw new ConflictException('Expired scheme cannot be activated');
    const next = { SUBMIT: 'PENDING_APPROVAL', APPROVE: 'APPROVED', ACTIVATE: 'ACTIVE', EXPIRE: 'EXPIRED', CANCEL: 'CANCELLED' }[action];
    const updated = (await client.query(`UPDATE sv_data.distribution_scheme SET status=$3,updated_at=now(),
      approved_by=CASE WHEN $3='APPROVED' THEN $4 ELSE approved_by END,approved_at=CASE WHEN $3='APPROVED' THEN now() ELSE approved_at END,
      activated_by=CASE WHEN $3='ACTIVE' THEN $4 ELSE activated_by END,activated_at=CASE WHEN $3='ACTIVE' THEN now() ELSE activated_at END
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId, schemeId, next, ctx.userId])).rows[0];
    await client.query('INSERT INTO sv_data.distribution_scheme_history(tenant_id,scheme_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)', [ctx.tenantId, schemeId, scheme.status, next, reason.trim(), ctx.userId]);
    return updated;
  }

  private async applyActiveSchemes(client: PoolClient, ctx: VerifiedTenantContext, input: DistributionOrderInput, saleInput: SaleInput,
    baseline: Awaited<ReturnType<SalesDocumentService['prepare']>>, reserve = true, channel: 'PRIMARY' | 'SECONDARY' = 'SECONDARY') {
    const channelFilter = channel === 'PRIMARY'
      ? `AND channel IN ('PRIMARY','BOTH') AND (distributor_id IS NULL OR distributor_id=$5) AND retailer_id IS NULL`
      : `AND channel IN ('SECONDARY','BOTH') AND (distributor_id IS NULL OR distributor_id=$5) AND (retailer_id IS NULL OR retailer_id=$6)`;
    const params = channel === 'PRIMARY'
      ? [ctx.tenantId, input.organizationId, input.branchId, saleInput.documentDate, input.distributorId ?? null]
      : [ctx.tenantId, input.organizationId, input.branchId, saleInput.documentDate, input.distributorId ?? null, input.retailerId];
    const schemes = (await client.query<SchemeRow>(`SELECT * FROM sv_data.distribution_scheme
      WHERE tenant_id=$1 AND organization_id=$2 AND branch_id=$3 AND status='ACTIVE'
        AND starts_on<=$4::date AND ends_on>=$4::date ${channelFilter}
      ORDER BY priority ASC,id ${reserve ? 'FOR UPDATE' : ''}`, params)).rows;
    if (!schemes.length) return { lines: saleInput.lines, approvedIndexes: new Set<number>(), applied: [] as Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }> };
    const lines = saleInput.lines.map((line) => ({ ...line }));
    const approvedIndexes = new Set<number>();
    const applied: Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }> = [];
    const benefitByScheme = new Map<string, bigint>();
    for (let index = 0; index < input.lines.length; index++) {
      const paid = input.lines[index]!; const priced = baseline.lines[index]!;
      const product = (await client.query<{ category_id: string | null; brand_id: string | null }>('SELECT category_id,brand_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, paid.productId])).rows[0];
      const quantity = scaled(paid.quantity, 6); const price = scaled(String(priced.unit_price), 4);
      const originalDiscount = scaled(paid.discount ?? '0', 4);
      let selectedAllowsStack = true; let appliedToLine = false;
      for (const scheme of schemes) {
        if (!selectedAllowsStack) break;
        if (appliedToLine && (!scheme.stackable || scheme.exclusive)) continue;
        if ((scheme.product_id && scheme.product_id !== paid.productId) ||
            (scheme.category_id && scheme.category_id !== product?.category_id) ||
            (scheme.brand_id && scheme.brand_id !== product?.brand_id)) continue;
        if (quantity < scaled(String(scheme.min_quantity), 6)) continue;
        const lineValue = roundedPositiveDivide((price - originalDiscount) * quantity, 1000000n);
        if (lineValue < scaled(String(scheme.min_value), 4)) continue;
        let discount = 0n; let freeQuantity = 0n; let freeProductId: string | null = null; let freeUomId: string | null = null;
        let freeUnitPrice = 0n;
        if (['PERCENT','FIXED','QUANTITY_SLAB','VALUE_SLAB'].includes(scheme.scheme_type)) {
          const percent = scaled(String(scheme.discount_percent), 4);
          discount = percent > 0n ? roundedPositiveDivide(price * percent, 1000000n) : scaled(String(scheme.discount_amount), 4);
          if (discount <= 0n || scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount > price) continue;
        } else {
          const buy = scaled(String(scheme.buy_quantity), 6); const free = scaled(String(scheme.free_quantity), 6);
          const multiplier = scheme.scheme_type === 'FREE_PRODUCT' ? (quantity >= buy ? 1n : 0n) : quantity / buy;
          freeQuantity = multiplier * free;
          if (freeQuantity <= 0n || !scheme.free_product_id) continue;
          freeProductId = scheme.free_product_id;
          const freeProduct = (await client.query<{ base_uom_id: string }>('SELECT base_uom_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type=\'GOODS\'', [ctx.tenantId, freeProductId])).rows[0];
          if (!freeProduct) throw new ConflictException('Active free product is required');
          freeUomId = freeProduct.base_uom_id;
          const quoted = await this.salesDocs.prepare(client, ctx, { ...saleInput, lines: [{ productId: freeProductId, uomId: freeUomId, quantity: '1' }] }, 'ORDER');
          freeUnitPrice = scaled(String(quoted.lines[0]!.unit_price), 4);
        }
        const benefit = discount > 0n ? roundedPositiveDivide(discount * quantity, 1000000n) : roundedPositiveDivide(freeUnitPrice * freeQuantity, 1000000n);
        if (benefit <= 0n) continue;
        if (scheme.maximum_benefit && benefit > scaled(String(scheme.maximum_benefit), 4)) continue;
        const prior = benefitByScheme.get(scheme.id) ?? 0n;
        if (scheme.budget_amount && scaled(String(scheme.reserved_benefit), 4) + prior + benefit > scaled(String(scheme.budget_amount), 4)) continue;
        if (discount > 0n) {
          lines[index] = { ...lines[index]!, unitDiscount: money(scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount) };
          approvedIndexes.add(index);
        }
        let freeLine: number | null = null;
        if (freeQuantity > 0n && freeProductId && freeUomId) {
          freeLine = lines.length + 1;
          lines.push({ productId: freeProductId, uomId: freeUomId, quantity: `${freeQuantity / 1000000n}.${(freeQuantity % 1000000n).toString().padStart(6, '0')}`, unitPrice: '0', unitDiscount: '0' });
          approvedIndexes.add(freeLine - 1);
        }
        benefitByScheme.set(scheme.id, prior + benefit);
        applied.push({ scheme, paidLine: index + 1, freeLine, benefit, freeQty: `${freeQuantity / 1000000n}.${(freeQuantity % 1000000n).toString().padStart(6, '0')}`,
          snapshot: { schemeCode: scheme.code, schemeName: scheme.name, schemeType: scheme.scheme_type, priority: scheme.priority,
            paidProductId: paid.productId, discountPerUnit: money(discount), freeProductId, freeQuantity: `${freeQuantity / 1000000n}.${(freeQuantity % 1000000n).toString().padStart(6, '0')}`,
            monetaryBenefit: money(benefit), source: 'APPROVED_SCHEME', priceBeforeDiscount: money(price) } });
        appliedToLine = true;
        selectedAllowsStack = scheme.stackable && !scheme.exclusive;
      }
    }
    if (lines.length > 100) throw new BadRequestException('Order exceeds the Sales engine line limit after free goods');
    if (reserve) for (const [schemeId, benefit] of benefitByScheme) {
        const reserved = await client.query(`UPDATE sv_data.distribution_scheme SET reserved_benefit=reserved_benefit+$3::numeric,updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND (budget_amount IS NULL OR reserved_benefit+$3::numeric<=budget_amount)`, [ctx.tenantId, schemeId, money(benefit)]);
        if (!reserved.rowCount) throw new ConflictException('Scheme budget exhausted by a concurrent order');
    }
    return {
      lines,
      approvedIndexes,
      applied
    };
  }

  async evaluateSalesOrderSchemes(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    saleInput: SaleInput,
    baseline: Awaited<ReturnType<SalesDocumentService['prepare']>>,
    reserve: boolean
  ): Promise<{
    lines: SaleInput['lines'];
    approvedIndexes: Set<number>;
    applied: Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }>;
    availableSchemes: SalesAvailableSchemeDto[];
  }> {
    const empty = {
      lines: saleInput.lines,
      approvedIndexes: new Set<number>(),
      applied: [] as Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }>,
      availableSchemes: [] as SalesAvailableSchemeDto[]
    };
    if (!saleInput.customerId || saleInput.source === 'INTEGRATION') return empty;
    const enabled = (
      await client.query<{ enabled: boolean }>(
        `SELECT enabled FROM sv_control.entitlement WHERE tenant_id=$1 AND feature_code='distribution_management'`,
        [ctx.tenantId]
      )
    ).rows[0]?.enabled;
    if (!enabled) return empty;
    const customer = (
      await client.query<{ customer_type: string; parent_distributor_id: string | null }>(
        `SELECT customer_type, parent_distributor_id FROM sv_data.customer
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived`,
        [ctx.tenantId, saleInput.customerId]
      )
    ).rows[0];
    if (!customer || !['DISTRIBUTOR', 'RETAILER'].includes(customer.customer_type)) return empty;

    const docDate = saleInput.documentDate ?? new Date().toISOString().slice(0, 10);
    const channel: 'PRIMARY' | 'SECONDARY' =
      customer.customer_type === 'DISTRIBUTOR' ? 'PRIMARY' : 'SECONDARY';
    const channelFilter =
      channel === 'PRIMARY'
        ? `AND channel IN ('PRIMARY','BOTH') AND (distributor_id IS NULL OR distributor_id=$5) AND retailer_id IS NULL`
        : `AND channel IN ('SECONDARY','BOTH') AND (distributor_id IS NULL OR distributor_id=$5) AND (retailer_id IS NULL OR retailer_id=$6)`;
    const distributorId =
      channel === 'PRIMARY' ? saleInput.customerId : (customer.parent_distributor_id ?? null);
    const params =
      channel === 'PRIMARY'
        ? [ctx.tenantId, saleInput.organizationId, saleInput.branchId, docDate, distributorId]
        : [ctx.tenantId, saleInput.organizationId, saleInput.branchId, docDate, distributorId, saleInput.customerId];

    const schemes = (
      await client.query<SchemeRow>(
        `SELECT *, starts_on::text, ends_on::text
         FROM sv_data.distribution_scheme
         WHERE tenant_id=$1 AND organization_id=$2 AND branch_id=$3 AND status='ACTIVE'
           AND starts_on<=$4::date AND ends_on>=$4::date ${channelFilter}
         ORDER BY priority ASC, id ${reserve ? 'FOR UPDATE' : ''}`,
        params
      )
    ).rows;
    if (!schemes.length) {
      const requestedOnAnyLine = saleInput.lines.some((l) => (l.selectedSchemeIds?.length ?? 0) > 0);
      if (requestedOnAnyLine) {
        throw new BadRequestException('Selected distribution scheme is not active or not eligible for this customer');
      }
      return empty;
    }

    const lines = saleInput.lines.map((line) => ({ ...line }));
    const approvedIndexes = new Set<number>();
    const applied: Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }> = [];
    const availableSchemes: SalesAvailableSchemeDto[] = [];
    const benefitByScheme = new Map<string, bigint>();
    const freePriceCache = new Map<string, { baseUomId: string; unitPrice4: bigint }>();

    for (let index = 0; index < saleInput.lines.length; index++) {
      const paid = saleInput.lines[index]!;
      const priced = baseline.lines[index]!;
      const product = (
        await client.query<{ category_id: string | null; brand_id: string | null }>(
          'SELECT category_id, brand_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2',
          [ctx.tenantId, paid.productId]
        )
      ).rows[0];
      const quantity = scaled(paid.quantity, 6);
      const price = scaled(String(priced.unit_price), 4);
      const originalDiscount = scaled(paid.unitDiscount ?? '0', 4);
      const lineValue = roundedPositiveDivide((price - originalDiscount) * quantity, 1_000_000n);
      const explicitIds = paid.selectedSchemeIds !== undefined ? [...new Set(paid.selectedSchemeIds)] : undefined;
      const allowApply = saleInput.applySchemes !== false;

      const candidateEvaluations: Array<{
        scheme: SchemeRow;
        eligible: boolean;
        ineligibleReason: string | null;
        discount: bigint;
        freeQuantity: bigint;
        freeProductId: string | null;
        freeUomId: string | null;
        benefit: bigint;
        remainingBudget: string | null;
      }> = [];

      for (const scheme of schemes) {
        if (
          (scheme.product_id && scheme.product_id !== paid.productId) ||
          (scheme.category_id && scheme.category_id !== product?.category_id) ||
          (scheme.brand_id && scheme.brand_id !== product?.brand_id)
        ) {
          continue;
        }

        let eligible = true;
        let ineligibleReason: string | null = null;
        let discount = 0n;
        let freeQuantity = 0n;
        let freeProductId: string | null = null;
        let freeUomId: string | null = null;
        let freeUnitPrice = 0n;

        const remainingCap4 =
          scheme.budget_amount !== null
            ? scaled(String(scheme.budget_amount), 4) -
              scaled(String(scheme.reserved_benefit), 4) -
              (benefitByScheme.get(scheme.id) ?? 0n)
            : null;
        const remainingBudget = remainingCap4 !== null ? money(remainingCap4 > 0n ? remainingCap4 : 0n) : null;

        if (quantity < scaled(String(scheme.min_quantity), 6)) {
          eligible = false;
          ineligibleReason = `Minimum quantity ${scheme.min_quantity} not met`;
        } else if (lineValue < scaled(String(scheme.min_value), 4)) {
          eligible = false;
          ineligibleReason = `Minimum line value ${scheme.min_value} not met`;
        } else if (['PERCENT', 'FIXED', 'QUANTITY_SLAB', 'VALUE_SLAB'].includes(scheme.scheme_type)) {
          const percent = scaled(String(scheme.discount_percent), 4);
          discount =
            percent > 0n
              ? roundedPositiveDivide(price * percent, 1_000_000n)
              : scaled(String(scheme.discount_amount), 4);
          if (discount <= 0n || originalDiscount + discount > price) {
            eligible = false;
            ineligibleReason = 'Scheme discount exceeds net selling price';
            discount = 0n;
          }
        } else {
          const buy = scaled(String(scheme.buy_quantity), 6);
          const free = scaled(String(scheme.free_quantity), 6);
          const multiplier = scheme.scheme_type === 'FREE_PRODUCT' ? (quantity >= buy ? 1n : 0n) : quantity / buy;
          freeQuantity = multiplier * free;
          if (freeQuantity <= 0n || !scheme.free_product_id) {
            eligible = false;
            ineligibleReason = `Minimum buy quantity ${scheme.buy_quantity ?? '0'} not met`;
          } else {
            freeProductId = scheme.free_product_id;
            let cached = freePriceCache.get(freeProductId);
            if (!cached) {
              const freeProduct = (
                await client.query<{ base_uom_id: string }>(
                  `SELECT base_uom_id FROM sv_data.product
                   WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND product_type='GOODS'`,
                  [ctx.tenantId, freeProductId]
                )
              ).rows[0];
              if (!freeProduct) {
                eligible = false;
                ineligibleReason = 'Free goods item is inactive or archived';
                freeQuantity = 0n;
              } else {
                const quoted = await this.salesDocs.prepare(
                  client,
                  ctx,
                  { ...saleInput, lines: [{ productId: freeProductId, uomId: freeProduct.base_uom_id, quantity: '1' }] },
                  'ORDER'
                );
                cached = {
                  baseUomId: freeProduct.base_uom_id,
                  unitPrice4: scaled(String(quoted.lines[0]!.unit_price), 4)
                };
                freePriceCache.set(freeProductId, cached);
              }
            }
            if (cached) {
              freeUomId = cached.baseUomId;
              freeUnitPrice = cached.unitPrice4;
            }
          }
        }

        const benefit =
          discount > 0n
            ? roundedPositiveDivide(discount * quantity, 1_000_000n)
            : roundedPositiveDivide(freeUnitPrice * freeQuantity, 1_000_000n);

        if (eligible && benefit <= 0n) {
          eligible = false;
          ineligibleReason = 'Computed scheme benefit is zero';
        }
        if (eligible && scheme.maximum_benefit && benefit > scaled(String(scheme.maximum_benefit), 4)) {
          eligible = false;
          ineligibleReason = `Calculated benefit exceeds scheme cap ${scheme.maximum_benefit}`;
        }
        if (eligible && remainingCap4 !== null && benefit > remainingCap4) {
          eligible = false;
          ineligibleReason =
            remainingCap4 <= 0n
              ? 'Scheme budget cap exhausted'
              : `Remaining scheme budget (${money(remainingCap4)}) is less than ${money(benefit)}`;
        }

        candidateEvaluations.push({
          scheme,
          eligible,
          ineligibleReason,
          discount,
          freeQuantity,
          freeProductId,
          freeUomId,
          benefit,
          remainingBudget
        });
      }

      const appliedSchemeIdsOnLine = new Set<string>();
      if (allowApply) {
        if (explicitIds !== undefined) {
          for (const requestedId of explicitIds) {
            const evalItem = candidateEvaluations.find((c) => c.scheme.id === requestedId);
            if (!evalItem) {
              throw new BadRequestException(
                `Selected scheme '${requestedId}' is not active or does not apply to line ${index + 1}`
              );
            }
            if (!evalItem.eligible) {
              const reasonText = evalItem.ineligibleReason ?? 'Selected scheme is not eligible for this line';
              if (reasonText.includes('budget')) throw new ConflictException(reasonText);
              throw new BadRequestException(reasonText);
            }
          }
          const chosen = candidateEvaluations.filter((c) => explicitIds.includes(c.scheme.id));
          if (chosen.length > 1 && chosen.some((c) => c.scheme.exclusive || !c.scheme.stackable)) {
            throw new ConflictException(
              `Selected schemes on line ${index + 1} include an exclusive or non-stackable scheme`
            );
          }
          for (const evalItem of chosen) {
            const { scheme, discount, freeQuantity, freeProductId, freeUomId, benefit } = evalItem;
            const prior = benefitByScheme.get(scheme.id) ?? 0n;
            if (scheme.budget_amount && scaled(String(scheme.reserved_benefit), 4) + prior + benefit > scaled(String(scheme.budget_amount), 4)) {
              throw new ConflictException(`Scheme ${scheme.code} budget cap exceeded across order lines`);
            }
            if (discount > 0n) {
              if (scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount > price) {
                throw new BadRequestException(`Combined scheme discounts exceed price on line ${index + 1}`);
              }
              lines[index] = { ...lines[index]!, unitDiscount: money(scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount) };
              approvedIndexes.add(index);
            }
            let freeLine: number | null = null;
            if (freeQuantity > 0n && freeProductId && freeUomId) {
              freeLine = lines.length + 1;
              lines.push({
                productId: freeProductId,
                uomId: freeUomId,
                quantity: six(freeQuantity),
                unitPrice: '0',
                unitDiscount: '0'
              });
              approvedIndexes.add(freeLine - 1);
            }
            benefitByScheme.set(scheme.id, prior + benefit);
            appliedSchemeIdsOnLine.add(scheme.id);
            applied.push({
              scheme,
              paidLine: index + 1,
              freeLine,
              benefit,
              freeQty: six(freeQuantity),
              snapshot: {
                schemeCode: scheme.code,
                schemeName: scheme.name,
                schemeType: scheme.scheme_type,
                channel,
                priority: scheme.priority,
                paidProductId: paid.productId,
                discountPerUnit: money(discount),
                freeProductId,
                freeQuantity: six(freeQuantity),
                monetaryBenefit: money(benefit),
                source: 'SELECTED_SCHEME',
                priceBeforeDiscount: money(price)
              }
            });
          }
        } else {
          let selectedAllowsStack = true;
          let appliedToLine = false;
          for (const evalItem of candidateEvaluations) {
            if (!selectedAllowsStack) break;
            const { scheme, eligible, discount, freeQuantity, freeProductId, freeUomId, benefit } = evalItem;
            if (!eligible) continue;
            if (appliedToLine && (!scheme.stackable || scheme.exclusive)) continue;
            const prior = benefitByScheme.get(scheme.id) ?? 0n;
            if (scheme.budget_amount && scaled(String(scheme.reserved_benefit), 4) + prior + benefit > scaled(String(scheme.budget_amount), 4)) continue;
            if (discount > 0n && scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount > price) continue;
            if (discount > 0n) {
              lines[index] = { ...lines[index]!, unitDiscount: money(scaled(String(lines[index]!.unitDiscount ?? '0'), 4) + discount) };
              approvedIndexes.add(index);
            }
            let freeLine: number | null = null;
            if (freeQuantity > 0n && freeProductId && freeUomId) {
              freeLine = lines.length + 1;
              lines.push({
                productId: freeProductId,
                uomId: freeUomId,
                quantity: six(freeQuantity),
                unitPrice: '0',
                unitDiscount: '0'
              });
              approvedIndexes.add(freeLine - 1);
            }
            benefitByScheme.set(scheme.id, prior + benefit);
            appliedSchemeIdsOnLine.add(scheme.id);
            applied.push({
              scheme,
              paidLine: index + 1,
              freeLine,
              benefit,
              freeQty: six(freeQuantity),
              snapshot: {
                schemeCode: scheme.code,
                schemeName: scheme.name,
                schemeType: scheme.scheme_type,
                channel,
                priority: scheme.priority,
                paidProductId: paid.productId,
                discountPerUnit: money(discount),
                freeProductId,
                freeQuantity: six(freeQuantity),
                monetaryBenefit: money(benefit),
                source: 'APPROVED_SCHEME',
                priceBeforeDiscount: money(price)
              }
            });
            appliedToLine = true;
            selectedAllowsStack = scheme.stackable && !scheme.exclusive;
          }
        }
      }

      for (const evalItem of candidateEvaluations) {
        const s = evalItem.scheme;
        availableSchemes.push({
          lineIndex: index,
          paidLine: index + 1,
          productId: paid.productId,
          schemeId: s.id,
          code: s.code,
          name: s.name,
          schemeType: s.scheme_type,
          channel: (s.channel ?? channel) as 'PRIMARY' | 'SECONDARY' | 'BOTH',
          priority: s.priority,
          exclusive: s.exclusive,
          stackable: s.stackable,
          eligible: evalItem.eligible,
          ineligibleReason: evalItem.ineligibleReason,
          applied: appliedSchemeIdsOnLine.has(s.id),
          previewMonetaryBenefit: money(evalItem.benefit),
          previewDiscountPerUnit: money(evalItem.discount),
          previewFreeQuantity: six(evalItem.freeQuantity),
          previewFreeProductId: evalItem.freeProductId,
          remainingBudget: evalItem.remainingBudget,
          startsOn: s.starts_on ?? docDate,
          endsOn: s.ends_on ?? docDate
        });
      }
    }

    if (lines.length > 100) {
      throw new BadRequestException('Order exceeds the Sales engine line limit after free goods');
    }
    if (reserve) {
      const sortedIds = [...benefitByScheme.keys()].sort();
      for (const schemeId of sortedIds) {
        const benefit = benefitByScheme.get(schemeId)!;
        const reserved = await client.query(
          `UPDATE sv_data.distribution_scheme
           SET reserved_benefit=reserved_benefit+$3::numeric, updated_at=now()
           WHERE tenant_id=$1 AND id=$2 AND (budget_amount IS NULL OR reserved_benefit+$3::numeric<=budget_amount)`,
          [ctx.tenantId, schemeId, money(benefit)]
        );
        if (!reserved.rowCount) {
          throw new ConflictException('Scheme budget exhausted by a concurrent order');
        }
      }
    }
    return { lines, approvedIndexes, applied, availableSchemes };
  }

  async evaluatePrimarySchemes(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    saleInput: SaleInput,
    baseline: Awaited<ReturnType<SalesDocumentService['prepare']>>,
    reserve: boolean
  ) {
    const empty = {
      lines: saleInput.lines,
      approvedIndexes: new Set<number>(),
      applied: [] as Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }>
    };
    if (!saleInput.customerId || saleInput.source === 'INTEGRATION') return empty;
    const enabled = (await client.query<{ enabled: boolean }>(
      `SELECT enabled FROM sv_control.entitlement WHERE tenant_id=$1 AND feature_code='distribution_management'`,
      [ctx.tenantId]
    )).rows[0]?.enabled;
    if (!enabled) return empty;
    const customer = (await client.query<{ customer_type: string }>(
      `SELECT customer_type FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived`,
      [ctx.tenantId, saleInput.customerId]
    )).rows[0];
    if (customer?.customer_type !== 'DISTRIBUTOR') return empty;
    const docDate = saleInput.documentDate ?? new Date().toISOString().slice(0, 10);
    const mappedInput: DistributionOrderInput = {
      organizationId: saleInput.organizationId,
      branchId: saleInput.branchId,
      warehouseId: saleInput.warehouseId,
      retailerId: saleInput.customerId,
      distributorId: saleInput.customerId,
      orderDate: docDate,
      lines: saleInput.lines.map((line) => ({
        productId: line.productId,
        uomId: line.uomId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.unitDiscount
      }))
    };
    const normalizedSale: SaleInput = {
      ...saleInput,
      documentDate: docDate
    };
    return this.applyActiveSchemes(client, ctx, mappedInput, normalizedSale, baseline, reserve, 'PRIMARY');
  }

  async recordPrimarySchemes(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    salesDocumentId: string,
    applied: Array<{ scheme: SchemeRow; paidLine: number; freeLine: number | null; benefit: bigint; freeQty: string; snapshot: Record<string, unknown> }>
  ) {
    for (const item of applied) {
      await client.query(
        `INSERT INTO sv_data.distribution_applied_scheme
         (tenant_id,sales_document_id,scheme_id,paid_line_number,free_line_number,monetary_benefit,free_quantity,snapshot_json)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [ctx.tenantId, salesDocumentId, item.scheme.id, item.paidLine, item.freeLine,
         money(item.benefit), item.freeQty, JSON.stringify({ ...item.snapshot, channel: item.scheme.channel ?? item.snapshot.channel ?? 'PRIMARY' })]
      );
      await client.query(
        `INSERT INTO sv_data.distribution_scheme_budget_event
         (tenant_id,scheme_id,sales_document_id,delta_amount,reason,actor_user_id)
         VALUES($1,$2,$3,$4,'Approved promotion reserved on sales document creation',$5)`,
        [ctx.tenantId, item.scheme.id, salesDocumentId, money(item.benefit), ctx.userId]
      );
    }
  }

  async hasAppliedSchemesForSalesDocument(client: PoolClient, ctx: VerifiedTenantContext, salesDocumentId: string): Promise<boolean> {
    const row = (await client.query(
      `SELECT 1 FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND sales_document_id=$2 LIMIT 1`,
      [ctx.tenantId, salesDocumentId]
    )).rows[0];
    return Boolean(row);
  }

  async releasePrimarySchemesForSalesDocument(client: PoolClient, ctx: VerifiedTenantContext, salesDocumentId: string, reason: string) {
    const benefits = (await client.query<{ scheme_id: string; net_reserved: string }>(
      `SELECT scheme_id, sum(delta_amount)::text AS net_reserved
       FROM sv_data.distribution_scheme_budget_event
       WHERE tenant_id=$1 AND sales_document_id=$2
       GROUP BY scheme_id
       HAVING sum(delta_amount) > 0`,
      [ctx.tenantId, salesDocumentId]
    )).rows;
    for (const benefit of benefits) {
      const released = await client.query(
        `UPDATE sv_data.distribution_scheme SET reserved_benefit=reserved_benefit-$3::numeric,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 AND reserved_benefit>=$3::numeric`,
        [ctx.tenantId, benefit.scheme_id, benefit.net_reserved]
      );
      if (!released.rowCount) throw new ConflictException('Scheme budget reservation is inconsistent');
      await client.query(
        `INSERT INTO sv_data.distribution_scheme_budget_event
         (tenant_id,scheme_id,sales_document_id,delta_amount,reason,actor_user_id)
         VALUES($1,$2,$3,-$4::numeric,$5,$6)`,
        [ctx.tenantId, benefit.scheme_id, salesDocumentId, benefit.net_reserved, reason.trim() || 'Primary sales document cancelled', ctx.userId]
      );
    }
  }

  async listClaims(client: PoolClient, ctx: VerifiedTenantContext) {
    if (this.emptyBranchScope(ctx)) return [];
    return (await client.query(`SELECT c.*,co.name claimant_name FROM sv_data.distribution_claim c
      JOIN sv_data.customer co ON co.tenant_id=c.tenant_id AND co.id=c.claimant_customer_id
      WHERE c.tenant_id=$1 AND ($2::boolean OR (c.organization_id=ANY($3::uuid[]) AND c.branch_id=ANY($4::uuid[])))
      ORDER BY c.created_at DESC LIMIT 500`, [ctx.tenantId, ctx.role === 'OWNER' || ctx.role === 'ADMIN', ctx.allowedOrganizations, ctx.allowedBranches])).rows;
  }

  async createClaim(client: PoolClient, ctx: VerifiedTenantContext, input: { organizationId: string; branchId: string; claimantCustomerId: string; sourceOrderId?: string | null; claimType: string; claimDate: string; claimedAmount: string; description: string; supportingReferences: string[] }) {
    this.assertOrgBranch(ctx, input.organizationId, input.branchId);
    if (scaled(input.claimedAmount, 4) <= 0n) throw new BadRequestException('Claim amount must be positive');
    const customer = (await client.query<{ customer_type: string }>(`SELECT customer_type FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
      AND (organization_id IS NULL OR organization_id=$3) AND (branch_id IS NULL OR branch_id=$4)`, [ctx.tenantId, input.claimantCustomerId, input.organizationId, input.branchId])).rows[0];
    if (!customer || !['DISTRIBUTOR','RETAILER'].includes(customer.customer_type)) throw new BadRequestException('Claimant must be an active distributor or retailer in scope');
    if (input.sourceOrderId) {
      const order = (await client.query<{ status: string; retailer_id: string; distributor_id: string | null }>(
        'SELECT status,retailer_id,distributor_id FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 AND organization_id=$3 AND branch_id=$4',
        [ctx.tenantId, input.sourceOrderId, input.organizationId, input.branchId])).rows[0];
      if (!order || (order.retailer_id !== input.claimantCustomerId && order.distributor_id !== input.claimantCustomerId)) throw new BadRequestException('Claim source order is outside the claimant scope');
    }
    const claim = (await client.query(`INSERT INTO sv_data.distribution_claim
      (tenant_id,organization_id,branch_id,claimant_customer_id,source_order_id,claim_type,claim_date,claimed_amount,description,supporting_references,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING *`, [ctx.tenantId, input.organizationId, input.branchId,
      input.claimantCustomerId, input.sourceOrderId ?? null, input.claimType, input.claimDate, input.claimedAmount,
      input.description.trim(), JSON.stringify(input.supportingReferences), ctx.userId])).rows[0];
    await client.query(`INSERT INTO sv_data.distribution_claim_history(tenant_id,claim_id,old_status,new_status,reason,actor_user_id)
      VALUES($1,$2,NULL,'DRAFT','Claim created',$3)`, [ctx.tenantId, claim.id, ctx.userId]);
    return claim;
  }

  private async scopedClaim(client: PoolClient, ctx: VerifiedTenantContext, id: string, lock = false) {
    const claim = (await client.query<{ id: string; organization_id: string; branch_id: string; claimant_customer_id: string; created_by: string; status: string; claimed_amount: string; approved_amount: string | null; claim_date: string }>(
      `SELECT id,organization_id,branch_id,claimant_customer_id,created_by,status,claimed_amount::text,approved_amount::text,claim_date::text
       FROM sv_data.distribution_claim WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [ctx.tenantId, id])).rows[0];
    if (!claim) throw new NotFoundException('Claim not found');
    this.assertOrgBranch(ctx, claim.organization_id, claim.branch_id);
    return claim;
  }

  async claimDetail(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const claim = await this.scopedClaim(client, ctx, id);
    const settlements = (await client.query(`SELECT s.id,s.amount::text,s.status,s.voucher_id,s.created_at,s.reversed_at,s.reversal_reason
      FROM sv_data.distribution_claim_settlement s WHERE s.tenant_id=$1 AND s.claim_id=$2 ORDER BY s.created_at`, [ctx.tenantId, id])).rows;
    const history = (await client.query(`SELECT old_status,new_status,reason,actor_user_id,happened_at,settlement_id
      FROM sv_data.distribution_claim_history WHERE tenant_id=$1 AND claim_id=$2 ORDER BY happened_at LIMIT 500`, [ctx.tenantId, id])).rows;
    return { claim, settlements, history };
  }

  async reviewClaim(client: PoolClient, ctx: VerifiedTenantContext, id: string, action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL', reason: string, approvedAmount?: string) {
    const claim = await this.scopedClaim(client, ctx, id, true);
    const allowed: Record<string, string[]> = { SUBMIT: ['DRAFT'], APPROVE: ['SUBMITTED'], REJECT: ['SUBMITTED'], CANCEL: ['DRAFT','SUBMITTED'] };
    if (!allowed[action]!.includes(claim.status)) throw new ConflictException('Claim transition is invalid');
    if (action === 'APPROVE' && claim.created_by === ctx.userId) throw new ForbiddenException('Claim creator cannot approve own claim');
    if (action === 'APPROVE' && (!approvedAmount || scaled(approvedAmount, 4) <= 0n || scaled(approvedAmount, 4) > scaled(claim.claimed_amount, 4)))
      throw new BadRequestException('Approved amount must be positive and within claimed amount');
    const next = { SUBMIT: 'SUBMITTED', APPROVE: 'APPROVED', REJECT: 'REJECTED', CANCEL: 'CANCELLED' }[action];
    const updated = (await client.query(`UPDATE sv_data.distribution_claim SET status=$3,approved_amount=CASE WHEN $3='APPROVED' THEN $4::numeric ELSE approved_amount END,
      reviewed_by=CASE WHEN $3 IN ('APPROVED','REJECTED') THEN $5 ELSE reviewed_by END,
      reviewed_at=CASE WHEN $3 IN ('APPROVED','REJECTED') THEN now() ELSE reviewed_at END,
      review_reason=CASE WHEN $3 IN ('APPROVED','REJECTED') THEN $6 ELSE review_reason END,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId, id, next, approvedAmount ?? null, ctx.userId, reason.trim()])).rows[0];
    await client.query('INSERT INTO sv_data.distribution_claim_history(tenant_id,claim_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)', [ctx.tenantId, id, claim.status, next, reason.trim(), ctx.userId]);
    return updated;
  }

  async createClaimSettlement(client: PoolClient, ctx: VerifiedTenantContext, claimId: string, input: { idempotencyKey: string; amount: string; expenseAccountId: string; settlementDate: string }) {
    const claim = await this.scopedClaim(client, ctx, claimId, true);
    if (!['APPROVED','PARTIALLY_SETTLED'].includes(claim.status)) throw new ConflictException('Only approved claims may be settled');
    const amount = scaled(input.amount, 4);
    if (amount <= 0n) throw new BadRequestException('Settlement amount must be positive');
    const existing = (await client.query('SELECT id FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1 AND claim_id=$2 AND idempotency_key=$3', [ctx.tenantId, claimId, input.idempotencyKey])).rows[0];
    if (existing) throw new ConflictException('Claim settlement request already exists');
    const committed = (await client.query<{ total: string }>(`SELECT coalesce(sum(amount),0)::text total FROM sv_data.distribution_claim_settlement
      WHERE tenant_id=$1 AND claim_id=$2 AND status<>'REVERSED'`, [ctx.tenantId, claimId])).rows[0];
    if (amount + scaled(committed?.total ?? '0', 4) > scaled(claim.approved_amount ?? '0', 4)) throw new ConflictException('Claim settlement exceeds approved amount');
    const book = (await client.query<{ book_id: string; period_id: string }>(`SELECT b.id book_id,p.id period_id FROM sv_data.accounting_book b
      JOIN sv_data.accounting_period p ON p.tenant_id=b.tenant_id AND p.book_id=b.id AND p.status='OPEN' AND $3::date BETWEEN p.starts_on AND p.ends_on
      WHERE b.tenant_id=$1 AND b.organization_id=$2 AND b.active ORDER BY p.starts_on DESC LIMIT 1`, [ctx.tenantId, claim.organization_id, input.settlementDate])).rows[0];
    if (!book) throw new ConflictException('An open accounting period is required for claim settlement');
    const expense = (await client.query<{ id: string }>(`SELECT id FROM sv_data.account WHERE tenant_id=$1 AND id=$2 AND book_id=$3 AND active AND posting_allowed
      AND classification='EXPENSE' AND control_type IS NULL AND code<>'5000'`, [ctx.tenantId, input.expenseAccountId, book.book_id])).rows[0];
    if (!expense) throw new BadRequestException('Select a dedicated active claim expense account, not COGS');
    const cash = (await client.query<{ id: string }>(`SELECT id FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 AND control_type='CASH' AND active AND posting_allowed ORDER BY code LIMIT 1`, [ctx.tenantId, book.book_id])).rows[0];
    if (!cash) throw new ConflictException('Active cash account is required');
    const voucher = await this.accounting.createVoucher(client, ctx, { bookId: book.book_id, organizationId: claim.organization_id, branchId: claim.branch_id,
      periodId: book.period_id, voucherType: 'EXPENSE', voucherDate: input.settlementDate, partyType: 'CUSTOMER', partyId: claim.claimant_customer_id,
      paymentMethod: 'CASH', referenceNumber: `CLAIM:${claimId}`, narration: 'Distribution claim cash reimbursement',
      lines: [{ accountId: expense.id, debit: money(amount) }, { accountId: cash.id, credit: money(amount) }] });
    const settlement = (await client.query(`INSERT INTO sv_data.distribution_claim_settlement
      (tenant_id,claim_id,idempotency_key,amount,voucher_id,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [ctx.tenantId, claimId, input.idempotencyKey, money(amount), voucher.voucherId, ctx.userId])).rows[0];
    await client.query(`INSERT INTO sv_data.distribution_claim_history(tenant_id,claim_id,settlement_id,old_status,new_status,reason,actor_user_id)
      VALUES($1,$2,$3,$4,'PENDING_APPROVAL','Claim reimbursement voucher created',$5)`, [ctx.tenantId, claimId, settlement.id, claim.status, ctx.userId]);
    return settlement;
  }

  private async scopedSettlement(client: PoolClient, ctx: VerifiedTenantContext, settlementId: string) {
    const settlement = (await client.query<{ id: string; claim_id: string; voucher_id: string; status: string; amount: string }>(
      'SELECT id,claim_id,voucher_id,status,amount::text FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, settlementId])).rows[0];
    if (!settlement) throw new NotFoundException('Claim settlement not found');
    const claim = await this.scopedClaim(client, ctx, settlement.claim_id, true);
    return { settlement, claim };
  }

  private async refreshClaimSettlementStatus(client: PoolClient, ctx: VerifiedTenantContext, claim: { id: string; status: string; approved_amount: string | null }) {
    const posted = (await client.query<{ total: string }>(`SELECT coalesce(sum(amount),0)::text total FROM sv_data.distribution_claim_settlement
      WHERE tenant_id=$1 AND claim_id=$2 AND status='POSTED'`, [ctx.tenantId, claim.id])).rows[0];
    const next = scaled(posted?.total ?? '0', 4) === 0n ? 'APPROVED' : scaled(posted?.total ?? '0', 4) >= scaled(claim.approved_amount ?? '0', 4) ? 'SETTLED' : 'PARTIALLY_SETTLED';
    await client.query('UPDATE sv_data.distribution_claim SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, claim.id, next]);
    return next;
  }

  async transitionClaimSettlement(client: PoolClient, ctx: VerifiedTenantContext, settlementId: string, action: 'APPROVE' | 'POST' | 'REVERSE', reason: string) {
    const { settlement, claim } = await this.scopedSettlement(client, ctx, settlementId);
    const expected = action === 'APPROVE' ? 'PENDING_APPROVAL' : action === 'POST' ? 'APPROVED' : 'POSTED';
    if (settlement.status !== expected) throw new ConflictException('Claim settlement transition is invalid');
    if (action === 'APPROVE') await this.accounting.approveVoucher(client, ctx, settlement.voucher_id);
    if (action === 'POST') await this.accounting.postVoucher(client, ctx, settlement.voucher_id);
    if (action === 'REVERSE') await this.accounting.reverseVoucher(client, ctx, settlement.voucher_id, reason.trim());
    const next = action === 'POST' ? 'POSTED' : action === 'REVERSE' ? 'REVERSED' : 'APPROVED';
    const updated = (await client.query(`UPDATE sv_data.distribution_claim_settlement SET status=$3,
      reversed_by=CASE WHEN $3='REVERSED' THEN $4 ELSE reversed_by END,
      reversed_at=CASE WHEN $3='REVERSED' THEN now() ELSE reversed_at END,
      reversal_reason=CASE WHEN $3='REVERSED' THEN $5 ELSE reversal_reason END
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId, settlementId, next, ctx.userId, reason.trim()])).rows[0];
    const claimNext = action === 'APPROVE' ? claim.status : await this.refreshClaimSettlementStatus(client, ctx, claim);
    await client.query('INSERT INTO sv_data.distribution_claim_history(tenant_id,claim_id,settlement_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [ctx.tenantId, claim.id, settlementId, claim.status, claimNext, reason.trim(), ctx.userId]);
    return { settlement: updated, claimStatus: claimNext };
  }

  async salesForceAssignments(client: PoolClient, ctx: VerifiedTenantContext, territoryId: string) {
    const territory = (await client.query<{ organization_id: string; branch_id: string }>('SELECT organization_id,branch_id FROM sv_data.distribution_territory WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, territoryId])).rows[0];
    if (!territory) throw new NotFoundException('Territory not found');
    this.assertOrgBranch(ctx, territory.organization_id, territory.branch_id);
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      const assigned = (await client.query('SELECT 1 FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 AND user_id=$3 AND assignment_role=\'SUPERVISOR\' AND effective_from<=current_date AND (effective_to IS NULL OR effective_to>=current_date)', [ctx.tenantId, territoryId, ctx.userId])).rowCount;
      if (!assigned) throw new ForbiddenException('Territory assignment denied');
    }
    return (await client.query('SELECT * FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 ORDER BY effective_from DESC LIMIT 500', [ctx.tenantId, territoryId])).rows;
  }

  async assignSalesForce(client: PoolClient, ctx: VerifiedTenantContext, input: { territoryId: string; userId: string; assignmentRole: 'REPRESENTATIVE' | 'SUPERVISOR'; effectiveFrom: string; effectiveTo?: string | null; reason: string }) {
    const territory = (await client.query<{ organization_id: string; branch_id: string }>('SELECT organization_id,branch_id FROM sv_data.distribution_territory WHERE tenant_id=$1 AND id=$2 AND active', [ctx.tenantId, input.territoryId])).rows[0];
    if (!territory) throw new NotFoundException('Active territory not found');
    this.assertOrgBranch(ctx, territory.organization_id, territory.branch_id);
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      const supervisor = (await client.query('SELECT 1 FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 AND user_id=$3 AND assignment_role=\'SUPERVISOR\' AND effective_from<=current_date AND (effective_to IS NULL OR effective_to>=current_date)', [ctx.tenantId, input.territoryId, ctx.userId])).rowCount;
      if (!supervisor) throw new ForbiddenException('Territory supervisor assignment required');
    }
    const member = (await client.query('SELECT 1 FROM sv_control.membership m JOIN sv_data.user_branch_assignment b ON b.tenant_id=m.tenant_id AND b.user_id=m.user_id AND b.branch_id=$3 AND b.active WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.active', [ctx.tenantId, input.userId, territory.branch_id])).rowCount;
    if (!member) throw new BadRequestException('Sales force user needs active tenant and branch assignment');
    try {
      return (await client.query(
        `INSERT INTO sv_data.distribution_sales_force_assignment(tenant_id,territory_id,user_id,assignment_role,effective_from,effective_to,reason,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [ctx.tenantId, input.territoryId, input.userId, input.assignmentRole, input.effectiveFrom, input.effectiveTo ?? null, input.reason.trim(), ctx.userId]
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Sales force assignment already exists on this date');
      throw error;
    }
  }

  private async scopedBeatPlan(client: PoolClient, ctx: VerifiedTenantContext, planId: string) {
    const plan = (await client.query<{ id: string; representative_user_id: string; visit_date: string; status: string; territory_id: string; organization_id: string; branch_id: string; route_id: string }>(
      `SELECT p.id,p.representative_user_id,p.visit_date::text,p.status,r.territory_id,r.id route_id,t.organization_id,t.branch_id
       FROM sv_data.distribution_beat_plan p JOIN sv_data.distribution_route r ON r.tenant_id=p.tenant_id AND r.id=p.route_id
       JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
       WHERE p.tenant_id=$1 AND p.id=$2`, [ctx.tenantId, planId]
    )).rows[0];
    if (!plan) throw new NotFoundException('Beat plan not found');
    this.assertOrgBranch(ctx, plan.organization_id, plan.branch_id);
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.userId !== plan.representative_user_id) {
      const supervisor = (await client.query('SELECT 1 FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 AND user_id=$3 AND assignment_role=\'SUPERVISOR\' AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$4::date)', [ctx.tenantId, plan.territory_id, ctx.userId, plan.visit_date])).rowCount;
      if (!supervisor) throw new ForbiddenException('Beat plan assignment denied');
    }
    return plan;
  }

  async createBeatPlan(client: PoolClient, ctx: VerifiedTenantContext, input: { routeId: string; representativeUserId: string; visitDate: string; notes?: string }) {
    const route = (await client.query<{ territory_id: string; organization_id: string; branch_id: string }>(
      `SELECT r.territory_id,t.organization_id,t.branch_id FROM sv_data.distribution_route r JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
       WHERE r.tenant_id=$1 AND r.id=$2 AND r.active AND t.active`, [ctx.tenantId, input.routeId]
    )).rows[0];
    if (!route) throw new NotFoundException('Active route not found');
    this.assertOrgBranch(ctx, route.organization_id, route.branch_id);
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && ctx.userId !== input.representativeUserId) {
      const supervisor = (await client.query('SELECT 1 FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 AND user_id=$3 AND assignment_role=\'SUPERVISOR\' AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$4::date)', [ctx.tenantId, route.territory_id, ctx.userId, input.visitDate])).rowCount;
      if (!supervisor) throw new ForbiddenException('Territory supervisor assignment required');
    }
    const rep = (await client.query('SELECT 1 FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND territory_id=$2 AND user_id=$3 AND assignment_role=\'REPRESENTATIVE\' AND effective_from<=$4::date AND (effective_to IS NULL OR effective_to>=$4::date)', [ctx.tenantId, route.territory_id, input.representativeUserId, input.visitDate])).rowCount;
    if (!rep) throw new BadRequestException('Representative is not assigned to this territory on the visit date');
    const activeRepresentative = (await client.query('SELECT 1 FROM sv_control.membership m JOIN sv_data.user_branch_assignment b ON b.tenant_id=m.tenant_id AND b.user_id=m.user_id AND b.branch_id=$3 AND b.active WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.active', [ctx.tenantId, input.representativeUserId, route.branch_id])).rowCount;
    if (!activeRepresentative) throw new BadRequestException('Representative needs active tenant and branch assignment');
    const stops = (await client.query<{ id: string; stop_sequence: number }>('SELECT id,stop_sequence FROM sv_data.distribution_route_stop WHERE tenant_id=$1 AND route_id=$2 AND active ORDER BY stop_sequence', [ctx.tenantId, input.routeId])).rows;
    if (!stops.length) throw new BadRequestException('Route needs active outlet stops');
    try {
      const plan = (await client.query(`INSERT INTO sv_data.distribution_beat_plan(tenant_id,route_id,representative_user_id,visit_date,notes,created_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [ctx.tenantId, input.routeId, input.representativeUserId, input.visitDate, input.notes ?? '', ctx.userId])).rows[0];
      for (const stop of stops) {
        const visit = (await client.query(`INSERT INTO sv_data.distribution_outlet_visit(tenant_id,plan_id,stop_id,visit_sequence) VALUES($1,$2,$3,$4) RETURNING id`, [ctx.tenantId, plan.id, stop.id, stop.stop_sequence])).rows[0];
        await client.query(`INSERT INTO sv_data.distribution_visit_history(tenant_id,visit_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,NULL,'SCHEDULED','Beat plan scheduled',$3)`, [ctx.tenantId, visit.id, ctx.userId]);
      }
      return plan;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Beat plan already exists for this route and date');
      throw error;
    }
  }

  async beatPlans(client: PoolClient, ctx: VerifiedTenantContext, from: string, to: string) {
    if (this.emptyBranchScope(ctx)) return [];
    return (await client.query(`SELECT p.*,r.code route_code,t.name territory_name,t.organization_id,t.branch_id,
      (SELECT count(*)::int FROM sv_data.distribution_outlet_visit v WHERE v.tenant_id=p.tenant_id AND v.plan_id=p.id) stop_count
      FROM sv_data.distribution_beat_plan p JOIN sv_data.distribution_route r ON r.tenant_id=p.tenant_id AND r.id=p.route_id
      JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
      WHERE p.tenant_id=$1 AND p.visit_date BETWEEN $2::date AND $3::date
      AND ($4::boolean OR (t.organization_id=ANY($5::uuid[]) AND t.branch_id=ANY($6::uuid[])))
      AND ($4::boolean OR p.representative_user_id=$7 OR EXISTS (SELECT 1 FROM sv_data.distribution_sales_force_assignment a
        WHERE a.tenant_id=p.tenant_id AND a.territory_id=r.territory_id AND a.user_id=$7 AND a.assignment_role='SUPERVISOR'
        AND a.effective_from<=p.visit_date AND (a.effective_to IS NULL OR a.effective_to>=p.visit_date)))
      ORDER BY p.visit_date DESC,r.code LIMIT 500`, [ctx.tenantId, from, to, ctx.role === 'OWNER' || ctx.role === 'ADMIN', ctx.allowedOrganizations, ctx.allowedBranches, ctx.userId])).rows;
  }

  async outletVisits(client: PoolClient, ctx: VerifiedTenantContext, planId: string) {
    await this.scopedBeatPlan(client, ctx, planId);
    return (await client.query(`SELECT v.*,s.customer_id,c.name outlet_name FROM sv_data.distribution_outlet_visit v
      JOIN sv_data.distribution_route_stop s ON s.tenant_id=v.tenant_id AND s.id=v.stop_id
      JOIN sv_data.customer c ON c.tenant_id=s.tenant_id AND c.id=s.customer_id
      WHERE v.tenant_id=$1 AND v.plan_id=$2 ORDER BY v.visit_sequence`, [ctx.tenantId, planId])).rows;
  }

  async transitionOutletVisit(client: PoolClient, ctx: VerifiedTenantContext, visitId: string, input: { action: 'CHECK_IN' | 'COMPLETE' | 'MISS' | 'RESCHEDULE'; productive?: boolean; orderId?: string | null; collectionId?: string | null; remarks: string; rescheduledDate?: string }) {
    const visit = (await client.query<{ plan_id: string; status: string; stop_id: string; customer_id: string; checked_in_at: Date | null }>(`SELECT v.plan_id,v.status,v.stop_id,s.customer_id,v.checked_in_at FROM sv_data.distribution_outlet_visit v
      JOIN sv_data.distribution_route_stop s ON s.tenant_id=v.tenant_id AND s.id=v.stop_id WHERE v.tenant_id=$1 AND v.id=$2 FOR UPDATE OF v`, [ctx.tenantId, visitId])).rows[0];
    if (!visit) throw new NotFoundException('Outlet visit not found');
    const plan = await this.scopedBeatPlan(client, ctx, visit.plan_id);
    if (plan.status !== 'PLANNED') throw new ConflictException('Beat plan is cancelled');
    if (ctx.userId !== plan.representative_user_id) throw new ForbiddenException('Only the assigned representative may perform an outlet visit');
    if (input.action === 'CHECK_IN' && (visit.status !== 'SCHEDULED' || plan.visit_date !== new Date().toISOString().slice(0, 10))) throw new ConflictException('Visit must be scheduled for today');
    if (input.action === 'COMPLETE' && visit.status !== 'CHECKED_IN') throw new ConflictException('Visit must be checked in first');
    if ((input.action === 'MISS' || input.action === 'RESCHEDULE') && visit.status !== 'SCHEDULED') throw new ConflictException('Only scheduled visits can be missed or rescheduled');
    if (input.action === 'MISS' && plan.visit_date > new Date().toISOString().slice(0, 10)) throw new ConflictException('Future visits cannot be marked missed');
    if (input.action === 'RESCHEDULE' && (!input.rescheduledDate || input.rescheduledDate <= plan.visit_date)) throw new BadRequestException('Rescheduled date must follow the original visit date');
    if (input.action === 'COMPLETE' && input.productive && !input.orderId && !input.collectionId) throw new BadRequestException('Productive visit requires an actual order or collection');
    if (input.orderId) {
      const linked = (await client.query('SELECT 1 FROM sv_data.distribution_order WHERE tenant_id=$1 AND id=$2 AND retailer_id=$3 AND branch_id=$4 AND status<>\'CANCELLED\'', [ctx.tenantId, input.orderId, visit.customer_id, plan.branch_id])).rowCount;
      if (!linked) throw new BadRequestException('Order reference is not an eligible outlet transaction');
    }
    if (input.collectionId) {
      const linked = (await client.query('SELECT 1 FROM sv_data.distribution_collection WHERE tenant_id=$1 AND id=$2 AND retailer_id=$3 AND branch_id=$4 AND status<>\'REVERSED\'', [ctx.tenantId, input.collectionId, visit.customer_id, plan.branch_id])).rowCount;
      if (!linked) throw new BadRequestException('Collection reference is not an eligible outlet transaction');
    }
    const status = input.action === 'CHECK_IN' ? 'CHECKED_IN' : input.action === 'COMPLETE' ? (input.productive ? 'PRODUCTIVE' : 'NONPRODUCTIVE') : input.action === 'MISS' ? 'MISSED' : 'RESCHEDULED';
    const updated = (await client.query(`UPDATE sv_data.distribution_outlet_visit SET status=$3,
      checked_in_at=CASE WHEN $3='CHECKED_IN' THEN now() ELSE checked_in_at END,
      checked_out_at=CASE WHEN $3 IN ('PRODUCTIVE','NONPRODUCTIVE') THEN now() ELSE checked_out_at END,
      order_id=$4,collection_id=$5,remarks=$6,rescheduled_date=$7,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenantId, visitId, status, input.orderId ?? null, input.collectionId ?? null, input.remarks.trim(), input.rescheduledDate ?? null])).rows[0];
    await client.query('INSERT INTO sv_data.distribution_visit_history(tenant_id,visit_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)', [ctx.tenantId, visitId, visit.status, status, input.remarks.trim(), ctx.userId]);
    return updated;
  }

  async reviewOutletVisit(client: PoolClient, ctx: VerifiedTenantContext, visitId: string, notes: string) {
    const visit = (await client.query<{ plan_id: string; status: string; reviewed_by: string | null }>('SELECT plan_id,status,reviewed_by FROM sv_data.distribution_outlet_visit WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, visitId])).rows[0];
    if (!visit) throw new NotFoundException('Outlet visit not found');
    const plan = await this.scopedBeatPlan(client, ctx, visit.plan_id);
    if (ctx.userId === plan.representative_user_id) throw new ForbiddenException('Representative cannot review own visit');
    if (!['PRODUCTIVE','NONPRODUCTIVE','MISSED','RESCHEDULED'].includes(visit.status) || visit.reviewed_by) throw new ConflictException('Visit is not eligible for review');
    const updated = (await client.query('UPDATE sv_data.distribution_outlet_visit SET reviewed_by=$3,reviewed_at=now(),review_notes=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *', [ctx.tenantId, visitId, ctx.userId, notes.trim()])).rows[0];
    await client.query('INSERT INTO sv_data.distribution_visit_history(tenant_id,visit_id,old_status,new_status,reason,actor_user_id) VALUES($1,$2,$3,$3,$4,$5)', [ctx.tenantId, visitId, visit.status, `Supervisor review: ${notes.trim()}`, ctx.userId]);
    return updated;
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

  async createOrder(client: PoolClient, ctx: VerifiedTenantContext, data: DistributionOrderInput, previewOnly = false) {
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
    const baseline = await this.salesDocs.prepare(client, ctx, saleInput, 'ORDER');
    const promotion = await this.applyActiveSchemes(client, ctx, data, saleInput, baseline, !previewOnly);
    saleInput.lines = promotion.lines;
    const prepared = promotion.applied.length
      ? await this.salesDocs.prepare(client, ctx, saleInput, 'ORDER', promotion.approvedIndexes)
      : baseline;
    const taxTotal = prepared.lines.reduce((sum, line) => sum + scaled(String(line.tax_snapshot.total_tax_amount), 4), 0n);
    const subtotal = prepared.lines.reduce((sum, line) => sum + scaled(String(line.gross_amount), 4) - scaled(String(line.tax_snapshot.total_tax_amount), 4), 0n);
    const discountTotal = prepared.lines.reduce((sum, line) => sum +
      roundedPositiveDivide(scaled(String(line.unit_discount), 4) * scaled(String(line.quantity), 6), 1000000n) +
      scaled(String(line.product_snapshot.documentDiscount ?? '0'), 4), 0n);
    const total = scaled(prepared.total, 4);
    if (previewOnly) return {
      subtotal: money(subtotal), discountTotal: money(discountTotal), taxTotal: money(taxTotal), total: money(total),
      appliedSchemes: promotion.applied.map((item) => ({ id: item.scheme.id, code: item.scheme.code, name: item.scheme.name,
        paidLine: item.paidLine, freeLine: item.freeLine, monetaryBenefit: money(item.benefit), freeQuantity: item.freeQty })),
      lines: prepared.lines.map((line, index) => ({ productId: saleInput.lines[index]!.productId,
        quantity: String(line.quantity), unitPrice: String(line.unit_price), unitDiscount: String(line.unit_discount),
        grossAmount: String(line.gross_amount), taxAmount: String(line.tax_snapshot.total_tax_amount) }))
    };
    const salesOrder = await this.salesDocs.insert(client, ctx, 'ORDER', saleInput, prepared);
    const order = (await client.query(
      `INSERT INTO sv_data.distribution_order(tenant_id,order_number,organization_id,branch_id,warehouse_id,distributor_id,retailer_id,route_id,sales_document_id,order_date,requested_delivery_date,currency,subtotal,discount_total,tax_total,total,notes,owner_user_id,created_by,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'INR',$12,$13,$14,$15,$16,$17,$17,$17) RETURNING *`,
      [ctx.tenantId, orderNumber, data.organizationId, data.branchId, data.warehouseId, data.distributorId ?? null, data.retailerId, data.routeId ?? null, salesOrder.id, saleInput.documentDate, data.requestedDeliveryDate ?? null, money(subtotal), money(discountTotal), money(taxTotal), money(total), data.notes ?? '', ctx.userId]
    )).rows[0];
    for (let i = 0; i < prepared.lines.length; i++) {
      const input = saleInput.lines[i]!; const computed = prepared.lines[i]!;
      await client.query(
        `INSERT INTO sv_data.distribution_order_line(tenant_id,order_id,line_number,product_id,uom_id,quantity,unit_price,discount,tax_rate,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [ctx.tenantId, order.id, i + 1, input.productId, input.uomId, input.quantity, computed.unit_price, computed.unit_discount, money(scaled(String(computed.tax_snapshot.cgst_percent), 4) + scaled(String(computed.tax_snapshot.sgst_percent), 4) + scaled(String(computed.tax_snapshot.igst_percent), 4) + scaled(String(computed.tax_snapshot.cess_percent), 4)), computed.gross_amount]
      );
    }
    for (const item of promotion.applied) {
      await client.query(`INSERT INTO sv_data.distribution_applied_scheme
        (tenant_id,order_id,scheme_id,paid_line_number,free_line_number,monetary_benefit,free_quantity,snapshot_json)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`, [ctx.tenantId, order.id, item.scheme.id, item.paidLine, item.freeLine,
        money(item.benefit), item.freeQty, JSON.stringify(item.snapshot)]);
      await client.query(`INSERT INTO sv_data.distribution_scheme_budget_event(tenant_id,scheme_id,order_id,delta_amount,reason,actor_user_id)
        VALUES($1,$2,$3,$4,'Approved promotion reserved on order creation',$5)`, [ctx.tenantId, item.scheme.id, order.id, money(item.benefit), ctx.userId]);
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
    if (action === 'CANCEL') {
      await this.transitionSalesOrder(client, ctx, id, 'CANCEL', reason);
      const benefits = (await client.query<{ scheme_id: string; total: string }>(`SELECT scheme_id,sum(monetary_benefit)::text total
        FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND order_id=$2 GROUP BY scheme_id`, [ctx.tenantId, id])).rows;
      for (const benefit of benefits) {
        const released = await client.query(`UPDATE sv_data.distribution_scheme SET reserved_benefit=reserved_benefit-$3::numeric,updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND reserved_benefit>=$3::numeric`, [ctx.tenantId, benefit.scheme_id, benefit.total]);
        if (!released.rowCount) throw new ConflictException('Scheme budget reservation is inconsistent');
        await client.query(`INSERT INTO sv_data.distribution_scheme_budget_event(tenant_id,scheme_id,order_id,delta_amount,reason,actor_user_id)
          VALUES($1,$2,$3,-$4::numeric,$5,$6)`, [ctx.tenantId, benefit.scheme_id, id, benefit.total, reason, ctx.userId]);
      }
    }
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
