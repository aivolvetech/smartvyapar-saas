# Security Validation Report — Enterprise V1 Acceptance

**Baseline:** `6cd9a8081cdc4bc7768e78bfcb5510238ad7069b`  
**QA Remediation Branch:** `qa/antigravity-enterprise-v1-live-regression` (Draft PR #40, `bf316e75df581795946b2870c2354fe23770d5be`)

---

## 1. Security Controls Verified (Static + Disposable PG18 CI)

| Control | Verification Method & Outcome | Status |
| :--- | :--- | :--- |
| **Secret Scanning & Dependency Audit** | `npm run security:secrets` (`0` findings); `npm audit --omit=dev --audit-level=high` (`0` vulnerabilities) on `bf316e75df581795946b2870c2354fe23770d5be`. | PASS |
| **CORS Allowlist & Evil Origin Rejection** | Live `OPTIONS` probes against `https://staging-api.aivolvetech.in/v1/health/ready`: `https://staging.aivolvetech.in` & `https://staging-admin.aivolvetech.in` allowed (`Access-Control-Allow-Credentials: true`); `https://evil-attacker.example.com` omits `Access-Control-Allow-Origin`. | PASS (Live Staging) |
| **Pre-DTO Auth Enforcement (`DEF-BE-01`)** | Unauthenticated live probe on `https://staging-api.aivolvetech.in/v1/tenants/00000000-0000-0000-0000-000000000000/accounting/reports/trial-balance` exposed HTTP `400` (`Invalid request payload`) before auth check. Added `TenantAuthGuard` on `AccountingController`, `DistributionController`, `PurchaseController`, `SalesController` in PR #40. Tested HTTP `401` in `tests/security-regression.test.mjs` & `tests/m10-5-1-security-gate-live.test.mjs`. | Fixed in PR #40 (Pending Staging Deploy) |
| **Canonical RBAC Catalog Alignment (`DEF-BE-02`)** | Audited all `66` allowlisted AI action handlers + `SmartImportAiController`. Fixed `46/66` handlers referencing unseeded permission names + `DISTRIBUTION_MASTER` write check (`distribution.read` -> `distribution.territory.manage`/`distribution.route.manage`). Added unit seed check + delegated `OPERATOR` Accountant PG18 live test (`403` on unauthorized actions, `201` on authorized). | Fixed & Verified in PG18 |
| **Tri-State Tenant MFA Policy & Personal Opt-Out** | `REQUIRED` blocks `aal1` admin/sensitive mutations & personal disable; `OPTIONAL` allows per-tenant `sv_data.user_mfa_preference` toggle after password reauth + revokes sessions; `DISABLED` permits authorized client actions (`ai_action_plan.requires_mfa: false` fixed in `DEF-BE-04`). Platform operators unconditionally require active operator status + `aal2`. | PASS (PG18 CI) |
| **Account Takeover Protection** | Weak/breached password checks, progressive login throttling (`429`), session inventory without leaking raw tokens, `security_alert` emission. | PASS (PG18 CI) |
| **XLSX OOXML Security** | Bounded zero-dependency archive parser rejects path traversal (`../`), absolute paths, and malformed ZIP archives while parsing valid OOXML sheets. | PASS (`tests/m11-onboarding-ai-unit.test.mjs`) |
| **Single-Use AI Confirmation & Replay** | Atomic `WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING id` rejects replay with HTTP `409`. | PASS (`tests/m11-3-1-all-66-actions-live.test.mjs`) |

## 2. Authenticated Staging Security Checks Queued (Blocked on Credentials)
1. Live Platform Admin -> attempt login with client-only credentials (verify `403` rejection & zero verified-operator shell render).
2. Cross-tenant API requests between `QA-ANTIGRAVITY-FMCG` and `QA-ANTIGRAVITY-RETAIL` (expect `403`).
3. Live verification of HTTP `401` on `/accounting/reports/trial-balance` without session cookies after PR #40 Render deploy.
