# Smart Vyapar RDMS — Test Coverage Matrix

| Module / Area | Unit Tests | PostgreSQL 18 Live Tests | Chromium Browser Acceptance | Security / Negative Tests |
| :--- | :--- | :--- | :--- | :--- |
| Auth, Session & MFA (`aal1`/`aal2`) | `m03-access-security.test.mjs`, `vendor-neutral-auth.test.mjs` | `m10-10-invitation-e2e-live.test.mjs`, `m10-11-mobile-auth-live.test.mjs`, `qa-full-e2e-demo-business.test.mjs` | `docs/evidence/p0-invitation/*` | Cross-tenant, pre-MFA 403, expired/revoked invites |
| Platform Admin & Licensing (M04–M05.3) | `m04-platform-security.test.mjs`, `m05-license-subscription.test.mjs` | `m05-1-live-security.test.mjs`, `m05-2-security-closure.test.mjs` | `docs/evidence/ui-platform-admin/*` | SECURITY DEFINER caller checks, seat quota bounds |
| Client Setup & RBAC (M06) | `m06-admin-unit.test.mjs` | `m06-admin-security.test.mjs` | `SetupWorkspace` navigation | Privilege escalation, last-owner protection |
| Customization Engine (M07) | `m07-customization-unit.test.mjs` | `m07-customization-live.test.mjs` | `Object Manager` / `Page Layouts` | No arbitrary SQL/DDL, scope enforcement |
| Workflow & Approvals (M08) | `m08-automation-unit.test.mjs` | `m08-automation-live.test.mjs` | Approval inbox & transitions | Non-interactive worker authority, cycle checks |
| App & Workspace (M09) | `m09-workspace-unit.test.mjs` | `m09-workspace-live.test.mjs` | `client-portal-v2/workspace-*.png` | Lookup FLS enforcement |
| Master Data & Pricing (M10.1) | `m10-1-master-data-unit.test.mjs` | `m10-1-master-data-live.test.mjs` | `client-portal-v2/product-master-*.png` | UOM precision rejection, price-book branch scope |
| Inventory & Warehouses (M10.2) | `m10-2-inventory-unit.test.mjs` | `m10-2-inventory-live.test.mjs` | `client-portal-v2/native-inventory-1366.png` | Ledger-only balance mutation, negative stock guard |
| Purchase Management (M10.3) | `m10-3-purchase-unit.test.mjs` | `m10-3-purchase-live.test.mjs` | `client-portal-v2/native-purchase-order-1366.png` | No double stock receipt on invoice match |
| Sales, GST & POS (M10.4) | `m10-4-sales-unit.test.mjs` | `m10-4-sales-live.test.mjs`, `m10-4-sales-controls.test.mjs` | `m10.4/m10-4-pos.png`, `sales-order-classic-1366.png` | Credit/discount overrides, delivery-invoice no double issue |
| Accounting & Banking (M10.5 / M10.5.1) | `m10-5-accounting-unit.test.mjs`, `m10-5-1-accounting-unit.test.mjs` | `m10-5-accounting-live.test.mjs`, `m10-5-1-exact-financial-scenario.test.mjs`, `m10-5-1-accounting-integrity-live.test.mjs` | `tests/m10-5-1-accounting-browser.mjs` | `m10-5-1-security-gate-live.test.mjs` |
| Distribution & Schemes (M10.6 / M10.6.1) | `m10-6-distribution-unit.test.mjs` | `m10-6-distribution-business-live.test.mjs`, `m10-6-1-*-live.test.mjs` | `distribution-browser` CI job | Self-approval 403, budget reserve/release |
| Onboarding & CSV Imports (M10.9) | `m10-9-onboarding-readiness-unit.test.mjs` | `m10-9-onboarding-readiness-live.test.mjs`, `qa-full-e2e-demo-business.test.mjs` | `m10-9/m10-9-readiness-1366.png` | Dry-run zero persistence, idempotent commit |
| Mobile Auth Readiness (M10.11) | `m10-11-mobile-auth-readiness.test.mjs` | `m10-11-mobile-auth-live.test.mjs` | N/A (REST bearer API) | Pre-MFA 403, token revocation, cross-tenant 403 |
