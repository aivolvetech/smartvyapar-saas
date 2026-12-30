# Unified Vyapar AI — Codex Frontend Handoff (M11 + M11.2 + M11.3 + M11.3.1)

**Backend Branch:** `feature/m11-3-1-universal-ai-action-coverage`  
**Base Integration:** `feature/m11-3-vyapar-ai-business-action-agent` (`670ec3d7c973d733d8f33c08fbe7a02f5a324f9c`)  
**Shared Types:** `@sv/shared-types` (`packages/shared-types/src/vyapar-ai.ts`)  
**Typed Client:** `@sv/api-client` (`packages/api-client/src/index.ts`)

## 1. Unified Capability Overview
Codex should build a single unified **Vyapar AI Assistant** panel supporting:
1. **M11 Onboarding & Guidance:** Wizard state, guided tours, help topics, Smart Import (14 entities CSV/XLSX), Practice Mode.
2. **M11.2 Read-Only Business Intelligence:** Conversational EN/HI/Hinglish analytics (`KPI_SUMMARY`, `DATA_TABLE`, `TREND_CHART`, `PERIOD_COMPARISON`, `RECORD_REFERENCE`, `CLARIFICATION`) with provenance cards.
3. **M11.3 + M11.3.1 Universal Business Action & Workflow Engine (58 Allowlisted Actions):**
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
- **All `HIGH` and `CRITICAL` actions set `requiresMfa: true`.** If the user's session is `aal1`, `confirmAiAction` / `confirmAiWorkflow` returns `403 Forbidden` with `"Action ... requires MFA verification (aal2)."`. Prompt the user to complete TOTP MFA verification before confirming.
- **`403 Forbidden`:** Missing permission, disabled module, `action_agent_enabled = false`, or `payloadHash` mismatch.
- **`409 Conflict`:** Single-use confirmation token already consumed (including concurrent double-click), expired (>15m), or document version conflict.
- **`CLARIFICATION`:** Show `clarification.prompt` and `clarification.options` as clickable chips.

## 4. Platform Admin AI Controls & Feature Flags
- `action_agent_enabled`: `boolean` (default `false`)
- `multi_step_workflow_enabled`: `boolean` (default `false`)
- `bi_enabled`: `boolean` (default `true`)
- `allowed_action_categories` / `restricted_action_categories`: `VyaparAiActionCategory[]`
- `max_workflow_steps`: `number` (default `6`)
- `daily_action_limit`: `number` (default `100`)
