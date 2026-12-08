# Architecture — Smart Vyapar Enterprise SaaS

## Architectural Style
**Metadata-Driven Modular Monolith** with strict separation between the **Control Plane** (`sv_control` schema, `sv_platform_api` role, `apps/platform-admin`) and the **Tenant Data Plane** (`sv_data` schema, `sv_tenant_api` role, `apps/client-web`).

## Implemented in Milestone 01
- **Monorepo**: npm workspaces (`apps/*`, `packages/*`).
- **Backend (`apps/api`)**: NestJS v11 on standardized local port `3100` with versioned `/v1` REST routes, OpenAPI (`/v1/docs`), `zod` v4 request/env validation, `helmet` security headers + CSP, `@nestjs/throttler` rate limiting, global `AllExceptionsFilter`, and strict CORS.
- **Health & Readiness**: `GET /v1/health` (process liveness, HTTP 200) is strictly separated from `GET /v1/health/ready` (dependency readiness, returns HTTP 503 when auth/DB are unconfigured or unreachable).
- **Centralized Branding**: `DEFAULT_BRANDING` and `resolveBranding()` in `@sv/shared-types` configure product name (`Smart Vyapar RDMS`), company (`AIVOLVE Tech`), description (`Retail & Distribution Management System`), and tagline (`A Product of AIVOLVE Tech`).
- **Frontends**:
  - `apps/client-web`: React 18 + TypeScript + Vite (`:5173`) for tenant users.
  - `apps/platform-admin`: React 18 + TypeScript + Vite (`:5174`) for MFA-gated platform operators.
- **Shared Packages**:
  - `@sv/shared-types`: Canonical TypeScript contracts and centralized branding.
  - `@sv/authorization`: Pure deny-by-default policy engine.
  - `@sv/api-client`: Typed REST client.
  - `@sv/auth-client`: Vendor-neutral browser authentication adapter (`supabase` | `unconfigured`, extensible to OIDC).
  - `@sv/ui`: Shared React shell and styles.
  - `@sv/database`: Standard PostgreSQL pool/transaction helpers, RLS context scoping, Prisma schema, and vendor-neutral SQL migrations.

## Planned Modules (Future Milestones — Not Yet Implemented)
- **Extracted Domain Packages**: `packages/business-core`, `packages/licensing`, `packages/tenancy` (currently modularized inside `apps/api` and `@sv/authorization` to avoid premature package proliferation).
- **Business Modules**: Product, Customer, Supplier, Sales Orders/Invoices, POS Billing, Purchase Orders/Invoices, Inventory, Warehouse, Stock Transfers, Returns, Credit/Debit Notes, Banking, Accounting, Ledgers, Pricing/Schemes, GST, E-Invoice, E-Way Bill, Reports, Import/Export.
- **Platform Capabilities**: Org onboarding/invitations, branch/warehouse hierarchy, custom roles/profiles/permission sets, metadata customization engine, approval processes, background job worker, and private file storage.
