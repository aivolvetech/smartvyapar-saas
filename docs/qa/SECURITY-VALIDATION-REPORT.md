# Smart Vyapar RDMS — Security Validation Report

## 1. Zero-Trust & Multi-Tenant Isolation
- **PostgreSQL Row-Level Security:** All `sv_data` tenant tables enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with composite `(tenant_id, ...)` foreign keys and transaction-local `set_config` GUCs (`withTenantScope`).
- **Restricted Runtime Roles:** `sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, and `sv_worker_api` operate without `SUPERUSER` or `BYPASSRLS`. `sv_platform_api` has zero access to `sv_data` business tables.
- **Cross-Tenant & Outsider Denial:** Verified in `m05-1-live-security.test.mjs`, `m06-admin-security.test.mjs`, `m10-5-1-security-gate-live.test.mjs`, `m10-11-mobile-auth-live.test.mjs`, and `qa-full-e2e-demo-business.test.mjs` (outsider/cross-tenant requests return `403`).

## 2. Authentication, Risk-Based MFA & Session Security
- **Better Auth + TOTP MFA:** Passwords hashed via Better Auth; privileged `CORE_ADMIN` operations and Platform Admin actions enforce `aal2` (TOTP verified), while standard non-admin reads work at `aal1` when permitted (`qa-full-e2e-demo-business.test.mjs`).
- **Invitations:** Single-use, expiry-bound, email-bound invitation tokens (`051_m10_10_invitation_email_delivery.sql`), no plaintext passwords sent by email.
- **Mobile Bearer Auth:** Verified pre-MFA denial, token expiry/revocation, and non-cookie API authentication (`m10-11-mobile-auth-live.test.mjs`).

## 3. RBAC, FLS, Scope & Entitlements
- **Centralized Guard:** `verifyTenantContext(...)` enforces active user, active membership, active tenant/subscription/license, module entitlements, permissions, org/branch/warehouse scope, and read-only license caps.
- **Secret Scanning & Dependency Audit:** Verified via `npm run security:secrets` and `npm audit --omit=dev --audit-level=high`.
