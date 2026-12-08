# Security Architecture

**Minimum Verification Target**: OWASP ASVS Level 2.

## Implemented Security Controls (Milestone 01)
1. **Zero Trust Identity Validation**: Every non-health API route validates the Supabase bearer token remotely against `/auth/v1/user` (handling Supabase session revocation), enforces 3-segment JWT structure, and verifies `sub`, `iss`, `aud`, `role`, `exp`, and `nbf` claims.
2. **Deny-by-Default Policy (`@sv/authorization`)**: `decide()` checks active membership, valid non-expired license (`ACTIVE` or `READ_ONLY` for reads, `ACTIVE` for writes), enabled feature entitlement, and explicit permission grant. `canTenantAdmin()` enforces `aal === 'aal2'` for tenant `OWNER`/`ADMIN` administrative actions.
3. **Database Least Privilege & RLS**:
   - Separate `sv_tenant_api` and `sv_platform_api` runtime roles.
   - Startup check (`assertRestrictedDatabaseRoles`) fails closed if either role has `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or schema/table ownership.
   - `ENABLE` + `FORCE ROW LEVEL SECURITY` on all `sv_control` (`tenant`, `operator`, `membership`, `license`, `entitlement`, `audit`) and `sv_data` (`user_preference`) tables.
   - `REVOKE UPDATE, DELETE, TRUNCATE ON sv_control.audit FROM PUBLIC, sv_tenant_api, sv_platform_api;` for append-only audit integrity at runtime.
   - Transaction-local GUCs (`sv.user_id`, `sv.tenant_id`) validated as UUIDs in `withTenantScope()` and set inside `BEGIN ... COMMIT` transactions.
4. **Mandatory MFA for Platform Admins**: `canPlatformAdmin()` requires `aal === 'aal2'` and an active `sv_control.operator` record.
5. **Transport, Error Sanitization & HTTP Hardening**: `helmet` (CSP `default-src 'none'`), `Cache-Control: no-store`, 1 MB body limit, restrictive CORS (`CLIENT_WEB_ORIGIN`, `PLATFORM_ADMIN_ORIGIN`), global rate limiting (`ThrottlerGuard`), and `AllExceptionsFilter` preventing internal stack/SQL leakage.
6. **Secret & Dependency Hygiene**: `.env*` gitignored (except `.env.example`), automated secret scanner (`npm run security:secrets`), and CI blocking high/critical vulnerabilities in `npm audit --omit=dev` and `npm audit`.

## Planned Security Controls (Future Milestones)
- Mandatory MFA (`aal2`) enforcement for Tenant Admins (`OWNER`/`ADMIN`).
- Token revocation / session timeout policies and brute-force lockout telemetry.
- Append-only external audit sink and tamper-evident log chaining.
- Private object storage with signed URLs and malware scanning.
- Full integration and adversarial penetration testing against live PostgreSQL + Supabase.
