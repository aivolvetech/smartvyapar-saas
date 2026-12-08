# Neon PostgreSQL Setup Guide

## Connection Endpoints
Neon provides two endpoint types per branch:
1. **Direct Endpoint** (`ep-<project>.<region>.aws.neon.tech`): Required for `MIGRATION_DATABASE_URL` (`sv_migrator`) and `prisma` schema operations.
2. **Pooled Endpoint** (`ep-<project>-pooler.<region>.aws.neon.tech`): Recommended for `TENANT_DATABASE_URL`, `PLATFORM_DATABASE_URL`, and `AUTH_DATABASE_URL` (`sv_tenant_api`, `sv_platform_api`, `sv_auth_api`).

## TLS & Pooling Compatibility
- Always require `sslmode=verify-full` in all connection strings.
- Because `@sv/database` uses transaction-local `set_config(..., true)` inside explicit `BEGIN ... COMMIT` blocks, it is fully compatible with Neon's PgBouncer transaction pooling.

## Required Environment Variables (`apps/api/.env`)
```env
MIGRATION_DATABASE_URL=postgresql://sv_migrator:PASSWORD@ep-project.region.aws.neon.tech/smartvyapar?sslmode=verify-full
AUTH_DATABASE_URL=postgresql://sv_auth_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
TENANT_DATABASE_URL=postgresql://sv_tenant_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
PLATFORM_DATABASE_URL=postgresql://sv_platform_api:PASSWORD@ep-project-pooler.region.aws.neon.tech/smartvyapar?sslmode=verify-full
```
