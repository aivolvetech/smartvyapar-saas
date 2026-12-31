# Tenant MFA Policy & Self-Service — Backend Integration Handoff

**Backend Branch:** `feature/tenant-mfa-policy-backend`  
**Base:** `feature/m11-3-1-universal-ai-action-coverage` (`e9da5cd737e4d30434c0ed0eba68cef36c8e790f`)  
**Migration:** `055_tenant_mfa_policy.sql` (additive; preserves `mfa_required_for_all = true` as `REQUIRED` and keeps `sv_platform_api` isolated from `sv_data`)  
**Shared Types:** `@sv/shared-types` (`TenantMfaPolicy`, `TenantMfaPolicyDto`, `UpdatePlatformTenantMfaPolicyDto`, `PersonalMfaStatusDto`, `DisablePersonalMfaDto`, `DisablePersonalMfaResultDto`)  
**Typed Client:** `@sv/api-client` (`getPlatformTenantMfaPolicy`, `updatePlatformTenantMfaPolicy`, `getPersonalMfaStatus`, `disablePersonalMfa`)

## 1. Authoritative Policy Semantics
- **`REQUIRED`**: Every human interactive tenant session requires `aal2` MFA. Personal MFA disable is rejected (`403 Forbidden`).
- **`OPTIONAL`**: Default for new tenants without legacy `mfa_required_for_all = true`. Users with personal MFA enrolled require `aal2`; users without personal MFA can operate with `aal1`.
- **`DISABLED`**: Tenant-level and client-admin MFA requirements are disabled for client operations (`canTenantAdmin(..., { requireMfa: false })` and AI actions set `requiresMfa: false`). Existing enrolled Better Auth factors are **preserved (not deleted)** (`existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'`) unless the user explicitly disables their personal factor.
- **Platform Admin MFA:** Independently mandatory (`aal2`) at all times regardless of any tenant's policy.

## 2. Exact Endpoints, Permissions & Contracts

### Platform Admin (Requires Active Operator + `aal2` MFA)
- `GET /v1/platform/tenants/:id/mfa-policy`
  - Client method: `client.getPlatformTenantMfaPolicy(tenantId)`
  - Response: `TenantMfaPolicyDto`
- `PATCH /v1/platform/tenants/:id/mfa-policy`
  - Roles: `SUPER_ADMIN`, `PLATFORM_ADMIN` (`aal2` required)
  - Body: `{ mfaPolicy: 'REQUIRED' | 'OPTIONAL' | 'DISABLED', confirm: true, reason: string (5..500 chars) }`
  - Response: `TenantMfaPolicyDto`
  - Audit: Writes `TENANT_MFA_POLICY_UPDATED` with `before_state`, `after_state`, and `reason` to `sv_control.audit`.

### Client System Settings & Personal MFA Self-Service
- `GET /v1/tenants/:id/system-settings` & `PATCH /v1/tenants/:id/system-settings`
  - Includes `mfa_policy: TenantMfaPolicy` alongside `mfa_required_for_all: boolean` (derived as `mfa_policy === 'REQUIRED'`).
- `GET /v1/tenants/:id/mfa/status`
  - Permission: `core.context.read` (readable at `aal1` so users can inspect policy and enroll)
  - Client method: `client.getPersonalMfaStatus(tenantId)`
- `PATCH /v1/tenants/:id/mfa/preference`
  - Permission: `core.context.read`
  - Client method: `client.updatePersonalMfaPreference(tenantId, personalMfaEnabled)`
  - Updates `sv_data.user_mfa_preference` per tenant without deleting shared `ba_two_factor` secrets required by other `REQUIRED` memberships or Platform Admin. Rejected (`403`) if `tenant_policy === 'REQUIRED'`.
- `POST /v1/tenants/:id/mfa/disable` (Rate-limited: 5 req / 60s)
  - Permission: `core.context.read`
  - Client method: `client.disablePersonalMfa(tenantId, { currentPassword, totpCode?, confirm: true })`
  - Behavior: Rejects `REQUIRED` policy (`403`), rejects deleting shared factor if another active `REQUIRED` tenant or `sv_control.operator` depends on it (`403`), requires `aal2` if `effective_mfa_required`, verifies `currentPassword` against `sv_auth.ba_account`, deletes `sv_auth.ba_two_factor`, sets `ba_user."twoFactorEnabled" = false`, revokes all `sv_auth.ba_session` rows, logs `MFA_DISABLED` + `SESSION_REVOKED` + security alert.
  - Also see `docs/qa/ENTERPRISE-ACCOUNT-SECURITY-CODEX-HANDOFF.md` for Account Takeover Protection, personal session management, login history, alerts, and Platform Security Control Center APIs.

## 3. Error Contracts
- `400 Bad Request`: Missing/short `reason`, missing `confirm: true`, or personal MFA not currently enabled.
- `401 Unauthorized`: Invalid `currentPassword` or stale/revoked session token after MFA disable.
- `403 Forbidden`: `REQUIRED` policy blocking personal disable, missing `aal2`, cross-tenant access, or missing RBAC permission.
