# AGENTS.md — Permanent Engineering & Security Rules

All future engineering agents working on `smartvyapar-saas` MUST follow these rules without exception.

## 1. Repository Boundaries
- Work ONLY in `smartvyapar-saas`. Never modify `aivolvetech/smartvyapar` (desktop reference repo).
- Never force push, overwrite unrelated history, or commit `.env` files, credentials, or service-role keys.
- Run `npm run security:secrets`, `npm audit --omit=dev --audit-level=high`, `npm run lint`, `npm run build`, `npm run typecheck`, and `npm test` before every commit.
- Never run `db:bootstrap`, `db:migrate`, or `seed:dev` against a production database.

## 2. Security & Zero Trust (P0)
- **Deny-by-default**: Every API route, background job, report, export, and storage access must fail closed.
- **Never trust the frontend**: UI preferences, disabled buttons, or client-supplied tenant IDs are never authorization. Always verify Supabase JWTs server-side and verify active membership inside the database transaction.
- **Database isolation**:
  - Every tenant-owned table MUST have `tenant_id`, composite foreign keys `(tenant_id, ...)` where referencing tenant records, and PostgreSQL Row-Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`).
  - Runtime roles (`sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, `sv_worker_api`) MUST NEVER have `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or schema/table ownership.
  - `sv_platform_api` MUST NEVER have access to `sv_data` customer business tables.
  - Platform operators must not have unrestricted tenant impersonation; support access must be time-limited, reason-logged, and metadata-scoped.
  - Use transaction-local GUCs (`set_config(..., true)`) inside explicit `BEGIN ... COMMIT` blocks.
- **No arbitrary code/SQL**: Never execute tenant-supplied SQL, `eval`, `Function`, or dynamic server-side scripts.
- **Commercial Boundaries**: Client administrators must never directly modify `sv_control.subscription` or `sv_control.license` capacity; use `upgrade_request`.
- **Identity & Auth**: Never auto-link external identities by email alone; never bypass invitation-only registration; use `better-auth` / `jose` rather than custom crypto/auth protocols.
- **MFA enforcement**: Platform operators and tenant admins must enforce MFA (`aal2`) for administrative actions.
- **OWASP ASVS Level 2** is the minimum verification target.

## 3. Architecture & Code Quality
- Follow the metadata-driven modular monolith in `apps/api` and shared workspace packages in `packages/`.
- Avoid client-specific code forks. Use feature entitlements and metadata configuration.
- Financial modules (future milestones) must use atomic transactions, idempotency keys, and exact numeric/decimal representations.
- Keep `docs/ENGINEERING-MEMORY.md` updated after each milestone, clearly separating **Implemented** from **Planned**.
