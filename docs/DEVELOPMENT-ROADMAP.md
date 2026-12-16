# Development Roadmap

M10.1 delivered master data and pricing. M10.2 delivered inventory and warehouse management. M10.3 adds Purchase Management and forward-compatible accounting events. M10.4 adds sales, domestic GST snapshots, POS sessions, returns and credit allocation. M10.5 now adds the accounting posting foundation; statutory filing remains a later milestone.

## Current delivery sequence

- M01–M10.2: existing foundation, security, customization, automation, workspace, masters and inventory preserved.
- M10.3: Purchase Management merged at `9da45e16f28559203fc74696af178ad29e5faf15`.
- M10.4: Sales/POS implementation and local verification; see the implementation report for supported operations, delivery status and limitations.
- M10.5: accounting foundation merged into the foundation branch.
- M10.5.1: accounting integrity completion on `feature/m10-5-1-accounting-completion`; additive migration 040, corrected source-event rules, branch-scoped ledgers/reports, voucher approval/posting SoD, allocations, banking controls, reports and period actions are implemented and verified against disposable PostgreSQL 18 with Chromium/PDF evidence. Bank-provider and statutory verification remain unavailable. Frontend completion tasks remain for voucher, allocation/reversal and bank reconciliation authoring workflows.
- M10.6: Distribution Management merged into `feature/enterprise-saas-foundation` (`852339a`) with additive migrations 041–042, tenant/branch/warehouse-scoped territories, routes/beats, retailer stops, authoritative sales/inventory fulfilment, invoice-linked cash collections and returns, lifecycle guards, and API-backed workspace screens.
- M10.6.1: Advanced hierarchy, representative assignments and outlet visits, approved schemes (including primary-channel `DISTRIBUTOR` Sales quotes/orders), claims with Accounting settlement, targets, replenishment and distribution reports merged into `feature/enterprise-saas-foundation` (`0009a12`) with additive migrations 043–050. CI (`49735716543`) passed `verify`, Accounting Chromium, and Distribution Chromium. Live bank-provider connectivity, location capture, route optimization and statutory verification remain outside Phase 1 scope.
- M10.7: Phase 1 Web SaaS Release Readiness QA and Remediation (cross-platform SQL LF checksums, graceful shutdown hooks, unified CORS, production runbook, disposable Neon restore drill, and documentation synchronization).
- Later: authorized payment integrations and independently verified statutory GST/e-invoice/e-way workflows.

## Original milestone plan (historical, superseded by engineering memory)

| Milestone | Scope | Status |
|---|---|---|
| **M01 — Project Initialization** | Monorepo, NestJS API, React Client & Platform Admin apps, shared packages, RLS SQL & Prisma schema, CI, Docker, security & architecture docs | Complete |
| **M02 — Auth, DB Integration & Tenant Onboarding** | Live Supabase + PostgreSQL RLS verification, org creation, user invitations, seat assignment, tenant admin MFA enforcement | Next |
| **M03 — RBAC, Profiles, Branches & Warehouses** | Custom roles, permission sets, object/field/record security, multi-branch & warehouse hierarchy | Planned |
| **M04 — Metadata & Customization Engine** | Custom fields, dynamic layouts, bounded validation DSL, versioned publish/rollback | Planned |
| **M05 — Core Master Data (Products, Customers, Suppliers)** | Master modules with Classic & Modern UI modes, import/export | Planned |
| **M06 — Sales, Purchases, Inventory & POS** | Atomic, idempotent order/invoice/stock posting with desktop parity tests | Planned |
| **M07 — Accounting, Banking, GST & Compliance** | Ledgers, banking, GST, E-Invoice, E-Way Bill, financial reports | Planned |
| **M08 — Hardening, Penetration Test & Phase 2 Mobile/Desktop** | OWASP ASVS L2 audit, load/DR tests, Phase 2 native clients | Planned |
### M10.5.1 UI completion checkpoint

Accounting and Banking API-backed screens are now wired into the shared Classic/Modern workspace. Dedicated Chromium/Playwright acceptance for every new voucher, allocation and reconciliation interaction remains a release gate; no M10.6 work is included.
