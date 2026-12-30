/* eslint-disable @typescript-eslint/no-explicit-any */
import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  VyaparAiActionCapabilityDto,
  VyaparAiActionCategory,
  VyaparAiActionPreviewDto,
  VyaparAiLanguage
} from '@sv/shared-types';
import { AccountingService } from '../accounting/accounting.service.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { DistributionService } from '../distribution/distribution.service.js';
import { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import { DynamicRecordsService } from '../customization/dynamic-records.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import { PricingService } from '../master-data/pricing.service.js';
import { PurchaseOrderService } from '../purchase/purchase-order.service.js';
import { PurchasePostingService } from '../purchase/purchase-posting.service.js';
import { PurchaseReceiptService } from '../purchase/purchase-receipt.service.js';
import { SalesDocumentService } from '../sales/sales-document.service.js';
import { SalesPostingService } from '../sales/sales-posting.service.js';
import { SalesSettlementService } from '../sales/sales-settlement.service.js';
import { OnboardingReadinessService } from './onboarding-readiness.service.js';
import { SmartImportService } from './smart-import.service.js';
import { buildAdminAccountingDistCustomActionDefinitions } from './action-admin-accounting-dist-custom-handlers.helper.js';
import { buildExtendedDomainActionDefinitions } from './action-extended-domain-handlers.helper.js';
import { buildInventoryAccountingDistActionDefinitions } from './action-inventory-accounting-dist-handlers.helper.js';
import { buildMasterOrgActionDefinitions } from './action-master-org-handlers.helper.js';
import { buildSalesPurchaseActionDefinitions } from './action-sales-purchase-handlers.helper.js';
import {
  DEFERRED_OR_UNAVAILABLE_ACTIONS,
  type ActionExecutionResult,
  type ActionRuntimeContext,
  type ActionValidationResult,
  type BusinessActionDefinition
} from './action-registry.types.js';
import type { TenantAiConfigRecord } from './ai-provider-adapter.service.js';

@Injectable()
export class BusinessActionRegistryService {
  private readonly definitions: Map<string, BusinessActionDefinition<any>>;

  constructor(
    @Inject(MasterDataCatalogService) catalog: MasterDataCatalogService,
    @Inject(MasterDataPartyService) party: MasterDataPartyService,
    @Inject(PricingService) pricing: PricingService,
    @Inject(OnboardingReadinessService) onboarding: OnboardingReadinessService,
    @Inject(SmartImportService) smartImport: SmartImportService,
    @Inject(DynamicRecordsService) dynamicRecords: DynamicRecordsService,
    @Inject(SalesDocumentService) salesDocs: SalesDocumentService,
    @Inject(SalesPostingService) salesPosting: SalesPostingService,
    @Inject(SalesSettlementService) salesSettlement: SalesSettlementService,
    @Inject(PurchaseOrderService) purchaseOrders: PurchaseOrderService,
    @Inject(PurchaseReceiptService) purchaseReceipts: PurchaseReceiptService,
    @Inject(PurchasePostingService) purchasePosting: PurchasePostingService,
    @Inject(InventoryTransactionService) inventoryTx: InventoryTransactionService,
    @Inject(InventoryOperationsService) inventoryOps: InventoryOperationsService,
    @Inject(AccountingService) accounting: AccountingService,
    @Inject(DistributionService) distribution: DistributionService
  ) {
    const all = [
      ...buildMasterOrgActionDefinitions({ catalog, party, onboarding }),
      ...buildSalesPurchaseActionDefinitions({
        salesDocs,
        salesPosting,
        salesSettlement,
        purchaseOrders,
        purchaseReceipts,
        purchasePosting
      }),
      ...buildInventoryAccountingDistActionDefinitions({
        inventoryTx,
        inventoryOps,
        accounting,
        distribution
      }),
      ...buildExtendedDomainActionDefinitions({
        catalog,
        party,
        pricing,
        salesDocs,
        salesPosting,
        salesSettlement,
        purchaseOrders,
        purchasePosting,
        inventoryTx,
        inventoryOps
      }),
      ...buildAdminAccountingDistCustomActionDefinitions({
        accounting,
        distribution,
        dynamicRecords,
        smartImport
      })
    ];
    this.definitions = new Map(all.map((def) => [def.actionId, def]));
  }

  getDefinition(actionId: string): BusinessActionDefinition<any> {
    const def = this.definitions.get(actionId);
    if (!def) {
      const deferred = DEFERRED_OR_UNAVAILABLE_ACTIONS.find((item) => item.capability === actionId);
      if (deferred) {
        throw new ForbiddenException(`${deferred.capability} is ${deferred.status}: ${deferred.reason}`);
      }
      throw new NotFoundException(`Unknown AI business action: ${actionId}`);
    }
    return def;
  }

  hasAction(actionId: string): boolean {
    return this.definitions.has(actionId);
  }

  listAllDefinitions(): BusinessActionDefinition<any>[] {
    return [...this.definitions.values()];
  }

  listDeferredCapabilities() {
    return DEFERRED_OR_UNAVAILABLE_ACTIONS;
  }

  isPermissionGranted(ctx: VerifiedTenantContext, requiredPermissions: string[]): boolean {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return true;
    return requiredPermissions.every((perm) => ctx.effectivePermissions.includes(perm));
  }

  isModuleAuthorized(ctx: VerifiedTenantContext, def: BusinessActionDefinition<any>): boolean {
    if (!def.requiredModule || ctx.allowedModules.length === 0 || ctx.allowedModules.includes('*')) {
      return true;
    }
    const moduleAliases: Record<string, string[]> = {
      master_data: ['master_data', 'product_catalog', 'products', 'customers', 'suppliers'],
      sales: ['sales', 'sales_orders', 'sales_quotations', 'billing', 'invoicing', 'pos'],
      purchase: ['purchase', 'purchase_orders', 'purchase_management'],
      inventory: ['inventory', 'inventory_management'],
      accounting: ['accounting', 'accounting_core'],
      distribution: ['distribution', 'distribution_management']
    };
    const candidates = moduleAliases[def.requiredModule] ?? [def.requiredModule];
    return candidates.some((code) => ctx.allowedModules.includes(code));
  }

  isActionAllowedByTenantConfig(
    config: TenantAiConfigRecord,
    def: BusinessActionDefinition<any>
  ): { allowed: boolean; reason?: string } {
    if (!config.action_agent_enabled) {
      return { allowed: false, reason: 'Vyapar AI Business Action Agent is disabled for this tenant.' };
    }
    const restricted = config.restricted_action_categories ?? [];
    if (restricted.includes(def.category)) {
      return { allowed: false, reason: `Action category ${def.category} is restricted by tenant policy.` };
    }
    const allowed = config.allowed_action_categories ?? [];
    if (allowed.length > 0 && !allowed.includes(def.category)) {
      return { allowed: false, reason: `Action category ${def.category} is not in allowedActionCategories.` };
    }
    return { allowed: true };
  }

  assertActionAuthorized(
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord,
    def: BusinessActionDefinition<any>,
    options: { requireMfaNow?: boolean; actorAal?: 'aal1' | 'aal2' } = {}
  ): void {
    const policy = this.isActionAllowedByTenantConfig(config, def);
    if (!policy.allowed) {
      throw new ForbiddenException(policy.reason);
    }
    if (!this.isPermissionGranted(ctx, def.requiredPermissions)) {
      throw new ForbiddenException(
        `Missing required permission(s) for ${def.actionId}: ${def.requiredPermissions.join(', ')}`
      );
    }
    if (!this.isModuleAuthorized(ctx, def)) {
      throw new ForbiddenException(
        `Tenant license/subscription does not include module: ${def.requiredModule}`
      );
    }
    const requiresMfa = this.isActionMfaRequired(ctx, def);
    if (options.requireMfaNow && requiresMfa && options.actorAal !== 'aal2') {
      throw new ForbiddenException(
        `Action ${def.actionId} (${def.riskLevel}) requires MFA verification (aal2).`
      );
    }
  }

  isActionMfaRequired(ctx: VerifiedTenantContext, def: BusinessActionDefinition<any>): boolean {
    const baseRequiresMfa = def.requiresMfa || def.riskLevel === 'HIGH' || def.riskLevel === 'CRITICAL';
    if (ctx.tenantMfaPolicy === 'DISABLED') {
      return false;
    }
    if (ctx.tenantMfaPolicy === 'REQUIRED') {
      return true;
    }
    if (ctx.tenantMfaPolicy === 'OPTIONAL') {
      return Boolean(ctx.effectiveMfaRequired);
    }
    return baseRequiresMfa;
  }

  listCapabilitiesForContext(
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord
  ): VyaparAiActionCapabilityDto[] {
    return this.listAllDefinitions().map((def) => {
      const permOk = this.isPermissionGranted(ctx, def.requiredPermissions);
      const modOk = this.isModuleAuthorized(ctx, def);
      const policy = this.isActionAllowedByTenantConfig(config, def);
      return {
        actionId: def.actionId,
        version: def.version,
        category: def.category as VyaparAiActionCategory,
        title: def.title,
        description: def.description,
        riskLevel: def.riskLevel,
        requiredPermissions: def.requiredPermissions,
        requiredFeature: def.requiredFeature,
        requiredModule: def.requiredModule,
        requiresConfirmation: def.requiresConfirmation,
        requiresMfa: this.isActionMfaRequired(ctx, def),
        supportsApprovalWorkflow: def.supportsApprovalWorkflow,
        supportsReversal: def.supportsReversal,
        reversalActionId: def.reversalActionId,
        requiredFields: def.requiredFields,
        authorizedForUser: permOk && modOk,
        enabledForTenant: policy.allowed
      };
    });
  }

  async validateAndPreview(
    runtime: ActionRuntimeContext,
    config: TenantAiConfigRecord,
    actionId: string,
    rawInput: Record<string, unknown>
  ): Promise<{
    definition: BusinessActionDefinition<any>;
    validation: ActionValidationResult<any>;
    preview: VyaparAiActionPreviewDto | null;
  }> {
    const def = this.getDefinition(actionId);
    this.assertActionAuthorized(runtime.ctx, config, def, { requireMfaNow: false, actorAal: runtime.actorAal });
    const validation = await def.resolveAndValidate(runtime, rawInput);
    if (!validation.valid || !validation.normalizedInput) {
      return { definition: def, validation, preview: null };
    }
    const preview = await def.buildPreview(runtime, validation.normalizedInput);
    preview.requiresMfa = this.isActionMfaRequired(runtime.ctx, def);
    return { definition: def, validation, preview };
  }

  async executeAuthorized(
    runtime: ActionRuntimeContext,
    config: TenantAiConfigRecord,
    actionId: string,
    rawInput: Record<string, unknown>
  ): Promise<{
    definition: BusinessActionDefinition<any>;
    preview: VyaparAiActionPreviewDto;
    result: ActionExecutionResult;
  }> {
    const def = this.getDefinition(actionId);
    this.assertActionAuthorized(runtime.ctx, config, def, { requireMfaNow: true, actorAal: runtime.actorAal });
    const validation = await def.resolveAndValidate(runtime, rawInput);
    if (!validation.valid || !validation.normalizedInput) {
      throw new ForbiddenException(
        validation.clarificationPrompt ??
          validation.validationErrors?.join('; ') ??
          'Action failed live revalidation before execution.'
      );
    }
    const preview = await def.buildPreview(runtime, validation.normalizedInput);
    preview.requiresMfa = this.isActionMfaRequired(runtime.ctx, def);
    const result = await def.execute(runtime, validation.normalizedInput);
    return { definition: def, preview, result };
  }
}

export function buildActionRuntime(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  options: {
    actorAal?: 'aal1' | 'aal2';
    language: VyaparAiLanguage;
    organizationId?: string | null;
    branchId?: string | null;
    warehouseId?: string | null;
    idempotencyKey: string;
  }
): ActionRuntimeContext {
  return {
    client,
    ctx,
    actorAal: options.actorAal,
    language: options.language,
    organizationId: options.organizationId ?? null,
    branchId: options.branchId ?? null,
    warehouseId: options.warehouseId ?? null,
    idempotencyKey: options.idempotencyKey
  };
}
