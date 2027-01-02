import { SalesController } from './sales/sales.controller.js';
import { SalesDocumentService } from './sales/sales-document.service.js';
import { SalesPostingService } from './sales/sales-posting.service.js';
import { SalesSettlementService } from './sales/sales-settlement.service.js';
import { SalesTemplateService } from './sales/sales-template.service.js';
import { SalesImportService } from './sales/sales-import.service.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TenantAuthGuard } from './common/tenant-auth.guard.js';
import { AccessController } from './access/access.controller.js';
import { AccountSecurityService } from './auth/account-security.service.js';
import { AuthService } from './auth/auth.service.js';
import { APP_ENV, parseEnv, type AppEnv } from './config/env.js';
import { DatabaseService } from './database/database.service.js';
import { HealthController } from './health/health.controller.js';
import { AccountSecurityController } from './identity/account-security.controller.js';
import { IdentityController } from './identity/identity.controller.js';
import { EmailService } from './notifications/email.service.js';
import { PlatformLicensingController } from './licensing/platform-licensing.controller.js';
import { TenantLicensingController } from './licensing/tenant-licensing.controller.js';
import { OrganizationController } from './organization/organization.controller.js';
import { PlatformGovernanceController } from './platform/platform-governance.controller.js';
import { PlatformController } from './platform/platform.controller.js';
import { ApprovalService } from './automation/approval.service.js';
import { AutomationController } from './automation/automation.controller.js';
import { AutomationEngineService } from './automation/automation-engine.service.js';
import { AutomationWorkerService } from './automation/automation-worker.service.js';
import { CustomizationController } from './customization/customization.controller.js';
import { DynamicRecordsController } from './customization/dynamic-records.controller.js';
import { DynamicRecordsService } from './customization/dynamic-records.service.js';
import { SecurityController } from './security/security.controller.js';
import { TenancyController } from './tenancy/tenancy.controller.js';
import { MasterDataController } from './master-data/master-data.controller.js';
import { MasterDataCatalogService } from './master-data/master-data-catalog.service.js';
import { MasterDataPartyService } from './master-data/master-data-party.service.js';
import { PricingService } from './master-data/pricing.service.js';
import { StandardObjectAdapterService } from './master-data/standard-object-adapter.service.js';
import { InventoryController } from './inventory/inventory.controller.js';
import { InventoryLocationService } from './inventory/inventory-location.service.js';
import { InventoryTransactionService } from './inventory/inventory-transaction.service.js';
import { InventoryOperationsService } from './inventory/inventory-operations.service.js';
import { PurchaseController } from './purchase/purchase.controller.js';
import { PurchaseImportService } from './purchase/purchase-import.service.js';
import { PurchaseOrderService } from './purchase/purchase-order.service.js';
import { PurchasePostingService } from './purchase/purchase-posting.service.js';
import { PurchaseReceiptService } from './purchase/purchase-receipt.service.js';
import { PurchaseSchemeService } from './purchase/purchase-scheme.service.js';
import { PurchaseTemplateService } from './purchase/purchase-template.service.js';
import { WorkspaceController } from './workspace/workspace.controller.js';
import { WorkspaceService } from './workspace/workspace.service.js';
import { AccountingController } from './accounting/accounting.controller.js';
import { AccountingService } from './accounting/accounting.service.js';
import { OnboardingReadinessController } from './onboarding-readiness/onboarding-readiness.controller.js';
import { OnboardingReadinessService } from './onboarding-readiness/onboarding-readiness.service.js';
import { SmartImportAiController } from './onboarding-readiness/smart-import-ai.controller.js';
import { SmartImportService } from './onboarding-readiness/smart-import.service.js';
import { VyaparAiService } from './onboarding-readiness/vyapar-ai.service.js';
import { BiToolRegistryService } from './onboarding-readiness/bi-tool-registry.service.js';
import { AiProviderAdapterService } from './onboarding-readiness/ai-provider-adapter.service.js';
import { BusinessActionRegistryService } from './onboarding-readiness/business-action-registry.service.js';
import { ActionWorkflowEngineService } from './onboarding-readiness/action-workflow-engine.service.js';
import { ErrorDiagnosisService } from './onboarding-readiness/error-diagnosis.service.js';
import { RecommendationsService } from './onboarding-readiness/recommendations.service.js';
import { TenantKnowledgeBaseService } from './onboarding-readiness/tenant-knowledge-base.service.js';
import { FinancialEventProcessorService } from './accounting/financial-event-processor.service.js';
import { DistributionController } from './distribution/distribution.controller.js';
import { DistributionService } from './distribution/distribution.service.js';
import { DistributionReportService } from './distribution/distribution-report.service.js';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 120
      }
    ])
  ],
  controllers: [
    HealthController,
    TenancyController,
    PlatformController,
    PlatformGovernanceController,
    PlatformLicensingController,
    TenantLicensingController,
    IdentityController,
    AccountSecurityController,
    OrganizationController,
    AccessController,
    SecurityController,
    CustomizationController,
    DynamicRecordsController,
    AutomationController,
    MasterDataController,
    InventoryController,
    PurchaseController,
    SalesController,
    AccountingController,
    DistributionController,
    WorkspaceController,
    OnboardingReadinessController,
    SmartImportAiController
  ],
  providers: [
    {
      provide: APP_ENV,
      useFactory: () => parseEnv(process.env)
    },
    {
      provide: AuthService,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => new AuthService(env)
    },
    {
      provide: DatabaseService,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => new DatabaseService(env)
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard
    },
    TenantAuthGuard,
    EmailService,
    AccountSecurityService,
    DynamicRecordsService,
    ApprovalService,
    AutomationEngineService,
    AutomationWorkerService,
    StandardObjectAdapterService,
    MasterDataCatalogService,
    MasterDataPartyService,
    PricingService,
    InventoryLocationService,
    InventoryTransactionService,
    InventoryOperationsService,
    PurchaseOrderService,
    SalesDocumentService,
    SalesPostingService,
    SalesSettlementService,
    SalesTemplateService,
    SalesImportService,
    PurchaseReceiptService,
    PurchaseTemplateService,
    PurchaseSchemeService,
    PurchaseImportService,
    PurchasePostingService,
    AccountingService,
    FinancialEventProcessorService,
    DistributionService,
    DistributionReportService,
    WorkspaceService,
    OnboardingReadinessService,
    SmartImportService,
    BiToolRegistryService,
    AiProviderAdapterService,
    BusinessActionRegistryService,
    ActionWorkflowEngineService,
    ErrorDiagnosisService,
    TenantKnowledgeBaseService,
    RecommendationsService,
    VyaparAiService
  ]
})
export class AppModule {}
