# Smart Vyapar RDMS — Phase 1 Production Deployment Runbook

## 1. Required Environment Variables (`apps/api`)
- `NODE_ENV=production`
- `HOST=0.0.0.0` (required for container/PaaS ingress; defaults to `127.0.0.1` for local dev)
- `PORT=3100` (or platform-injected port)
- `AUTH_PROVIDER=better_auth` (or `oidc` / `supabase`)
- `BETTER_AUTH_URL=https://<api-origin>` (HTTPS mandatory in production)
- `BETTER_AUTH_SECRET=<64-hex-secret>` (minimum 32 characters; never commit)
- `CLIENT_WEB_ORIGIN=https://<client-origin>`
- `PLATFORM_ADMIN_ORIGIN=https://<platform-admin-origin>`
- Restricted PostgreSQL role URLs (must be distinct roles without `SUPERUSER` or `BYPASSRLS`):
  - `TENANT_DATABASE_URL` (`sv_tenant_api`)
  - `PLATFORM_DATABASE_URL` (`sv_platform_api`)
  - `AUTH_DATABASE_URL` (`sv_auth_api`)
  - `WORKER_DATABASE_URL` (`sv_worker_api`)
  - `MIGRATION_DATABASE_URL` (`sv_migrator`, used only during controlled migration jobs)

## 2. Health, Readiness & Graceful Shutdown
- **Liveness:** `GET /v1/health` returns `200` with process metadata.
- **Readiness:** `GET /v1/health/ready` checks database connectivity (`tenantPool` and `platformPool`) and auth configuration, returning `503` when dependencies are unavailable.
- **Graceful Shutdown:** `app.enableShutdownHooks()` drains PostgreSQL pools in `DatabaseService.onModuleDestroy()` on `SIGTERM` / `SIGINT`.
- **API Docs & Security Headers:** Swagger (`/v1/docs`) is disabled when `NODE_ENV=production`; Helmet CSP (`default-src 'none'`, `frame-ancestors 'none'`) and `Cache-Control: no-store` are enforced; unified CORS restricts origins to `CLIENT_WEB_ORIGIN` and `PLATFORM_ADMIN_ORIGIN`.

## 3. Database Migration & Backup Gate
1. Run `node scripts/db-migrate.mjs` using `MIGRATION_DATABASE_URL` before rolling out new API containers.
2. Verify all migrations (`000`–`050`+) pass checksum validation with zero mismatches.
3. Verify Neon PITR / logical backup drill per [DATABASE-BACKUP-RESTORE.md](DATABASE-BACKUP-RESTORE.md).

## 4. Phase 1 Scope Boundaries
- Domestic INR stock goods, operational sales/purchase/inventory/accounting/distribution workflows.
- **Not certified in Phase 1:** statutory GST return filing / e-invoice / e-way compliance, live payment gateway settlement, live bank-provider APIs, or external OWASP ASVS Level 2 penetration-test certification.
