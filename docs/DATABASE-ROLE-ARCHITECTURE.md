# PostgreSQL Role Architecture

| Role | Login | Privileges | Allowed Schemas | Purpose |
|---|---|---|---|---|
| `sv_migrator` | `NOLOGIN` (or CI-only) | `NOSUPERUSER NOBYPASSRLS` | Owns `sv_control`, `sv_auth`, `sv_data` | Offline/CI schema migrations only |
| `sv_auth_api` | `LOGIN` | `NOSUPERUSER NOBYPASSRLS NOINHERIT` | `sv_auth` (RW), `sv_control.membership`/`tenant` (R) | Authentication runtime |
| `sv_tenant_api` | `LOGIN` | `NOSUPERUSER NOBYPASSRLS NOINHERIT` | `sv_control` (R metadata), `sv_data` (RLS RW) | Tenant application runtime |
| `sv_platform_api` | `LOGIN` | `NOSUPERUSER NOBYPASSRLS NOINHERIT` | `sv_control` (scoped RW), `sv_data` (**NONE**) | Platform super-admin control plane |
| `sv_worker_api` | `LOGIN` | `NOSUPERUSER NOBYPASSRLS NOINHERIT` | Scoped RLS access (configured per job) | Background worker runtime |

All runtime roles enforce `search_path = pg_catalog` and startup validation (`assertRestrictedDatabaseRoles`) fails closed if any runtime role has elevated privileges or table ownership.
