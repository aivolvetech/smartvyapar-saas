# 01 — Platform Admin & Tenant Governance Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PA-01 | Platform Admin login page & fail-closed `/v1/platform/dashboard` | Login renders cleanly at 1440/768/390; unauthenticated API returns `401` | `https://staging-admin.aivolvetech.in/` HTTP `200`, overflow `false`; `/v1/platform/dashboard` HTTP `401` | Staging Live Probe (`live-staging-qa.mjs --probe-only`) | PASS |
| PA-02 | Client session / non-operator access to Platform Admin API & UI | Denied (`401`/`403`), "Verified operator" never shown without `aal2` operator | Enforced in `p0-auth-portal-isolation-unit.test.mjs` & PG18 live auth tests | PG18 Live + Unit (`197/197`) | PASS |
| PA-03 | Tenant creation, plan/seat licensing, module entitlements & invitation email | Tenant created, seats allocated atomically, hashed invitation token issued (`051`) | Verified in `m04-platform-security`, `m05-license-subscription`, `m10-10-invitation-email` | PG18 Live + Unit | PASS |
| PA-04 | Platform tenant MFA policy (`REQUIRED` / `OPTIONAL` / `DISABLED`) & audit log | Requires `aal2` operator + confirmation + reason; append-only `sv_control.audit` | Verified in `tenant-mfa-policy-live.test.mjs` (`ok 54`) | PG18 Live | PASS |
| PA-05 | Live Platform Admin authenticated tenant creation on `staging-admin.aivolvetech.in` | Create QA tenant, assign license/modules, send invitation in live sandbox | Requires authorized `STAGING_ADMIN_*` credentials (`$HOME/.smartvyapar-staging-qa.env` absent) | Staging Auth Sandbox | BLOCKED |

**Screenshots:** `docs/qa/antigravity/screenshots/staging-probe/staging-platform-admin-{desktop-1440,tablet-768,mobile-390}.png`
