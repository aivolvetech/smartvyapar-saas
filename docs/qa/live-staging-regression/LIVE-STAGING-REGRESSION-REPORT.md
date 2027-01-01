# Live Staging Regression, Consolidated RC Acceptance & Deployment Handoff

**Updated:** 2026-12-31  
**Consolidated Release Candidate:** Draft PR #39 (`release/enterprise-v1-staging-rc`)  
**Code/Test Verified RC Baseline:** `76a78200f57673e971e945edee16284cb10635b0`  
**Component PRs & Patches Consolidated:**
- PR #37 (`feature/tenant-mfa-policy-backend`, `d8ad92707cac8556abb23cfbef22bd52314e5071`) — CI `52955866384` (5/5 jobs), M11 component acceptance `52955873068`
- PR #38 (`feature/enterprise-account-security-mfa-policy`, `45beb9da96f9cc752eeebbebf458d49a906759fc`) — CI `52997104972` (5/5 jobs: `158/158` unit, `51/51` live), M11 component acceptance `52997114065`
- Codex `origin/feature/ui-tenant-mfa-self-service` (`2e30138a`, which includes `origin/feature/ui-unified-vyapar-ai-enterprise` `6258db65`) + `origin/feature/enterprise-saas-foundation` (`34f2cef` / PR #29)
- Codex `feature/enterprise-ui-layout-correction` local parent `a2f39bda346e1435a3b06ed2e1d9cfee770bd763` + Universal Object View commit `80b3607555227fb66eeea42baf098d7f7b7946ce` (`D:\smartvyapar-saas\.worktrees\enterprise-ui-layout-correction\.handoff\enterprise-ui-layout-correction-80b3607.diff`, SHA-256 `ADE9DDC4433F4EC06023B3FB3CE1985105DBA870C85F85AE62CAB5510C6694C5`; `.patch` SHA-256 `3F9D29E3F6033F8E28C6124AFC6BBD33B2ED9F5BD5A4E2BA32737D405B4680C9`)

---

## 1. Consolidated CI Evidence (Zero Skips / Zero Test Failures on Code/Test RC `76a78200f57673e971e945edee16284cb10635b0`)

- **CI Workflow (`53014392414`):** `completed | success` (**6/6 jobs passed**):
  - `verify` (`164151859605`): `167/167` unit tests (`fail=0, skipped=0`), `52/52` PostgreSQL 18 live suites (`fail=0, skipped=0`), `npm run lint`, `npm run build` (all 9 workspaces), `npm run typecheck`, `npx prisma validate`, `npm run security:secrets` (`0` findings), `npm audit` (`0 vulnerabilities`).
  - `Container image builds` (`164151859518`): `completed | success` (Dockerfile.api, Dockerfile.web Client Portal & Platform Admin).
  - `Accounting browser acceptance (Chromium)` (`164151859381`): `completed | success` (artifact `18348859077`).
  - `Distribution browser acceptance (Chromium)` (`164151859418`): `completed | success` (artifact `18349767812`).
  - `Client Portal prototype browser acceptance (Chromium)` (`164151859052`): `completed | success` (artifact `18350661215`).
  - `Enterprise Object View & 6-Viewport Acceptance (Chromium)` (`164151859414`): `completed | success` (artifact `18350266780`, 15 PNG screenshots across 6 viewports + `eov-browser.log`).
- **M11 Frontend Component Acceptance (`53014392565`):** `completed | success`.
- **Premium V3 Frontend Parity (`53014392508`):** `completed | success` (`5/5` parity checks verified for the consolidated RC without weakening baseline domain/shell/route checks).

---

## 2. Read-Only Live Staging Probes (Pre-Deployment State)

| Target | Probe Result | Finding |
|---|---|---|
| `https://staging.aivolvetech.in/` | `HTTP 200` (`index-BlyOEQ6f.js`) | Serving pre-M11 / pre-RC build without readiness polling or Fetch Error fix |
| `https://staging-admin.aivolvetech.in/` | `HTTP 200` (`index-BfX20bCh.js`) | Serving pre-PR #34 / pre-PR #37 Platform Admin build |
| `https://staging-api.aivolvetech.in/v1/health/ready` | `HTTP 200` (137ms) | Running legacy M10.9 API; `/m11/*`, `/mfa/status`, `/account/security/*`, `/platform/security/*` return `404` |
| `OPTIONS /api/auth/sign-in/email` | `HTTP 204` (`acao=https://staging.aivolvetech.in`) | CORS preflight healthy; invalid credential probe returned `401` (740ms) |

Hosted Neon/Render/Vercel credentials are **not present** in this environment; no shared staging or production infrastructure was mutated.

---

## 3. Root Cause & Resolution: Intermittent Client Portal Login `"Fetch Error"`

- **Root Cause:** `@better-fetch/fetch`'s `catchAllError` wraps browser `fetch()` rejections (Render cold-start proxy `502`/`503` without CORS headers causing `TypeError: Failed to fetch`, request timeouts, or Neon idle TCP socket drops) into `{ status: 500, statusText: 'Fetch Error', message: 'Fetch related error...' }`. Older PR #38 `better-auth-adapter.ts` also misclassified transport `500`/network failures as invalid credentials; `DatabaseService.ping()` omitted `authPool`; `/get-session` had a 5s timeout; neither portal polled `/v1/health/ready` on cold start; `PlatformAdminApp` lacked duplicate-submit `requestInFlight` locking.
- **Implemented Fix (Zero Blind Credential Retries):**
  - `packages/database/src/index.ts`: Exported `isTransientDatabaseConnectionError`, set `idleTimeoutMillis ?? 20000` & `keepAliveInitialDelayMillis: 10000`, added single retry on transient drops inside `checkDatabaseConnectivity`.
  - `apps/api/src/database/database.service.ts`: Included `this.authPool` in `ping()`.
  - `apps/api/src/main.ts` & `better-auth-identity.provider.ts`: Added `X-Requested-With`, `Access-Control-Max-Age: 600`, and raised `/get-session` `AbortSignal.timeout` to `15000` ms.
  - `packages/auth-client/src/better-auth-adapter.ts`: Added `25000` ms `createTimeoutFetch`, `classifyAuthTransportOrResponseError` across `signInWithPassword`, `requestPasswordReset`, `enrollTotp`, and `verifyTotp` (preserving `401`/`403`/`429`, zero credential retries).
  - `packages/api-client/src/index.ts`, `packages/ui/src/index.tsx`, `apps/client-web/src/main.tsx`, `apps/platform-admin/src/main.tsx`: Added `getReadiness()`, backoff polling (`/v1/health/ready`), `ensureBackendReadyForLogin()`, `requestInFlight` duplicate-submission guards, and `statusMessage` UI states.
- **Verified Evidence:**
  - `tests/auth-login-reliability-unit.test.mjs`: `6/6` subtests pass, explicitly asserting `fetchCount === 1` on `TypeError('Failed to fetch')`, `502`/`503`/`504`, `AbortError`, `401`, `403`, and `429`.
  - `tests/auth-login-reliability-live.test.mjs`: **35/35 independent live scenarios passed** against PostgreSQL 18 + Better Auth (liveness, readiness `databaseConfigured && authConfigured`, Client & Platform CORS preflight, `OPTIONAL`/`DISABLED`/`REQUIRED` policies, `twoFactorRedirect` + TOTP `aal2`, 2 Platform Admin `aal2` logins, cross-portal `403` denials, `401`/bad TOTP, logout + re-login, 6 concurrent multi-user logins with zero session cross-contamination, and simulated cold API restart recovery).

---

## 4. Acceptance Matrices (PostgreSQL 18 Live Verification)

### A. Tenant MFA Policy & P0 Portal Isolation (`tests/tenant-mfa-policy-live.test.mjs`, `tests/p0-auth-portal-isolation-unit.test.mjs`)
- `REQUIRED`: Client `aal1` denied (`403`) on protected routes & personal MFA disable; `aal2` after TOTP verify allowed (`200`).
- `OPTIONAL`: Enrolled or un-enrolled client users work; per-tenant opt-out disable requires current password reauth, revokes sessions, logs `MFA_DISABLED` + audit, and respects multi-tenant shared-MFA isolation.
- `DISABLED`: Authorized client operations & AI actions succeed without MFA while RBAC/RLS/branch scope remain enforced.
- **Platform Admin Portal Isolation:** Platform operators unconditionally require active `sv_control.operator` + `aal2` TOTP; client credentials rejected (`403`) at `/api/platform-auth/*` and `/v1/platform/*`.

### B. Universal 66 AI Actions (`tests/m11-3-1-all-66-actions-live.test.mjs`)
- **66 / 66 registered allowlisted actions individually previewed, confirmed, executed (`SUCCEEDED`), and persisted in PostgreSQL 18**, plus multi-step workflow execution (`SUCCEEDED`), single-use confirmation replay rejection (`409`), unprivileged user denial (`403`), and cross-tenant outsider denial (`403`):
  - **Master Data (14):** `create_category`, `create_brand`, `create_uom`, `create_tax_rate`, `create_price_book`, `create_product`, `update_product`, `toggle_product_status`, `delete_unused_record`, `create_customer`, `update_customer`, `add_customer_address`, `create_supplier`, `update_supplier`.
  - **Organization & Admin (7):** `create_organization`, `create_branch`, `create_warehouse`, `create_financial_year`, `invite_user`, `toggle_user_status`, `assign_user_scope`.
  - **Smart Import (2):** `csv_import`, `smart_import`.
  - **Custom Objects (3):** `create_record`, `update_record`, `archive_record`.
  - **Accounting (6):** `initialize_books`, `create_bank_account`, `create_and_post_journal`, `create_voucher`, `reverse_journal`, `control_period`.
  - **Inventory (9):** `create_opening_stock`, `create_goods_receipt_or_issue`, `reverse_transaction`, `create_adjustment`, `create_reservation`, `release_reservation`, `create_transfer`, `transition_transfer`, `create_stock_count`.
  - **Purchase (8):** `create_order`, `update_draft_order`, `transition_order`, `receive_goods`, `create_invoice`, `create_return`, `create_debit_note`, `reverse_document`.
  - **Sales (10):** `create_quotation`, `create_order`, `update_draft_order`, `transition_document`, `create_delivery`, `create_and_post_invoice`, `create_return`, `create_credit_note`, `allocate_payment`, `reverse_invoice`.
  - **Distribution (7):** `create_territory`, `create_route`, `create_order`, `transition_order`, `create_collection`, `create_target`, `create_claim`.
  - *Note: 14 + 7 + 2 + 3 + 6 + 9 + 8 + 10 + 7 = **66 actions verified end-to-end** (`executedActions.size === 66`). 6 restricted/deferred statutory & destructive items remain explicitly blocked in `DEFERRED_OR_UNAVAILABLE_ACTIONS`.*

### C. Exact 10-Step INR Financial & Inventory Reconciliation (`tests/financial-reconciliation-exact-live.test.mjs`)
- Trial Balance & DB assertions verified exact to 4/6 decimals with balanced journals (`sum(debit) === sum(credit)`):
  - Inventory Valuation (`1200`): **₹7,500.0000** (`75.000000` units on hand)
  - Accounts Receivable (`1100`): **₹2,425.0000**
  - Accounts Payable (`2000`): **-₹6,800.0000**
  - Net Sales Revenue (`4000`): **-₹3,750.0000**
  - COGS (`5000`): **₹2,500.0000** (Gross Profit: **₹1,250**)
  - Output GST (`2100`): **-₹675.0000** | Input GST (`1300`): **₹1,800.0000**

### D. Account Takeover Protection (`tests/enterprise-account-security-live.test.mjs`)
- Verified weak/breached password rejection (`400`), strong password change + session revocation, progressive throttle lock (`HTTP 429` on 4th attempt after 3 failures at `maxFailedAttempts=3`), `LOGIN_LOCKED` & `REPEATED_AUTH_FAILURES` visibility in `/v1/platform/security/*` with zero credential leakage, and immediate session invalidation on operator suspend/recover.

### E. Enterprise Object View, Single-Expand Sidebar, Tri-State MFA UI & 6-Viewport Chromium Acceptance (`tests/enterprise-object-view-browser.mjs`, `tests/enterprise-sidebar-accordion.test.mjs`, `tests/enterprise-object-view.test.mjs`)
- **Integrated Codex Patch (`80b36075` + `a2f39bda`):** Shared `ObjectListView` / `RecordDetail` (`@sv/ui`), `ENTERPRISE_OBJECT_METADATA`, single-expand sidebar accordion in both Client Portal (`RdmsWorkspace`) and Platform Admin (`PlatformAdminApp`), compact enterprise layout density, and `SecurityCenterPanel.tsx` (`getPersonalMfaStatus` / `disablePersonalMfa` / `REQUIRED | OPTIONAL | DISABLED` self-service UI).
- **Authenticated Chromium Evidence (Run `53014392414`, Artifact `18350266780`):**
  - Verified Client Portal single-expand accordion (`aria-expanded` toggles exclusively across `Masters` / `Sales`), Universal Object Views (`Products`, `Customers`, `Suppliers`, `Sales Orders`, `Purchase Orders`, `Stock Ledger`), Product list-to-detail (`client-products-1440.png`), and `Setup -> Security Center & Audit` tri-state MFA panel (`client-security-mfa-1440.png`).
  - Verified Platform Admin `aal2` single-expand accordion (`Workspace` / `Commercial`), `Tenants` `ObjectListView` + `RecordDetail` (`platform-tenant-detail-1440.png`).
  - Verified zero horizontal overflow (`scrollWidth <= innerWidth + 2`), zero page errors, zero 5xx, zero 4xx, and zero console errors across all 6 required viewports (`1920x1080`, `1440x900`, `1366x768`, `1024x768`, `768x1024`, `390x844`) for both portals (`client-*.png`, `platform-*.png`).
- **Remaining Follow-Up Notes (Non-Blocking for Consolidated RC Code/Tests):** See [ENTERPRISE-OBJECT-VIEW-COVERAGE.md](../ENTERPRISE-OBJECT-VIEW-COVERAGE.md) and [ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md](../ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md) for optional future typed per-object related/activity DTOs and `sales_quotation` route reconciliation; hosted staging deployment + populated-data PITR drill remain pending ChatGPT/owner execution.

---

## 5. Exact Staging Migration & Deployment Handoff (For Connected Neon / Render / Vercel Tools)

> **Do NOT deploy to production or mutate existing customer data.** Execute ONLY on staging after Product Owner merge/deploy approval for Draft PR #39 (`release/enterprise-v1-staging-rc`).

### Step 1 — Neon Staging Database Pre-Check & Additive Migrations (Direct Connection via `MIGRATION_DATABASE_URL`)
1. Before applying migrations, inspect `sv_control.schema_migrations` (or whichever ledger table `scripts/db-migrate.mjs` uses) on staging Neon:
   - Check which migrations among `051`–`056` are already applied.
   - **Important check for `052_m11_intelligent_onboarding_ai_guide.sql`:** Foundation commit `481a9bc` (PR #29) added temporary RLS policies around entitlement seeding inside `052`. If staging Neon has NOT applied `052` yet, `npm run db:migrate` applies `052`–`056` cleanly. If staging Neon *previously* applied an earlier `052`, verify its checksum first; never rewrite an already-applied checksum without an additive migration!
   - Take a Neon staging branch snapshot / record timestamp before running `MIGRATION_DATABASE_URL=... npm run db:migrate` using direct (non-`-pooler`) Neon host.
2. Verify all 6 additive migrations `051`–`056` succeed and `sv_platform_api` retains zero grants on `sv_data.*`.

### Step 2 — Render Staging API Redeploy (`https://staging-api.aivolvetech.in`)
- Build from `infrastructure/Dockerfile.api` on approved commit (`release/enterprise-v1-staging-rc` / merged `feature/enterprise-saas-foundation`).
- Required runtime env vars (preserve existing DB role credentials & `BETTER_AUTH_SECRET`):
  - `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3100` (or Render `$PORT`)
  - `AUTH_PROVIDER=better_auth`
  - `BETTER_AUTH_URL=https://staging-api.aivolvetech.in`, `BETTER_AUTH_SECRET=<existing>`
  - `CLIENT_WEB_ORIGIN=https://staging.aivolvetech.in`, `PLATFORM_ADMIN_ORIGIN=https://staging-admin.aivolvetech.in`
  - Pooled (`-pooler`) URLs for `AUTH_DATABASE_URL` (`sv_auth_api`), `TENANT_DATABASE_URL` (`sv_tenant_api`), `PLATFORM_DATABASE_URL` (`sv_platform_api`), `WORKER_DATABASE_URL` (`sv_worker_api`) with `sslmode=verify-full`
  - `EMAIL_PROVIDER=resend` (or `smtp`), `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SUPPORT_EMAIL`, provider API key.

### Step 3 — Vercel Staging Frontends
- **Client Portal (`https://staging.aivolvetech.in`)** (`apps/client-web`):
  - Build-time env: `VITE_AUTH_PROVIDER=better_auth`, `VITE_BETTER_AUTH_URL=https://staging-api.aivolvetech.in`, `VITE_API_URL=https://staging-api.aivolvetech.in/v1`.
  - Includes Codex's integrated `SecurityCenterPanel.tsx` tri-state MFA (`REQUIRED | OPTIONAL | DISABLED`) & personal MFA disable UI wired to `/v1/tenants/:id/mfa/status` and `/v1/tenants/:id/mfa/disable`.
- **Platform Admin (`https://staging-admin.aivolvetech.in`)** (`apps/platform-admin`):
  - Build-time env: `VITE_AUTH_PROVIDER=better_auth`, `VITE_BETTER_AUTH_URL=https://staging-api.aivolvetech.in`, `VITE_API_URL=https://staging-api.aivolvetech.in/v1`.

### Step 4 — Post-Deploy Staging Smoke & Rollback
1. Verify `GET https://staging-api.aivolvetech.in/v1/health/ready` → `HTTP 200` (`{ status: "ready", databaseConfigured: true, authConfigured: true }`).
2. Verify `GET https://staging-api.aivolvetech.in/v1/account/security/sessions` (unauthenticated) → `HTTP 401` (not `404`), proving PR #38 routes are live.
3. Verify `POST https://staging-api.aivolvetech.in/api/platform-auth/sign-in/email` with a client-only user → `HTTP 403` (P0 portal isolation live).
4. Execute synthetic staging cold-start login, onboarding, 66-action & PITR restore drill against an isolated staging Neon branch.
5. **Rollback:** Restore previous Render deploy + Vercel aliases and, if needed, roll back Neon staging to pre-migration PITR snapshot timestamp.
