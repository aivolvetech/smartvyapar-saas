# Client Portal V2 — Product Owner Review Gallery

This gallery is intentionally limited to the representative preview. It is not approval to migrate the remaining Client Portal modules.

## Dashboard

V2 focuses the first screen on authorized work queues and operational context. Counts are loaded from the live API; empty or unavailable data is called out rather than replaced with invented revenue or stock values.

![Dashboard at 1366×768](./evidence/client-portal-v2/workspace-1366.png)

![Dashboard at 1920×1080](./evidence/client-portal-v2/workspace-1920.png)

## Product Master

The table keeps product code, category, UOM, tax and status in one scan line. Search and status filtering stay close to the data rather than behind a modal.

![Product Master at 1366×768](./evidence/client-portal-v2/product-master-1366.png)

![Product Master at 1920×1080](./evidence/client-portal-v2/product-master-1920.png)

## Sales Order Entry

The V2 shell embeds the existing secured Sales workspace. Customer, warehouse and reference remain in a compact header, while the domain service owns pricing, tax, quote calculation and draft persistence.

![Sales Order at 1366×768](./evidence/client-portal-v2/sales-order-1366.png)

![Sales Order at 1920×1080](./evidence/client-portal-v2/sales-order-1920.png)

![Sales Order on mobile](./evidence/client-portal-v2/sales-order-390.png)

Native secured workspace evidence: [desktop capture](./evidence/client-portal-v2/native-sales-order-1366.png) and [mobile capture](./evidence/client-portal-v2/native-sales-order-390.png).

## Purchase Order Entry

The V2 shell embeds the existing secured Purchase workspace with the same compact grammar as Sales: live supplier and warehouse selectors, supplier reference, product/quantity/UOM entry, server-authoritative pricing/tax handoff, draft persistence and searchable order history.

![Purchase Order at 1366×768](./evidence/client-portal-v2/purchase-order-1366.png)

![Purchase Order at 1920×1080](./evidence/client-portal-v2/purchase-order-1920.png)

Native secured workspace evidence: [desktop capture](./evidence/client-portal-v2/native-purchase-order-1366.png).

The prior portal screenshots and a screen-by-screen audit are available in [CLIENT-PORTAL-V2-UI-UX-AUDIT.md](./CLIENT-PORTAL-V2-UI-UX-AUDIT.md). The desktop reference checkout was not available in the isolated workspace; the audit records this limitation and uses the repository's existing desktop-to-SaaS mapping.

## Inventory

The inventory view makes available, reserved, valuation visibility and stock status explicit while preserving warehouse scope. Restricted valuation is labelled instead of inferred.

![Inventory at 1366×768](./evidence/client-portal-v2/inventory-1366.png)

![Inventory at 1920×1080](./evidence/client-portal-v2/inventory-1920.png)

## Accounting

The Accounting preview is deliberately controlled: it provides report entry points and displays the active authorization context without calculating balances in React.

![Accounting at 1366×768](./evidence/client-portal-v2/accounting-1366.png)

![Accounting at 1920×1080](./evidence/client-portal-v2/accounting-1920.png)

Native secured workspace evidence: [Accounting capture](./evidence/client-portal-v2/native-accounting-1366.png).

## Classic density reference

The Classic reference keeps the same screens and data contracts while using a flatter charcoal navigation and denser primary actions. It is a visual density preference, not a second business implementation.

![Classic Sales Order at 1366×768](./evidence/client-portal-v2/sales-order-classic-1366.png)

![Classic Sales Order at 1920×1080](./evidence/client-portal-v2/sales-order-classic-1920.png)

![Classic Workspace at 1366×768](./evidence/client-portal-v2/workspace-classic-1366.png)

## Previous Portal versus V2

| Area | Previous Client Portal | V2 preview |
| --- | --- | --- |
| Navigation | Large module tree with many low-level routes visible at once | Compact operations-first sidebar plus browser-style preview tabs |
| Record work | Existing module panels and generic page headers | Dense, searchable record tables with consistent status, scope and row actions |
| Dashboard | Executive/placeholder widgets mixed with module navigation | Operational queue, live API counts and explicit empty/readiness states |
| Sales entry | Existing Sales workspace is functional but visually dense | Focused two-column entry/review pattern; server pricing and GST handoff are clear |
| Purchase/Inventory | Separate legacy workspace layouts | Same table and scope grammar across purchase and stock records |
| Accounting | Existing secured Accounting workspace | Review-only report entry points with no fabricated client-side balances |
| Responsive behavior | Existing responsive rules vary by module | Shared mobile navigation, horizontal record tables and stacked entry summary |

## Design references applied

- Smart Vyapar Desktop: fast operational navigation, compact entry, visible quantities/UOM and minimal clicks.
- Salesforce Lightning: persistent navigation, workspace tabs, record hierarchy, scoped selectors and consistent table actions.
- Modern SaaS: restrained surfaces, clear typography, predictable spacing and purposeful status feedback.
- Classic/Modern: one information architecture with a visual mode reference; no duplicate business logic or separate screens.
- AIVOLVE Tech: purple active states, charcoal navigation, and restrained use of the Smart Vyapar mark.

## Capability status

| Capability | Status in this checkpoint |
| --- | --- |
| Authenticated Better Auth + TOTP | Working in disposable QA fixture |
| Tenant, product and customer reads | Fixture-backed live API reads |
| Product Master search/table | Working preview using live API records |
| Sales Order selectors and line preview | Working through the existing secured Sales workspace; QA created a server-calculated quote and draft |
| Purchase Order table | Working through the existing secured Purchase workspace; QA created a persisted draft |
| Inventory table | Working through the existing warehouse-scoped Inventory overview; stock mutations remain in existing module |
| Accounting reports | Existing secured Accounting workspace is embedded and remains authoritative; no client-side balances |
| Complete Client Portal redesign | Not started; requires Product Owner approval |

Review evidence was captured with synthetic records in the isolated PostgreSQL QA environment. No production data, migrations, backend contracts or security controls were changed.
