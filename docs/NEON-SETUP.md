# Neon PostgreSQL Setup Guide

## Connection Endpoints
Neon provides two endpoint types per branch:
1. **Direct Endpoint** (`ep-<project>.<region>.aws.neon.tech`): Required for `MIGRATION_DATABASE_URL` (`sv_migrator`) and `prisma` schema operations.
2. **Pooled Endpoint** (`ep-<project>-pooler.<region>.aws.neon.tech`): Recommended for `TENANT_DATABASE_URL`, `PLATFORM_DATABASE_URL`, and `AUTH_DATABASE_URL` (`sv_tenant_api`, `sv_platform_api`, `sv_auth_api`).

## Bootstrapping on Neon
1. Create an independent development Neon project (never connect to production).
2. Set `ADMIN_DATABASE_URL` (Neon project owner direct endpoint) and `MIGRATION_DATABASE_URL` (direct endpoint).
3. Run `npm run db:bootstrap` to apply `000`–`004` with checksum tracking in `sv_control.schema_migrations`.
4. Set `AUTH_DATABASE_URL`, `TENANT_DATABASE_URL`, and `PLATFORM_DATABASE_URL` using the `-pooler` endpoint with `sslmode=verify-full`.
- Always require `sslmode=verify-full` in all connection strings.
- Because `@sv/database` uses transaction-local `set_config(..., true)` inside explicit `BEGIN ... COMMIT` blocks, it is fully compatible with Neon's PgBouncer transaction pooling.

## Required Environment Variables (`apps/api/.env`)
```env
MIGRATION_DATABASE_URL=postgresql://sv_migrator:PASSWORD@ep-project.region.aws.neon.tech/smartvyapar?sslmode=verify-full
AUTH_DATABASE_URL=postgresql://sv_auth_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
TENANT_DATABASE_URL=postgresql://sv_tenant_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
PLATFORM_DATABASE_URL=postgresql://sv_platform_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
```
