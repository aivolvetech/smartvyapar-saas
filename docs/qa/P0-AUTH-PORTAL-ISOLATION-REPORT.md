# P0 Security Hotfix — Client & Platform Admin Authentication Isolation

- **Hotfix Branch:** `feature/p0-auth-portal-isolation`
- **Baseline:** `integration/m11-premium-enterprise-v3` (`df6faff03f86785ee32ffb2efd8ae7d23b3d41b7`, including M11 Gate 5 fixes and Premium Enterprise UI V3)
- **Additive Migration:** `packages/database/migrations/053_p0_auth_portal_isolation.sql`

---

## 1. Root-Cause Analysis

### Issue 1 — Client-Only Account Reached Platform Admin Dashboard Shell & Displayed "Verified operator"
Three compounding flaws caused the staging UAT defect:
1. **Shared Authentication Boundary & Session Cookies:** `apps/client-web` and `apps/platform-admin` both authenticated against `/api/auth/*` on the API origin, writing the same `better-auth.session_token` cookie into `sv_auth.ba_session` with no portal binding (`portalScope`) and without checking `sv_control.operator`. A valid client credential could complete `POST /api/auth/sign-in/email` on Platform Admin, or a Client Portal session cookie could carry straight into Platform Admin.
2. **Client-Side Auth Gate Rendered Protected Shell Before Operator/MFA Check:** In `apps/platform-admin/src/main.tsx`, as soon as `session` was truthy (`aal1`), `PlatformAdminApp` immediately rendered the 12-section `<main className="workspace">` dashboard shell and offered `"Security & MFA"` enrollment even when API control-plane calls returned HTTP `403`.
3. **Unconditional "Verified operator" Badge:** `apps/platform-admin/src/main.tsx` hardcoded `<small>Verified operator</small>` for any truthy `session`, regardless of whether `sv_control.operator` existed or MFA (`aal2`) had succeeded.

### Issue 2 — Separate `OWNER` Permission Failure During Branch Creation
Investigated `OrganizationController.createBranch` (`POST /v1/tenants/:id/branches`), `verifyTenantContext` (`apps/api/src/common/tenant-guard.helper.ts`), `sv_control.accept_tenant_invitation` (`026`), and `sv_control.consume_tenant_quota` (`019`):
- `createBranch` explicitly enforces `{ category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', targetOrganizationId: data.organizationId }` plus `assertAndConsumeQuota(client, tenantId, 'branches', 1)`.
- Newly onboarded/invited `OWNER` accounts receive `'admin.organization'` in `sv_control.membership.grants` (`026_m10_2_inventory_management.sql` + triggers `031`/`034`/`036`, total 91 grants well within `full_business_user.max_permissions = 500`), and `sv_control.is_active_tenant_admin` passes for `OWNER`.
- **Confirmed Cause:** Client Portal (`apps/client-web/src/main.tsx`) allows an `OWNER` whose session is still at `aal1` (MFA not enrolled or not verified in the current session) to enter `RdmsWorkspace` and open Setup -> Company & Organization Settings -> Create Branch. `verifyTenantContext` invokes `canTenantAdmin(...)` and intentionally rejects the `aal1` request with `403 Forbidden: Tenant administrator MFA (aal2) required` (and if `'admin.organization'` is omitted from a custom-seeded membership, `403 Insufficient role, profile, or permission-set permission`).
- **Resolution:** Preserved both `admin: true` (`aal2` MFA) and `admin.organization` enforcement without weakening authorization controls, and added explicit live PostgreSQL verification (`OWNER aal1 -> 403`, `OWNER aal2 -> 201`) in `tests/p0-auth-portal-isolation-live.test.mjs`.

---

## 2. Implemented Security Controls

1. **Database Schema & Lookup (`053_p0_auth_portal_isolation.sql`):**
   - Added `"portalScope" text NOT NULL DEFAULT 'CLIENT' CHECK ("portalScope" IN ('CLIENT', 'PLATFORM'))` on `sv_auth.ba_session`.
   - Added `SECURITY DEFINER` function `sv_control.get_active_platform_operator(uuid)` checking active `sv_control.operator`, valid `PlatformRole`, and `sv_auth.is_user_active(...)`, granted strictly to `sv_auth_api` and `sv_platform_api`.
2. **Portal-Isolated Better Auth Instances (`better-auth.server.ts`, `main.ts`):**
   - Mounted `/api/platform-auth/*` (`cookiePrefix: 'sv-platform-auth'`, `trustedOrigins: [PLATFORM_ADMIN_ORIGIN]`) separately from `/api/auth/*` (`cookiePrefix: 'better-auth'`).
   - `databaseHooks.session.create.before` validates `sv_control.get_active_platform_operator` after credential verification (preventing non-operator user enumeration on bad passwords while rejecting client-only or suspended accounts with `403` before issuing sessions or 2FA challenges) and stamps `"portalScope" = 'PLATFORM'`.
   - `/api/platform-auth/get-session` revalidates active operator status and `"portalScope" = 'PLATFORM'` on every session read, immediately invalidating suspended/revoked operators.
3. **Server-Side Endpoint Isolation (`auth.service.ts`, `better-auth-identity.provider.ts`, `packages/authorization`, `platform-guard.helper.ts`, all `/v1/platform/*` controllers):**
   - `AuthService.verifyPlatformRequest(req)` strictly rejects `CLIENT`-scoped cookies and bearer tokens (`403`/`401`), even for dual-role users, and prefers `sv-platform-auth` cookies when dual-role cookies coexist in one browser.
   - `AuthService.verifyRequest(req)` rejects `PLATFORM`-scoped sessions on tenant endpoints (`403`).
   - `canPlatformAdmin(...)` rejects `identity.portalScope === 'CLIENT'`.
   - Added `GET /v1/platform/auth/session` guarded by `verifyPlatformRequest` + `verifyPlatformOperatorSession` so the Platform Admin UI verifies active operator status and `aal2` server-side while keeping all control-plane data strictly gated on `aal2`.
4. **Platform Admin UI Fail-Closed Gating (`packages/auth-client`, `packages/api-client`, `apps/platform-admin/src/main.tsx`):**
   - Connects solely to `/api/platform-auth`.
   - Calls `api.getPlatformAuthSession()` before showing MFA or control-plane views; unauthorized/client sessions are signed out and returned to Login.
   - Renders the MFA Verification Gate (never the 12-section dashboard shell) for authorized `aal1` operators.
   - Displays `"Verified operator · <ROLE>"` only when `platformSession.operatorAuthorized && platformSession.mfaVerified`.

---

## 3. Deployment & Migration Notes
- **Additive Migration:** Apply `053_p0_auth_portal_isolation.sql` via `npm run db:migrate` (as `sv_migrator` / migration owner) before or alongside deploying the updated API build.
- **No Existing Data / Credentials Mutated:** Existing `sv_auth.ba_session` rows safely default `"portalScope"` to `'CLIENT'`. Active platform operators re-authenticate cleanly on `/api/platform-auth`.
- **Integration Alignment (`feature/enterprise-saas-foundation`):** Reconcile PR #29 (`481a9bc` on `052`), PR #30 (`df6faff`), PR #32 (`Tenant MFA Policy`), and PR #33 (`M11.2`) migration numbers (`052` -> `053`/`054`/`055`) before merging into `feature/enterprise-saas-foundation`.
