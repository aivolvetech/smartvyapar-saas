import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { OnboardingReadinessService } from './onboarding-readiness.service.js';

const bootstrapSchema = z.object({
  organizationId: uuidSchema,
  seedUoms: z.boolean().optional(),
  seedStandardObjects: z.boolean().optional(),
  seedDefaultTaxRates: z.boolean().optional(),
  seedDefaultPriceBook: z.boolean().optional(),
  initializeAccounting: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional()
});

const masterDataImportSchema = z.object({
  entity: z.enum(['PRODUCT', 'CUSTOMER', 'SUPPLIER']),
  mode: z.enum(['VALIDATE', 'COMMIT']),
  csvText: z.string().min(1),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  defaultOrganizationId: uuidSchema.nullable().optional(),
  defaultBranchId: uuidSchema.nullable().optional()
});

const openingStockImportSchema = z.object({
  mode: z.enum(['VALIDATE', 'COMMIT']),
  csvText: z.string().min(1),
  warehouseId: uuidSchema,
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  financialYearId: uuidSchema.nullable().optional(),
  reason: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional()
});

const importEntityParamSchema = z.enum(['PRODUCT', 'CUSTOMER', 'SUPPLIER', 'OPENING_STOCK']);

@Controller('v1/tenants/:id/onboarding')
export class OnboardingReadinessController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(OnboardingReadinessService) private readonly readiness: OnboardingReadinessService
  ) {}

  @Get('readiness')
  async getReadiness(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('organizationId') rawOrgId?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const organizationId = rawOrgId ? validateInput(uuidSchema, rawOrgId) : null;

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      // Readiness is a read-only tenant operation. Import endpoints retain their
      // granular permission, module, scope, license and idempotency controls.
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        targetOrganizationId: organizationId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.readiness.evaluateReadiness(client, ctx, organizationId);
    });
  }

  @Post('bootstrap')
  async bootstrap(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(bootstrapSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.organization',
        targetOrganizationId: data.organizationId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.readiness.bootstrapOperationalDefaults(client, ctx, data);
    });
  }

  @Get('import-templates/:entity')
  async getTemplate(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('entity') rawEntity: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const entity = validateInput(importEntityParamSchema, rawEntity.toUpperCase());

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const policy =
        entity === 'OPENING_STOCK'
          ? {
              category: 'COMMERCIAL_MODULE' as const,
              featureCode: 'inventory',
              moduleCode: 'inventory',
              requireModuleImplemented: true,
              requiredPermission: 'inventory.read',
              write: false,
              admin: false
            }
          : entity === 'PRODUCT'
            ? {
                category: 'COMMERCIAL_MODULE' as const,
                featureCode: 'product_catalog',
                moduleCode: 'product_catalog',
                requireModuleImplemented: true,
                requiredPermission: 'products.read',
                write: false,
                admin: false
              }
            : entity === 'CUSTOMER'
              ? {
                  category: 'COMMERCIAL_MODULE' as const,
                  featureCode: 'customer_management',
                  moduleCode: 'customer_management',
                  requireModuleImplemented: true,
                  requiredPermission: 'customers.read',
                  write: false,
                  admin: false
                }
              : {
                  category: 'COMMERCIAL_MODULE' as const,
                  featureCode: 'supplier_management',
                  moduleCode: 'supplier_management',
                  requireModuleImplemented: true,
                  requiredPermission: 'suppliers.read',
                  write: false,
                  admin: false
                };

      await verifyTenantContext(client, identity, tenantId, {
        ...policy,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.readiness.getCsvTemplate(entity);
    });
  }

  @Post('imports/master-data')
  async importMasterData(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(masterDataImportSchema, body);

    const policyMap = {
      PRODUCT: { featureCode: 'product_catalog', requiredPermission: 'products.create' },
      CUSTOMER: { featureCode: 'customer_management', requiredPermission: 'customers.create' },
      SUPPLIER: { featureCode: 'supplier_management', requiredPermission: 'suppliers.create' }
    } as const;
    const target = policyMap[data.entity];

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: target.featureCode,
        moduleCode: target.featureCode,
        requireModuleImplemented: true,
        requiredPermission: target.requiredPermission,
        write: data.mode === 'COMMIT',
        admin: false,
        targetOrganizationId: data.defaultOrganizationId ?? null,
        targetBranchId: data.entity === 'PRODUCT' ? null : data.defaultBranchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.readiness.importMasterDataCsv(client, ctx, { ...data, defaultBranchId: data.entity === 'PRODUCT' ? null : data.defaultBranchId }, (featureCode, requiredPermission, write) =>
        verifyTenantContext(client, identity, tenantId, {
          category: 'COMMERCIAL_MODULE', featureCode, moduleCode: featureCode,
          requireModuleImplemented: true, requiredPermission, write, admin: false,
          targetOrganizationId: data.defaultOrganizationId ?? null,
          declaredChannel: extractDeclaredChannel(req)
        }));
    });
  }

  @Post('imports/opening-stock')
  async importOpeningStock(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(openingStockImportSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission:
          data.mode === 'COMMIT' ? 'inventory.opening.post' : 'inventory.transaction.create',
        write: data.mode === 'COMMIT',
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.readiness.importOpeningStockCsv(client, ctx, data);
    });
  }
}
