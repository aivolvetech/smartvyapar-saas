# Database Migration Guide

## Migration Ordering
1. `000_roles_and_privileges.sql`: Provision `sv_migrator`, `sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, `sv_worker_api` as privileged admin.
2. `001_foundation.sql`: Initialize `sv_control` and `sv_data` baseline tables, RLS helper functions, and initial policies (run as `sv_migrator`).
3. `002_m02_enterprise_foundation.sql`: Non-destructive upgrade adding `sv_auth`, platform/organization/authorization/system tables, and `FORCE ROW LEVEL SECURITY` policies (run as `sv_migrator`).
4. `seeds/dev_seed.sql`: Development-only seed via `ALLOW_DEV_SEED=true npm run seed:dev` (never in production).

## Prisma Consistency
Validate schema consistency with:
```bash
npm run prisma:validate -w @sv/database
```

## Rollback & Recovery
- Take a Neon branch snapshot or `pg_dump` before applying migrations.
- `002_m02_enterprise_foundation.sql` uses additive `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` statements; rollback in staging/prod by restoring the pre-migration Neon branch/snapshot rather than running destructive `DROP` statements.
