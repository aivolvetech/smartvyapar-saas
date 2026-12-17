# Smart Vyapar RDMS — M10.8 Staging Deployment Checklist

## 1. API Service (`@sv/api` / `infrastructure/Dockerfile.api`)
- `NODE_ENV=production` (enables fail-closed env validation & disables `/v1/docs` Swagger)
- `HOST=0.0.0.0` (set in `Dockerfile.api`; required for container/PaaS ingress)
- `PORT=3100`
- `AUTH_PROVIDER=better_auth`
- `BETTER_AUTH_URL=https://<staging-api-domain>` (HTTPS mandatory in production mode)
- `BETTER_AUTH_SECRET=<secret-manager-value>` (>= 32 chars; never commit)
- `CLIENT_WEB_ORIGIN=https://<staging-client-domain>`
- `PLATFORM_ADMIN_ORIGIN=https://<staging-admin-domain>`
- Dedicated least-privilege Neon staging DB role URLs (`sv_tenant_api`, `sv_platform_api`, `sv_auth_api`, `sv_worker_api`, plus `sv_migrator` for migration jobs only)

## 2. Web Portals (`@sv/client-web` & `@sv/platform-admin` / `infrastructure/Dockerfile.web`)
Build-time Vite environment arguments (must be supplied during `docker build` / static build):
- `VITE_API_URL=https://<staging-api-domain>/v1`
- `VITE_BETTER_AUTH_URL=https://<staging-api-domain>`
- `VITE_AUTH_PROVIDER=better_auth`

## 3. Pre-Cutover & Post-Cutover Verification
1. Run `node scripts/db-migrate.mjs` against staging `MIGRATION_DATABASE_URL` (`001`–`050` with `0` checksum errors).
2. Bootstrap initial staging Super Admin via `npm run admin:bootstrap` and enroll TOTP MFA (`aal2`).
3. Verify `GET https://<staging-api-domain>/v1/health` (`200`) and `GET https://<staging-api-domain>/v1/health/ready` (`200`).
4. Verify CORS preflight (`OPTIONS`) only echoes `CLIENT_WEB_ORIGIN` and `PLATFORM_ADMIN_ORIGIN` and includes `X-SV-Client-Channel`.
5. Verify `SIGTERM` triggers `DatabaseService.onModuleDestroy()` pool cleanup cleanly.
