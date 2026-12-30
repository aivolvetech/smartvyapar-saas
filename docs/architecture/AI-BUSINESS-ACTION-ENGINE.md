# M11.3 — Vyapar AI Business Action Engine Architecture

**Product:** Smart Vyapar RDMS  
**Milestone:** M11.3 — Vyapar AI Agent & Enterprise Business Action Engine  
**Branch:** `feature/m11-3-vyapar-ai-business-action-agent`

## 1. Overview
The M11.3 Business Action Engine extends M11 (Onboarding/Smart Import) and M11.2 (Read-only Conversational BI) into an allowlisted, server-authoritative transactional agent. Natural-language requests in English, Hindi, or Hinglish are translated into typed action proposals, validated against live database state, presented as a deterministic preview with a SHA-256 `payloadHash`, and executed only after explicit single-use user confirmation.

## 2. Core Components
- **Migration `054_m11_3_vyapar_ai_action_agent.sql`:**
  - Extends `sv_control.ai_tenant_config` with `bi_enabled`, `action_agent_enabled` (default `false`), `multi_step_workflow_enabled` (default `false`), `allowed_action_categories`, `restricted_action_categories`, `max_workflow_steps` (default `6`), `max_bulk_action_size` (default `25`), and `daily_action_limit` (default `100`).
  - Adds `sv_data.ai_action_plan`, `sv_data.ai_workflow_plan`, `sv_data.ai_workflow_step`, `sv_data.ai_action_confirmation` (all with `ENABLE` + `FORCE ROW LEVEL SECURITY`), and immutable `sv_data.ai_action_audit` (`REVOKE UPDATE, DELETE, TRUNCATE` + `sv_control.prevent_history_mutation()`).
  - Registers `ai.action.use` and `ai.workflow.execute` in `sv_control.permission`.
- **BusinessActionRegistryService (`apps/api/src/onboarding-readiness/business-action-registry.service.ts`):**
  - Central typed allowlist of domain actions across Master Data, Organization Setup, Sales, Purchase, Inventory, Accounting, Distribution, and Import/Reports.
  - Enforces tenant policy toggles, category allow/restrict lists, RBAC permissions (`ctx.effectivePermissions`), module entitlements (`ctx.allowedModules`), and MFA (`aal2`) where required.
  - Delegates all writes to authoritative NestJS domain services (`MasterDataCatalogService`, `MasterDataPartyService`, `SalesDocumentService`, `SalesPostingService`, `SalesSettlementService`, `PurchaseOrderService`, `PurchaseReceiptService`, `InventoryTransactionService`, `InventoryOperationsService`, `AccountingService`, `DistributionService`, `OnboardingReadinessService`).
- **ActionWorkflowEngineService (`apps/api/src/onboarding-readiness/action-workflow-engine.service.ts`):**
  - Manages action/workflow lifecycles (`CLARIFICATION_REQUIRED`, `CONFIRMATION_REQUIRED`, `EXECUTING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `EXPIRED`).
  - Binds previews to canonical SHA-256 `payloadHash` + single-use 15-minute `confirmationToken` stored as SHA-256 `token_hash`.
  - Performs live revalidation at confirmation time before executing domain services.
- **Multilingual NLP & External Provider Integration (`action-nlp-planner.helper.ts`, `ai-provider-adapter.service.ts`):**
  - Supports English, Devanagari Hindi, and Hinglish.
  - External providers (Gemini / OpenAI-compatible) can propose allowlisted actions via function-calling (`propose_business_action`) only when `allow_external_data_sharing = true`, and never execute mutations or bypass confirmation.

## 3. Non-Negotiable Safety Boundaries
1. AI never mutates `inventory_balance`, `stock_ledger`, or posted `journal_entry` rows directly.
2. AI never generates, stores, or returns plaintext user passwords (uses `sv_auth.user_invitation` hashed single-use token flow).
3. `action_agent_enabled` and `multi_step_workflow_enabled` default to `false` for all tenants.
