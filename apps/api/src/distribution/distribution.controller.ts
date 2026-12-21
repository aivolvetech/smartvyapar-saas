import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext, type VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { DistributionService } from './distribution.service.js';
import { DistributionReportService, type DistributionReportKind } from './distribution-report.service.js';

const decimal4 = z.string().trim().regex(/^\d+(\.\d{1,4})?$/, 'Value must be a non-negative decimal with up to 4 places');
const decimal6 = z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'Quantity must be a non-negative decimal with up to 6 places');
const territorySchema = z.object({ organizationId: uuidSchema, branchId: uuidSchema, code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(160), description: z.string().trim().max(500).optional() });
const routeSchema = z.object({ territoryId: uuidSchema, code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(160), dayOfWeek: z.number().int().min(0).max(6).optional(), assignedUserId: uuidSchema.nullable().optional() });
const stopSchema = z.object({ routeId: uuidSchema, customerId: uuidSchema, stopSequence: z.number().int().positive(), visitFrequencyDays: z.number().int().min(1).max(365).optional() });
const lineSchema = z.object({ productId: uuidSchema, uomId: uuidSchema, quantity: decimal6, unitPrice: decimal4.optional(), discount: decimal4.optional(), taxRate: decimal4.optional() });
const orderSchema = z.object({ organizationId: uuidSchema, branchId: uuidSchema, warehouseId: uuidSchema, retailerId: uuidSchema, distributorId: uuidSchema.nullable().optional(), routeId: uuidSchema.nullable().optional(), orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), requestedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), notes: z.string().trim().max(500).optional(), lines: z.array(lineSchema).min(1).max(200) });
const collectionSchema = z.object({ organizationId: uuidSchema, branchId: uuidSchema, retailerId: uuidSchema, distributorId: uuidSchema.nullable().optional(), invoiceId: uuidSchema.nullable().optional(), amount: decimal4, method: z.enum(['CASH','BANK_TRANSFER','UPI_REFERENCE','CHEQUE','OTHER']), reference: z.string().trim().max(160).optional(), collectionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const returnSchema = z.object({ documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), idempotencyKey: z.string().trim().min(8).max(96), reason: z.string().trim().min(3).max(300), lines: z.array(z.object({ sourceLineId: uuidSchema, quantity: decimal6, locationId: uuidSchema.optional(), batchId: uuidSchema.optional() })).min(1).max(200) });
const allocationSchema = z.object({ invoiceId: uuidSchema, amount: decimal4 });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });
const hierarchyLevelSchema = z.strictObject({ organizationId: uuidSchema, code: z.enum(['COMPANY','CF_AGENT','SUPER_STOCKIST','DISTRIBUTOR','SUB_DISTRIBUTOR','WHOLESALER','RETAILER','OUTLET']), position: z.number().int().min(1).max(8), active: z.boolean().default(true) });
const hierarchyNodeSchema = z.strictObject({ organizationId: uuidSchema, branchId: uuidSchema, levelId: uuidSchema, customerId: uuidSchema.nullish(), code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(200), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish() });
const hierarchyAssignmentSchema = z.strictObject({ parentNodeId: uuidSchema.nullish(), territoryId: uuidSchema.nullish(), warehouseId: uuidSchema.nullish(), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), reason: z.string().trim().min(3).max(500) });
const hierarchyStatusSchema = z.strictObject({ status: z.enum(['ACTIVE','SUSPENDED']), reason: z.string().trim().min(3).max(500) });
const hierarchyProductSchema = z.strictObject({ productId: uuidSchema, effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish() });
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const salesForceSchema = z.strictObject({ territoryId: uuidSchema, userId: uuidSchema, assignmentRole: z.enum(['REPRESENTATIVE','SUPERVISOR']), effectiveFrom: dateSchema, effectiveTo: dateSchema.nullish(), reason: z.string().trim().min(3).max(500) });
const beatPlanSchema = z.strictObject({ routeId: uuidSchema, representativeUserId: uuidSchema, visitDate: dateSchema, notes: z.string().trim().max(500).optional() });
const visitTransitionSchema = z.strictObject({ action: z.enum(['CHECK_IN','COMPLETE','MISS','RESCHEDULE']), productive: z.boolean().optional(), orderId: uuidSchema.nullish(), collectionId: uuidSchema.nullish(), remarks: z.string().trim().min(3).max(500), rescheduledDate: dateSchema.optional(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(), accuracyM: z.number().min(0).max(100000).optional() });
const attendanceCheckInSchema = z.strictObject({ organizationId: uuidSchema, branchId: uuidSchema.nullish(), attendanceDate: dateSchema.optional(), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100000).optional(), notes: z.string().trim().max(500).optional(), idempotencyKey: z.string().trim().min(8).max(96) });
const attendanceCheckOutSchema = z.strictObject({ attendanceDate: dateSchema.optional(), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100000).optional(), notes: z.string().trim().max(500).optional(), idempotencyKey: z.string().trim().min(8).max(96) });
const visitReviewSchema = z.strictObject({ notes: z.string().trim().min(3).max(500) });
const schemeSchema = z.strictObject({
  organizationId: uuidSchema, branchId: uuidSchema, code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(160),
  schemeType: z.enum(['PERCENT','FIXED','QUANTITY_SLAB','VALUE_SLAB','BUY_X_GET_Y','FREE_PRODUCT']),
  channel: z.enum(['PRIMARY','SECONDARY','BOTH']).default('SECONDARY'), productId: uuidSchema.nullish(), categoryId: uuidSchema.nullish(), brandId: uuidSchema.nullish(),
  distributorId: uuidSchema.nullish(), retailerId: uuidSchema.nullish(), startsOn: dateSchema, endsOn: dateSchema,
  priority: z.number().int().min(0).max(100000).default(100), exclusive: z.boolean().default(false), stackable: z.boolean().default(false),
  discountPercent: decimal4.default('0'), discountAmount: decimal4.default('0'), minQuantity: decimal6.default('0'), minValue: decimal4.default('0'),
  buyQuantity: decimal6.nullish(), freeQuantity: decimal6.nullish(), freeProductId: uuidSchema.nullish(),
  maximumBenefit: decimal4.nullish(), budgetAmount: decimal4.nullish()
});
const schemeTransitionSchema = z.strictObject({ action: z.enum(['SUBMIT','APPROVE','ACTIVATE','EXPIRE','CANCEL']), reason: z.string().trim().min(3).max(500) });
const claimSchema = z.strictObject({ organizationId: uuidSchema, branchId: uuidSchema, claimantCustomerId: uuidSchema,
  sourceOrderId: uuidSchema.nullish(), claimType: z.enum(['DAMAGE','EXPIRY','SHORTAGE','SCHEME','PROMOTIONAL_REIMBURSEMENT','DISTRIBUTOR_ADJUSTMENT']),
  claimDate: dateSchema, claimedAmount: decimal4, description: z.string().trim().min(3).max(1000),
  supportingReferences: z.array(z.string().trim().min(3).max(240)).max(20).default([]) });
const claimReviewSchema = z.strictObject({ action: z.enum(['SUBMIT','APPROVE','REJECT','CANCEL']),
  reason: z.string().trim().min(3).max(500), approvedAmount: decimal4.optional() });
const claimSettlementSchema = z.strictObject({ idempotencyKey: z.string().trim().min(8).max(96), amount: decimal4,
  expenseAccountId: uuidSchema, settlementDate: dateSchema });
const claimSettlementActionSchema = z.strictObject({ action: z.enum(['APPROVE','POST','REVERSE']), reason: z.string().trim().min(3).max(500) });
const targetSchema = z.strictObject({ organizationId: uuidSchema, branchId: uuidSchema, code: z.string().trim().min(1).max(40),
  metric: z.enum(['QUANTITY','REVENUE','COLLECTION','OUTLET_COVERAGE','PRODUCTIVE_VISIT']),
  subjectType: z.enum(['REPRESENTATIVE','DISTRIBUTOR','RETAILER','TERRITORY','PRODUCT','CATEGORY','BRAND']), subjectId: uuidSchema,
  periodType: z.enum(['DAILY','WEEKLY','MONTHLY','QUARTERLY','ANNUAL']), startsOn: dateSchema, endsOn: dateSchema,
  targetAmount: decimal6 });
const targetActionSchema = z.strictObject({ action: z.enum(['SUBMIT','APPROVE','REJECT','CANCEL']), reason: z.string().trim().min(3).max(500) });
const stockPolicySchema = z.strictObject({ organizationId: uuidSchema, branchId: uuidSchema, warehouseId: uuidSchema,
  productId: uuidSchema, supplierId: uuidSchema, minStock: decimal6.default('0'), maxStock: decimal6,
  safetyStock: decimal6.default('0'), reorderLevel: decimal6, reorderQuantity: decimal6.default('0'),
  supplierLeadDays: z.number().int().min(0).max(365).default(0) });
const replenishmentActionSchema = z.strictObject({ action: z.enum(['APPROVE','REJECT','CANCEL','CONVERT']), reason: z.string().trim().min(3).max(500) });
const reportQuerySchema = z.strictObject({ kind: z.enum(['PRIMARY_SALES','SECONDARY_SALES','DISTRIBUTOR_PERFORMANCE','RETAILER_PERFORMANCE',
  'TERRITORY_PERFORMANCE','REPRESENTATIVE_PRODUCTIVITY','BEAT_PRODUCTIVITY','OUTLET_COVERAGE','TARGETS_VS_ACHIEVEMENT',
  'SCHEME_UTILIZATION','CLAIMS_SETTLEMENTS','STOCK_REPLENISHMENT','OUTSTANDING_COLLECTIONS','RETURNS_EXPIRY']),
  from: dateSchema, to: dateSchema, offset: z.coerce.number().int().min(0).max(100000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50) });

@ApiTags('Distribution Management')
@ApiBearerAuth()
@Controller('v1/tenants/:tenantId/distribution')
export class DistributionController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DistributionService) private readonly service: DistributionService,
    @Inject(DistributionReportService) private readonly reports: DistributionReportService
  ) {}

  private async run<T>(req: Request, tenantId: string, permission: string, write: boolean, work: (client: import('pg').PoolClient, ctx: VerifiedTenantContext) => Promise<T>, scope?: { organizationId?: string; branchId?: string; warehouseId?: string }, accounting?: { permission: string; admin?: boolean; allocation?: boolean; event?: boolean; write?: boolean }, purchasePermission?: string) {
    const t = validateInput(uuidSchema, tenantId); const identity = await this.auth.verifyRequest(req);
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, {
        category: 'COMMERCIAL_MODULE', featureCode: 'distribution_management', moduleCode: 'distribution_management', requireModuleImplemented: true,
        requiredPermission: permission, write, admin: false, declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: scope?.organizationId ?? null, targetBranchId: scope?.branchId ?? null, targetWarehouseId: scope?.warehouseId ?? null
      });
      if (accounting) {
        await verifyTenantContext(client, identity, t, {
          category: 'COMMERCIAL_MODULE', featureCode: 'accounting', moduleCode: 'accounting', requireModuleImplemented: true,
          requiredPermission: accounting.permission, write: accounting.write ?? true, admin: accounting.admin ?? false,
          declaredChannel: extractDeclaredChannel(req),
          targetOrganizationId: scope?.organizationId ?? null, targetBranchId: scope?.branchId ?? null
        });
        if (accounting.allocation) {
          await verifyTenantContext(client, identity, t, {
            category: 'COMMERCIAL_MODULE', featureCode: 'accounting', moduleCode: 'accounting', requireModuleImplemented: true,
            requiredPermission: 'accounting.allocation.create', write: true, admin: false,
            declaredChannel: extractDeclaredChannel(req)
          });
        }
        if (accounting.event) {
          await verifyTenantContext(client, identity, t, {
            category: 'COMMERCIAL_MODULE', featureCode: 'accounting', moduleCode: 'accounting', requireModuleImplemented: true,
            requiredPermission: 'accounting.journal.post', write: true, admin: false,
            declaredChannel: extractDeclaredChannel(req)
          });
        }
      }
      if (purchasePermission) {
        await verifyTenantContext(client, identity, t, {
          category: 'COMMERCIAL_MODULE', featureCode: 'purchase_orders', moduleCode: 'purchase_orders', requireModuleImplemented: true,
          requiredPermission: purchasePermission, write: true, admin: false, declaredChannel: extractDeclaredChannel(req)
        });
      }
      return work(client, ctx);
    });
  }

  @Get('dashboard') dashboard(@Req() req: Request, @Param('tenantId') tenantId: string) { return this.run(req, tenantId, 'distribution.report.read', false, (c, x) => this.service.dashboard(c, x)); }
  @Get('reports') report(@Req() req: Request, @Param('tenantId') tenantId: string, @Query() rawQuery: unknown) {
    const query = validateInput(reportQuerySchema, rawQuery);
    if (query.to < query.from) throw new BadRequestException('Report end date must be on or after start date');
    return this.run(req, tenantId, 'distribution.report.read', false, async (c, x) => {
      if (query.kind === 'TARGETS_VS_ACHIEVEMENT') {
        const rows = await this.service.listTargets(c, x, query.offset, query.limit + 1, query.from, query.to);
        return { kind: query.kind, rows: rows.slice(0, query.limit), hasMore: rows.length > query.limit, offset: query.offset, limit: query.limit };
      }
      if (query.kind === 'STOCK_REPLENISHMENT') {
        const rows = await this.service.stockPolicies(c, x, query.offset, query.limit + 1);
        return { kind: query.kind, rows: rows.slice(0, query.limit), hasMore: rows.length > query.limit, offset: query.offset, limit: query.limit };
      }
      return this.reports.report(c, x, query.kind as DistributionReportKind, query.from, query.to, query.offset, query.limit);
    }, undefined, query.kind === 'OUTSTANDING_COLLECTIONS' ? { permission: 'accounting.reports.read', write: false } : undefined);
  }
  @Get('targets') targets(@Req() req: Request, @Param('tenantId') tenantId: string) {
    return this.run(req, tenantId, 'distribution.target.read', false, (c, x) => this.service.listTargets(c, x));
  }
  @Get('targets/:id') target(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    return this.run(req, tenantId, 'distribution.target.read', false, (c, x) => this.service.targetDetail(c, x, validateInput(uuidSchema, rawId)));
  }
  @Post('targets') createTarget(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(targetSchema, body);
    return this.run(req, tenantId, 'distribution.target.manage', true, (c, x) => this.service.createTarget(c, x, data), data);
  }
  @Post('targets/:id/action') targetAction(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() body: unknown) {
    const data = validateInput(targetActionSchema, body);
    return this.run(req, tenantId, data.action === 'APPROVE' || data.action === 'REJECT' ? 'distribution.target.approve' : 'distribution.target.manage', true,
      (c, x) => this.service.transitionTarget(c, x, validateInput(uuidSchema, rawId), data.action, data.reason));
  }
  @Get('stock-policies') stockPolicies(@Req() req: Request, @Param('tenantId') tenantId: string) {
    return this.run(req, tenantId, 'distribution.replenishment.read', false, (c, x) => this.service.stockPolicies(c, x));
  }
  @Post('stock-policies') createStockPolicy(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(stockPolicySchema, body);
    return this.run(req, tenantId, 'distribution.replenishment.manage', true, (c, x) => this.service.createStockPolicy(c, x, data), data);
  }
  @Get('stock-policies/:id') stockPolicy(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    return this.run(req, tenantId, 'distribution.replenishment.read', false, (c, x) => this.service.stockPolicyView(c, x, validateInput(uuidSchema, rawId)));
  }
  @Post('stock-policies/:id/suggest') suggestStock(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    return this.run(req, tenantId, 'distribution.replenishment.manage', true, (c, x) => this.service.createReplenishment(c, x, validateInput(uuidSchema, rawId)));
  }
  @Get('replenishments') replenishments(@Req() req: Request, @Param('tenantId') tenantId: string) {
    return this.run(req, tenantId, 'distribution.replenishment.read', false, (c, x) => this.service.replenishments(c, x));
  }
  @Post('replenishments/:id/action') replenishmentAction(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() body: unknown) {
    const data = validateInput(replenishmentActionSchema, body);
    const permission = data.action === 'APPROVE' || data.action === 'REJECT' ? 'distribution.replenishment.approve' :
      data.action === 'CONVERT' ? 'distribution.replenishment.convert' : 'distribution.replenishment.manage';
    return this.run(req, tenantId, permission, true,
      (c, x) => this.service.transitionReplenishment(c, x, validateInput(uuidSchema, rawId), data.action, data.reason),
      undefined, undefined, data.action === 'CONVERT' ? 'purchase.order.create' : undefined);
  }
  @Get('hierarchy/levels') hierarchyLevels(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('organizationId') rawOrganizationId: string) {
    const organizationId = validateInput(uuidSchema, rawOrganizationId);
    return this.run(req, tenantId, 'distribution.hierarchy.read', false, (c, x) => this.service.hierarchyLevels(c, x, organizationId), { organizationId });
  }
  @Post('hierarchy/levels') createHierarchyLevel(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(hierarchyLevelSchema, raw);
    return this.run(req, tenantId, 'distribution.hierarchy.manage', true, (c, x) => this.service.configureHierarchyLevel(c, x, input), { organizationId: input.organizationId });
  }
  @Get('hierarchy/nodes') hierarchyNodes(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('organizationId') rawOrganizationId: string) {
    const organizationId = validateInput(uuidSchema, rawOrganizationId);
    return this.run(req, tenantId, 'distribution.hierarchy.read', false, (c, x) => this.service.hierarchyNodes(c, x, organizationId), { organizationId });
  }
  @Post('hierarchy/nodes') createHierarchyNode(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(hierarchyNodeSchema, raw);
    return this.run(req, tenantId, 'distribution.hierarchy.manage', true, (c, x) => this.service.createHierarchyNode(c, x, input), input);
  }
  @Get('hierarchy/nodes/:id/assignments') hierarchyAssignments(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(req, tenantId, 'distribution.hierarchy.read', false, (c, x) => this.service.hierarchyAssignments(c, x, id));
  }
  @Post('hierarchy/nodes/:id/assignments') assignHierarchyNode(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(hierarchyAssignmentSchema, raw);
    return this.run(req, tenantId, 'distribution.hierarchy.manage', true, (c, x) => this.service.assignHierarchyNode(c, x, id, input));
  }
  @Post('hierarchy/nodes/:id/status') setHierarchyStatus(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(hierarchyStatusSchema, raw);
    return this.run(req, tenantId, 'distribution.hierarchy.manage', true, (c, x) => this.service.setHierarchyStatus(c, x, id, input.status, input.reason));
  }
  @Post('hierarchy/nodes/:id/products') authorizeHierarchyProduct(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(hierarchyProductSchema, raw);
    return this.run(req, tenantId, 'distribution.hierarchy.manage', true, (c, x) => this.service.authorizeHierarchyProduct(c, x, id, input));
  }
  @Get('sales-force/assignments') salesForceAssignments(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('territoryId') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(req, tenantId, 'distribution.visit.read', false, (c, x) => this.service.salesForceAssignments(c, x, id));
  }
  @Post('sales-force/assignments') assignSalesForce(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(salesForceSchema, raw);
    return this.run(req, tenantId, 'distribution.salesforce.manage', true, (c, x) => this.service.assignSalesForce(c, x, input));
  }
  @Get('beat-plans') beatPlans(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('from') rawFrom: string, @Query('to') rawTo: string) {
    const from = validateInput(dateSchema, rawFrom); const to = validateInput(dateSchema, rawTo);
    return this.run(req, tenantId, 'distribution.visit.read', false, (c, x) => this.service.beatPlans(c, x, from, to));
  }
  @Post('beat-plans') createBeatPlan(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(beatPlanSchema, raw);
    return this.run(req, tenantId, 'distribution.visit.manage', true, (c, x) => this.service.createBeatPlan(c, x, input));
  }
  @Get('beat-plans/:id/visits') outletVisits(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(req, tenantId, 'distribution.visit.read', false, (c, x) => this.service.outletVisits(c, x, id));
  }
  @Post('outlet-visits/:id/transition') transitionOutletVisit(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(visitTransitionSchema, raw);
    return this.run(req, tenantId, 'distribution.visit.manage', true, (c, x) => this.service.transitionOutletVisit(c, x, id, input));
  }
  @Post('outlet-visits/:id/review') reviewOutletVisit(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(visitReviewSchema, raw);
    return this.run(req, tenantId, 'distribution.visit.review', true, (c, x) => this.service.reviewOutletVisit(c, x, id, input.notes));
  }
  @Get('attendance') listAttendance(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('from') rawFrom: string, @Query('to') rawTo: string, @Query('userId') rawUserId?: string) {
    const from = validateInput(dateSchema, rawFrom); const to = validateInput(dateSchema, rawTo);
    const userId = rawUserId ? validateInput(uuidSchema, rawUserId) : undefined;
    return this.run(req, tenantId, 'distribution.visit.read', false, (c, x) => this.service.listAttendance(c, x, from, to, userId));
  }
  @Post('attendance/check-in') checkInAttendance(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(attendanceCheckInSchema, raw);
    return this.run(req, tenantId, 'distribution.visit.manage', true, (c, x) => this.service.checkInAttendance(c, x, input), { organizationId: input.organizationId, branchId: input.branchId ?? undefined });
  }
  @Post('attendance/check-out') checkOutAttendance(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(attendanceCheckOutSchema, raw);
    return this.run(req, tenantId, 'distribution.visit.manage', true, (c, x) => this.service.checkOutAttendance(c, x, input));
  }
  @Get('schemes') schemes(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('organizationId') rawOrganizationId: string) {
    const organizationId = validateInput(uuidSchema, rawOrganizationId);
    return this.run(req, tenantId, 'distribution.scheme.read', false, (c, x) => this.service.listSchemes(c, x, organizationId), { organizationId });
  }
  @Post('schemes') createScheme(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(schemeSchema, raw);
    return this.run(req, tenantId, 'distribution.scheme.manage', true, (c, x) => this.service.createScheme(c, x, input), input);
  }
  @Post('schemes/:id/transition') transitionScheme(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(schemeTransitionSchema, raw);
    const permission = input.action === 'APPROVE' ? 'distribution.scheme.approve' : input.action === 'ACTIVATE' || input.action === 'EXPIRE' ? 'distribution.scheme.activate' : 'distribution.scheme.manage';
    return this.run(req, tenantId, permission, true, (c, x) => this.service.transitionScheme(c, x, id, input.action, input.reason));
  }
  @Get('claims') claims(@Req() req: Request, @Param('tenantId') tenantId: string) {
    return this.run(req, tenantId, 'distribution.claim.read', false, (c, x) => this.service.listClaims(c, x));
  }
  @Post('claims') createClaim(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(claimSchema, raw);
    return this.run(req, tenantId, 'distribution.claim.create', true, (c, x) => this.service.createClaim(c, x, input), input);
  }
  @Get('claims/:id') claimDetail(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(req, tenantId, 'distribution.claim.read', false, (c, x) => this.service.claimDetail(c, x, id));
  }
  @Post('claims/:id/transition') reviewClaim(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(claimReviewSchema, raw);
    const permission = ['APPROVE','REJECT'].includes(input.action) ? 'distribution.claim.review' : 'distribution.claim.create';
    return this.run(req, tenantId, permission, true, (c, x) => this.service.reviewClaim(c, x, id, input.action, input.reason, input.approvedAmount));
  }
  @Post('claims/:id/settlements') createClaimSettlement(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(claimSettlementSchema, raw);
    return this.run(req, tenantId, 'distribution.claim.settle', true, (c, x) => this.service.createClaimSettlement(c, x, id, input), undefined, { permission: 'accounting.voucher.create' });
  }
  @Post('claim-settlements/:id/transition') transitionClaimSettlement(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId); const input = validateInput(claimSettlementActionSchema, raw);
    const permission = input.action === 'REVERSE' ? 'distribution.claim.reverse' : 'distribution.claim.settle';
    const accounting = input.action === 'APPROVE'
      ? { permission: 'accounting.journal.approve', admin: true }
      : input.action === 'POST'
        ? { permission: 'accounting.voucher.post', admin: true, event: true }
        : { permission: 'accounting.journal.reverse', admin: true };
    return this.run(req, tenantId, permission, true, (c, x) => this.service.transitionClaimSettlement(c, x, id, input.action, input.reason), undefined, accounting);
  }
  @Get('territories') territories(@Req() req: Request, @Param('tenantId') tenantId: string) { return this.run(req, tenantId, 'distribution.read', false, (c, x) => this.service.listTerritories(c, x)); }
  @Post('territories') createTerritory(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(territorySchema, body); return this.run(req, tenantId, 'distribution.territory.manage', true, (c, x) => this.service.createTerritory(c, x, data), data);
  }
  @Get('routes') routes(@Req() req: Request, @Param('tenantId') tenantId: string) { return this.run(req, tenantId, 'distribution.read', false, (c, x) => this.service.listRoutes(c, x)); }
  @Post('routes') createRoute(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(routeSchema, body); return this.run(req, tenantId, 'distribution.route.manage', true, (c, x) => this.service.createRoute(c, x, data));
  }
  @Get('route-stops') stops(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('routeId') routeId?: string) {
    const id = routeId ? validateInput(uuidSchema, routeId) : undefined; return this.run(req, tenantId, 'distribution.read', false, (c, x) => this.service.listStops(c, x, id));
  }
  @Post('route-stops') addStop(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(stopSchema, body); return this.run(req, tenantId, 'distribution.route.manage', true, (c, x) => this.service.addStop(c, x, data));
  }
  @Get('orders') orders(@Req() req: Request, @Param('tenantId') tenantId: string) { return this.run(req, tenantId, 'distribution.read', false, (c, x) => this.service.listOrders(c, x)); }
  @Post('orders/preview') previewOrder(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(orderSchema, body); return this.run(req, tenantId, 'distribution.order.create', false,
      (c, x) => this.service.createOrder(c, x, data, true), data);
  }
  @Post('orders') createOrder(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(orderSchema, body); return this.run(req, tenantId, 'distribution.order.create', true, (c, x) => this.service.createOrder(c, x, data), data);
  }
  @Post('orders/:id/return') returnOrder(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() body: unknown) {
    const id = validateInput(uuidSchema, rawId); const data = validateInput(returnSchema, body);
    return this.run(req, tenantId, 'distribution.order.dispatch', true, (c, x) => this.service.returnOrder(c, x, id, data));
  }
  @Post('orders/:id/return/complete') completeReturn(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(req, tenantId, 'distribution.order.dispatch', true, (c, x) => this.service.completeReturn(c, x, id));
  }
  @Post('orders/:id/:action') transitionOrder(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Param('action') action: string) {
    const id = validateInput(uuidSchema, rawId); const a = validateInput(z.enum(['SUBMIT','APPROVE','DISPATCH','FULFILL','CANCEL']), action);
    const permission = a === 'APPROVE' ? 'distribution.order.approve' : a === 'DISPATCH' || a === 'FULFILL' ? 'distribution.order.dispatch' : 'distribution.order.create';
    return this.run(req, tenantId, permission, true, (c, x) => this.service.transitionOrder(c, x, id, a, a === 'CANCEL' ? 'Distribution order cancelled by authorized operator' : undefined));
  }
  @Get('collections') collections(@Req() req: Request, @Param('tenantId') tenantId: string) { return this.run(req, tenantId, 'distribution.read', false, (c, x) => this.service.listCollections(c, x)); }
  @Post('collections') createCollection(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = validateInput(collectionSchema, body); return this.run(req, tenantId, 'distribution.collection.create', true, (c, x) => this.service.createCollection(c, x, data), data, { permission: 'accounting.voucher.create' });
  }
  @Post('collections/:id/reverse') reverseCollection(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() body: unknown) {
    const id = validateInput(uuidSchema, rawId); const data = validateInput(reasonSchema, body); return this.run(req, tenantId, 'distribution.collection.reverse', true, (c, x) => this.service.reverseCollection(c, x, id, data.reason), undefined, { permission: 'accounting.journal.reverse', allocation: true });
  }
  @Post('collections/:id/approve') approveCollection(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    return this.run(req, tenantId, 'distribution.collection.create', true, (c, x) => this.service.approveCollection(c, x, validateInput(uuidSchema, rawId)), undefined, { permission: 'accounting.journal.approve', admin: true });
  }
  @Post('collections/:id/post') postCollection(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    return this.run(req, tenantId, 'distribution.collection.create', true, (c, x) => this.service.postCollection(c, x, validateInput(uuidSchema, rawId)), undefined, { permission: 'accounting.voucher.post', admin: true, allocation: true, event: true });
  }
  @Post('collections/:id/allocate') allocateCollection(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() body: unknown) {
    const data = validateInput(allocationSchema, body);
    return this.run(req, tenantId, 'distribution.collection.create', true, (c, x) => this.service.allocateCollection(c, x, validateInput(uuidSchema, rawId), data.invoiceId, data.amount), undefined, { permission: 'accounting.allocation.create' });
  }
}
