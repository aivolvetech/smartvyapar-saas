# Smart Vyapar RDMS — Enterprise SaaS

**Retail & Distribution Management System** — A Product of **AIVOLVE Tech**.

> **Status**: Milestone 01 — Project Initialization & Security Hardening (`v0.1.0`).
> Not yet a production application. No business modules or live financial data are implemented.

## Repository Structure

| Path | Package / Purpose | Status |
|---|---|---|
| `apps/api` | `@sv/api` — NestJS v11 modular monolith REST API + OpenAPI (`/v1/docs`) | Implemented (Foundation) |
| `apps/client-web` | `@sv/client-web` — React + TS + Vite Client SaaS Portal (`:5173`) | Implemented (Foundation) |
| `apps/platform-admin` | `@sv/platform-admin` — React + TS + Vite Platform Super Admin Portal (`:5174`) | Implemented (Foundation) |
| `packages/shared-types` | `@sv/shared-types` — Shared DTOs and domain types | Implemented |
| `packages/authorization` | `@sv/authorization` — Deny-by-default policy engine (`decide`, `canDelegate`, `canPlatformAdmin`) | Implemented |
| `packages/api-client` | `@sv/api-client` — Typed fetch client for frontends | Implemented |
| `packages/ui` | `@sv/ui` — Shared React UI components and styles | Implemented |
| `packages/database` | `@sv/database` — PostgreSQL RLS pool/tx helpers, Prisma schema, SQL migrations | Implemented |
| `infrastructure/` | Dockerfiles and `docker-compose.yml` | Implemented (Foundation) |
| `tests/` | Unit tests for authorization policy and environment validation | Implemented |
| `docs/` | Architecture, security, threat model, database, and roadmap docs | Implemented |

## Quick Start (Local Development)

1. **Prerequisites**: Node.js `>=22`, npm `>=10`.
2. **Install dependencies**:
   ```bash
   npm install
   ```
3. **Configure environment** (optional for health-only boot; required for Auth & DB):
   - Copy `apps/api/.env.example` → `apps/api/.env`
   - Copy `apps/client-web/.env.example` → `apps/client-web/.env`
   - Copy `apps/platform-admin/.env.example` → `apps/platform-admin/.env`
   - Provision restricted PostgreSQL roles (`sv_tenant_api`, `sv_platform_api`) and apply `packages/database/migrations/001_foundation.sql` as migration owner.
4. **Verify & Build**:
   ```bash
   npm run security:secrets
   npm run lint
   npm run build
   npm run typecheck
   npm test
   ```
5. **Run Applications**:
   - All together: `npm run dev:all`
   - Or in separate terminals:
     - API: `npm run dev:api` (`http://127.0.0.1:3100/v1/health`, readiness `/v1/health/ready`, OpenAPI at `/v1/docs`)
     - Client Web: `npm run dev:client` (`http://127.0.0.1:5173`)
     - Platform Admin: `npm run dev:platform` (`http://127.0.0.1:5174`)

## Documentation Index

- [AGENTS.md](file:///D:/smartvyapar-saas/AGENTS.md) — Permanent engineering & security rules
- [PROJECT-VISION.md](file:///D:/smartvyapar-saas/docs/PROJECT-VISION.md)
- [ARCHITECTURE.md](file:///D:/smartvyapar-saas/docs/ARCHITECTURE.md)
- [SECURITY-ARCHITECTURE.md](file:///D:/smartvyapar-saas/docs/SECURITY-ARCHITECTURE.md)
- [THREAT-MODEL.md](file:///D:/smartvyapar-saas/docs/THREAT-MODEL.md)
- [DATABASE-DESIGN.md](file:///D:/smartvyapar-saas/docs/DATABASE-DESIGN.md)
- [PERMISSION-MODEL.md](file:///D:/smartvyapar-saas/docs/PERMISSION-MODEL.md)
- [LICENSE-ENGINE.md](file:///D:/smartvyapar-saas/docs/LICENSE-ENGINE.md)
- [CUSTOMIZATION-ENGINE.md](file:///D:/smartvyapar-saas/docs/CUSTOMIZATION-ENGINE.md)
- [DEVELOPMENT-ROADMAP.md](file:///D:/smartvyapar-saas/docs/DEVELOPMENT-ROADMAP.md)
- [SECURITY-TEST-REPORT.md](file:///D:/smartvyapar-saas/docs/SECURITY-TEST-REPORT.md)
- [SECURITY-ACCEPTANCE.md](file:///D:/smartvyapar-saas/docs/SECURITY-ACCEPTANCE.md)
- [ENGINEERING-MEMORY.md](file:///D:/smartvyapar-saas/docs/ENGINEERING-MEMORY.md)
