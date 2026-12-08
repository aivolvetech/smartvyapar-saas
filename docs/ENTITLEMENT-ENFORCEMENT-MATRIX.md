# Entitlement Enforcement Matrix — M05.2 Security Closure

Every tenant API route in `apps/api` is governed fail-closed by `AuthService.verifyRequest(req)` followed by centralized `verifyTenantContext(client, identity, tenantId, policy)` and PostgreSQL RLS (`sv_tenant_api`). There are **no default or fabricated permissions**: every endpoint declares an explicit `TenantEndpointPolicy` union (`CORE_TENANT`, `CORE_ADMIN`, `COMMERCIAL_MODULE`, or `SUBSCRIPTION_RECOVERY`), and effective grants are loaded exclusively from `sv_control.membership.grants`, `sv_data.profile_permission`, and `sv_data.permission_set_permission`.

## Endpoint Policy Matrix

| Endpoint | Policy Category | Auth / MFA | Required Permission | Feature / Module | Scopes & Atomic Quota |
|---|---|---|---|---|---|
| `GET /v1/tenants` | Authenticated Discovery | Session / JWT (`aal1+`) | — | — | `sv_auth.is_user_active`, active memberships on `ACTIVE`/`TRIAL` tenants |
| `POST /v1/invitations/accept` | **Permitted Onboarding Exception** | Session / JWT (`aal1+`), Email Match | Valid pending invitation token | Active sub + `license_type` allocation | `consume_invitation_seat_quota` (`active_users +1`) |
| `POST /v1/tenants/:id/upgrade-requests` | **Permitted Recovery Exception (`SUBSCRIPTION_RECOVERY`)** | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.subscription` | Non-`SUSPENDED`/`ARCHIVED` tenant, non-`CANCELLED`/`SUSPENDED` sub | Verified active target plan |
| `GET /v1/tenants/:id/context` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace (non-commercial) | User/membership/sub/user-license/type + channel check |
| `PATCH /v1/tenants/:id/preference` | `CORE_TENANT` (`write: true`) | Session (`aal1+`) | `core.preference.write` | Core workspace (non-commercial) | Blocks `READ_ONLY` license/type + channel check |
| `GET /v1/tenants/:id/subscription` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Full entitlement + RLS |
| `GET /v1/tenants/:id/sales/access` | `COMMERCIAL_MODULE` (`write` from query) | Session (`aal1+`) | `sales.read` / `sales.create` | `feature='sales'`, `module='sales_orders'` | `organizationId`, `branchId`, `warehouseId`, `targetField`, `channel` |
| `POST /v1/tenants/:id/licenses/assign` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.licensing` | Core administration | Allocated active license type, active target member, `consume_tenant_quota('active_users', 1)` |
| `POST /v1/tenants/:id/licenses/revoke` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.licensing` | Core administration | Non-self target; revokes row before `consume_tenant_quota('active_users', -1)` |
| `POST /v1/tenants/:id/licenses/transfer` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.licensing` | Core administration | Same-tenant active destination user, active allocated license type |
| `GET /v1/tenants/:id/users` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Tenant-isolated read |
| `GET /v1/tenants/:id/invitations` | `CORE_ADMIN` (`write: false`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.users` | Core administration | Full entitlement + MFA |
| `POST /v1/tenants/:id/invitations` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.users` | Core administration | Checked vs `seats`; only `OWNER` invites `OWNER` |
| `DELETE /v1/tenants/:id/invitations/:invitationId` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.users` | Core administration | Full entitlement + MFA |
| `PATCH /v1/tenants/:id/users/:userId/status` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.users` | Core administration | Non-self deactivation; `consume_tenant_quota('active_users', -1)` after revoke |
| `DELETE /v1/tenants/:id/users/:userId` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.users` | Core administration | Non-self removal; `consume_tenant_quota('active_users', -1)` after revoke |
| `GET /v1/tenants/:id/organizations` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Optional `?organizationId=`, operator scoped by `allowedOrganizations` |
| `POST /v1/tenants/:id/organizations` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `consume_tenant_quota('organizations', 1)` |
| `PATCH /v1/tenants/:id/organizations/:orgId` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `targetOrganizationId`; updates active flag before `-1` quota release |
| `GET /v1/tenants/:id/branches` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | `?organizationId=`, `?branchId=`, operator scoped by `allowedBranches` |
| `POST /v1/tenants/:id/branches` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `targetOrganizationId`; `consume_tenant_quota('branches', 1)` |
| `GET /v1/tenants/:id/departments` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Optional `?organizationId=`, `?branchId=` |
| `POST /v1/tenants/:id/departments` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `targetOrganizationId`, verified active `branchId` |
| `GET /v1/tenants/:id/warehouses` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | `?organizationId=`, `?branchId=`, `?warehouseId=`, operator scoped by `allowedWarehouses` |
| `POST /v1/tenants/:id/warehouses` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | Verified `(organizationId, branchId)`; `consume_tenant_quota('warehouses', 1)` |
| `GET /v1/tenants/:id/financial-years` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Optional `?organizationId=` |
| `POST /v1/tenants/:id/financial-years` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `targetOrganizationId` |
| `PATCH /v1/tenants/:id/organizations/:orgId/settings` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.organization` | Core administration | `targetOrganizationId` |
| `PUT /v1/tenants/:id/users/:userId/assignments` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.access` | Core administration | Active target member; `profile_permission <= lt.max_permissions` |
| `GET /v1/tenants/:id/{permissions/catalog,profiles,roles,permission-sets}` | `CORE_TENANT` (`write: false`) | Session (`aal1+`) | `core.context.read` | Core workspace | Tenant-isolated read |
| `POST/PUT /v1/tenants/:id/{profiles,roles,permission-sets}` & `permission-sets/:setId/permissions` | `CORE_ADMIN` (`write: true`) | `OWNER`/`ADMIN` + MFA (`aal2`) | `admin.access` | Core administration | `max_permissions` cap, anti-self-escalation, role cycle guard |
| `ALL /v1/platform/*` | Platform Control Plane | Active Operator + MFA (`aal2`) | Platform Role Matrix | Control plane only | `sv_platform_api` strictly barred from `sv_data` |
