# Smart Vyapar RDMS — M11 Backend Final Acceptance & Security Closure

- **Repository:** `aivolvetech/smartvyapar-saas`
- **Integration Branch:** `feature/enterprise-saas-foundation` (`c7af70143e65daec12c75c37f53224be31b1a76d`)
- **M11 Branch:** `feature/m11-intelligent-onboarding-ai-guide`
- **Draft PR:** `https://github.com/aivolvetech/smartvyapar-saas/pull/26`

## 1. XLSX Parser Security Review (`xlsx-ooxml.helper.ts`)
- **Decision: Retain Custom Bounded OOXML Parser.**
  - `xlsx` (SheetJS) carries known high-severity prototype pollution / ReDoS CVEs that fail `npm audit --omit=dev --audit-level=high`, while `exceljs` adds heavy transitive dependencies.
  - Our zero-dependency `node:zlib` OOXML parser/generator enforces:
    1. `MAX_XLSX_BYTES = 4 MB`, `MAX_UNCOMPRESSED_XLSX_BYTES = 16 MB`, `MAX_XLSX_ENTRIES = 64` (ZIP bomb defense).
    2. `MAX_XLSX_ROWS = 2,000`, `MAX_SHARED_STRINGS = 100,000`, `MAX_CELLS_PER_SHEET = 100,000` (CPU/memory defense).
    3. Path traversal rejection (`..`, leading `/`, `\`, null bytes).
    4. XXE defense (`<!DOCTYPE` / `<!ENTITY` rejected in `workbook.xml`, `rels`, `sharedStrings.xml`, and worksheets).
    5. Leading-zero string preservation (`'00123'`) and spreadsheet formula neutralization (`=`, `+`, `-`, `@` prefixed with `'`).

## 2. Backend Hardening Applied in Final Acceptance
1. **All 14 Import Entities Implemented:** Replaced remaining 4 stub branches (`CUSTOMER_ADDRESS`, `SUPPLIER_PRODUCT`, `PRICE_BOOK`, `DISTRIBUTION_MASTER`) with real transactional `sv_data.*` persistence and duplicate policies (`CREATE_ONLY`, `UPDATE_EXISTING`, `SKIP_EXISTING`).
2. **Closed-Period Enforcement:** `OPENING_CUSTOMER_BALANCE` and `OPENING_SUPPLIER_BALANCE` now require `accounting_period.status = 'OPEN'` covering the row's `effective_date` (`starts_on <= date AND ends_on >= date`).
3. **Vyapar AI Quota & Rate Limiting:** `askAssistant` now enforces `sv_control.ai_tenant_config` (`DISABLED` check, `monthly_request_quota`, `daily_rate_limit`), appends to immutable `sv_control.ai_usage_log`, and increments `requests_this_month`.
4. **Migration `052` Hardening:** Strengthened `onboarding_wizard_state` RLS policy with active `sv_control.membership` check and attached `sv_control.prevent_history_mutation()` trigger to `sv_control.ai_usage_log`.

## 3. Deployment & Recovery Plan (Neon, Render, Vercel)
1. **Neon PostgreSQL 18:** Take a pre-migration Neon branch snapshot, apply `052_m11_intelligent_onboarding_ai_guide.sql` via `sv_migrator`, verify `000`–`051` checksums remain untouched. Rollback via Neon PITR branch restore if needed.
2. **Render API (`@sv/api`):** Deploy after `052` completes; verify `/v1/health/ready` returns `200`.
3. **Vercel Web (`@sv/client-web`, `@sv/platform-admin`):** Deploy after Codex Gate 7 UI refinement is merged.
