# Architecture & Threat Model — Enterprise Account Security, Portal Isolation & Configurable MFA

## 1. Portal & Identity Isolation Architecture
- **Dual Better Auth Instances:** Client Portal authenticates exclusively through `/api/auth/*` (cookie prefix `better-auth`, `portalScope = 'CLIENT'`), while Platform Control Center authenticates exclusively through `/api/platform-auth/*` (cookie prefix `sv-platform-auth`, `portalScope = 'PLATFORM'`).
- **Database Session Enforcer (`databaseHooks.session.create.before` & `/get-session` `after`):** Only active operators verified via `sv_control.get_active_platform_operator(user_id)` receive `portalScope = 'PLATFORM'`. Non-operator credentials are rejected (`403 Forbidden`) at Platform Admin sign-in.
- **API Boundary Separation:** All `/v1/platform/*` controllers call `authService.verifyPlatformRequest(req)` (rejecting `CLIENT` cookies/tokens), while `/v1/tenants/*` and `/v1/account/*` call `authService.verifyRequest(req)` (rejecting `PLATFORM` cookies/tokens). `sv_platform_api` never accesses `sv_data`.

## 2. Tri-State Tenant MFA Policy Matrix

| Policy | Client Login (`aal1`) | Client Business & Admin APIs | Personal Toggle / Disable | Platform Admin (`sv_control.operator`) |
|---|---|---|---|---|
| `REQUIRED` | Must step up to `aal2` | Requires `aal2` inside `verifyTenantContext` | Blocked (`403 Forbidden`) | Always requires `aal2` + `PLATFORM` |
| `OPTIONAL` | `aal2` if enrolled & pref ON | Follows `personalMfaEnrolled && personalMfaPreference` | Permitted; per-tenant `user_mfa_preference` preserves shared TOTP | Always requires `aal2` + `PLATFORM` |
| `DISABLED` | No mandatory challenge | Permitted without `aal2`; RBAC/RLS/licenses/approvals remain enforced | Shared `ba_two_factor` factor preserved for other memberships | Always requires `aal2` + `PLATFORM` |

## 3. Threat Model & Account Takeover Protection Controls

| Threat | Mitigation & Verification |
|---|---|
| Credential stuffing / Brute-force | Account + IP progressive throttling and temporary lockout in `sv_auth.login_attempt_throttle`; generic `401`/`429` error responses prevent account enumeration |
| Breached / Weak passwords | `validateEnterprisePassword` checks configurable min length, complexity, email-part exclusion, and SHA-256 breached credential blocklist on `/v1/account/security/change-password` |
| Cross-portal privilege escalation | Dual Better Auth mount points + `portalScope` DB check + `canPlatformAdmin` rejecting `portalScope === 'CLIENT'` |
| Shared MFA deletion locking out other tenants | `sv_control.user_requires_shared_mfa_elsewhere` blocks global factor deletion; `sv_data.user_mfa_preference` provides safe per-tenant opt-out |
| Silent takeover / Unknown sessions | `sv_auth.known_user_device` new-device detection + `sv_auth.security_alert` + `EmailService` notifications + `/v1/account/security/sessions` revoke & revoke-others |
| Sensitive secret exposure in audit/API | Passwords, TOTP secrets, recovery codes, and raw session tokens are stripped/never persisted in `sv_auth.auth_event`, `sv_auth.security_alert`, `sv_control.audit`, or session DTOs |

## 4. Migration Compatibility (`000`–`056`)
- Historical migrations `000`–`054` remain unmodified (all checksums intact).
- `055_tenant_mfa_policy.sql`: Additive columns (`mfa_policy`), legacy backfill (`mfa_required_for_all = true -> 'REQUIRED'`), `sv_auth.is_user_mfa_enrolled(uuid)`.
- `056_p0_portal_isolation_and_account_security.sql`: Reconciles PR #34 `"portalScope"` & `sv_control.get_active_platform_operator(uuid)` as additive migration `056`, adds `sv_data.user_mfa_preference` (`FORCE ROW LEVEL SECURITY`), `sv_control.user_requires_shared_mfa_elsewhere`, `sv_control.security_policy_config`, `sv_auth.login_attempt_throttle`, `sv_auth.known_user_device`, `sv_auth.security_alert`, and extended `sv_auth.auth_event` types.
