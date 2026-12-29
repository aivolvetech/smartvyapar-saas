# M11 Codex Integration Handoff (`feature/ui-m11-premium-integration`)

- **Backend Branch:** `feature/m11-intelligent-onboarding-ai-guide` (Draft PR #26)
- **Verified CI Run:** `https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52497638765`
- **How to Sync Safely:** Rebase/cherry-pick backend API & shared-types changes without overwriting Codex UI files in `apps/client-web` and `apps/platform-admin`.

## Verified Backend API Contracts (`@sv/api-client`)
| Endpoint | Client Method | Required Permission / Policy | Notes |
| :--- | :--- | :--- | :--- |
| `GET /v1/tenants/:id/m11/wizard` | `getM11Wizard` | `CORE_TENANT` (`core.context.read`) | Live DB completion + 17 steps |
| `PATCH /v1/tenants/:id/m11/wizard` | `updateM11Wizard` | `CORE_TENANT` (`core.preference.write`) | Rejects skipping required steps (`400`) |
| `GET /v1/tenants/:id/m11/smart-import/templates/:entity` | `getM11SmartTemplate` | `CORE_TENANT` (`core.context.read`) | `format=CSV\|XLSX`, `filled=true\|false` |
| `POST /v1/tenants/:id/m11/smart-import/preview` | `previewM11SmartImport` | `CORE_TENANT` (`core.context.read`) | Returns `sheetNames`, `mappingSuggestions`, `sampleRows` |
| `POST /v1/tenants/:id/m11/smart-import/resolve-dependencies` | `resolveM11Dependencies` | `product_catalog` (`products.create`) | Authorized creation of missing units/categories/brands |
| `POST /v1/tenants/:id/m11/smart-import/execute` | `executeM11SmartImport` | Entity module + permission (`write` on `COMMIT`) | Supports 14 entities, `CREATE_ONLY`/`UPDATE_EXISTING`/`SKIP_EXISTING`, returns `rejectedRowsCsv` |
| `GET /v1/tenants/:id/m11/smart-import/history` | `listM11ImportHistory` | `CORE_TENANT` (`core.context.read`) | Lists `sv_data.import_job` runs |
| `GET /v1/tenants/:id/m11/tours` | `getM11Tours` | `CORE_TENANT` (`core.context.read`) | 21 guided tours |
| `GET /v1/tenants/:id/m11/help` | `getM11Help` | `CORE_TENANT` (`core.context.read`) | Searchable help topics |
| `GET /v1/tenants/:id/m11/practice` | `getM11Practice` | `CORE_TENANT` (`core.context.read`) | Isolated `DEMO001`–`DEMO005` master dataset |
| `POST /v1/tenants/:id/m11/practice/reset` | `resetM11Practice` | `CORE_TENANT` (`core.preference.write`) | Resets isolated practice state |
| `POST /v1/tenants/:id/m11/vyapar-ai/ask` | `askVyaparAi` | `CORE_TENANT` (`core.context.read`) | `en`/`hi`/`hinglish`, atomic quota, prompt-injection `403` |
| `GET/PATCH /v1/platform/tenants/:id/ai-config` | `getPlatformTenantAiConfig` / `updatePlatformTenantAiConfig` | Platform Operator (`SUPER_ADMIN` / `PLATFORM_ADMIN`, `aal2`) | Quota/mode controls (`DETERMINISTIC` active; external LLMs placeholder) |

## Sample Templates (56 Files)
All 56 blank & filled CSV/XLSX templates (`14` entities × `2` formats × `2` variants) are in `docs/user-manual/sample-imports/m11/`.
