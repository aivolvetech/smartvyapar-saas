# Unified Vyapar AI — Codex Frontend Handoff (M11 + M11.2 + M11.3 + M11.3.1)

**Backend Branch:** `feature/m11-3-1-universal-ai-action-coverage`  
**Base Integration:** `feature/m11-3-vyapar-ai-business-action-agent` (`670ec3d7c973d733d8f33c08fbe7a02f5a324f9c`)  
**Shared Types:** `@sv/shared-types` (`packages/shared-types/src/vyapar-ai.ts`)  
**Typed Client:** `@sv/api-client` (`packages/api-client/src/index.ts`)

## 1. Unified Capability Overview
Codex should build a single unified **Vyapar AI Assistant** panel supporting:
1. **M11 Onboarding & Guidance:** Wizard state, guided tours, help topics, Smart Import (14 entities CSV/XLSX), Practice Mode.
2. **M11.2 Read-Only Business Intelligence:** Conversational EN/HI/Hinglish analytics (`KPI_SUMMARY`, `DATA_TABLE`, `TREND_CHART`, `PERIOD_COMPARISON`, `RECORD_REFERENCE`, `CLARIFICATION`) with provenance cards.
3. **M11.3 + M11.3.1 Universal Business Action & Workflow Engine (66 Allowlisted Actions):**
   - Master Data (products, customers, suppliers, categories, brands, UOMs, tax rates, customer addresses, price books, safe unused record deletion)
   - Organization & Tenant Admin (org, branch, warehouse, financial year, user invite without plaintext passwords, user activation/deactivation, scope assignment)
   - Sales (quotations, orders, update draft orders, deliveries, invoices, returns, credit notes, credit allocation, reversals)
   - Purchase (orders, update draft orders, transitions, goods receipts, invoices, returns, debit notes, reversals)
   - Inventory (opening stock, adjustments, goods receipt/issue, reservations, release reservation, transfers, transfer transitions, stock counts, reversals)
   - Accounting (initialize books, journals, vouchers, bank accounts, journal reversals, period control)
   - Distribution (territories, routes, orders, order transitions, collections, targets, claims)
   - Custom Objects (`custom_object.create_record`, `custom_object.update_record`, `custom_object.archive_record`)
   - Smart Import (`data_import.csv_import`, `data_import.smart_import`)

## 2. Exact API Endpoints & Typed Client Methods
- `POST /v1/tenants/:id/m11/vyapar-ai/ask` -> `client.askVyaparAi(tenantId, body)`
- `GET /v1/tenants/:id/m11/vyapar-ai/provider-status` -> `client.getAiProviderStatus(tenantId)`
- `GET /v1/tenants/:id/m11/vyapar-ai/conversations` -> `client.listAiConversations(tenantId)`
- `GET /v1/tenants/:id/m11/vyapar-ai/conversations/:conversationId` -> `client.getAiConversationMessages(tenantId, conversationId)`
- `DELETE /v1/tenants/:id/m11/vyapar-ai/conversations/:conversationId` -> `client.deleteAiConversation(tenantId, conversationId)`
- `GET /v1/tenants/:id/m11/vyapar-ai/actions/capabilities` -> `client.listAiActionCapabilities(tenantId)`
- `POST /v1/tenants/:id/m11/vyapar-ai/actions/preview` -> `client.previewAiAction(tenantId, body)`
- `POST /v1/tenants/:id/m11/vyapar-ai/actions/:planId/confirm` -> `client.confirmAiAction(tenantId, planId, body)`
- `POST /v1/tenants/:id/m11/vyapar-ai/actions/:planId/cancel` -> `client.cancelAiAction(tenantId, planId)`
- `POST /v1/tenants/:id/m11/vyapar-ai/workflows/preview` -> `client.previewAiWorkflow(tenantId, body)`
- `POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/confirm` -> `client.confirmAiWorkflow(tenantId, workflowId, body)`
- `POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/cancel` -> `client.cancelAiWorkflow(tenantId, workflowId)`
- `GET /v1/tenants/:id/m11/vyapar-ai/actions/history` -> `client.listAiActionHistory(tenantId, limit?)`
- `GET/PATCH /v1/platform/tenants/:id/ai-config` -> `client.getPlatformTenantAiConfig` / `updatePlatformTenantAiConfig`

## 3. MFA & Error Handling Contract
- **Risk Classification vs. Effective Tenant MFA Policy:** All `HIGH` and `CRITICAL` actions preserve their `riskLevel` metadata at all times, while `preview.requiresMfa` and runtime execution enforcement in `BusinessActionRegistryService` + `ActionWorkflowEngineService` dynamically follow the effective tenant MFA policy (`REQUIRED` → `aal2` required; `OPTIONAL` → follows personal MFA enrollment & `sv_data.user_mfa_preference`; `DISABLED` → client MFA not required while RBAC, scope, licensing, confirmation tokens, payload hashing, and audit remain enforced).
- **Platform Admin MFA:** Remains independently mandatory (`aal2`) across all platform AI config endpoints (`/v1/platform/tenants/:id/ai-config`) via `verifyPlatformRequest` + `verifyPlatformOperator`.
- **`403 Forbidden`:** Missing permission, disabled module, `action_agent_enabled = false`, `payloadHash` mismatch, or `aal2` required under `REQUIRED` / active `OPTIONAL` MFA policy (`"Action ... requires MFA verification (aal2)."`).
- **`409 Conflict`:** Single-use confirmation token already consumed (including concurrent double-click), expired (>15m), or document version conflict.
- **`CLARIFICATION`:** Show `clarification.prompt` and `clarification.options` as clickable chips.

## 4. Platform Admin AI Controls & Feature Flags
- `action_agent_enabled`: `boolean` (default `false`)
- `multi_step_workflow_enabled`: `boolean` (default `false`)
- `bi_enabled`: `boolean` (default `true`)
- `allowed_action_categories` / `restricted_action_categories`: `VyaparAiActionCategory[]`
- `max_workflow_steps`: `number` (default `6`)
- `daily_action_limit`: `number` (default `100`)

## 5. Codex Compatibility Audit (`feature/ui-unified-vyapar-ai-enterprise` @ `6479375f` / `6258db65`)
Audited against `apps/client-web/src/components/UnifiedVyaparAiWorkspace.tsx`, `apps/platform-admin/src/TenantAiSettings.tsx`, and `docs/qa/UNIFIED-VYAPAR-AI-ANTIGRAVITY-HANDOFF.md`:
- **Shared Types & API Client (`@sv/shared-types`, `@sv/api-client`):** Compatible. `UnifiedVyaparAiWorkspace.tsx` consumes `askVyaparAi`, `getAiProviderStatus`, `listAiActionCapabilities`, `previewAiAction`, `confirmAiAction`, `cancelAiAction`, `previewAiWorkflow`, `confirmAiWorkflow`, `cancelAiWorkflow`, `listAiActionHistory`, and conversation endpoints without breaking contract changes.
- **Action Previews, Clarification & Workflow Progress:** Compatible. UI handles `answer.clarificationOptions`, `plan.clarification.prompt`, `plan.requiresMfa`, step-level `VyaparAiWorkflowPlanDto`, and action history tabs.
- **Platform Admin AI Settings (`TenantAiSettings.tsx`):** Compatible. Submits camelCase PATCH fields (`aiEnabled`, `biEnabled`, `actionAgentEnabled`, `multiStepWorkflowEnabled`, `providerMode`, `providerModel`, `allowExternalDataSharing`, `monthlyRequestQuota`, `dailyRateLimit`, `allowedActionCategories`, `restrictedActionCategories`, `maxWorkflowSteps`, `maxBulkActionSize`, `dailyActionLimit`) matching `platformAiConfigSchema`.
- **Open Integration Items Noted by Codex:**
  1. **P0 Portal Isolation:** Reconcile/merge `feature/p0-auth-portal-isolation` (PR #34) into the release integration branch before staging deployment.
  2. **MFA (`aal2`) Handoff:** Ensure Client Portal TOTP step-up flow is triggered when `confirmAiAction` / `confirmAiWorkflow` returns HTTP `403` with `"requires MFA verification (aal2)"`.
  3. **Conversation History Payloads:** `GET /conversations/:conversationId` returns `structured_payload_json` from `sv_data.ai_interaction_audit` when persisted; legacy rows without structured payloads gracefully fall back to plain `text`.
  4. **Staging Synthetic Tenant:** Provision an authenticated staging tenant with synthetic data for final live browser MFA/timeout acceptance after Product Owner approval.

## 6. Final Capability Audit Summary
- **Previously supported actions (M11.3):** 33
- **Newly implemented actions (M11.3.1):** 33
- **Total supported actions:** 66
- **MFA-enforced (`HIGH` / `CRITICAL` -> `aal2`):** 33
- **Explicitly deferred / restricted / unavailable:** 6 (`UNAVAILABLE`: 3, `DEFERRED`: 2, `RESTRICTED`: 1)
- **Individually verified through live PostgreSQL 18 tests:** 7 (`master_data.create_product`, `master_data.create_customer`, `master_data.delete_unused_record`, `sales.create_order`, `sales.update_draft_order`, `purchase.create_order`, `custom_object.create_record`)
