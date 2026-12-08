# Threat Model — Smart Vyapar SaaS

| Threat ID | Threat | Mitigation (Implemented / Planned) | Status |
|---|---|---|---|
| T-01 | Cross-tenant data access via manipulated `:id` URL param | Server-side membership check + transaction-scoped `sv.tenant_id` GUC + PostgreSQL `FORCE ROW LEVEL SECURITY` | Implemented (Schema/API); Live DB integration pending |
| T-02 | Privilege escalation via frontend UI flags or forged grants | UI preferences stored in `sv_data.user_preference` and never evaluated by `@sv/authorization`; `canDelegate()` enforces actor & delegable ceilings | Implemented (Pure policy); Delegated grant endpoints pending |
| T-03 | Compromised runtime DB role bypassing RLS | Startup check `assertRestrictedDatabaseRoles()` verifies `NOSUPERUSER`, `NOBYPASSRLS`, and non-ownership | Implemented |
| T-04 | Unauthenticated or stolen/expired JWT | Remote verification against Supabase `/auth/v1/user` + claim validation (`iss`, `aud`, `exp`, `sub`) | Implemented; Live Supabase verification pending |
| T-05 | Platform admin takeover without MFA | `canPlatformAdmin()` requires `aal === 'aal2'` + active `sv_control.operator` | Implemented |
| T-06 | SQL injection | Parameterized `pg` queries only; no dynamic SQL or tenant-supplied expressions | Implemented |
| T-07 | Secret leakage in repository | `.gitignore` blocks `.env*`, `scripts/scan-secrets.mjs` runs locally and in CI | Implemented |
| T-08 | TOCTOU on concurrent seat assignment vs license reduction | PostgreSQL transaction advisory lock `pg_advisory_xact_lock(hashtextextended($1, 0))` on license update; seat assignment will use same lock | Partial (License update implemented; seat assignment planned) |
| T-09 | DoS via large payloads, request flooding, or Zod oversized collection DoS | `express.json({ limit: '1mb' })`, `@nestjs/throttler` rate limiting, `zod@^4.6.7` (`GHSA-mrhx-c7xc-m3w5` remediated) | Implemented |
| T-10 | Audit log tampering or unauthenticated audit read | `ENABLE`/`FORCE ROW LEVEL SECURITY` on `sv_control.audit` + `REVOKE UPDATE, DELETE, TRUNCATE` from runtime roles | Implemented (Schema); External sink planned |
| T-11 | Stack trace or DB connection string leakage in 500 errors | Global `AllExceptionsFilter` returns sanitized `{ statusCode: 500, message: 'Internal server error' }` | Implemented |
