import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { OnboardingService, type CsvImportInput, type OnboardingEntity, type OpeningStockRow } from './onboarding.service.js';

const bootstrapSchema = z.object({
  organization: z.object({ code: z.string().trim().regex(/^[A-Z0-9_-]{2,32}$/), name: z.string().trim().min(1).max(160), legalName: z.string().trim().min(1).max(200), taxId: z.string().trim().max(40).optional() }).strict(),
  branch: z.object({ code: z.string().trim().regex(/^[A-Z0-9_-]{2,32}$/), name: z.string().trim().min(1).max(160) }).strict(),
  warehouse: z.object({ code: z.string().trim().regex(/^[A-Z0-9_-]{2,32}$/), name: z.string().trim().min(1).max(160) }).strict(),
  financialYear: z.object({ code: z.string().trim().min(2).max(32), startsOn: z.iso.date(), endsOn: z.iso.date() }).strict(),
  initializeAccounting: z.boolean().optional()
}).strict();

const csvSchema = z.object({
  sourceName: z.string().trim().min(1).max(180),
  contentBase64: z.string().min(1),
  dryRunOperationId: z.uuid().optional(),
  options: z.object({ organizationId: z.uuid().optional(), branchId: z.uuid().nullable().optional(), duplicatePolicy: z.enum(['REJECT', 'UPDATE_EXISTING']).optional() }).strict().optional()
}).strict();

const stockSchema = z.object({
  dryRunOperationId: z.uuid().optional(),
  rows: z.array(z.object({
    warehouseId: z.uuid(), locationId: z.uuid().nullable().optional(), financialYearId: z.uuid(), productId: z.uuid(), inputUomId: z.uuid(),
    organizationId: z.uuid().nullable().optional(), branchId: z.uuid().nullable().optional(), effectiveDate: z.iso.date(), quantity: z.string().regex(/^\d+(\.\d{1,12})?$/), unitCost: z.string().regex(/^\d+(\.\d{1,4})?$/), batchNumber: z.string().trim().max(80).optional(), expiryDate: z.iso.date().optional(), referenceNumber: z.string().trim().max(80).optional()
  }).strict()).min(1).max(5000)
}).strict();

const operationKey = (req: Request): string => {
  const key = req.header('Idempotency-Key')?.trim();
  if (!key || key.length > 128 || !/^[\x21-\x7e]+$/.test(key)) throw new BadRequestException('Idempotency-Key header is required');
  return key;
};

@ApiTags('Tenant Onboarding & Business Readiness')
@ApiBearerAuth()
@Controller('v1/tenants/:tenantId/onboarding')
export class OnboardingController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OnboardingService) private readonly service: OnboardingService
  ) {}

  private async readContext(req: Request, tenantId: string) {
    const identity = await this.auth.verifyRequest(req);
    const t = validateInput(uuidSchema, tenantId);
    return { identity, t };
  }

  private requireMfa(identity: { aal: string }) {
    if (identity.aal !== 'aal2') throw new ForbiddenException('MFA_REQUIRED');
  }

  @Get('readiness')
  @ApiOperation({ summary: 'Evaluate tenant go-live readiness' })
  async readiness(@Req() req: Request, @Param('tenantId') tenantId: string) {
    const { identity, t } = await this.readContext(req, tenantId);
    return this.db.withTenant(identity.id, t, async (client) => {
      await verifyTenantContext(client, identity, t, { category: 'CORE_TENANT', requiredPermission: 'core.context.read', write: false, admin: false, declaredChannel: extractDeclaredChannel(req) });
      return this.service.readiness(client, t);
    });
  }

  @Get('checklist')
  @ApiOperation({ summary: 'Return the ordered onboarding checklist' })
  async checklist(@Req() req: Request, @Param('tenantId') tenantId: string) {
    const result = await this.readiness(req, tenantId) as { checks: Array<{ code: string; summary: string; status: string; severity: string; action: string }>; evaluatedAt: string };
    return { items: result.checks.map((check) => ({ key: check.code, label: check.summary, status: check.status, blocking: check.severity === 'REQUIRED' && check.status !== 'PASS', completedAt: check.status === 'PASS' ? result.evaluatedAt : null, nextAction: check.action })) };
  }

  @Post('bootstrap')
  @ApiOperation({ summary: 'Idempotently bootstrap organization, branch, warehouse, financial year and accounting' })
  async bootstrap(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const { identity, t } = await this.readContext(req, tenantId);
    const data = bootstrapSchema.parse(body);
    const key = operationKey(req);
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'CORE_ADMIN', requiredPermission: 'admin.organization', write: true, admin: true, declaredChannel: extractDeclaredChannel(req) });
      return this.service.bootstrap(client, t, ctx, data, key);
    });
  }

  @Get('operations/:operationId')
  async operation(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('operationId') operationId: string) {
    const { identity, t } = await this.readContext(req, tenantId);
    const id = validateInput(uuidSchema, operationId);
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'CORE_TENANT', requiredPermission: 'core.context.read', write: false, admin: false, declaredChannel: extractDeclaredChannel(req) });
      const operation = await this.service.getOperation(client, t, id);
      if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && operation.created_by !== ctx.userId) throw new ForbiddenException('Operation access denied');
      return { operationId: operation.id, status: operation.status, totalRows: operation.total_rows, validRows: operation.valid_rows, invalidRows: operation.invalid_rows, result: operation.result_json, errors: operation.error_json, createdAt: operation.created_at, updatedAt: operation.updated_at, completedAt: operation.completed_at };
    });
  }

  @Post('operations/:operationId/retry')
  async retry(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('operationId') operationId: string) {
    const { identity, t } = await this.readContext(req, tenantId);
    const id = validateInput(uuidSchema, operationId);
    const key = operationKey(req);
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'CORE_ADMIN', requiredPermission: 'admin.organization', write: true, admin: true, declaredChannel: extractDeclaredChannel(req) });
      return this.service.retryOperation(client, t, ctx, id, key);
    });
  }

  @Post('imports/:entity/dry-run')
  async importDryRun(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('entity') rawEntity: string, @Body() body: unknown) {
    const entity = this.entity(rawEntity); const data = csvSchema.parse(body); const { identity, t } = await this.readContext(req, tenantId);
    const permission = entity === 'products' ? 'products.create' : entity === 'customers' ? 'customers.create' : 'suppliers.create';
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'COMMERCIAL_MODULE', featureCode: entity === 'products' ? 'product_catalog' : entity === 'customers' ? 'customer_management' : 'supplier_management', moduleCode: entity === 'products' ? 'product_catalog' : entity === 'customers' ? 'customer_management' : 'supplier_management', requireModuleImplemented: true, requiredPermission: permission, write: false, admin: false, targetOrganizationId: data.options?.organizationId ?? null, targetBranchId: data.options?.branchId ?? null, declaredChannel: extractDeclaredChannel(req) });
      return this.service.dryRunImport(client, t, ctx, entity, data as CsvImportInput, operationKey(req));
    });
  }

  @Post('imports/:entity/commit')
  async importCommit(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('entity') rawEntity: string, @Body() body: unknown) {
    const entity = this.entity(rawEntity); const data = csvSchema.parse(body);
    if (!data.dryRunOperationId) throw new BadRequestException('dryRunOperationId is required');
    const { identity, t } = await this.readContext(req, tenantId); this.requireMfa(identity);
    const permission = entity === 'products' ? 'products.create' : entity === 'customers' ? 'customers.create' : 'suppliers.create';
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'COMMERCIAL_MODULE', featureCode: entity === 'products' ? 'product_catalog' : entity === 'customers' ? 'customer_management' : 'supplier_management', moduleCode: entity === 'products' ? 'product_catalog' : entity === 'customers' ? 'customer_management' : 'supplier_management', requireModuleImplemented: true, requiredPermission: permission, write: true, admin: false, targetOrganizationId: data.options?.organizationId ?? null, targetBranchId: data.options?.branchId ?? null, declaredChannel: extractDeclaredChannel(req) });
      return this.service.commitImport(client, t, ctx, entity, data as CsvImportInput & { dryRunOperationId: string }, operationKey(req));
    });
  }

  @Post('opening-stock/dry-run')
  async stockDryRun(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = stockSchema.parse(body); const { identity, t } = await this.readContext(req, tenantId);
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'COMMERCIAL_MODULE', featureCode: 'inventory', moduleCode: 'inventory', requireModuleImplemented: true, requiredPermission: 'inventory.read', write: false, admin: false, targetWarehouseId: data.rows[0]?.warehouseId, declaredChannel: extractDeclaredChannel(req) });
      return this.service.dryRunOpeningStock(client, t, ctx, data.rows as OpeningStockRow[], operationKey(req));
    });
  }

  @Post('opening-stock/commit')
  async stockCommit(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const data = stockSchema.parse(body); const { identity, t } = await this.readContext(req, tenantId); this.requireMfa(identity);
    if (!data.dryRunOperationId) throw new BadRequestException('dryRunOperationId is required');
    const dryRunId = data.dryRunOperationId;
    return this.db.withTenant(identity.id, t, async (client) => {
      const ctx = await verifyTenantContext(client, identity, t, { category: 'COMMERCIAL_MODULE', featureCode: 'inventory', moduleCode: 'inventory', requireModuleImplemented: true, requiredPermission: 'inventory.transaction.create', write: true, admin: false, targetWarehouseId: data.rows[0]?.warehouseId, declaredChannel: extractDeclaredChannel(req) });
      if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.effectivePermissions.includes('inventory.post')) throw new ForbiddenException('Missing permission: inventory.post');
      return this.service.commitOpeningStock(client, t, ctx, data.rows as OpeningStockRow[], dryRunId!, operationKey(req));
    });
  }

  private entity(raw: string): OnboardingEntity {
    if (raw === 'products' || raw === 'customers' || raw === 'suppliers') return raw;
    throw new BadRequestException('Unsupported import entity');
  }
}
