# License & Entitlement Engine (M05.1 Hardened)

## Implemented
- **Configurable License Types (`sv_control.license_type`)**: `full_business_user`, `sales_user`, `inventory_user`, `accounting_user`, `pos_user`, `read_only_user` (`is_read_only = true`), `api_integration_user`, and `custom_license`. Supports admin configuration & activation/deactivation via `GET/POST /v1/platform/license-types` and `PATCH /v1/platform/license-types/:typeId`, defining:
  - `allowed_modules`
  - `max_permissions` (enforced by `AccessController.setProfilePermissions`, `OrganizationController.updateUserAssignments`, and `evaluateEntitlementAccess()`)
  - `default_validity_days`
  - `user_capacity`
  - `api_access`, `desktop_access`, `mobile_access`
  - `is_read_only`
  - `active`
- **Tenant License Type Allocation Pool (`sv_control.tenant_license_allocation`)**: Prevents tenant administrators from assigning license types that were not purchased/allocated to their tenant (`PUT /v1/platform/tenants/:id/license-allocations`). Tenant admins hold `SELECT`-only privilege under RLS.
- **Centralized Server-Side Enforcement (`verifyTenantContext` + `evaluateEntitlementAccess`)**: Every protected tenant route loads and validates active user (`sv_auth.is_user_active`), active tenant membership, valid tenant lifecycle (`ACTIVE`/`TRIAL`), valid subscription, active non-expired `license_assignment`, active `license_type`, read-only & channel caps, feature entitlements, object/field permissions, and branch/warehouse scope.
- **Atomic Seat Assignment, Revocation & Transfer**: `POST /v1/tenants/:id/licenses/assign`, `/revoke`, `/transfer` acquire `pg_advisory_xact_lock`, validate target user active membership/account within the same tenant, enforce `active_users` quota via `sv_control.consume_tenant_quota`, compute non-null `license_type_id` & clamped `expires_at`, and append immutable `sv_control.license_history` records.
- **Atomic Resource Quotas (`sv_control.consume_tenant_quota`)**:
  - **Operationally wired & atomic (`FOR UPDATE`)**: `active_users`, `organizations`, `branches`, `warehouses`.
  - **Reserved / future module metrics (not yet operational until corresponding modules ship)**: `custom_objects`, `custom_fields`, `api_requests`, `file_storage_mb`, `automation_executions`.
- **Append-Only Commercial Audit History (`009_m05_1_security_hardening.sql`)**: `UPDATE`, `DELETE`, and `TRUNCATE` are revoked from all runtime roles and blocked by `sv_control.prevent_history_mutation()` triggers on `audit`, `license_history`, `subscription_history`, and `tenant_status_history`.

## Planned (M06+)
- Automated billing, payment gateway webhooks, metered API rate-limit quota accounting, and runtime enforcement of business modules as each RDMS module ships.
