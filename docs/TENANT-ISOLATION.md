# Multi-Tenant Data Isolation Architecture

## Defense-in-Depth Layers
1. **Identity Verification**: Every API request verifies its bearer token via `IdentityProvider` (`BetterAuthIdentityProvider`, `SupabaseIdentityProvider`, or `OidcJwtIdentityProvider`).
2. **Transaction-Local Security Context**: `withTenantScope()` validates `userId` and `tenantId` as strict UUIDs and executes `set_config('sv.user_id', $1, true)` and `set_config('sv.tenant_id', $2, true)` inside an explicit `BEGIN ... COMMIT` block. Rollback or connection release automatically clears transaction-local GUCs, preventing pool leakage.
3. **PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`)**: Every `sv_data` table and tenant-scoped `sv_control` table enforces RLS checking `tenant_id = sv_control.request_tenant()` AND active membership in `sv_control.membership`.
4. **Composite Foreign Keys**: Cross-table references include `tenant_id` (`FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id)`), making cross-tenant linking impossible even at the constraint level.
5. **Control-Plane / Data-Plane Separation**: `sv_platform_api` has `REVOKE ALL ON SCHEMA sv_data` — platform operators cannot query customer business tables.
