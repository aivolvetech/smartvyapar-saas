# Development Roadmap

M10.1 delivered master data and pricing. M10.2 delivered inventory and warehouse management. M10.3 adds Purchase Management and forward-compatible accounting events. Sales, POS, accounting posting, and statutory filing remain future milestones.

## Original milestone plan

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
