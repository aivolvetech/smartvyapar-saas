# Security Test Report — Milestone 01 (Post-Hardening)

## Executed & Verified
1. **Dependency Audit (`npm audit --omit=dev` and `npm audit`)**:
   - Remediated all 5 high-severity vulnerabilities (`zod` upgraded to `^4.6.7`, `prisma` pinned to `~6.12.0`).
   - Result: **0 vulnerabilities** across both production and full dependency trees.
2. **Authorization Policy Unit Tests (`tests/authorization.test.mjs`)**:
   - Verified deny-by-default across 16 `decide()` scenarios, `canDelegate()` escalation/seat boundaries, and `canPlatformAdmin()` `aal2` MFA + identity checks.
3. **Environment Validation Tests (`tests/env-validation.test.mjs`)**:
   - Verified non-HTTPS `SUPABASE_URL` rejection, identical tenant/platform DB URL rejection, placeholder handling, standardized port `3100`, and production fail-closed startup.
4. **Security Regression Tests (`tests/security-regression.test.mjs`)**:
   - Verified `canTenantAdmin()` `aal2` MFA & role enforcement, `withTenantScope()` UUID validation, `AllExceptionsFilter` error sanitization, `DEFAULT_BRANDING` resolution, and `GET /v1/health/ready` returning **HTTP 503** when dependencies are unconfigured.
5. **M02 Database Foundation & Transaction Tests (`tests/m02-database-foundation.test.mjs`)**:
   - Verified `assertValidMonetaryDecimal()` exact decimal enforcement, `executeIdempotent()` replay and payload-mismatch conflict rejection, `allocateDocumentNumber()` formatting, `assertDevelopmentSeedingAllowed()` production guard, `BetterAuthIdentityProvider` selection, and M02 SQL migration RLS/secret_ref invariants.
6. **M03 Authentication, RBAC & Field Security Tests (`tests/m03-access-security.test.mjs`)**:
   - Verified `evaluateEffectiveAccess()` across disabled users, suspended tenants, cross-tenant, unauthorized branches/warehouses, and field-level read/edit restrictions.
   - Verified `detectRoleHierarchyCycle()` blocks self-loops and multi-hop cycles.
   - Verified `BetterAuth` minimum 32-char secret enforcement and fail-closed unconfigured behavior.
7. **M04 Platform Control Center Security Tests (`tests/m04-platform-security.test.mjs`)**:
   - Verified `canPlatformRole()` mandatory `aal2` MFA and granular operator role matrix (`SUPER_ADMIN`, `BILLING_ADMIN`, `READ_ONLY`).
   - Verified `isValidTenantTransition()` lifecycle state machine and terminal `ARCHIVED` state protection.
   - Verified `004_m04_platform_control_center.sql` 27-feature catalog, `SECURITY DEFINER` `SET search_path = pg_catalog`, `FORCE ROW LEVEL SECURITY`, and zero `sv_data` SELECT grants for `sv_platform_api`.
8. **M04.1 / M04.2 Migration Tracking & Better Auth MFA Assurance Tests (`tests/m04-1-verification.test.mjs`)**:
   - Verified `000`–`004` strict migration ordering and duplicate-prefix rejection.
   - Verified `BetterAuthIdentityProvider` rejects unverified emails, expired sessions, and revoked sessions.
   - Verified `user.twoFactorEnabled: true` alone does NOT grant `aal2` (blocks pre-MFA/password-only admin bypass); only explicit session-level MFA assurance (`session.aal === 'aal2'` / `session.twoFactorVerified === true` / `session.mfaVerifiedAt`) grants `aal2`.
9. **Secret Scanning (`npm run security:secrets`)**:
   - Verified 0 committed secrets and 0 non-example `.env` files.

## Executed & Verified (Live Neon PostgreSQL 18 + Better Auth)
- **Live PostgreSQL RLS & Role Tests (`tests/db-integration.test.mjs`)**: **6/6 passed** against Neon `smartvyapar-dev` using `sv_tenant_api` and `sv_platform_api`.
- **Live Better Auth & Portal E2E Tests (`tests/e2e-flows.test.mjs`)**: **4/4 passed** (public sign-up disabled, valid login, `aal1` pre-MFA denial `403`, live TOTP MFA `aal2` dashboard `200`, session revocation `401`).
- **M05 License, Subscription & Entitlement Tests (`tests/m05-license-subscription.test.mjs`)**: Verified 8-condition `evaluateEntitlementAccess()`, `canAllocateQuota()`, `sv_tenant_api` blocked from modifying `subscription`/`license`, cross-tenant `license_assignment` blocked by RLS, and concurrent seat duplicate prevention.

## Remaining Pre-Production Gates
- Full OWASP ASVS Level 2 external penetration test and live TOTP 2FA challenge verification via interactive `SUPER_ADMIN` login.
- **OWASP ASVS Level 2 Full Verification & Penetration Testing**: Scheduled for pre-production milestones.

> **Disclaimer**: Passing starter unit and regression tests does NOT certify production readiness or full OWASP ASVS Level 2 compliance.
