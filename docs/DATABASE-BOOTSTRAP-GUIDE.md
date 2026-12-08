# Database Bootstrap Guide — Smart Vyapar RDMS

## Step 1: Provision PostgreSQL (Option A: Neon or Option B: Local Docker)
- **Option A (Neon)**: Create an independent development Neon project (never use a production database). Note both the direct endpoint (for `MIGRATION_DATABASE_URL`) and `-pooler` endpoint (for runtime roles).
- **Option B (Docker)**:
  ```bash
  docker compose -f infrastructure/docker-compose.db.yml up -d
  ```

## Step 2: Bootstrap Roles & Migrations
Run `npm run db:bootstrap` with `ADMIN_DATABASE_URL` and `MIGRATION_DATABASE_URL` set. This executes:
1. `000_roles_and_privileges.sql` (`sv_migrator`, `sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, `sv_worker_api`)
2. `001_foundation.sql` through `004_m04_platform_control_center.sql` tracked in `sv_control.schema_migrations` (repeat-safe via SHA-256 checksums).

## Step 3: Verify
```bash
npm run test:db
```
