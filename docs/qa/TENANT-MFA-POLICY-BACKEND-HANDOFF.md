# Tenant MFA Policy Backend Handoff

## Status

The frontend branch `feature/ui-tenant-mfa-self-service` adds an honest **My Security** surface in Client Setup. It reads the existing tenant system-settings response and uses the existing Better Auth TOTP enrollment and verification flow. It does not invent policy state, persist MFA state in browser storage, or weaken `verifyTenantContext(...)`.

## Verified current contracts

- `GET/PATCH /v1/tenants/:tenantId/system-settings` exposes only `mfa_required_for_all: boolean`.
- `verifyTenantContext(...)` enforces that boolean server-side by requiring `aal2` when it is true.
- Better Auth exposes current-factor discovery, `POST /api/auth/two-factor/enable`, and `POST /api/auth/two-factor/verify-totp` through `@sv/auth-client`.
- Platform tenant detail is read through the platform control-plane connection and does not expose customer `sv_data.system_settings`.
- No repository contract provides a tenant-scoped `REQUIRED | OPTIONAL | DISABLED` enum, policy history/actor metadata, or an authenticated personal TOTP disable operation.

## Required Antigravity/backend work

1. Add an authoritative tenant policy contract, preferably `mfa_policy: REQUIRED | OPTIONAL | DISABLED`, with an additive migration and a compatibility strategy for existing `mfa_required_for_all` data.
2. Add a platform-admin tenant policy read/write endpoint using `verifyPlatformOperator(...)`, explicit confirmation/reason validation, immutable audit details, and no access to customer business tables. Platform MFA (`aal2`) must remain independently mandatory.
3. Enforce the enum inside the tenant authorization transaction. `REQUIRED` must reject non-`aal2` protected requests; `DISABLED` must not prompt or allow enrollment for tenant policy purposes; `OPTIONAL` must permit a user’s personal setting.
4. Add a tenant-context policy DTO so Client Setup can render the effective policy without reading another tenant’s settings.
5. Add a secure personal MFA disable endpoint using current-password/re-authentication or an equivalent step-up, session revocation/re-enrollment semantics, audit event, rate limiting, and required-policy rejection. Never accept a frontend toggle as authorization.
6. Define whether existing enrolled factors remain active when policy is `DISABLED`; the frontend will follow the authoritative response and will not infer this behavior.

## Acceptance gates

- Cross-tenant read/write attempts return a fail-closed denial.
- Platform operator MFA remains required regardless of a tenant’s selected policy.
- Policy changes are confirmation-protected and append-only audited.
- Required/disabled/optional behavior is tested through the real API and Better Auth session assurance, including stale-session and revoked-session cases.
