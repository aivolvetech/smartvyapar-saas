# Engineering Memory

## Current Milestone
- **Milestone**: 05 — License, Subscription & Entitlement Engine (`v0.1.0`)
- **Date**: 2026-12-08

## Implemented Functionality
- Configurable `license_type` (8 types), `subscription` lifecycle + `subscription_history`, `license_history`, `upgrade_request`, and `tenant_quota_usage` (`008_m05_license_subscription_engine.sql`).
- Centralized 8-condition `evaluateEntitlementAccess()` & `canAllocateQuota()` in `@sv/authorization`.
- `PlatformLicensingController` & `TenantLicensingController` + extended Platform Admin and Client Admin UIs.
- Live Neon `smartvyapar-dev` integration verified: `000`–`005` migrations applied, `sv_migrator`/`sv_auth_api`/`sv_tenant_api`/`sv_platform_api`/`sv_worker_api` provisioned, `dev_seed.sql` loaded, Better Auth 1.7.30 active at `/api/auth/*`, and `64/64` tests passing (0 failed, 0 skipped).
- Interactive `npm run admin:bootstrap` script ready for `SUPER_ADMIN` creation.
- Fixed P0 MFA assurance bug in `BetterAuthIdentityProvider`: `aal2` now requires explicit session-level MFA assurance (`session.aal`, `session.twoFactorVerified`, or `session.mfaVerifiedAt`), never `user.twoFactorEnabled`.
- Reusable idempotent migration runner (`scripts/db-migrate.mjs`) with `sv_control.schema_migrations` checksum tracking, bootstrap runner (`scripts/db-bootstrap.mjs`), and disposable Docker PostgreSQL compose (`infrastructure/docker-compose.db.yml`).
- Fixed `BetterAuthIdentityProvider` HTTP-only cookie forwarding and `emailVerified` enforcement.
- Better Auth server (`better-auth` + `twoFactor` plugin) mounted at `/api/auth/*`, plus `jose`-powered `OidcJwtIdentityProvider` and optional `SupabaseIdentityProvider`.
- Platform Control Center (`PlatformController`, `PlatformGovernanceController`, 12-section `apps/platform-admin` UI, and 7-step atomic idempotent Onboarding Wizard).
- 27-feature commercial catalog with dependency checks, 4 subscription plans (`Starter`, `Professional`, `Enterprise`, `Custom`), 6 granular platform operator roles, validated tenant lifecycle transitions, and time-limited metadata-only support sessions.
- Identity lifecycle (`IdentityController`), Organization/Branch/Warehouse/Department/FY CRUD (`OrganizationController`), and Salesforce-style Profiles/Roles/Field-Security/Permission-Sets (`AccessController` + `evaluateEffectiveAccess()`).
- Client Portal `AdminConsole` and Platform Admin auth/MFA/recovery screens.
- npm workspaces monorepo (`apps/api`, `apps/client-web`, `apps/platform-admin`, `packages/*`) with Node.js 22 LTS pinned in `.nvmrc` and CI.
- Vendor-neutral backend `IdentityProvider` abstraction (`BetterAuthIdentityProvider`, `SupabaseIdentityProvider`, and `OidcJwtIdentityProvider` with `RS256`/`ES256` JWKS verification).
- Vendor-neutral frontend `@sv/auth-client` package decoupling both React portals from direct auth SDK imports.
- M02 Database Foundation: `000_roles_and_privileges.sql`, `002_m02_enterprise_foundation.sql`, and Prisma `schema.prisma` covering `sv_control`, `sv_auth`, and `sv_data` (Platform, Organization, Identity, Authorization, System entities) with `FORCE ROW LEVEL SECURITY` and composite tenant FKs.
- Transaction primitives (`executeIdempotent`, `allocateDocumentNumber`, `assertValidMonetaryDecimal`) and guarded dev-only seed (`scripts/seed-dev.mjs`).
- Centralized branding (`DEFAULT_BRANDING` / `resolveBranding()` in `@sv/shared-types`): **Smart Vyapar RDMS** (*Retail & Distribution Management System*), **AIVOLVE Tech**.
- NestJS v11 API on port `3100` with `/v1/health` (200 liveness), `/v1/health/ready` (503 when unconfigured/unreachable), `/v1/docs` (OpenAPI), `/v1/tenants/*`, `/v1/platform/tenants/*`, `helmet` CSP, `ThrottlerGuard`, `AllExceptionsFilter`, strict CORS, and `zod@^4.6.7` env/input validation.
- React 18 + Vite frontends for Client Web (`:5173`) and Platform Admin (`:5174`), plus `npm run dev:all` runner.
- Pure deny-by-default `@sv/authorization` policy engine (`decide`, `canDelegate`, `canPlatformAdmin`, `canTenantAdmin`).
- PostgreSQL RLS migration (`001_foundation.sql`) with `FORCE ROW LEVEL SECURITY` on all control and data tables, `REVOKE UPDATE, DELETE, TRUNCATE` on `sv_control.audit`, and Prisma schema (`schema.prisma`).
- CI workflow (`.github/workflows/ci.yml`) with production and full `npm audit --audit-level=high` gates, Dockerfiles (`infrastructure/`), and secret scanner (`scripts/scan-secrets.mjs`).

## Key Architectural Decisions
1. **Modular Monolith**: Kept tenancy and platform control-plane inside `apps/api` with shared workspace packages (`shared-types`, `authorization`, `api-client`, `ui`, `database`) rather than premature microservices.
2. **Fail-Closed Unconfigured Mode**: When Supabase/DB credentials are absent in development, `/v1/health` and `/v1/health/ready` report `unconfigured` honestly while all auth/DB routes return `503 Service Unavailable`. Production mode refuses to boot without credentials.
3. **Separate DB Roles**: Enforced `sv_tenant_api` and `sv_platform_api` separation at both env validation and DB startup.

## Known Risks & Blockers
- **Database & Auth Verification Blocked**: Live PostgreSQL RLS enforcement and Supabase Auth/MFA require provisioning a dev Supabase project.
- **Remote Git History**: `origin/main` on `https://github.com/aivolvetech/smartvyapar-saas` currently holds desktop repository commit `6bf713f`. Dedicated branch `feature/enterprise-saas-foundation` is used locally without overwriting `main`.

## Pending Work (Next: Milestone 02)
- Provision dev Supabase project, apply `001_foundation.sql`, and execute live RLS & cross-tenant integration tests.
- Implement tenant onboarding, user invitations, seat allocation, and tenant admin MFA enforcement.
