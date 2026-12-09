# Smart Vyapar RDMS — M06 Implementation Report

**Product:** Smart Vyapar RDMS (`v0.1.0`)
**Company:** AIVOLVE Tech
**Repository:** `aivolvetech/smartvyapar-saas` (`feature/enterprise-saas-foundation`)
**Baseline Commit:** `d4ae21a40c9320d5becbafefaed8f6997afd3436`

---

## 1. Executive Summary

Milestone **M06 — Advanced Client Administration** delivered a Salesforce-inspired Client Setup & Administration Engine across the PostgreSQL multi-tenant schema, NestJS API (`@sv/api`), typed SDKs (`@sv/shared-types`, `@sv/api-client`), and Client Web Portal (`@sv/client-web`), while preserving M01–M05.3 security guarantees (`FORCE RLS`, restricted roles, Better Auth `aal2` MFA, invitation binding, commercial licensing, and atomic quotas).

---

## 2. Database Migrations (`015` – `016`)

Migrations `000`–`014` and their checksums were preserved unmodified. Two additive migrations were applied and verified twice for idempotency on Neon `smartvyapar-dev` (`prisma validate` passed):

- **`packages/database/migrations/015_m06_advanced_client_admin.sql`**
  - Seeded M06 permissions (`admin.security`, `admin.company`, `reports.read`) into `sv_control.permission` and backfilled `admin.security` / `admin.company` onto active `OWNER`/`ADMIN` memberships.
  - Updated `sv_control.accept_tenant_invitation()` so newly accepted `OWNER`/`ADMIN` memberships receive M06 core administration grants.
  - Extended `sv_data.profile` (`is_system`, `allowed_modules`), `sv_data.role` (`description`), `sv_data.permission_set` (`description`), `sv_data.organization` (`gstin`, `phone`, `address_json`), `sv_data.branch` (`phone`, `address_json`), `sv_data.warehouse` (`address_json`), and `sv_data.system_settings` (`time_format`, `default_locale`, `session_timeout_minutes`, `mfa_required_for_all`).
  - Added `sv_data.company_profile` with `ENABLE` + `FORCE ROW LEVEL SECURITY` (`tenant_isolation` for `sv_tenant_api`, zero access for `sv_platform_api`).
  - Added `sv_auth.auth_event` with `ENABLE` + `FORCE ROW LEVEL SECURITY` (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `MFA_VERIFIED`, `MFA_ENROLLED`, `SESSION_REVOKED`).
  - Granted tenant-scoped `SELECT` on `sv_control.audit` (`tenant_audit_select` policy for active tenant admins) while keeping audit strictly append-only.
  - Added least-privilege `SECURITY DEFINER` helpers (`SET search_path = pg_catalog`, granted solely to `sv_tenant_api`):
    - `sv_control.list_tenant_security_sessions(uuid)` (redacts tokens/secrets/passwords)
    - `sv_control.revoke_tenant_user_session(uuid, uuid, uuid)`
    - `sv_control.list_tenant_auth_events(uuid)`
    - `sv_control.update_tenant_member_role(uuid, uuid, text)` (anti-self-escalation, OWNER-only `OWNER` edits, concurrent `LAST_OWNER_PROTECTED` guard)
- **`packages/database/migrations/016_m06_1_role_update_fix.sql`**
  - Added `#variable_conflict use_column` and explicit table-aliased `WHERE` qualification inside `sv_control.update_tenant_member_role`.

---

## 3. Backend API Endpoints Implemented

### Identity & User Administration (`apps/api/src/identity/identity.controller.ts`)
- Enhanced `PATCH /v1/tenants/:id/users/:userId/status` and `DELETE /v1/tenants/:id/users/:userId` with concurrent `FOR UPDATE` **Last-Active-Owner** protection (`ConflictException` `409`) and OWNER-only guard (`ForbiddenException` `403`).
- `PATCH /v1/tenants/:id/users/:userId/role` — delegates role transitions to `sv_control.update_tenant_member_role()`.
- `GET /v1/tenants/:id/users/:userId/details` — returns membership, profile, hierarchy role, permission sets, branch/warehouse assignments, active license metadata, MFA enrollment status, and last login timestamp.
- `GET /v1/tenants/:id/users/:userId/effective-access` — centralized server-side inspector evaluating account, membership, tenant lifecycle, subscription validity, user license & read-only status, effective permissions with source attribution (`MEMBERSHIP_GRANT`, `PROFILE`, `PERMISSION_SET`), field-level security, organizational scope, and explicit denial reasons.

### RBAC Profiles, Hierarchy & Permission Sets (`apps/api/src/access/access.controller.ts`)
- `GET /v1/tenants/:id/profiles/:profileId`
- `PATCH /v1/tenants/:id/profiles/:profileId`
- `POST /v1/tenants/:id/profiles/:profileId/clone`
- `DELETE /v1/tenants/:id/profiles/:profileId` (blocks `is_system` and profiles with assigned users)
- `GET /v1/tenants/:id/roles/tree` (returns parent links + assigned user counts)
- `PATCH /v1/tenants/:id/roles/:roleId`
- `POST /v1/tenants/:id/roles/:roleId/move` (validates multi-hop cycle safety via `detectRoleHierarchyCycle`)
- `DELETE /v1/tenants/:id/roles/:roleId` (blocks system roles, parent nodes, and assigned roles)
- `GET /v1/tenants/:id/permission-sets/:setId`
- `PATCH /v1/tenants/:id/permission-sets/:setId`
- `POST /v1/tenants/:id/permission-sets/:setId/clone`
- `DELETE /v1/tenants/:id/permission-sets/:setId/assign/:userId`
- Enhanced `setProfilePermissions`, `setPermissionSetPermissions`, and `assignPermissionSet` with `canDelegate` bounded delegation and license compatibility enforcement (`is_read_only`, `max_permissions`).

### Company, Organization & Document Numbering (`apps/api/src/organization/organization.controller.ts`)
- `GET /v1/tenants/:id/company-profile` and `PUT /v1/tenants/:id/company-profile`
- `GET /v1/tenants/:id/system-settings` and `PATCH /v1/tenants/:id/system-settings`
- `GET /v1/tenants/:id/organizations/:orgId/settings`
- `PATCH /v1/tenants/:id/branches/:branchId` and `PATCH /v1/tenants/:id/warehouses/:warehouseId` (atomic quota consumption/release)
- `GET /v1/tenants/:id/number-sequences`, `POST /v1/tenants/:id/number-sequences`, `PATCH /v1/tenants/:id/number-sequences/:seqId`

### Security Center (`apps/api/src/security/security.controller.ts`) & Better Auth Hooks (`apps/api/src/auth/better-auth.server.ts`)
- Non-blocking `after` middleware hooks in Better Auth record `LOGIN_SUCCESS`, `LOGIN_FAILED`, `MFA_VERIFIED`, and `MFA_ENROLLED` into `sv_auth.auth_event`.
- `GET /v1/tenants/:id/security/sessions`
- `POST /v1/tenants/:id/security/sessions/revoke`
- `GET /v1/tenants/:id/security/auth-events`
- `GET /v1/tenants/:id/security/audit-logs` (`?category=ALL|PERMISSIONS`)
- `GET /v1/tenants/:id/security/license-history`

---

## 4. Client Setup UI (`apps/client-web/src/setup/*` & `RdmsWorkspace.tsx`)

- **`SetupWorkspace.tsx`**: Centralized Setup navigation rail separated from daily RDMS business modules, featuring **Quick Find** search, **Setup Home**, **Recently Visited**, and **Frequently Used** shortcuts.
- **`UsersManagementPanel.tsx`**: Uses `@sv/ui` `RecordList` and `RecordDetail`, invitation token banner, membership activation/role control, profile/hierarchy/branch/warehouse assignment, multi-permission-set attach/detach, license seat assign/revoke/transfer, and direct link to Effective Access Inspector.
- **`RoleHierarchyPanel.tsx`**: Expandable visual reporting role tree with Create, Edit, Move parent (cycle-protected), and Delete actions.
- **`ProfilesPanel.tsx`**: Profile CRUD, Clone, Object/System permission matrix, Module visibility, Field-Level Security upsert table, and assigned users list.
- **`PermissionSetsPanel.tsx`**: Permission set CRUD, Clone, bounded grant matrix, and multi-user assign/unassign controls.
- **`EffectiveAccessPanel.tsx`**: Live server-evaluated Effective Access & Denial Reason report per user.
- **`CompanyOrgSettingsPanel.tsx`**: Legal company info, GSTIN, logo preview, addresses, timezone/currency/date/time/number formats, MFA policy, Org/Branch/Warehouse/Dept/FY management, and Document Numbering preferences.
- **`SecurityCenterPanel.tsx`**: Active sessions & immediate revocation, login/MFA/failure events, immutable admin/permission audit logs, license history, and non-interactive **M07 Schema Readiness** status.

---

## 5. M07 Foundation Prepared (Runtime Deferred)

Extensible draft metadata TypeScript interfaces were added to `packages/shared-types/src/index.ts`:
- `CustomObjectMetadata`
- `CustomFieldMetadata`
- `PageLayoutMetadata`
- `RecordTypeMetadata`
- `ListViewMetadata`
- `ValidationRuleMetadata`

No runtime custom object tables or M07 execution endpoints were activated.

---

## 6. Verification Summary

- `npm run security:secrets`: `0 findings`
- `npm audit --omit=dev --audit-level=high`: `0 vulnerabilities`
- `npm run lint`, `npm run build` (9 workspaces), `npm run typecheck`, `prisma validate`: **Passed**
- `npm run test:unit`: **64/64 passed** (`0 failed`, `0 skipped`)
- `npm run test:live` (Neon `smartvyapar-dev` + Better Auth): **17/17 passed** (`0 failed`, `0 skipped`)
- Automated browser UI control: **Blocked** locally (`DevToolsActivePort` disabled on Chrome and `playwright` not installed); `@sv/client-web` and `@sv/platform-admin` TypeScript + Vite production bundles verified cleanly.
