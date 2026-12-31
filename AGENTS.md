# AGENTS.md — Permanent Engineering & Security Rules

All future engineering agents working on `smartvyapar-saas` MUST follow these rules without exception.

## 1. Repository Boundaries
- Work ONLY in `smartvyapar-saas` (default and development branch: `feature/enterprise-saas-foundation`). Never modify `aivolvetech/smartvyapar` (desktop reference repo).
- Never force push, push directly to `main`, merge unrelated desktop history, or commit `.env` files, credentials, or service-role keys.
- Run `npm run security:secrets`, `npm audit --omit=dev --audit-level=high`, `npm run lint`, `npm run build`, `npm run typecheck`, `npx prisma validate`, and `npm test` (or `npm run test:unit` + credentialed `npm run test:live`) before every commit.
- Never run `db:bootstrap`, `db:migrate`, or `seed:dev` against a production database.
- Never modify checksums of previously applied SQL migrations (`000`..`031`); all future schema changes must be additive migrations.

## 2. Security & Zero Trust (P0)
- **Deny-by-default**: Every API route, background job, report, export, and storage access must fail closed.
- **Never trust the frontend**: UI preferences, disabled buttons, client-supplied tenant IDs, or client-supplied platform/channel headers (`x-sv-client-channel`, `User-Agent`) are never authorization proof. Always verify auth tokens/sessions server-side and evaluate entitlements inside the PostgreSQL transaction.
- **Centralized entitlement enforcement**: Every protected tenant endpoint MUST call `verifyTenantContext(...)` to enforce active user (`sv_auth.is_user_active`), active membership, valid tenant lifecycle (`ACTIVE`/`TRIAL`), valid subscription (`ACTIVE`/`TRIAL` or non-expired `GRACE_PERIOD`), active non-expired user-specific license assignment, active license type + `sv_control.tenant_license_allocation` pool, read-only & channel caps, feature entitlements, profile/field permissions, and branch/warehouse scope.
- **Immutable history & atomic quotas**: `sv_control.audit`, `sv_control.license_history`, `sv_control.subscription_history`, and `sv_control.tenant_status_history` MUST remain append-only (`REVOKE UPDATE, DELETE, TRUNCATE` + `prevent_history_mutation()` trigger). Resource creation (`active_users`, `organizations`, `branches`, `warehouses`) MUST enforce `sv_control.consume_tenant_quota(...)` inside the transaction.
- **Database isolation**:
  - Every tenant-owned table MUST have `tenant_id`, composite foreign keys `(tenant_id, ...)` where referencing tenant records, and PostgreSQL Row-Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`).
  - Runtime roles (`sv_auth_api`, `sv_tenant_api`, `sv_platform_api`, `sv_worker_api`) MUST NEVER have `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or schema/table ownership.
  - `sv_platform_api` MUST NEVER have access to `sv_data` customer business tables.
  - Platform operators must not have unrestricted tenant impersonation; support access must be time-limited, reason-logged, and metadata-scoped.
  - Use transaction-local GUCs (`set_config(..., true)`) inside explicit `BEGIN ... COMMIT` blocks.
- **No arbitrary code/SQL**: Never execute tenant-supplied SQL, `eval`, `Function`, or dynamic server-side scripts.
- **Commercial Boundaries**: Client administrators must never directly modify `sv_control.subscription`, `sv_control.license`, or `sv_control.tenant_license_allocation`; use `upgrade_request`. Platform downgrades must never silently revoke customer licenses.
- **Identity & Auth**: Never auto-link external identities by email alone; never bypass invitation-only registration; use `better-auth` / `jose` rather than custom crypto/auth protocols.
- **MFA enforcement (Product Owner revision, 2026-12-31)**: Platform Admin authentication and operations always require session-level MFA (`aal2`). Client MFA is governed by the authoritative tenant policy: `REQUIRED` mandates MFA for every client user, including administrators; `OPTIONAL` permits secure personal enable/disable; `DISABLED` imposes no mandatory MFA challenge on Client Portal login or any otherwise authorized client operation, including administration, financial/sensitive operations, AI actions and workflows. Enforce this policy server-side, never by suppressing frontend errors or fabricating `aal2`. Preserve authenticator enrollment needed by other tenant memberships or independent platform authentication. Preserve RBAC, RLS, licenses, approval workflows, financial validation, explicit action confirmations and immutable audit logs. Account Takeover Protection and isolated live acceptance are required release gates. This revision supersedes the previous unconditional tenant-admin MFA requirement; it does not relax Platform Admin MFA.
- **OWASP ASVS Level 2** is the minimum verification target.

## 3. Architecture & Code Quality
- Follow the metadata-driven modular monolith in `apps/api` and shared workspace packages in `packages/`.
- Avoid client-specific code forks. Use feature entitlements and metadata configuration.
- Purchase posting must apply inventory movements through `InventoryTransactionService` in the same PostgreSQL transaction as purchase documents and matches. Invoice matching against posted receipts must never receive stock again. Keep purchase history and financial handoff events append-only. Financial modules must use transactional idempotency and exact decimal arithmetic.
- For isolated local PostgreSQL 18 validation, use `node scripts/setup-local-qa.mjs` and its generated external configuration. Run purchase live checks only against the disposable local database documented in the M10.3 implementation report.
- Sales posting must use the existing inventory transaction boundary. Delivery-backed invoices must never issue stock twice. Preserve original issue costs on returns, exact snapshot remainders on partial credits, and append-only allocation reversals. Revalidate current permissions and scope on idempotent replays. Do not represent manual payment references as verified settlements.
- Keep `docs/ENGINEERING-MEMORY.md` updated after each milestone, clearly separating **Implemented** from **Planned**.
- Standard business master and inventory entities (`product`, `customer`, `supplier`, `product_category`, `brand`, `tax_rate`, `price_book`, `warehouse_location`, `inventory_transaction`, `stock_transfer`, `physical_stock_count`) live in relational `sv_data` tables and bridge to M07/M08 via `StandardObjectAdapterService` without duplicating rows into `sv_data.dynamic_record`.
- Never fabricate authoritative AR/AP ledger balances (M10.5), GL postings (M10.5), or claim statutory GST return/e-invoicing compliance prior to their dedicated milestones.
