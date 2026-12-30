# M11.2 Vyapar AI — Enterprise Security & Financial Accuracy Acceptance

## 1. Security Controls Enforced
| Control | Verification Coverage |
| :--- | :--- |
| **Tenant & User Conversation Isolation (`FORCE RLS`)** | `sv_data.ai_conversation`, `sv_data.ai_conversation_message`, and `sv_data.ai_active_request` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` using `sv_control.request_tenant()` and `sv_control.request_user()`. Cross-tenant ask (`403`) and cross-user conversation read (`404`) verified in `m11-2-bi-live.test.mjs`. |
| **Read-Only Guarantee** | `BiToolRegistryService` allows only the 8 named read-only tools (`BI_TOOL_NAMES`). Both NLP mutation prompts ("create a sales invoice", "naya invoice bana do") and explicit `requestedTool: 'drop_table'` are rejected (`PERMISSION_DENIED` / `403`). |
| **RBAC, Feature Entitlements & Org/Branch/Warehouse Scope** | Every tool re-evaluates module enablement, `ctx.allowedModules`, `ctx.effectivePermissions`, and requested org/branch/warehouse against `ctx.allowedOrganizations`, `ctx.allowedBranches`, `ctx.allowedWarehouses` before running queries. |
| **Field-Level Security (FLS)** | `lookup_business_record` and `get_inventory_summary` enforce `isCoreFieldReadable` (`purchase_price`, `min_selling_price`, `credit_limit`, `gstin`) and `inventory.cost.read`. Supplier bank details are excluded. |
| **Prompt Injection & Stored Data Sanitization** | `detectPromptInjection` blocks override prompts (`403`); `sanitizeBusinessTextForPrompt` neutralizes stored override strings inside customer/product/supplier records before display or external transmission. |
| **External Provider Data-Sharing & Credential Safety** | API keys reside exclusively in validated server environment (`apps/api/src/config/env.ts`); `allow_external_data_sharing = false` prevents any outbound fetch to Gemini or OpenAI-compatible endpoints. |
| **Quotas, Rate Limits, Concurrency & Bounded Queries** | Preserves atomic monthly quota (`sv_control.ai_tenant_config`), daily rate limit, active-request concurrency limit (`concurrent_limit`), 400-day date range cap, 25-row result limit, and PostgreSQL `SET LOCAL statement_timeout = '5000ms'`. |
| **Permission Revalidation on Replay & Retention Cleanup** | `getConversationMessages` re-checks current tool permissions and redacts restricted historical payloads if permissions were revoked; expired conversations past `retention_days` are purged automatically. |
