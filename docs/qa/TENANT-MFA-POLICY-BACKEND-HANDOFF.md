# Tenant MFA Policy & Self-Service — Backend Integration Handoff

Integrated Codex branch: feature/tenant-mfa-p0-integration
Migration compatibility: see docs/qa/MFA-P0-MIGRATION-COMPATIBILITY.md

**Backend Branch:** `feature/tenant-mfa-p0-integration`
**Base:** `feature/m11-3-1-universal-ai-action-coverage` (`e9da5cd737e4d30434c0ed0eba68cef36c8e790f`)  
**Migrations:** `055_tenant_mfa_policy.sql` plus `056_p0_auth_portal_isolation.sql` (additive; existing migration checksums unchanged)
**Shared Types:** `@sv/shared-types` (`TenantMfaPolicy`, `TenantMfaPolicyDto`, `UpdatePlatformTenantMfaPolicyDto`, `PersonalMfaStatusDto`, `DisablePersonalMfaDto`, `DisablePersonalMfaResultDto`)  
**Typed Client:** `@sv/api-client` (`getPlatformTenantMfaPolicy`, `updatePlatformTenantMfaPolicy`, `getPersonalMfaStatus`, `disablePersonalMfa`)

## Migration defect closure (2026-12-31)

CI run 52941110333 identified a PostgreSQL `42883` error in migration 055. The authoritative schema defines `sv_auth.ba_user.id` and `sv_auth.ba_two_factor."userId"` as `uuid`; the enrollment helper incorrectly compared each to `p_user_id::text`. Both predicates now compare directly to the UUID parameter. A migration unit regression asserts the two UUID-safe predicates and rejects the defective cast. Migration 056 was reviewed for the same class of mismatch and contains no invalid UUID/text comparison.

## 1. Authoritative Policy Semantics
- **`REQUIRED`**: Every human interactive tenant session requires `aal2` MFA. Personal MFA disable is rejected (`403 Forbidden`).
- **`OPTIONAL`**: Default for new tenants without legacy `mfa_required_for_all = true`. Users with personal MFA enrolled require `aal2`; users without personal MFA can operate with `aal1`.
- **`DISABLED`**: Tenant-level and client-admin MFA requirements are disabled for client operations (`canTenantAdmin(..., { requireMfa: false })` and AI actions set `requiresMfa: false`). Existing enrolled Better Auth factors are **preserved (not deleted)** (`existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'`) unless the user explicitly disables their personal factor.
- **Platform Admin MFA:** Independently mandatory (`aal2`) at all times regardless of any tenant's policy.
- **Cross-scope factor preservation:** A personal factor cannot be deleted while another active REQUIRED tenant membership or active Platform Admin identity depends on the account-wide factor.

OPTIONAL uses the computed effective requirement for tenant-admin authorization: an unenrolled user remains aal1, while a user with a personal factor requires aal2. DISABLED passes requireMfa false to tenant-admin authorization while retaining RBAC, RLS, licensing and business validation.
- **Cross-scope factor preservation:** A personal factor cannot be deleted while the user has another active REQUIRED tenant membership or an active Platform Admin operator identity. DISABLED suppresses the current tenant's mandatory challenge while preserving authentication required elsewhere.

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
  - Now includes `mfa_policy: TenantMfaPolicy` alongside `mfa_required_for_all: boolean` (derived as `mfa_policy === 'REQUIRED'`).
- `GET /v1/tenants/:id/mfa/status`
  - Permission: `core.context.read` (readable at `aal1` so users can inspect policy and enroll)
  - Client method: `client.getPersonalMfaStatus(tenantId)`
  - Response: `PersonalMfaStatusDto` (`tenant_policy`, `personal_mfa_enrolled`, `session_aal`, `effective_mfa_required`, `can_enroll`, `can_disable_personal_mfa`, `existing_factors_behavior`).
- `POST /v1/tenants/:id/mfa/disable` (Rate-limited: 5 req / 60s)
  - Permission: `core.context.read`
  - Client method: `client.disablePersonalMfa(tenantId, { currentPassword, totpCode?, confirm: true })`
  - Behavior: Rejects `REQUIRED` policy (`403`), requires `aal2` if `effective_mfa_required`, verifies `currentPassword` against `sv_auth.ba_account`, deletes `sv_auth.ba_two_factor`, sets `ba_user."twoFactorEnabled" = false`, revokes all `sv_auth.ba_session` rows for the user, logs `MFA_DISABLED` + `SESSION_REVOKED` in `sv_auth.auth_event` and `PERSONAL_MFA_DISABLED` in `sv_control.audit`.
  - Response: `DisablePersonalMfaResultDto` (`sessions_revoked`, `requires_reauthentication: true`). Client UI should redirect to login after disable.

## 3. Error Contracts
- `400 Bad Request`: Missing/short `reason`, missing `confirm: true`, or personal MFA not currently enabled.
- `401 Unauthorized`: Invalid `currentPassword` or stale/revoked session token after MFA disable.
- `403 Forbidden`: `REQUIRED` policy blocking personal disable, missing `aal2`, cross-tenant access, or missing RBAC permission.
