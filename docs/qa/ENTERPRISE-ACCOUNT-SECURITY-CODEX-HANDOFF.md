# Enterprise Account Security & MFA Control — Codex Frontend Handoff

**Backend Branch:** `feature/enterprise-account-security-mfa-policy`  
**Migrations:** `055_tenant_mfa_policy.sql`, `056_p0_portal_isolation_and_account_security.sql`  
**Shared Types:** `@sv/shared-types` (`packages/shared-types/src/index.ts`)  
**Typed Client:** `@sv/api-client` (`packages/api-client/src/index.ts`)

## 1. Personal MFA Self-Service & Multi-Tenant Preference
- `GET /v1/tenants/:id/mfa/status` -> `client.getPersonalMfaStatus(tenantId)`
  - Returns `PersonalMfaStatusDto`: `tenant_policy` (`REQUIRED | OPTIONAL | DISABLED`), `personal_mfa_enrolled`, `session_aal`, `effective_mfa_required`, `can_enroll`, `can_disable_personal_mfa`, `existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'`.
- `PATCH /v1/tenants/:id/mfa/preference` -> `client.updatePersonalMfaPreference(tenantId, personalMfaEnabled)`
  - Body: `{ personalMfaEnabled: boolean }`
  - Semantics: Updates `sv_data.user_mfa_preference` for the current tenant **without** deleting shared Better Auth `ba_two_factor` secrets required by other `REQUIRED` tenants or Platform Admin. Rejected (`403`) when `tenant_policy === 'REQUIRED'`.
- `POST /v1/tenants/:id/mfa/disable` -> `client.disablePersonalMfa(tenantId, { currentPassword, totpCode?, confirm: true })`
  - Semantics: Deletes the user's shared Better Auth TOTP factor only after password reauthentication (`401` on bad password), `aal2` check if `effective_mfa_required`, verifying `tenant_policy !== 'REQUIRED'` (`403`), and verifying no other active `REQUIRED` tenant or `sv_control.operator` depends on shared MFA (`403`). Revokes all sessions (`requires_reauthentication: true`).

## 2. Personal Active Sessions, Login History, Security Alerts & Password Change
- `GET /v1/account/security/sessions` -> `client.listMySecuritySessions()` -> `PersonalSecuritySessionDto[]` (returns `device_label`, `aal`, `portal_scope`, `ip_address`, `is_current`; **never** returns raw session tokens).
- `DELETE /v1/account/security/sessions/:sessionId` -> `client.revokeMySecuritySession(sessionId)`
- `POST /v1/account/security/sessions/revoke-others` -> `client.revokeOtherSecuritySessions()`
- `GET /v1/account/security/login-history?limit=50` -> `client.listMyLoginHistory(limit?)` -> `TenantAuthEventDto[]`
- `GET /v1/account/security/alerts?limit=50` -> `client.listMySecurityAlerts(limit?)` -> `SecurityAlertDto[]`
- `POST /v1/account/security/alerts/:alertId/ack` -> `client.acknowledgeMySecurityAlert(alertId)`
- `POST /v1/account/security/change-password` -> `client.changeMyPassword({ currentPassword, newPassword, revokeOtherSessions? })` (enforces enterprise password policy + breached-password blocklist, revokes other sessions, emits `PASSWORD_CHANGED` alert & email).

## 3. Platform Admin Security Control Center (`PLATFORM` session + `aal2` MFA mandatory)
- `GET /v1/platform/auth/session` -> `client.getPlatformAuthSession()`
- `GET /v1/platform/tenants/:id/mfa-policy` -> `client.getPlatformTenantMfaPolicy(tenantId)`
- `PATCH /v1/platform/tenants/:id/mfa-policy` -> `client.updatePlatformTenantMfaPolicy(tenantId, { mfaPolicy, confirm: true, reason })`
- `GET /v1/platform/security/config?tenantId=...` -> `client.getPlatformSecurityConfig(tenantId?)`
- `PATCH /v1/platform/security/config` -> `client.updatePlatformSecurityConfig({ ..., confirm: true, reason })`
- `GET /v1/platform/security/login-activity?limit=50&email=...` -> `client.listPlatformLoginActivity(limit?, email?)`
- `GET /v1/platform/security/suspicious-events?limit=50` -> `client.listPlatformSuspiciousEvents(limit?)`
- `POST /v1/platform/security/users/:userId/revoke-sessions` -> `client.revokePlatformUserSessions(userId, reason)`
- `POST /v1/platform/security/users/:userId/suspend` -> `client.suspendPlatformUserAccount(userId, reason)`
- `POST /v1/platform/security/users/:userId/recover` -> `client.recoverPlatformUserAccount(userId, reason)`
