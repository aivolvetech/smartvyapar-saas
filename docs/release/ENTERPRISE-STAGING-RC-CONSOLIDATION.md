# Consolidated Enterprise V1 Staging Release Candidate

**Release Branch:** `release/consolidated-enterprise-v1`  
**Base Integration Target:** `feature/enterprise-saas-foundation` (`6cd9a8081cdc4bc7768e78bfcb5510238ad7069b`, migrations `000`–`056` locked)

---

## 1. Consolidated Verified Source Checkpoints

| Source | Commit SHA | Included Functionality |
| :--- | :--- | :--- |
| **PR #40** | `8dc24d3ee42c39e38a1304a6b561e17804646192` | `DEF-BE-01..04`, `TenantAuthGuard`, compact `VyaparAiDrawer` (`437e0fc`) & desktop scroll fixes |
| **PR #41** | `f31c71d12cdb5350de7c8b196eb4b0584b20a2eb` | Vyapar AI 2.0 Copilot (System Knowledge, Error Diagnosis, Tenant KB `FORCE RLS`, Recommendations, 68 actions) |
| **PR #42** | `bb2178d365b45f71602367c897e99ec4b8ccfafd` | Codex FY/Structure/Master-Data/PO-Templates (`d8f888f..4d21339`), `RecordViews` action-cell fix, Purchase XLSX/CSV Import Preview & Supplier-Funded Purchase Scheme Engine |
| **PR #43** | `bb763300c8bd510b71d9f766be3712ea46e57e30` | Sales Order Backend Completion (Retailer Filters & `outlet_type`, `sales_order_template`, Authoritative Sales XLSX/CSV Import Preview, Product-Level Scheme Selection & Typed Quote DTO) |
| **Codex `5c7b36b`** | `5c7b36bbf36a504872a98ab758a5fd4828a97142` | Offline/Local TOTP MFA Enrollment QR Code rendering (`qrcode` in `@sv/ui`) |
| **Codex `054bcde` -> `7b95560`** | `7b95560a95eb07ea91484c80fa4c739e60363d36` | Full Sales Order UI integration (`RetailerSelection.tsx` filters/exposure, `SalesEntry.tsx` persistent Active/Archived templates lifecycle, CSV/XLSX template downloads & import preview Merge/Replace/Cancel, Automatic/Explicit/No-scheme controls, authoritative `quote` breakdown, individual line removal, draft resume preserving scheme selections, `dd0e6d9` `New draft` `setEntry(true)` fix, and authenticated PG18 + Chromium E2E acceptance `tests/sales-order-e2e-browser.mjs`) |

---

## 2. Migration Reconciliation (`000`–`061`)

- **`000`–`056`:** **100% Untouched** — checksums preserved identically to `feature/enterprise-saas-foundation`.
- **`057_financial_year_lifecycle.sql`:** FY overlap prevention trigger (Codex `d8f888f` / PR #42).
- **`058_purchase_order_templates.sql`:** Tenant-owned PO templates & lines (Codex `4d21339` / PR #42; RLS `WITH CHECK` hardened in `060`).
- **`059_vyapar_ai_2_0_copilot.sql`:** Renumbered cleanly from PR #41 (`057` -> `059`); `ai_knowledge_document`, `ai_knowledge_chunk`, `ai_interaction_feedback`, `ai_mcp_connection_registry`.
- **`060_purchase_scheme_engine.sql`:** Renumbered cleanly from PR #42 provisional `059`; PO template `WITH CHECK`, `purchase_scheme`, `purchase_scheme_history`, `purchase_applied_scheme`, `purchase_applied_scheme_history`.
- **`061_sales_order_completion.sql`:** Renumbered cleanly from PR #43 provisional `060`; `customer.outlet_type`, `sales.template.*`, `sales_order_template`, `sales_order_template_line`.

---

## 3. Critical Financial & Security Controls Preserved

- **Purchase Scheme Financial Settlement Disabled:** Purchase schemes remain provisional (`financial_settlement_status = 'PENDING_FINANCIAL_APPROVAL'`, `affectsPostedValuationOrGst: false`) and never alter posted PO totals, GST snapshots, GRN valuation, Purchase Invoice matching, return clawbacks, or AP open items until Product Owner sign-off on `docs/purchase/PURCHASE-SCHEME-FINANCIAL-ARCHITECTURE.md`.
- **Sales & Distribution Scheme Integrity:** Atomic `FOR UPDATE` + conditional `reserved_benefit + delta <= budget_amount` concurrency enforcement and cancel-time budget release preserved across both `PRIMARY` (`DISTRIBUTOR`) and `SECONDARY` (`RETAILER`) Sales Orders.
- **Zero Auth/RLS/RBAC Weakening:** Compact `VyaparAiDrawer`, `TenantAuthGuard`, `FORCE ROW LEVEL SECURITY` with explicit `WITH CHECK`, tri-state tenant MFA (`REQUIRED | OPTIONAL | DISABLED`), mandatory Platform Admin MFA, and FLS masking remain enforced.

---

## 4. Populated Disposable Neon Branch Migration Plan & Recovery Runbook

Migrations `057`–`061` MUST be validated on a **disposable populated Neon branch** before applying them to shared staging primary (`000`–`056` currently applied):

1. **Authorization & Pre-Flight:** Requires an authorized Neon operator / API session (`NEON_API_KEY` + Neon project/staging branch IDs). Verify `000`–`056` applied checksums in staging match `feature/enterprise-saas-foundation` (`6cd9a808`) 100%.
2. **Create Disposable Branch:** Fork `qa-rc-migration-061-<YYYYMMDD>` from the current populated staging branch at latest PITR timestamp; copy only ephemeral branch connection strings (never print or commit credentials).
3. **Dry-Run Apply `057`–`061`:** Execute the ordered migration runner cleanly on the disposable branch only:
   - `057_financial_year_lifecycle.sql`
   - `058_purchase_order_templates.sql`
   - `059_vyapar_ai_2_0_copilot.sql`
   - `060_purchase_scheme_engine.sql`
   - `061_sales_order_completion.sql`
4. **Post-Migration Integrity & RLS Verification (Read-Only Checks):**
   - Confirm migration ledger records `000`–`061` sequentially with untouched `000`–`056` checksums.
   - Verify existing `Pal Sons LLP` tenant row counts (customers, products, sales/purchase documents, GL entries, stock ledger, and Better Auth users) match pre-branch baseline counts 100%.
   - Verify `relrowsecurity = true` and `relforcerowsecurity = true` on new tables (`ai_knowledge_document`, `ai_knowledge_chunk`, `ai_interaction_feedback`, `ai_mcp_connection_registry`, `purchase_order_template`, `purchase_scheme`, `purchase_applied_scheme`, `sales_order_template`, `sales_order_template_line`) and zero `sv_platform_api` privileges on `sv_data.*`.
5. **Coordinated Staging Cutover & Rollback:**
   - Capture pre-cutover Neon PITR timestamp before running `057`–`061` on shared staging primary, deploy Render API, and deploy Vercel `client-web` & `platform-admin` simultaneously.
   - Verify `/v1/health/ready`, Better Auth TOTP/OIDC login, and read-only smoke checks.
   - If a migration or compatibility issue arises, restore shared staging via Neon PITR to the pre-cutover timestamp and roll back Render/Vercel deployments cleanly.
6. **Cleanup:** Delete disposable branch `qa-rc-migration-061-<YYYYMMDD>` immediately after verification.

## 5. Environment Gates

- **PostgreSQL 18 Live Acceptance (`000`–`061` + Full `test:live` + `sales-order-e2e-browser.mjs`):** Executed on clean disposable PostgreSQL 18 inside GitHub Actions CI.
- **Disposable Populated Neon Branch Verification:** Pending authorized Neon operator access (`neonctl` / `NEON_API_KEY` and external Neon DNS resolution are unavailable from the offline build host; do NOT run migrations directly against shared staging primary).
- **Merge & Deployment:** Held pending Product Owner review and approval of consolidated Draft PR #44.
