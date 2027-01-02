import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { verifyPlatformOperator } from '../platform/platform-guard.helper.js';
import { SmartImportService, type SmartImportEntity } from './smart-import.service.js';
import { VyaparAiService } from './vyapar-ai.service.js';

const smartEntityEnum = z.enum([
  'UNIT_OF_MEASURE',
  'CATEGORY',
  'BRAND',
  'TAX_RATE',
  'PRODUCT',
  'CUSTOMER',
  'SUPPLIER',
  'CUSTOMER_ADDRESS',
  'SUPPLIER_PRODUCT',
  'PRICE_BOOK',
  'OPENING_STOCK',
  'OPENING_CUSTOMER_BALANCE',
  'OPENING_SUPPLIER_BALANCE',
  'DISTRIBUTION_MASTER'
]);

const wizardUpdateSchema = z.object({
  businessType: z.enum(['RETAILER', 'WHOLESALER', 'DISTRIBUTOR', 'MANUFACTURER', 'TRADING']).optional(),
  currentStepKey: z.string().trim().min(1).max(80).optional(),
  skipStepKey: z.string().trim().min(1).max(80).optional()
});

const previewSchema = z.object({
  entity: smartEntityEnum,
  sourceFormat: z.enum(['CSV', 'XLSX']),
  csvText: z.string().optional(),
  xlsxBase64: z.string().optional(),
  sheetName: z.string().trim().max(120).optional()
});

const executeImportSchema = z.object({
  entity: smartEntityEnum,
  mode: z.enum(['VALIDATE', 'COMMIT']),
  sourceFormat: z.enum(['CSV', 'XLSX']),
  fileName: z.string().trim().max(180).optional(),
  sheetName: z.string().trim().max(120).optional(),
  csvText: z.string().optional(),
  xlsxBase64: z.string().optional(),
  duplicatePolicy: z.enum(['CREATE_ONLY', 'UPDATE_EXISTING', 'SKIP_EXISTING']).optional(),
  columnMapping: z.record(z.string(), z.string()).optional(),
  defaultOrganizationId: uuidSchema.nullable().optional(),
  defaultBranchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional()
});

const resolveDependenciesSchema = z.object({
  categories: z.array(z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120) })).optional(),
  brands: z.array(z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120) })).optional(),
  units: z.array(z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120) })).optional()
});

const practiceRecordSchema = z.object({
  exerciseKey: z.string().trim().min(1).max(80),
  samplePayload: z.record(z.string(), z.unknown()).optional()
});

const pageContextSchema = z
  .object({
    activeRoute: z.string().trim().max(120).optional(),
    activeModule: z.string().trim().max(60).optional(),
    financialYearCode: z.string().trim().max(32).nullable().optional(),
    selectedRecord: z
      .object({
        entityType: z.string().trim().max(48),
        id: z.string().trim().max(64),
        label: z.string().trim().max(120).optional()
      })
      .nullable()
      .optional(),
    validationErrors: z.array(z.string().max(240)).max(10).optional(),
    formFieldsSummary: z.record(z.string().max(48), z.string().max(160)).optional()
  })
  .nullable()
  .optional();

const askAiSchema = z.object({
  question: z.string().trim().min(1).max(1000),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  routeContext: z.string().trim().max(120).optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  conversationId: uuidSchema.nullable().optional(),
  requestedTool: z.string().trim().max(80).optional(),
  requestedToolArgs: z.record(z.string(), z.unknown()).optional(),
  pageContext: pageContextSchema
});

const diagnoseSchema = z.object({
  symptom: z.string().trim().min(1).max(1000),
  errorCode: z.string().trim().max(80).nullable().optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  pageContext: pageContextSchema
});

const kbUpsertSchema = z.object({
  title: z.string().trim().min(1).max(200),
  category: z.enum(['POLICY', 'SOP', 'PROCESS', 'PRODUCT_DOC', 'TRAINING', 'FAQ', 'GLOSSARY', 'CUSTOM_OBJECT_GUIDE']),
  sourceFormat: z.enum(['TEXT', 'MARKDOWN', 'CSV', 'XLSX', 'DOCX', 'PDF']),
  textContent: z.string().max(750_000).optional(),
  fileBase64: z.string().max(1_100_000).optional(),
  summary: z.string().trim().max(300).optional()
});

const feedbackSchema = z.object({
  conversationId: uuidSchema,
  messageId: uuidSchema,
  rating: z.enum(['HELPFUL', 'NOT_HELPFUL']),
  category: z.enum(['ACCURACY', 'SAFETY', 'CLARITY', 'ACTION', 'GUIDANCE', 'OTHER']).optional(),
  comment: z.string().trim().max(1000).optional()
});

const platformAiConfigSchema = z.object({
  aiEnabled: z.boolean(),
  biEnabled: z.boolean().optional(),
  actionAgentEnabled: z.boolean().optional(),
  multiStepWorkflowEnabled: z.boolean().optional(),
  allowedActionCategories: z.array(z.string().trim().min(1).max(40)).optional(),
  restrictedActionCategories: z.array(z.string().trim().min(1).max(40)).optional(),
  maxWorkflowSteps: z.number().int().min(1).max(20).optional(),
  maxBulkActionSize: z.number().int().min(1).max(200).optional(),
  dailyActionLimit: z.number().int().min(0).max(5000).optional(),
  providerMode: z.enum(['DETERMINISTIC', 'OPENAI_COMPATIBLE', 'GEMINI', 'DISABLED']),
  monthlyRequestQuota: z.number().int().min(0).max(1000000).optional(),
  dailyRateLimit: z.number().int().min(0).max(10000).optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  providerModel: z.string().trim().max(120).nullable().optional(),
  allowExternalDataSharing: z.boolean().optional(),
  concurrentLimit: z.number().int().min(1).max(20).optional(),
  inputCostPer1kUsd: z.string().regex(/^\d{1,6}(\.\d{1,6})?$/).optional(),
  outputCostPer1kUsd: z.string().regex(/^\d{1,6}(\.\d{1,6})?$/).optional()
});

const actionPreviewSchema = z.object({
  actionId: z.string().trim().min(3).max(120),
  rawInput: z.record(z.string(), z.unknown()).default({}),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  conversationId: uuidSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional()
});

const actionConfirmSchema = z.object({
  confirmationToken: z.string().trim().min(10).max(200),
  payloadHash: z.string().trim().length(64),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional()
});

const workflowPreviewSchema = z.object({
  title: z.string().trim().min(1).max(180),
  goalSummary: z.string().trim().min(1).max(500),
  steps: z.array(
    z.object({
      actionId: z.string().trim().min(3).max(120),
      title: z.string().trim().max(180).optional(),
      rawInput: z.record(z.string(), z.unknown()).default({}),
      dependsOnStepNumbers: z.array(z.number().int().min(1)).optional(),
      inputBindings: z
        .record(
          z.string(),
          z.object({
            fromStepNumber: z.number().int().min(1),
            field: z.string().trim().min(1).max(80)
          })
        )
        .optional()
    })
  ).min(1).max(20),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  conversationId: uuidSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional()
});

@Controller()
export class SmartImportAiController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(SmartImportService) private readonly smartImport: SmartImportService,
    @Inject(VyaparAiService) private readonly vyaparAi: VyaparAiService
  ) {}

  @Get('v1/tenants/:id/m11/wizard')
  async getWizard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('organizationId') rawOrgId?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const orgId = rawOrgId ? validateInput(uuidSchema, rawOrgId) : null;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        targetOrganizationId: orgId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getWizardState(client, ctx, orgId);
    });
  }

  @Patch('v1/tenants/:id/m11/wizard')
  async updateWizard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(wizardUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'core.preference.write',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.updateWizardState(client, ctx, data);
    });
  }

  @Get('v1/tenants/:id/m11/smart-import/templates/:entity')
  async getSmartTemplate(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('entity') rawEntity: string,
    @Query('format') format: 'CSV' | 'XLSX' = 'CSV',
    @Query('filled') filled = 'true'
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const entity = validateInput(smartEntityEnum, rawEntity) as SmartImportEntity;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.smartImport.getTemplate(entity, format === 'XLSX' ? 'XLSX' : 'CSV', filled !== 'false');
    });
  }

  @Post('v1/tenants/:id/m11/smart-import/preview')
  async previewSmartImport(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(previewSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.smartImport.previewUpload(data);
    });
  }

  @Post('v1/tenants/:id/m11/smart-import/resolve-dependencies')
  async resolveMissingDependencies(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(resolveDependenciesSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'master_data.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.smartImport.resolveMissingDependencies(client, ctx, data);
    });
  }

  @Post('v1/tenants/:id/m11/smart-import/execute')
  async executeSmartImport(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(executeImportSchema, body);

    const isUpdate = data.duplicatePolicy === 'UPDATE_EXISTING';
    const permissionMap: Record<string, { featureCode: string; perm: string }> = {
      UNIT_OF_MEASURE: { featureCode: 'product_catalog', perm: isUpdate ? 'master_data.update' : 'master_data.create' },
      CATEGORY: { featureCode: 'product_catalog', perm: isUpdate ? 'master_data.update' : 'master_data.create' },
      BRAND: { featureCode: 'product_catalog', perm: isUpdate ? 'master_data.update' : 'master_data.create' },
      TAX_RATE: { featureCode: 'tax_configuration', perm: isUpdate ? 'tax.update' : 'tax.create' },
      PRODUCT: { featureCode: 'product_catalog', perm: isUpdate ? 'products.update' : 'products.create' },
      CUSTOMER: { featureCode: 'customer_management', perm: isUpdate ? 'customers.update' : 'customers.create' },
      CUSTOMER_ADDRESS: { featureCode: 'customer_management', perm: isUpdate ? 'customers.update' : 'customers.create' },
      SUPPLIER: { featureCode: 'supplier_management', perm: isUpdate ? 'suppliers.update' : 'suppliers.create' },
      SUPPLIER_PRODUCT: { featureCode: 'supplier_management', perm: isUpdate ? 'suppliers.update' : 'suppliers.create' },
      PRICE_BOOK: { featureCode: 'pricing_management', perm: isUpdate ? 'pricing.update' : 'pricing.create' },
      OPENING_STOCK: { featureCode: 'inventory', perm: data.mode === 'COMMIT' ? 'inventory.opening.post' : 'inventory.transaction.create' },
      OPENING_CUSTOMER_BALANCE: { featureCode: 'accounting', perm: 'accounting.journal.post' },
      OPENING_SUPPLIER_BALANCE: { featureCode: 'accounting', perm: 'accounting.journal.post' },
      DISTRIBUTION_MASTER: { featureCode: 'distribution_management', perm: isUpdate ? 'distribution.route.manage' : 'distribution.territory.manage' }
    };
    const policy = permissionMap[data.entity]!;

    try {
      return await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
        const ctx = await verifyTenantContext(client, identity, tenantId, {
          category: 'COMMERCIAL_MODULE',
          featureCode: policy.featureCode,
          moduleCode: policy.featureCode,
          requireModuleImplemented: true,
          requiredPermission: policy.perm,
          write: data.mode === 'COMMIT',
          admin: false,
          targetOrganizationId: data.defaultOrganizationId ?? null,
          targetBranchId: data.defaultBranchId ?? null,
          targetWarehouseId: data.warehouseId ?? null,
          declaredChannel: extractDeclaredChannel(req)
        });
        return this.smartImport.executeImport(client, ctx, data);
      });
    } catch (err: unknown) {
      const resp = (err as { getResponse?: () => unknown })?.getResponse?.() as
        | { jobId?: string; errors?: unknown[]; rejectedRowsCsv?: string | null }
        | undefined;
      if (data.mode === 'COMMIT' && resp && Array.isArray(resp.errors)) {
        await this.databaseService
          .withTenant(identity.id, tenantId, async (auditClient) => {
            await auditClient.query(
              `INSERT INTO sv_data.import_job (
                 tenant_id, entity_type, source_format, file_name, sheet_name, mode, duplicate_policy,
                 total_rows, valid_count, error_count, created_count, updated_count, skipped_count,
                 status, idempotency_key, column_mapping_json, errors_json, rejected_rows_csv, created_by
               ) VALUES ($1,$2,$3,$4,$5,'COMMIT',$6,$7,0,$8,0,0,0,'FAILED',$9,$10::jsonb,$11::jsonb,$12,$13)`,
              [
                tenantId,
                data.entity,
                data.sourceFormat,
                data.fileName || `import.${data.sourceFormat.toLowerCase()}`,
                data.sheetName ?? null,
                data.duplicatePolicy ?? 'CREATE_ONLY',
                resp.errors!.length,
                resp.errors!.length,
                data.idempotencyKey ?? null,
                JSON.stringify(data.columnMapping ?? {}),
                JSON.stringify(resp.errors),
                resp.rejectedRowsCsv ?? null,
                identity.id
              ]
            );
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  @Get('v1/tenants/:id/m11/smart-import/history')
  async listImportHistory(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.smartImport.listImportHistory(client, tenantId);
    });
  }

  @Get('v1/tenants/:id/m11/smart-import/history/:jobId')
  async getImportJob(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('jobId') rawJobId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const jobId = validateInput(uuidSchema, rawJobId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.smartImport.getImportJobDetail(client, tenantId, jobId);
    });
  }

  @Get('v1/tenants/:id/m11/tours')
  async getTours(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getTours();
    });
  }

  @Get('v1/tenants/:id/m11/help')
  async getHelp(@Req() req: Request, @Param('id') rawId: string, @Query('q') search?: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getHelpTopics(search);
    });
  }

  @Get('v1/tenants/:id/m11/practice')
  async getPractice(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getPracticeState(client, ctx);
    });
  }

  @Post('v1/tenants/:id/m11/practice/reset')
  async resetPractice(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'core.preference.write',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.seedPracticeDemo(client, ctx, true);
    });
  }

  @Post('v1/tenants/:id/m11/practice/exercise')
  async recordPracticeExercise(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(practiceRecordSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'core.preference.write',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.recordPracticeExercise(client, ctx, data);
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/ask')
  async askVyaparAi(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(askAiSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.askAssistant(client, ctx, { ...data, actorAal: identity.aal });
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/provider-status')
  async getAiProviderStatus(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getProviderStatus(client, ctx);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/conversations')
  async listAiConversations(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.listConversations(client, ctx);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/conversations/:conversationId')
  async getAiConversationMessages(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('conversationId') rawConvId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const conversationId = validateInput(uuidSchema, rawConvId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getConversationMessages(client, ctx, conversationId);
    });
  }

  @Delete('v1/tenants/:id/m11/vyapar-ai/conversations/:conversationId')
  async deleteAiConversation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('conversationId') rawConvId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const conversationId = validateInput(uuidSchema, rawConvId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.deleteConversation(client, ctx, conversationId);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/actions/capabilities')
  async listActionCapabilities(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.listActionCapabilities(client, ctx);
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/actions/preview')
  async previewAiAction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(actionPreviewSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'ai.action.use',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.previewAction(client, ctx, { ...data, actorAal: identity.aal });
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/actions/:planId/confirm')
  async confirmAiAction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('planId') rawPlanId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const planId = validateInput(uuidSchema, rawPlanId);
    const data = validateInput(actionConfirmSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.action.use',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.confirmAction(client, ctx, planId, { ...data, actorAal: identity.aal });
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/actions/:planId/cancel')
  async cancelAiAction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('planId') rawPlanId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const planId = validateInput(uuidSchema, rawPlanId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.action.use',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.cancelAction(client, ctx, planId);
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/workflows/preview')
  async previewAiWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(workflowPreviewSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'ai.workflow.execute',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.previewWorkflow(client, ctx, { ...data, actorAal: identity.aal });
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/confirm')
  async confirmAiWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWorkflowId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWorkflowId);
    const data = validateInput(actionConfirmSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.workflow.execute',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.confirmWorkflow(client, ctx, workflowId, { ...data, actorAal: identity.aal });
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/cancel')
  async cancelAiWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWorkflowId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWorkflowId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.workflow.execute',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.cancelWorkflow(client, ctx, workflowId);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/actions/history')
  async listAiActionHistory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('limit') rawLimit?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const limit = rawLimit ? Math.min(100, Math.max(1, Number(rawLimit) || 50)) : 50;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.listActionHistory(client, ctx, limit);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/system-knowledge')
  async searchAiSystemKnowledge(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('q') q?: string,
    @Query('route') route?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.searchSystemKnowledgeCatalog(q ?? '', route ?? null);
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/diagnose')
  async diagnoseAiIssue(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(diagnoseSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'ai.diagnostics.read',
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.diagnoseSystemIssue(client, ctx, data);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/recommendations')
  async getAiRecommendations(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('organizationId') rawOrgId?: string,
    @Query('warehouseId') rawWhId?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const organizationId = rawOrgId ? validateInput(uuidSchema, rawOrgId) : null;
    const warehouseId = rawWhId ? validateInput(uuidSchema, rawWhId) : null;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'ai.recommendations.read',
        targetOrganizationId: organizationId,
        targetWarehouseId: warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.getProactiveRecommendations(client, ctx, organizationId, warehouseId);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/knowledge')
  async listAiKnowledgeDocuments(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('includeArchived') includeArchived?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'ai.knowledge.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.listKnowledgeDocuments(client, ctx.tenantId, includeArchived === 'true');
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/knowledge')
  async upsertAiKnowledgeDocument(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(kbUpsertSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.knowledge.manage',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.upsertKnowledgeDocument(client, ctx, data);
    });
  }

  @Delete('v1/tenants/:id/m11/vyapar-ai/knowledge/:docId')
  async deleteAiKnowledgeDocument(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('docId') rawDocId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const docId = validateInput(uuidSchema, rawDocId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'ai.knowledge.manage',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.deleteKnowledgeDocument(client, ctx.tenantId, docId);
    });
  }

  @Post('v1/tenants/:id/m11/vyapar-ai/feedback')
  async submitAiFeedback(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(feedbackSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: true,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.recordFeedback(client, ctx, data);
    });
  }

  @Get('v1/tenants/:id/m11/vyapar-ai/tools')
  async listAiTools(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.vyaparAi.listUnifiedToolRegistry(client, ctx);
    });
  }

  @Get('v1/platform/tenants/:id/ai-config')
  async getPlatformAiConfig(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      return this.vyaparAi.getPlatformAiConfig(client, tenantId);
    });
  }

  @Patch('v1/platform/tenants/:id/ai-config')
  async updatePlatformAiConfig(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(platformAiConfigSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      return this.vyaparAi.updatePlatformAiConfig(client, tenantId, identity.id, data);
    });
  }
}
