# Smart Vyapar RDMS — Enterprise SaaS

**Retail & Distribution Management System** — A Product of **AIVOLVE Tech**.

> **Status** — Milestone 10.3 introduces Purchase Management alongside M10.2 Inventory. Sales, POS, statutory GST and accounting posting are outside this milestone.

## Repository Structure

| Path | Package / Purpose | Status |
|---|---|---|
| `apps/api` | `@sv/api` — NestJS v11 modular monolith REST API + OpenAPI (`/v1/docs`) + Better Auth (`/api/auth/*`) | Implemented through M10.3 |
| `apps/client-web` | `@sv/client-web` — React + TS + Vite Client SaaS Portal (`:5173`) | Implemented (Auth, Orgs, RBAC, Master Data, Inventory, Purchasing) |
| `apps/platform-admin` | `@sv/platform-admin` — React + TS + Vite Platform Super Admin Portal (`:5174`) | Implemented (Governance, Plans, Licensing) |
| `packages/shared-types` | `@sv/shared-types` — Shared DTOs and domain types | Implemented |
| `packages/authorization` | `@sv/authorization` — Deny-by-default 8-condition entitlement engine (`evaluateEntitlementAccess`, `decide`, `canPlatformRole`, `canTenantAdmin`) | Implemented through M10.3 |
| `packages/api-client` | `@sv/api-client` — Typed fetch client for frontends | Implemented |
| `packages/auth-client` | `@sv/auth-client` — Vendor-neutral auth abstraction (Better Auth / OIDC / Supabase) | Implemented |
| `packages/ui` | `@sv/ui` — Shared React UI components and styles | Implemented |
| `packages/database` | `@sv/database` — PostgreSQL 18 RLS pool/tx helpers, Prisma schema, SQL migrations `000`–`031` | Implemented through M10.3 |
| `infrastructure/` | Dockerfiles and `docker-compose.db.yml` | Implemented |
| `tests/` | Unit (`test:unit`) and credential-gated live Neon / E2E tests (`test:live`) | Implemented (M05.1 Verified) |
| `docs/` | Architecture, security, threat model, database, entitlement matrix, and roadmap docs | Implemented |

## Quick Start (Local Development)

1. **Prerequisites**: Node.js `>=22`, npm `>=10`, PostgreSQL 18 (e.g., Neon `smartvyapar-dev` or local Docker).
2. **Install dependencies**:
   ```bash
   npm install
   ```
3. **Configure environment**:
   - Copy `apps/api/.env.example` → `apps/api/.env`
   - Copy `apps/client-web/.env.example` → `apps/client-web/.env`
   - Copy `apps/platform-admin/.env.example` → `apps/platform-admin/.env`
   - Provision restricted PostgreSQL roles (`000_roles_and_privileges.sql`), apply the current ordered migrations (`npm run db:migrate`), bootstrap your first `SUPER_ADMIN` (`npm run admin:bootstrap` — interactive masked password prompt), and optionally load development seed data (`ALLOW_DEV_SEED=true npm run seed:dev`).
4. **Verify & Build**:
   ```bash
   npm run security:secrets
   npm run lint
   npm run build
   npm run typecheck
   npm run test:unit
   ```
   To run live PostgreSQL & Better Auth integration tests with local `.env`:
   ```bash
   node --env-file=apps/api/.env --test tests/db-integration.test.mjs tests/e2e-flows.test.mjs tests/m05-1-live-security.test.mjs tests/m05-2-security-closure.test.mjs
   ```
5. **Run Applications**:
   - All together: `npm run dev:all`
   - Individual portals:
     - API: `npm run dev:api` (`http://127.0.0.1:3100/v1/health`, readiness `/v1/health/ready`, OpenAPI at `/v1/docs`)
     - Client Web: `http://127.0.0.1:5173`
     - Platform Admin: `http://127.0.0.1:5174`

## Local QA

`node scripts/setup-local-qa.mjs` starts a disposable PostgreSQL 18 database, provisions restricted roles and generates local Better Auth configuration. It reuses the repository bootstrap, migration runner and seed scripts. See the [M10.3 implementation report](docs/M10.3-IMPLEMENTATION-REPORT.md) for test commands and Chromium configuration.

## Documentation Index

- [M10.3 purchase architecture](docs/M10.3-PURCHASE-ARCHITECTURE.md)
- [M10.3 purchase user guide](docs/M10.3-USER-GUIDE.md)

- [AGENTS.md](./AGENTS.md) — Permanent engineering & security rules
- [docs/ENGINEERING-MEMORY.md](./docs/ENGINEERING-MEMORY.md) — Milestone progress & architecture decisions
- [docs/ENTITLEMENT-ENFORCEMENT-MATRIX.md](./docs/ENTITLEMENT-ENFORCEMENT-MATRIX.md) — M05.1 endpoint entitlement & recovery matrix
- [docs/M05.1-SECURITY-HARDENING-REPORT.md](./docs/M05.1-SECURITY-HARDENING-REPORT.md) — Independent audit findings & remediation evidence
- [docs/LICENSE-ENGINE.md](./docs/LICENSE-ENGINE.md) — Configurable license types, capacity & allocation rules
- [docs/SUBSCRIPTION-ENGINE.md](./docs/SUBSCRIPTION-ENGINE.md) — Subscription lifecycle, transitions & reconciliation
- [docs/FEATURE-ENTITLEMENT-MODEL.md](./docs/FEATURE-ENTITLEMENT-MODEL.md) — 27-feature catalog & dependency governance
- [docs/SECURITY-TEST-REPORT.md](./docs/SECURITY-TEST-REPORT.md) — Automated & live PostgreSQL verification results
- [docs/SECURITY-ARCHITECTURE.md](./docs/SECURITY-ARCHITECTURE.md) — Zero-trust defense-in-depth architecture
- [docs/SECURITY-ACCEPTANCE.md](./docs/SECURITY-ACCEPTANCE.md) — Production security gates
- [docs/DATABASE-DESIGN.md](./docs/DATABASE-DESIGN.md) — Multi-schema database architecture
- [docs/PERMISSION-MODEL.md](./docs/PERMISSION-MODEL.md) — Salesforce-inspired RBAC & field-level security
- [docs/DEVELOPMENT-ROADMAP.md](./docs/DEVELOPMENT-ROADMAP.md) — Multi-milestone delivery roadmap
- [docs/THREAT-MODEL.md](./docs/THREAT-MODEL.md) — Multi-tenant SaaS threat model
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture overview
- [docs/PROJECT-VISION.md](./docs/PROJECT-VISION.md) — Smart Vyapar RDMS enterprise vision
- [docs/CUSTOMIZATION-ENGINE.md](./docs/CUSTOMIZATION-ENGINE.md) — Metadata-driven customization plan

## M10.4 Sales, GST billing and POS

The sales portal supports orders/approval/reservation, partial delivery and invoicing, direct/POS checkout, sessions, approved returns and partial credit allocation. Posting reuses M10.2 inventory atomically and M10.3's shared idempotency foundation. Migrations 032–034 are additive; 000–031 are unchanged.

Start with [the user guide](docs/M10.4-USER-GUIDE.md), [architecture](docs/M10.4-SALES-ARCHITECTURE.md), [implementation evidence and limitations](docs/M10.4-IMPLEMENTATION-REPORT.md), and [security verification](docs/M10.4-SECURITY-VERIFICATION.md). Operational financial events prepare future accounting; they do not provide statutory GST filing or an authoritative ledger.

`npm run test:unit` includes sales monetary tests. `npm run test:live` includes purchase and sales acceptance tests; run it with the disposable PostgreSQL 18 configuration generated by `scripts/setup-local-qa.mjs`. CI creates its own disposable database. No production credentials are required.

## M10.5 Accounting & Banking

The accounting checkpoint adds additive migrations `035`–`038`, tenant-scoped chart-of-accounts initialization, balanced immutable journals, reversals, trial balance, and idempotent purchase/sales event processing. See the [implementation report](docs/M10.5-IMPLEMENTATION-REPORT.md), [architecture](docs/M10.5-ACCOUNTING-ARCHITECTURE.md), [security verification](docs/M10.5-SECURITY-VERIFICATION.md), and [test report](docs/M10.5-TEST-REPORT.md). Bank-provider reconciliation, statutory GST/e-invoice/e-way compliance and production financial certification are not claimed.
