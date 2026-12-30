# Tenant MFA Policy Backend Handoff

## Status

### Approved Product Owner policy (2026-12-31)

This section supersedes earlier assumptions about mandatory client-admin step-up and the previously unresolved DISABLED semantics. Implementation is pending; documentation approval is not evidence of runtime enforcement.

| Policy | Client login and all otherwise authorized client operations |
| --- | --- |
| REQUIRED | Require MFA for every user, including Tenant Administrators. |
| OPTIONAL | Honor the user's securely managed personal MFA preference. |
| DISABLED | No mandatory MFA challenge, including administration, financial/sensitive transactions, AI actions and workflows. |

Platform Admin MFA remains mandatory regardless of tenant policy. Retain enrollment secrets needed by other memberships/platform authentication. Preserve permissions, RLS, entitlements, approval processes, financial validation, confirmation tokens and audit records. Never promote a password-only session to aal2 to satisfy legacy guards.

### Antigravity integration and isolated acceptance request

No Antigravity messaging connector is available in this session; this is a repository handoff, not a confirmed delivery or live-test reservation.

1. Integrate P0 portal binding before policy work: client and platform sessions/cookies must remain independent, including dual-role identities, bearer tokens, MFA challenges and operator revocation.
2. Resolve migration numbering against the target branch and its applied migration ledger. Prefixes 052 and 053 are already occupied on this branch. Do not rename or change applied migrations/checksums. Add new migrations for missing P0/policy changes after verifying the target ledger and prerequisites.
3. Design client login around a server-verified tenant context: membership checks precede policy decisions, a tenant hint is not authorization, and switching to a REQUIRED tenant must challenge. Account-global Better Auth enrollment must not force a challenge for a DISABLED tenant or remove factors required elsewhere. Use established Better Auth integration, not custom cryptography.
4. Centralize effective client MFA evaluation across tenant guards, admin authorization helpers, financial services, AI preview/confirmation/replay, workflow execution and recovery. Policy exemptions affect only the MFA predicate. Revalidate current policy on requests and confirmation; preserve worker delegation checks and true session assurance.
5. Return typed effective-policy, personal-preference, enrollment and actual-assurance fields with allowed self-service actions. A failed/unknown policy read must not render OPTIONAL or enable mutations. Secure preference changes require reauthentication, CSRF protection, rate limiting, audit and session invalidation as appropriate; do not globally delete a shared factor.
6. Account Takeover Protection must cover credential stuffing, account enumeration, session fixation/revocation, password reset and recovery abuse, cross-portal challenge reuse, security-change notifications and auditable security events without recording secrets. Controls must not silently reintroduce mandatory client MFA under DISABLED.
7. Antigravity: provide an authorized disposable PostgreSQL environment via secure configuration, its verified synthetic-only identity, applied migration ledger, API URLs and synthetic accounts covering all policies, roles and cross-tenant/platform memberships. Do not place credentials in this document or test evidence. No customer databases are authorized.
8. Run live P0 isolation and policy transitions first, then takeover regression, all 66 AI actions, financial reconciliation and complete regression. Report exact commit, test command, pass/fail/skip counts and sanitized evidence paths. Mocked results do not satisfy live acceptance.

Required scenarios include DISABLED administrator/financial/AI/workflow operations at actual aal1, REQUIRED denials at aal1, optional personal on/off, dual-tenant switching with retained secrets, mandatory platform MFA, concurrent policy changes, permission-denied operations under every policy, confirmation replay and unknown outcomes. Financial reconciliation must verify authoritative ledger and inventory invariants using isolated synthetic transactions.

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
6. Preserve existing factors needed elsewhere while suppressing mandatory client challenges for DISABLED, as approved above; do not treat account-global enrollment as the effective tenant requirement.

## Acceptance gates

- Cross-tenant read/write attempts return a fail-closed denial.
- Platform operator MFA remains required regardless of a tenant’s selected policy.
- Policy changes are confirmation-protected and append-only audited.
- Required/disabled/optional behavior is tested through the real API and Better Auth session assurance, including stale-session and revoked-session cases.
