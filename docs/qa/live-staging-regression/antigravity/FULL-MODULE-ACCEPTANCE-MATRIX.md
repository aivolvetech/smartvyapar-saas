# Enterprise V1 Full Module Acceptance Matrix

**Repository:** `aivolvetech/smartvyapar-saas`  
**QA Branch:** `qa/antigravity-enterprise-v1-live-regression` (Draft PR #40)  
**Deployed Foundation Baseline:** `6cd9a8081cdc4bc7768e78bfcb5510238ad7069b`  
**PG18 + Chromium CI Verification:** Commit `bf316e75df581795946b2870c2354fe23770d5be` (CI `53083877501` — 6/6 jobs) + additional local PG18 live test expansions pending post-push CI.

> **Evidence Boundary:** Disposable PostgreSQL 18 + Playwright Chromium CI checks and unauthenticated hosted staging checks are **completed**. Authenticated live hosted staging walkthroughs (`https://staging.aivolvetech.in/`, `https://staging-admin.aivolvetech.in/`) remain **BLOCKED** pending Product Owner temporary credentials and PR #40 deployment.

---

| Module / Capability | Unit + PG18 CI Acceptance | Unauthenticated Live Staging Probe | Authenticated Live Staging Acceptance |
| :--- | :--- | :--- | :--- |
| **Platform Admin Portal & Auth** (`apps/platform-admin`, `/api/platform-auth/*`, `/v1/platform/*`) | PASS (`tests/p0-auth-portal-isolation-unit.test.mjs`, `tests/enterprise-account-security-live.test.mjs`, `tests/enterprise-object-view-browser.mjs`) | PASS (`HTTP 200` UI bundle `index-2o3d8hGj.js`, 0 console/page errors; `/v1/platform/dashboard` -> `401`) | BLOCKED (No staging operator creds / TOTP) |
| **Tenant Onboarding & Invitations** (`M04`, `M10.10`) | PASS (`tests/m10-10-invitation-e2e-live.test.mjs` with SMTP verification, token expiry, single-use, revoke, resend) | N/A | BLOCKED (Awaiting `QA-ANTIGRAVITY-FMCG/RETAIL` provisioning & email inbox) |
| **Tri-State MFA & Portal Isolation** (`M11.4`, `055`, `056`) | PASS (`tests/tenant-mfa-policy-live.test.mjs`: `REQUIRED`/`OPTIONAL`/`DISABLED`, per-tenant `sv_data.user_mfa_preference`) | PASS (`/v1/account/security/overview` -> `401`; `/mfa/status` -> `401`) | BLOCKED |
| **Setup & RBAC / FLS** (`M05`, `M06`) | PASS (`tests/qa-full-e2e-demo-business.test.mjs`, `tests/security-regression.test.mjs`) | PASS (`/v1/tenants/:id/context` -> `401`) | BLOCKED |
| **M10.9 Go-Live Readiness & Bootstrap** | PASS (`tests/m10-9-onboarding-readiness-live.test.mjs`) | N/A | BLOCKED |
| **M11 Wizard, Tours, Practice & Smart Import (14 Entities)** | PASS (`tests/m11-onboarding-ai-unit.test.mjs`, `tests/m11-intelligent-onboarding-live.test.mjs`, **fixed `DEF-BE-02`/`DEF-BE-03`**) | PASS (`/v1/tenants/:id/m11/onboarding/readiness` -> `401`) | BLOCKED |
| **M11.2 Vyapar AI BI & M11.3 / M11.3.1 66 Business Actions** | PASS (`tests/m11-3-1-all-66-actions-live.test.mjs`, **fixed `DEF-BE-02`/`DEF-BE-04`**) | Verified unauth fails closed (`401`) | BLOCKED |
| **Master Data & Multi-Price Book** (`M10.1`) | PASS (PG18 CRUD, GST codes, unit conversions, `enterprise-object-view-browser.mjs`) | Pre-DTO auth check bypassed on direct `/accounting` until `DEF-BE-01` deploy; fixed in PR #40 | BLOCKED |
| **Inventory & Warehouse Operations** (`M10.2`) | PASS (`tests/m10-2-inventory-live.test.mjs`, ledger, transfers, reservations, counts, valuation) | Covered by `TenantAuthGuard` in PR #40 | BLOCKED |
| **Purchase-to-Pay** (`M10.3`) | PASS (`tests/m10-3-purchase-live.test.mjs`: PO -> GRN -> Invoice -> Return -> Debit Note -> Payment) | `TenantAuthGuard` applied (`DEF-BE-01` fix) | BLOCKED |
| **Order-to-Cash & POS** (`M10.4`) | PASS (`tests/m10-4-sales-live.test.mjs`: Quote -> SO -> Delivery -> Invoice -> Receipt -> Return -> CN) | `TenantAuthGuard` applied (`DEF-BE-01` fix) | BLOCKED |
| **Accounting, Bank Recon & Trial Balance** (`M10.5`, `M10.5.1`) | PASS (`tests/m10-5-1-accounting-integrity-live.test.mjs`, `tests/financial-reconciliation-exact-live.test.mjs`, Accounting Chromium) | Staging currently returns `400` pre-auth (`DEF-BE-01`); PR #40 returns `401` pre-DTO | BLOCKED |
| **Distribution & Secondary SFA** (`M10.6`, `M10.6.1`, `M10.11`) | PASS (`tests/m10-6-*-live.test.mjs`, `tests/m10-11-mobile-auth-live.test.mjs`, Distribution Chromium) | `TenantAuthGuard` applied (`DEF-BE-01` fix) | BLOCKED |
| **Customization & Automation** (`M07`, `M08`) | PASS (`tests/m07-customization-live.test.mjs`, `tests/m08-automation-live.test.mjs`) | Protected (`401`) | BLOCKED |
| **Login Reliability & Account Security** (`PR #38`) | PASS (`tests/auth-login-reliability-live.test.mjs` 35/35, `tests/enterprise-account-security-live.test.mjs`) | Cold/warm `/v1/health/ready` 200 | BLOCKED |
