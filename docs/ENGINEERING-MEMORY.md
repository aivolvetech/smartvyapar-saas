# Engineering Memory

## Current Milestone
- **Milestone**: 01 — Project Initialization (`v0.1.0`)
- **Date**: 2026-12-08

## Implemented Functionality
- npm workspaces monorepo (`apps/api`, `apps/client-web`, `apps/platform-admin`, `packages/*`).
- NestJS v11 API with `/v1/health`, `/v1/health/ready`, `/v1/docs` (OpenAPI), `/v1/tenants/*`, `/v1/platform/tenants/*`, `helmet` CSP, `ThrottlerGuard`, strict CORS, and `zod` env/input validation.
- React 18 + Vite frontends for Client Web (`:5173`) and Platform Admin (`:5174`).
- Pure deny-by-default `@sv/authorization` policy engine.
- PostgreSQL RLS migration (`001_foundation.sql`) and Prisma schema (`schema.prisma`).
- CI workflow (`.github/workflows/ci.yml`), Dockerfiles (`infrastructure/`), and secret scanner (`scripts/scan-secrets.mjs`).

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
