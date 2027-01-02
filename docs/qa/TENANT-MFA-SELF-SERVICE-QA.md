# Tenant MFA Self-Service QA

## Implemented in this branch

- Client Setup → Security Center now includes **My Security · Two-factor authentication**.
- It reads the live tenant system-settings response and reports the supported effective state as `REQUIRED` or `OPTIONAL`.
- Optional enrollment uses the existing Better Auth password-protected TOTP enrollment and verification flow, including QR/manual secret and recovery-code presentation.
- The shared `MfaPanel` now generates a scannable QR locally from the returned `otpauth://` URI using the vetted `qrcode` package; no provisioning URI is sent to an external QR service. Manual key, URI disclosure, recovery codes and six-digit verification remain available.
- Required policy remains server-authoritative and the UI does not offer a disable action.
- The UI explicitly reports that `DISABLED`, platform-admin per-tenant policy editing, and secure personal disable are unavailable in the current backend contract. See [TENANT-MFA-POLICY-BACKEND-HANDOFF.md](TENANT-MFA-POLICY-BACKEND-HANDOFF.md).

## Evidence classification

| Scenario                                 | Status           | Evidence                                                                 |
| ---------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| Existing backend boolean policy read     | Implemented      | `SecurityCenterPanel.tsx` calls `getSystemSettings`                      |
| Personal factor status                   | Implemented      | Better Auth `listVerifiedTotpFactors()`                                  |
| Optional enrollment and verification     | Implemented      | Existing `enrollTotp` / `verifyTotp` flow reused                         |
| Local QR rendering and enrollment restart | Implemented      | `MfaPanel` + `tests/mfa-qr-rendering-browser.mjs` |
| Required policy enforcement              | Backend existing | `verifyTenantContext(...)` requires `aal2`                               |
| REQUIRED / OPTIONAL / DISABLED tri-state | Blocked          | Missing backend contract                                                 |
| Platform Admin tenant MFA editor         | Blocked          | Missing platform endpoint and audit contract                             |
| Personal MFA disable                     | Blocked          | Missing secure backend disable contract                                  |
| Live authenticated Chromium acceptance   | Pending          | No authorized synthetic credentials/environment supplied for this branch |

The local QR regression verifies data-URL rendering, replacement on a restarted enrollment and removal on cancellation using synthetic, non-production URIs. It does not claim live OTP verification or hosted staging acceptance.

No customer or shared staging data was modified.

## Integrated backend checkpoint (2026-12-31)

- P0 portal isolation and the existing Codex Unified Vyapar AI frontend were replayed onto feature/tenant-mfa-p0-integration.
- Platform Admin MFA policy routes require verifyPlatformRequest, so client-scoped cookies and bearer sessions fail closed.
- The tenant guard uses effectiveMfaRequired: OPTIONAL does not force MFA for unenrolled users, and DISABLED does not force MFA for otherwise authorized client operations.
- Personal disable uses the typed API client. The server reauthenticates, rate limits the route, revokes sessions, writes auth/control audit events, and blocks deletion when another REQUIRED membership or active Platform Admin identity depends on the factor.
- Build, typecheck, lint, secret scan, dependency audit, Prisma validation and unit tests passed. Unit result: 148 passed, 0 failed, 0 skipped.
- Hosted staging URL review was inaccessible from the available web tool. No hosted result is claimed.

## Migration 055 defect closure (2026-12-31)

- Root cause: `sv_auth.is_user_mfa_enrolled(uuid)` used `u.id = p_user_id::text` and `tf."userId" = p_user_id::text`, while both columns are UUID. PostgreSQL rejected the function definition with `42883: operator does not exist: uuid = text`.
- Fix: both comparisons now use the UUID parameter directly. No authentication, email, MFA, RBAC, RLS or business behavior was weakened.
- Regression: the migration unit test now requires both direct UUID predicates and rejects `p_user_id::text`; targeted result 4/4 passed.
- Full unit result after the fix: 148 passed, 0 failed, 0 skipped.
- PostgreSQL 18 bootstrap and live authenticated acceptance remain pending CI/authorized environment evidence; they are not claimed as passed.

Account Takeover Protection remains a release gate. Existing Better Auth rate limits, portal isolation, password reauthentication, session revocation and audit events are covered; security notifications, password-reset/recovery abuse acceptance and the full takeover matrix still require isolated live credentials and security review.

## Baseline revalidation (2026-12-31)

- Installed dependencies in this worktree with `npm ci --ignore-scripts`. Previously, module resolution reached the parent checkout's workspace packages. The earlier claim of an inherent M11 DTO incompatibility was not supported: local installation resolves the observed errors without DTO source changes.
- `npm run build`: PASS, including API, shared types, API client and both portals.
- `npm run test:unit`: 137 passed, 0 failed, 0 skipped with sandbox escalation for the local SMTP listener. The sandboxed run failed the SMTP assertion (`FAILED !== SENT`, test line 139); the same source passes outside those restrictions.
- P0 branch `4f9865f` is not an ancestor of this frontend branch. Its migration prefix 053 conflicts with existing M11 BI migration 053; the earlier MFA branch also uses occupied prefix 052. Integration must use an additive, reconciled migration sequence without modifying applied files.
- Docker and local PostgreSQL command-line tools were not found in this environment. No live acceptance or financial reconciliation result is claimed.
- Product/security decision resolved by the Product Owner on 2026-12-31: DISABLED suppresses all mandatory client MFA challenges, including administrative/financial/AI/workflow operations. Preserve factors needed for other memberships and independent platform MFA. AGENTS.md now records this explicit revision; backend implementation and live evidence remain pending.
- Backend implementation, account takeover protection, 66-action live acceptance and final integration handoff remain outstanding.

## Policy documentation commit checks (2026-12-31)

- Secret scan, repository ESLint, workspace typecheck, production dependency audit (0 vulnerabilities), and Prisma schema validation passed. Prisma validation used a placeholder localhost URL and did not migrate a database.
- Unit rerun with authorized local SMTP access: 137 passed, 0 failed, 0 skipped.
- Live suite invocation: 45 tests, 0 passed, 0 failed, 45 skipped because isolated PostgreSQL/API credentials are unavailable. This is BLOCKED acceptance, not a passing live regression run. No test was disabled or edited.
- The approved policy documentation does not certify runtime policy enforcement. The unchanged unit baseline still includes the old unconditional tenant-admin MFA assertion; policy implementation must update that coverage with the approved policy matrix and retain platform MFA denials.
