# Database Design & Tenant Isolation Plan

## Schemas
- **`sv_control`**: Control-plane tables (`tenant`, `operator`, `license`, `membership`, `feature_catalog`, `entitlement`, `audit`).
- **`sv_data`**: Tenant-scoped application data (`user_preference` in Milestone 01; future business tables in later milestones).

## Runtime Roles
1. **Migration Owner** (offline/CI migrations only): Owns `sv_control` and `sv_data` schemas and runs `001_foundation.sql`.
2. **`sv_tenant_api`** (API tenant data plane): `NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB`. Read-only on `sv_control` metadata via RLS; read/write on `sv_data` via RLS.
3. **`sv_platform_api`** (API platform control plane): `NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB`. Scoped access to `sv_control` only; zero grants on `sv_data`.

## Tenant Isolation Rules for Future Tables
- Every business table in `sv_data` MUST include `tenant_id uuid NOT NULL`.
- Foreign keys between tenant tables MUST be composite: `FOREIGN KEY (tenant_id, ref_id) REFERENCES parent(tenant_id, id)`.
- Every table MUST enable and force RLS (`ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`) checking `tenant_id = sv_control.request_tenant()` and active membership.
- Prisma (`packages/database/prisma/schema.prisma`) models both schemas with `multiSchema` for type-safe schema documentation and future controlled queries.
