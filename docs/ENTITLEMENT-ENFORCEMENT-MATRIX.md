# Entitlement Enforcement Matrix — M05.1

Every tenant API route in `apps/api` is governed fail-closed by `AuthService.verifyRequest(req)` followed by centralized `verifyTenantContext(client, identity, tenantId, options)` and PostgreSQL RLS (`sv_tenant_api`).

## Endpoint Policy Matrix

| Endpoint | Controller Method | Policy Mode | Auth / MFA | Checked Conditions | Atomic Quota |
|---|---|---|---|---|---|
| `GET /v1/tenants` | `TenancyController.listTenants` | Authenticated Membership Discovery | Session Cookie / JWT (`aal1+`) | Active user (`sv_auth.is_user_active`), active memberships, `ACTIVE`/`TRIAL` tenants | — |
| `POST /v1/invitations/accept` | `IdentityController.acceptInvitation` | **Narrow Onboarding Exception** | Session Cookie / JWT (`aal1+`), Email Match | Pending non-expired invitation, active/trial tenant, valid subscription, active license type & seat cap | `active_users (+1)` |
| `POST /v1/tenants/:id/upgrade-requests` | `TenantLicensingController.submitUpgradeRequest` | **Narrow Subscription Recovery Exception** | `OWNER`/`ADMIN` + MFA (`aal2`) | Active user, active membership, non-`SUSPENDED`/non-`ARCHIVED` tenant, non-`CANCELLED`/non-`SUSPENDED` subscription, active target plan | — |
| `GET /v1/tenants/:id/context` | `TenancyController.getContext` | Full Read Entitlement | Session (`aal1+`) | Active user, membership, tenant `ACTIVE`/`TRIAL`, valid sub, active non-expired user license & type, channel check | — |
| `PATCH /v1/tenants/:id/preference` | `TenancyController.updatePreference` | Full Write Entitlement | Session (`aal1+`) | Same as above + `write: true` (blocks `READ_ONLY` license/type) | — |
| `GET /v1/tenants/:id/sales/access` | `TenancyController.probeSalesAccess` | Full Module/Feature/Scope Probe | Session (`aal1+`) | Same as above + `feature='sales'`, `module='sales_orders'`, `sales.read`/`sales.create`, `write`, `channel`, optional `branchId`/`warehouseId` | — |
| `GET /v1/tenants/:id/subscription` | `TenantLicensingController.getSubscriptionOverview` | Full Read Entitlement | Session (`aal1+`) | Active user, membership, tenant, valid subscription, active user license & type | — |
| `POST /v1/tenants/:id/licenses/assign` | `TenantLicensingController.assignLicense` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + allocated active license type + target user active member + seat cap | `active_users (+1)` |
| `POST /v1/tenants/:id/licenses/revoke` | `TenantLicensingController.revokeLicense` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + non-self target + advisory lock | `active_users (-1)` |
| `POST /v1/tenants/:id/licenses/transfer` | `TenantLicensingController.transferLicense` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + same-tenant active destination user + active allocated type | Net 0 (atomic) |
| `GET /v1/tenants/:id/users` | `IdentityController.listUsers` | Full Read Entitlement | Session (`aal1+`) | Active user, membership, tenant, valid subscription, active user license & type | — |
| `GET /v1/tenants/:id/invitations` | `IdentityController.listInvitations` | Tenant Admin Read | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `admin.users` + MFA | — |
| `POST /v1/tenants/:id/invitations` | `IdentityController.createInvitation` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + seat cap + `OWNER` constraint | Checked vs `seats` |
| `DELETE /v1/tenants/:id/invitations/:invitationId` | `IdentityController.revokeInvitation` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | — |
| `PATCH /v1/tenants/:id/users/:userId/status` | `IdentityController.updateUserStatus` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + non-self deactivation | `active_users (-1)` on revoke |
| `DELETE /v1/tenants/:id/users/:userId` | `IdentityController.removeUser` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + non-self removal | `active_users (-1)` on revoke |
| `GET /v1/tenants/:id/{organizations,branches,departments,warehouses,financial-years}` | `OrganizationController` | Full Read Entitlement | Session (`aal1+`) | Full entitlement + RLS tenant isolation | — |
| `POST /v1/tenants/:id/organizations` | `OrganizationController.createOrganization` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | `organizations (+1)` |
| `PATCH /v1/tenants/:id/organizations/:orgId` | `OrganizationController.updateOrganization` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | `organizations (+1/-1)` on `active` toggle |
| `POST /v1/tenants/:id/branches` | `OrganizationController.createBranch` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | `branches (+1)` |
| `POST /v1/tenants/:id/warehouses` | `OrganizationController.createWarehouse` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | `warehouses (+1)` |
| `POST /v1/tenants/:id/{departments,financial-years}` & `PATCH .../settings` | `OrganizationController` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` | — |
| `PUT /v1/tenants/:id/users/:userId/assignments` | `OrganizationController.updateUserAssignments` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + active member + `profile_permission <= lt.max_permissions` | — |
| `GET /v1/tenants/:id/{permissions/catalog,profiles,roles,permission-sets}` | `AccessController` | Full Read Entitlement | Session (`aal1+`) | Full entitlement + RLS tenant isolation | — |
| `POST/PUT /v1/tenants/:id/{profiles,roles,permission-sets}` | `AccessController` | Tenant Admin Write | `OWNER`/`ADMIN` + MFA (`aal2`) | Full entitlement + `write` + `admin.users` + `max_permissions` check + anti-self-escalation + cycle detection | — |
| `ALL /v1/platform/*` | `Platform*Controller` | Platform Control Plane | Active Operator + MFA (`aal2`) | `verifyPlatformOperator` role matrix (`SUPER_ADMIN`, `BILLING_ADMIN`, `PLATFORM_ADMIN`, etc.) | Plan-scoped quota reconciliation |
