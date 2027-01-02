# Antigravity Full Application Test & Fix Observations

**Agent:** Antigravity  
**Foundation Baseline:** `f763b028d2064cbe30b25597661f1fcf570dbb8d` (`origin/feature/enterprise-saas-foundation`, PR #44 merge)  
**QA & Fix Branch:** `qa/antigravity-full-app-test-fix`  
**Module Acceptance Index:** [module-acceptance/INDEX.md](module-acceptance/INDEX.md)  
**Codex UI Defect Handoff:** [CODEX-UI-DEFECT-HANDOFF.md](CODEX-UI-DEFECT-HANDOFF.md)  

---

## 1. Pal Sons LLP / `HQ_ORG` GSTIN Purchase Error (`DEF-APP-01` & `DEF-UI-01`)

### Root Cause
1. In `apps/client-web/src/setup/CompanyOrgSettingsPanel.tsx`, the **Company Legal & GSTIN** screen saves `gstin` via `PUT /v1/tenants/:id/company-profile` into **`sv_data.company_profile.gstin`**.
2. GST purchases (`apps/api/src/purchase/purchase-order.service.ts`) validate **`sv_data.organization.gstin`** on the selected buying organization (`HQ_ORG`) and **`sv_data.supplier.gstin`** — never bypassing GST validation or silently copying `company_profile.gstin` across legal entities.
3. Because `GET /v1/tenants/:id/organizations` omitted `gstin`, `POST /v1/tenants/:id/organizations` rejected `gstin` (`.strict()` schema), `OrganizationDto` omitted `gstin`, and `CompanyOrgSettingsPanel.tsx` had no `GSTIN` input/display/edit UI on **Organization Structure**, `HQ_ORG.gstin` remained `NULL` even after configuring Company Legal GSTIN.
4. `PurchaseOrderService` threw the generic `'GST purchase requires supplier and buying organization GSTINs'` without identifying whether `supplier.gstin` or `buying organization` (`HQ_ORG`) was missing.

### Backend Fix Implemented (`qa/antigravity-full-app-test-fix`)
- `packages/shared-types/src/index.ts`: added `gstin?: string | null` and `phone?: string | null` to `OrganizationDto`.
- `packages/api-client/src/index.ts`: added optional `gstin?: string | null` to `createOrganization`.
- `apps/api/src/organization/organization.controller.ts`: exposed `gstin` & `phone` in `GET /organizations`, accepted optional `gstin` in `POST /organizations`, and validated `gstin` in both `POST` & `PATCH` using `validateIndianGstinAndPan`.
- `apps/api/src/purchase/purchase-order.service.ts`: differentiated missing buying organization GSTIN (explicitly naming the org code/name and directing to `Setup -> Company & Organizations -> Organization Structure`) vs missing supplier GSTIN vs both missing, preserving strict GST validation and never silently copying identifiers between legal entities.
- Regression coverage added in `tests/m10-3-purchase-unit.test.mjs` and `tests/m10-3-purchase-live.test.mjs` (reproducing `company_profile.gstin` set + `HQ_ORG.gstin = NULL` -> HTTP `400`, then invalid org GSTIN -> HTTP `400`, then `PATCH /organizations/:orgId` -> HTTP `200` -> `POST /purchase/quote` -> HTTP `201`).

### UI Defects Handed Off to Codex
- **`DEF-UI-01` (P0):** `CompanyOrgSettingsPanel.tsx` — add Organization `GSTIN` field on create, display `gstin` in Organizations list, and add an Edit GSTIN action calling `PATCH /organizations/:orgId` (plus clear helper note on Company Legal & GSTIN).
- **`DEF-UI-02` (P2):** `PurchaseOrderForm.tsx` — display selected buying organization GSTIN and supplier GSTIN pre-flight.

---

## 2. Live Staging Sandbox vs Disposable PG18 Verification Coverage

### Hosted Staging (`--probe-only`, Verified Live)
- `https://staging-api.aivolvetech.in/v1/health/ready` -> `200` (`status: "ready"`, `databaseConfigured: true`, `authConfigured: true`, latency `min 121ms / p50 151ms / p95 721ms`).
- CORS verified: `staging.aivolvetech.in` allowed (`Access-Control-Allow-Origin: https://staging.aivolvetech.in`), untrusted origin rejected (`null`).
- Fail-closed `401` verified across all 6 probed protected endpoints (`/v1/platform/dashboard`, `/v1/account/security/sessions`, `/v1/tenants/:id/context`, `/onboarding/readiness`, `/m11/wizard`, `/accounting/reports/trial-balance`).
- `https://staging.aivolvetech.in/` and `https://staging-admin.aivolvetech.in/` rendered HTTP `200` at `1440`, `768`, and `390` with `overflow: false`.
- Screenshots saved under `docs/qa/antigravity/screenshots/staging-probe/`.

### Unresolved Environment Blocker (Authenticated Hosted Sandbox)
- **Authenticated** live sandbox testing across `https://staging-admin.aivolvetech.in/` and `https://staging.aivolvetech.in/` is **BLOCKED** pending authorized temporary Platform Admin / QA tenant credentials via external `$HOME/.smartvyapar-staging-qa.env` (file not present on host; existing customer records such as `Pal Sons LLP` were never modified or accessed).

### Financial & Security Notes
- Purchase Scheme financial settlement remains disabled (`PENDING_FINANCIAL_APPROVAL`, `affectsPostedValuationOrGst: false`).
- Migrations `000`–`061` remain intact with `000`–`056` SHA-256 checksums untouched against `f763b02`.

---

## 3. Verification & Rollback Information
- **Local Pre-Push Verification (Executed on `qa/antigravity-full-app-test-fix`):**
  - `security:secrets`: `0` findings
  - `npm audit --omit=dev --audit-level=high`: `0` vulnerabilities
  - `eslint .`: passed (`0` errors)
  - `npm run build` & `npm run typecheck` (all 9 workspaces): passed
  - `npm run test:unit`: **197/197 passed** (`fail 0, skipped 0`)
  - `tests/premium-v3-parity.test.mjs`: **5/5 passed**
  - `prisma validate`: valid
  - `tests/mfa-qr-rendering-browser.mjs` & `tests/premium-v3-browser.mjs`: passed locally
- **Disposable PG18 Live & Full CI Verification (PR #45, commit `7a849f35757b5e773303cdd369490ab72b466269`):**
  - Draft PR: `https://github.com/aivolvetech/smartvyapar-saas/pull/45` (`qa/antigravity-full-app-test-fix` -> `feature/enterprise-saas-foundation`)
  - `CI` run `53299412054`: **6/6 jobs passed (`success`)** (`https://github.com/aivolvetech/smartvyapar-saas/actions/runs/53299412054`):
    - `verify`: `197/197` unit tests (`fail 0, skipped 0`), **55/55 PostgreSQL 18 live & E2E tests (`fail 0, skipped 0`)**, `security:secrets` (`0` findings), `npm audit` (`0` high/critical vulnerabilities), `lint`, `build`, `typecheck`, `prisma validate`.
    - `Container image builds`: `success`
    - `Accounting browser acceptance (Chromium)`: `success`
    - `Distribution browser acceptance (Chromium)`: `success`
    - `Client Portal prototype browser acceptance (Chromium)`: `success`
    - `Enterprise Object View & 6-Viewport Acceptance (Chromium)`: `success`
  - `M11 frontend component acceptance` run `53299412071`: **passed (`success`)** (`https://github.com/aivolvetech/smartvyapar-saas/actions/runs/53299412071`).
- **Rollback Plan:** All changes live exclusively on isolated branch `qa/antigravity-full-app-test-fix` (`f763b02` untouched on `feature/enterprise-saas-foundation`, zero new SQL migrations added). Reverting this branch restores exact `f763b02` behavior immediately.
