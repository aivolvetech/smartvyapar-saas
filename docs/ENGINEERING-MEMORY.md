# Engineering Memory

## Current Milestone
- **Milestone**: 05.3 — Manual Acceptance Hardening & Invitation Quota Closure (`v0.1.0`)
- **Date**: 2026-12-09

## Implemented Functionality (M01 – M05.3)
- **M05.3 Manual Acceptance Hardening & Invitation Quota Closure (`011`–`014`)**:
  - **Targeted Security Closure (`011`–`012`)**: Added `quota_consumed_at` on `sv_auth.user_invitation`, hardened `sv_control.consume_invitation_seat_quota()` to lock the `PENDING` invitation row (`FOR UPDATE`), bind recipient identity to caller's verified email, block replay/double consumption, and prevent duplicate active licenses; implemented atomic `SECURITY DEFINER` `sv_control.accept_tenant_invitation()` (`#variable_conflict use_column`) plus `POST /v1/invitations/register` (strictly invitation-token gated).
  - **Tenant Onboarding RLS & Audit Fixes (`013`–`014`)**: Restored `CURRENT_USER` insert policies on `sv_data.organization` and `sv_data.organization_settings`, `sv_auth` schema usage + `SELECT (id)` + `INSERT` policy on `sv_auth.user_invitation` for `sv_platform_api`, and fixed PostgreSQL `42P08` parameter collision on `sv_control.audit` inserts.
  - **CLI Bootstrap & Portal Acceptance Fixes**: Fixed `ADMIN_DATABASE_URL` lookup and added masked TTY password input (`*`) with confirmation in `scripts/bootstrap-admin.mjs`; added `ipv4first` DNS order + idle pool error handling (`pool.on('error')`) in `packages/database`; fixed Better Auth `twoFactorRedirect` + TOTP `secret` extraction, MFA enrollment password prompts, persistent `Send Invite` token banner, invitation registration UI, and RBAC/licensing controls across `@sv/platform-admin` and `@sv/client-web`.
- **M05.2 Final Security Closure (`010_m05_2_security_closure.sql`)**:
  - Fixed `SECURITY DEFINER` caller validation in `sv_control.consume_tenant_quota()`: removed flawed `current_user = 'sv_tenant_api'` check, revoked execution from `sv_platform_api`/`sv_auth_api`/`sv_worker_api`, enforced tenant GUCs (`sv.tenant_id`, `sv.user_id`), active user (`sv_auth.is_user_active`), active `OWNER`/`ADMIN` membership (`sv_control.is_active_tenant_admin`), active subscription, single-step delta (`-1`/`+1`), reserved-metric blocking (`0A000`), and authoritative live-row anti-tampering (`UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT`); added `sv_control.consume_invitation_seat_quota` for onboarding and `session_user` caller verification in `sv_control.provision_initial_organization`.
  - Replaced optional fallback defaults in `verifyTenantContext()` with strict discriminated-union `TenantEndpointPolicy` (`CORE_TENANT`, `CORE_ADMIN`, `COMMERCIAL_MODULE`, `SUBSCRIPTION_RECOVERY`), seeded explicit core permissions (`core.context.read`, `core.preference.write`, `admin.organization`, `admin.access`, `admin.licensing`, `admin.subscription`), added `sv_data.permission_set_permission` + `PUT /v1/tenants/:id/permission-sets/:setId/permissions`, and eliminated all runtime permission fabrication.
  - Enforced organizational, branch, warehouse, and field-level scopes (`DENIED_ORGANIZATION_SCOPE`, `DENIED_BRANCH_SCOPE`, `DENIED_WAREHOUSE_SCOPE`, `DENIED_FIELD_ACCESS`) across `OrganizationController` and `TenancyController`.
  - Verified stored checksums `001`–`010` on Neon `smartvyapar-dev` (preserving `009` unmodified), double-run idempotency, and fresh isolated PostgreSQL 18 installation `000`–`010`.
  - Executed `tests/m05-2-security-closure.test.mjs` alongside all existing suites (**59/59 unit tests** + **14/14 live Neon/Better Auth E2E tests** = **73/73 passed**).
- **M05.1 Security Audit & Hardening (`009_m05_1_security_hardening.sql`)**: Centralized 12-point entitlement guard, `tenant_license_allocation` pool, immutable append-only history (`REVOKE` + `prevent_history_mutation()`), subscription lifecycle & downgrade reconciliation, Better Auth `rateLimit.customRules`, non-recursive `sv_control.is_active_tenant_admin`, final-seat API concurrency test, and CI updates.
- **M05 License, Subscription & Entitlement Engine (`008_m05_license_subscription_engine.sql`)**: Configurable `license_type` (8 types), `subscription` lifecycle, `upgrade_request`, `tenant_quota_usage`, and admin UIs.
- **M04.2 Live Neon PostgreSQL 18 + Better Auth Integration**: Restricted DB roles provisioned, `ba_*` tables synced, session-level TOTP `aal2` verified, interactive `admin:bootstrap` CLI.
- **M04 Platform Control Center (`004_m04_platform_control_center.sql`)**: 27-feature catalog, 4 plans, 6 platform operator roles, validated tenant transitions, 7-step idempotent Onboarding Wizard, metadata-only support sessions.
- **M03 Identity, Organizations & Salesforce RBAC (`003_m03_auth_and_access.sql`)**: Invitation-only `IdentityController`, Org/Branch/Warehouse/Department/FY CRUD, Profiles/Roles/Field-Security/Permission-Sets.
- **M01–M02 Enterprise SaaS Foundation (`000`–`002`)**: NestJS v11 API (`:3100`), React 18 portals (`:5173`, `:5174`), `FORCE ROW LEVEL SECURITY` multi-schema PostgreSQL foundation, `executeIdempotent`, `allocateDocumentNumber`, and vendor-neutral auth.

## Key Architectural Decisions
1. **Strict Endpoint Policies with Core vs Commercial Separation**: Core tenant administration (`admin.*`) and self-service (`core.*`) are governed explicitly by role/profile/permission-set grants and license/subscription/channel rules without conflating core admin access with commercial RDMS feature flags.
2. **Unconditional `SECURITY DEFINER` Guarding**: All privileged database helpers validate transaction GUCs, active roles, and authoritative state inside fixed `search_path = pg_catalog` blocks rather than relying on `current_user`.
3. **Credential-Separated CI**: Ordinary unit/static security tests run on every PR to `feature/enterprise-saas-foundation` without secrets; live PostgreSQL/Better Auth E2E tests run locally against dev Neon (`test:live`) and explicitly report skips in CI.

## Planned (Next: Milestone 06+)
- ERP/RDMS business modules (Sales Orders/Invoices, Purchases, Inventory/Warehouse stock movements, GST Accounting, POS), billing automation, and runtime metering for reserved quotas (`custom_objects`, `custom_fields`, `api_requests`, `file_storage_mb`, `automation_executions`).
- Full external OWASP ASVS Level 2 penetration test and production deployment approval.
