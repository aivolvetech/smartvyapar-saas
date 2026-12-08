# Security Test Report — M05.1 Hardening

**Date**: 2026-12-08
**Branch**: `feature/enterprise-saas-foundation`

## 1. Static & Unit Security Verification (`npm run test:unit` — 59/59 Passed, 0 Failed, 0 Skipped)

1. **Authorization Policy (`tests/authorization.test.mjs`)**: 23/23 passed (`decide()`, `canDelegate()`, `canPlatformAdmin()`).
2. **Environment Validation (`tests/env-validation.test.mjs`)**: 5/5 passed (HTTPS enforcement, distinct DB roles, fail-closed production boot).
3. **Database Foundation & Primitives (`tests/m02-database-foundation.test.mjs`)**: 6/6 passed (monetary decimal precision, `executeIdempotent`, `allocateDocumentNumber`, production seed guard, M02 RLS invariants).
4. **RBAC & Field-Level Security (`tests/m03-access-security.test.mjs`)**: 5/5 passed (`evaluateEffectiveAccess`, cycle detection, Better Auth secret >=32 chars).
5. **Migration Order & MFA Assurance (`tests/m04-1-verification.test.mjs`)**: 4/4 passed (`000`–`009` ordering, duplicate-prefix rejection, `user.twoFactorEnabled` non-bypass, unverified/expired/revoked session rejection).
6. **Platform Governance (`tests/m04-platform-security.test.mjs`)**: 3/3 passed (`canPlatformRole` matrix, tenant lifecycle state machine, M04 SQL invariants).
7. **M05.1 License & Subscription Engine (`tests/m05-license-subscription.test.mjs`)**: 4/4 passed (`evaluateEntitlementAccess` all 8 conditions + read-only/channel/max-permissions/inactive license types, `isValidSubscriptionTransition`, `canAllocateQuota`, `009` SQL immutability & atomic quota invariants).
8. **Security Regressions & Vendor-Neutral Auth (`tests/security-regression.test.mjs`, `tests/vendor-neutral-auth.test.mjs`)**: 9/9 passed (`canTenantAdmin` `aal2`, `withTenantScope` UUID guard, exception sanitization, `/v1/health/ready` 503 when unconfigured, `OidcJwtIdentityProvider` RS256 verification).

## 2. Live Neon PostgreSQL 18 & Better Auth E2E (`npm run test:live` — 12/12 Passed, 0 Failed, 0 Skipped)

Executed against Neon project `neon-celeste-desert` (`smartvyapar-dev`, PostgreSQL 18) with restricted roles (`sv_tenant_api`, `sv_platform_api`, `sv_auth_api`):

1. **Direct PostgreSQL Role, RLS & Immutability (`tests/db-integration.test.mjs` — 6/6 passed)**:
   - Restricted role privilege check (`NO SUPERUSER`, `NOBYPASSRLS`, no table ownership).
   - Cross-tenant `SELECT` / `INSERT` / `UPDATE` / `DELETE` isolation & missing-context fail-closed check.
   - `sv_platform_api` blocked from accessing `sv_data` customer tables.
   - Concurrent document sequence allocation uniqueness across 5 parallel transactions.
   - Immutable `sv_control.audit` rejection and DDL restriction.
2. **Better Auth & Admin MFA E2E (`tests/e2e-flows.test.mjs` — 4/4 passed)**:
   - Public sign-up disabled, valid credential login, `aal1` pre-MFA operator denied HTTP `403`, live TOTP MFA `aal2` granted HTTP `200`, session revocation immediately returns HTTP `401`.
3. **M05.1 Hardening & Concurrency Suite (`tests/m05-1-live-security.test.mjs` — 2/2 passed)**:
   - **Audit & commercial history immutability**: Verified PostgreSQL error `42501` against `sv_platform_api` (`UPDATE`/`DELETE` revoked) AND `neondb_owner` (`prevent_history_mutation()` trigger), plus `42501` RLS rejection for forged `sv_tenant_api` actor/action inserts.
   - **Final-seat concurrency**: Two simultaneous `POST /licenses/assign` calls for `candA` and `candB` against a 1-available-seat tenant -> strictly 1 `201` success, 1 `409 Conflict`, exact `2` active assignments, `active_users` quota `= 2`, and `ASSIGNED` history incremented by `1`.
   - **Concurrent transfers, revocations & branch quotas**: Exact 1 success / 1 rejection (`400`/`409`) under parallel API contention.
   - **All mandatory security regressions verified**: Revoked/expired user license denial (`403`), active/expired `TRIAL`, valid/expired `GRACE_PERIOD`, `EXPIRED` + scoped recovery `POST /upgrade-requests`, `SUSPENDED` denial, inactive license type (`403`/`400`), unallocated license type (`403`), `read_only_user` write rejection (`403`) + API channel rejection even with `x-sv-client-channel: WEB`, cross-tenant transfer rejection (`403`), capacity overflow (`409`), incompatible downgrade rejection (`409` with zero silent license revocations) + reconciled downgrade, tenant isolation (`403`), administrator `aal1` MFA denial (`403`), and session revocation (`401`).

## 3. Dependency, Secret & Schema Gates

- `npm run security:secrets`: `0 findings`.
- `npm audit --omit=dev --audit-level=high`: `0 vulnerabilities`.
- `npm audit --audit-level=high`: `0 vulnerabilities`.
- `npm run lint`, `npm run build`, `npm run typecheck`, `npx prisma validate`: All passed cleanly.
