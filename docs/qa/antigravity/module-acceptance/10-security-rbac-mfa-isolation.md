# 10 — Security, RBAC, MFA & Multi-Tenant Isolation Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-01 | Unauthenticated Endpoint Fail-Closed (`DEF-BE-01`) & CORS Origin Check | Protected routes return `401`; unauthorized origins have no ACAO header | Verified live on `staging-api.aivolvetech.in` (`6/6` routes `401`, `evilOriginAcao: null`) | Staging Live Probe | PASS |
| SEC-02 | P0 Client vs Platform Admin Auth Isolation & Mandatory Operator `aal2` | Client sessions cannot access Platform API or show Verified operator | Verified in `p0-auth-portal-isolation-unit.test.mjs` & live auth tests | PG18 Live + Unit | PASS |
| SEC-03 | Tri-State Tenant MFA Policy (`REQUIRED` / `OPTIONAL` / `DISABLED`) & Local TOTP QR | `REQUIRED` blocks `aal1`; `DISABLED` allows authorized client ops; local `qrcode` renders | Verified in `tenant-mfa-policy-live.test.mjs` (`ok 54`) & `mfa-qr-rendering-browser.mjs` | PG18 Live + Chromium | PASS |
| SEC-04 | `FORCE ROW LEVEL SECURITY`, Cross-Tenant Denial, ATO Protection & Secret Scan | Zero cross-tenant leakage; `0` secrets; `0` prod high/critical audit findings | Verified in `security-regression.test.mjs`, `enterprise-account-security-live.test.mjs`, `scan-secrets` | PG18 Live + Unit | PASS |
| SEC-05 | Live authenticated cross-tenant & RBAC denial on `staging*.aivolvetech.in` | Verify live staging synthetic QA tenants cannot read across tenants | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
