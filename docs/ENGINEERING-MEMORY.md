# Engineering Memory

## Current Milestone
- **Milestone**: 05.1 — Independent Security Audit, Centralized Entitlements & Hardening (`v0.1.0`)
- **Date**: 2026-12-08

## Implemented Functionality (M01 – M05.1)
- **M05.1 Security Hardening (`009_m05_1_security_hardening.sql`)**:
  - Centralized 12-point server-side enforcement in [`verifyTenantContext`](./../apps/api/src/common/tenant-guard.helper.ts) & [`evaluateEntitlementAccess`](./../packages/authorization/src/index.ts): active user (`sv_auth.is_user_active`), active membership, tenant lifecycle (`ACTIVE`/`TRIAL`), valid subscription, active non-expired `license_assignment`, active `license_type` (`is_read_only`, `max_permissions`, `allowed_modules`, `api_access`, `desktop_access`, `mobile_access`), feature entitlement, object/field permissions, and branch/warehouse scope.
  - Applied `verifyTenantContext` across every protected tenant endpoint (`TenancyController`, `TenantLicensingController`, `OrganizationController`, `AccessController`, `IdentityController`) with narrowly scoped exceptions documented for `POST /v1/invitations/accept` (onboarding) and `POST /v1/tenants/:id/upgrade-requests` (`SUBSCRIPTION_RECOVERY` requiring `OWNER`/`ADMIN` + `aal2` MFA).
  - Added `sv_control.tenant_license_allocation` pool (`PUT /v1/platform/tenants/:id/license-allocations`), `PATCH /v1/platform/license-types/:typeId`, and safe non-null backfill for `license_type_id`, `expires_at`, subscriptions, and quota counts.
  - Enforced append-only immutability on `audit`, `license_history`, `subscription_history`, and `tenant_status_history` (`REVOKE UPDATE, DELETE, TRUNCATE` + `prevent_history_mutation()` trigger + verified-actor `tenant_license_history_insert` RLS policy).
  - Implemented transaction-safe atomic quota function `sv_control.consume_tenant_quota` + `assertAndConsumeQuota()` wired into `active_users`, `organizations`, `branches`, and `warehouses` (`custom_objects`, `custom_fields`, `api_requests`, `file_storage_mb`, `automation_executions` reserved for future milestones).
  - Hardened `PlatformLicensingController` subscription state machine (`isValidSubscriptionTransition`), `graceEndsAt` checks, renewal future-date checks, and downgrade capacity/quota/feature reconciliation without silently revoking licenses.
  - Fixed Better Auth `/get-session` rate-limit false positives via `rateLimit.customRules` and resolved self-referencing RLS recursion on `sv_control.membership` via `sv_control.is_active_tenant_admin()`.
  - Updated `.github/workflows/ci.yml` PR branch target to `[feature/enterprise-saas-foundation, main]`, split `test:unit` (59/59 passed) and `test:live` (12/12 passed on live Neon PostgreSQL 18 + Better Auth), and updated docs (`README.md`, `AGENTS.md`, `ENTITLEMENT-ENFORCEMENT-MATRIX.md`, `M05.1-SECURITY-HARDENING-REPORT.md`).
- **M05 License, Subscription & Entitlement Engine (`008_m05_license_subscription_engine.sql`)**: Configurable `license_type` (8 types), `subscription` lifecycle, `upgrade_request`, `tenant_quota_usage`, and admin UIs.
- **M04.2 Live Neon PostgreSQL 18 + Better Auth Integration**: `sv_migrator`, `sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, `sv_worker_api` provisioned; `ba_*` tables synced; session-level TOTP `aal2` enforcement verified; `admin:bootstrap` interactive SUPER_ADMIN CLI ready.
- **M04 Platform Control Center (`004_m04_platform_control_center.sql`)**: 27-feature catalog with dependency checks, 4 subscription plans, 6 platform operator roles, validated tenant transitions, 7-step atomic idempotent Onboarding Wizard, and audited metadata-only support sessions.
- **M03 Identity, Organizations & Salesforce RBAC (`003_m03_auth_and_access.sql`)**: Invitation-only `IdentityController`, Org/Branch/Warehouse/Department/FY CRUD (`OrganizationController`), Profiles/Roles/Hierarchy/Field-Security/Permission-Sets (`AccessController`).
- **M01–M02 Enterprise SaaS Foundation (`000`–`002`)**: NestJS v11 API (`:3100`), React 18 portals (`:5173`, `:5174`), `FORCE ROW LEVEL SECURITY` multi-schema PostgreSQL foundation, `executeIdempotent`, `allocateDocumentNumber`, and vendor-neutral auth (`BetterAuth`, `OIDC`, `Supabase`).

## Key Architectural Decisions
1. **Modular Monolith & Dual Restricted Pools**: Single NestJS API process with separate restricted pools (`sv_tenant_api` with RLS, `sv_platform_api` strictly barred from `sv_data`), transactional `set_config` GUCs, and Better Auth mounted prior to `express.json()`.
2. **Fail-Closed Entitlements & Non-Silent Downgrades**: Protected tenant routes evaluate every boundary inside DB transactions; platform plan downgrades block with `409 Conflict` when active licenses or quota usage exceed target limits rather than silently revoking customer access.
3. **Credential-Separated CI**: Ordinary unit/static security tests run on every PR to `feature/enterprise-saas-foundation` without secrets; Neon/Better Auth E2E integration tests run cleanly on developer workstations (`test:live`) and explicitly report skipped status in CI without storing DB secrets in GitHub Actions.

## Planned (Next: Milestone 06+)
- ERP/RDMS business modules (Sales Orders/Invoices, Purchases, Inventory/Warehouse stock movements, GST Accounting, POS), webhook/billing automation, and runtime metering for reserved quotas (`custom_objects`, `custom_fields`, `api_requests`, `file_storage_mb`, `automation_executions`).
- Full external OWASP ASVS Level 2 penetration test and production environment deployment approval.
