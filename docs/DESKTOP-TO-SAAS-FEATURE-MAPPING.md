# Desktop DMS to Smart Vyapar SaaS Feature Mapping

## Purpose

This document maps the read-only desktop reference application (`aivolvetech/smartvyapar`, branches `main` and `feature/offline-distributor-dms-demo`) to Smart Vyapar RDMS SaaS. It is a migration and UI-parity reference, not an approval to move desktop data models or Electron/SQLite code into SaaS.

## Architecture Boundary

| Area | Desktop reference | SaaS destination | Delivery state |
| --- | --- | --- | --- |
| Runtime | Electron + React + local SQLite/Prisma | React/Vite + NestJS + PostgreSQL 18 | Deliberately separate |
| Authentication | Local DMS session/users | Better Auth, MFA and invitation-only onboarding | Implemented in SaaS |
| Isolation | Local distributor database | Tenant-scoped PostgreSQL RLS and entitlement checks | Implemented in SaaS |
| Authorization | Local user/role controls | Profiles, roles, permission sets, scopes and license assignment | Implemented in SaaS |
| Financial/inventory posting | Desktop repositories and local transaction lifecycle | Future tenant-scoped API modules | Not implemented |

## Functional Mapping

| Desktop capability | Desktop workflow/reference | SaaS RDMS web destination | Current web behaviour |
| --- | --- | --- | --- |
| Dashboard | Sales, purchases, inventory, receivables, payables, cash/bank, low stock | Dashboard workspace | Authorized summary KPIs, live organizational directory (`RecordList`/`RecordDetail`), and M06+ financial placeholders |
| Product & pricing | Products, barcode, HSN, UOM, categories, brands, tax, price books | Master Data | Implemented in M10.1 (relational + M07 standard object adapter; stock balances pending M10.2; statutory GST filing disabled) |
| Customers & suppliers | Directories, multi-address, distributor hierarchy, bank masking, credit terms | Master Data + Accounting | Directory & credit caps implemented in M10.1 (AR/AP ledger balances & payments pending M10.4) |
| Sales | Orders, confirmation, invoices, POS, returns, receipt, cancellation, e-invoice | Sales Management | Implemented in M10.4 (orders, quotes, delivery, GST invoices, POS sessions, returns, credit notes, A4/thermal print); statutory e-invoice/e-way/GST filing disabled |
| Purchases | Draft/post purchase bills, supplier invoice, purchase return/cancel | Purchase Management | Implemented in M10.3 (orders, receipts, 2-way/3-way invoice matching, direct purchase, returns, buyer debit notes) |
| Inventory | On-hand, add stock, ledger, adjustment, damage/expiry/loss, transfer, locations | Inventory | Implemented in M10.2 (multi-warehouse balances, FIFO/MWA valuation, batches, serials, transfers, reservations, physical counts, alerts) |
| Banking & ledger | Bank/cash books, receipts, payments, reconciliation, customer/supplier ledger | Accounting | Implemented in M10.5/M10.5.1 (chart of accounts, vouchers, journals, open-item allocations, ledgers, aging, trial balance, P&L, balance sheet, CSV bank import/reconciliation); live bank-provider APIs remain gated |
| Import/export | Master and transaction CSV/Excel imports, import history/templates | Module-level import affordance | Bulk import disabled until validation/audit API is approved; formula-safe CSV & A4 PDF exports implemented in M10.5.1/M10.6.1 |
| Reports | Sales, purchase, stock, GST, returns, outstanding, collection, notes | Reports | Implemented in M10.5.1/M10.6.1 (Accounting & Distribution scoped reports with CSV/PDF export); statutory GST return reports remain gated |
| Settings/users | Company, DMS users, invoice preferences, number series, backup | Administration | Existing SaaS tenant APIs retained for organization, users, RBAC and licensing |

## SaaS Security Requirements for Every Future Module

1. Protected tenant endpoints must invoke `verifyTenantContext(...)` with explicit endpoint policy.
2. Every tenant-owned record must use tenant ID, composite tenant references and PostgreSQL RLS.
3. Financial posting, stock movement, document series and quotas must execute in atomic transactions with idempotency keys.
4. Frontend selectors, route visibility and disabled buttons are never authorization decisions.
5. New database work must use additive migrations only; migrations `000`–`014` must not be altered.

## Backend Work Required Before Enabling UI Actions

- Tenant-scoped product/catalog, customer/supplier, price/tax APIs (**Implemented M10.1**) and bulk import APIs (planned).
- Approval-aware sales order and invoice lifecycle APIs.
- Atomic inventory movement, adjustment, transfer and stock ledger APIs.
- Accounting posting, receipt/payment allocation, aging and banking reconciliation APIs.
- Report/query APIs with permission, branch, warehouse and field-level scope enforcement.

## M10.4 sales mapping

| Business capability | SaaS implementation | Boundary |
| --- | --- | --- |
| Sales orders and dispatch | Relational order, approval, reservation, partial delivery | No desktop repository modified |
| GST invoices and POS | Shared pricing, immutable tax snapshots, scoped checkout | Domestic INR stock goods; no statutory filing |
| Returns and credit | Original issue cost, approval, partial allocation and reversal | No unreferenced return/financial-only credit policy |
| POS cash summary | Register/session open, movements, close and variance | Cashier declarations; no bank reconciliation |
| Printed documents | A4/80mm/58mm browser print and Save PDF | No fabricated IRN/QR/e-way identifiers |
| Accounting handoff | Immutable financial domain events | Authoritative double-entry ledger is future M10.5 |

See `M10.4-IMPLEMENTATION-REPORT.md` for executed tests and remaining limitations.
| Desktop accounting workspaces | SaaS M10.5.1 | Shared Accounting navigation now covers vouchers, ledgers, allocations, cash/bank books and reports; live bank-provider connectivity remains out of scope. |
| Desktop distributor secondary sales | SaaS M10.6 | Distribution orders resolve authoritative pricing/tax/UOM, reserve and fulfil through Sales/Inventory, create invoices, and link Accounting collections/returns; advanced route optimization, schemes, claims and statutory/provider integrations remain out of scope. |
| Desktop advanced distribution | SaaS M10.6.1 | Configured hierarchy, representative/visit plans, approved schemes and real free-goods Sales lines, reviewed claims with Accounting cash reimbursement, targets, replenishment draft Purchase Orders and scoped reports; GPS capture, route optimization and live bank-provider integrations remain outside the verified implementation. |
