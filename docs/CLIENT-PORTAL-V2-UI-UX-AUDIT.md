# Client Portal V2 — UI/UX Audit and Refinement

Branch: `feature/ui-client-portal-redesign-v2`
Review PR: [#10](https://github.com/aivolvetech/smartvyapar-saas/pull/10)
Baseline: `a25903a242155cd154e3c53b10da4cefcf6d7c70`

## Review scope

This review covers the six representative Client Portal screens in the V2 preview:

1. Dashboard
2. Product Master
3. Sales Order Entry
4. Purchase Order Entry
5. Inventory
6. Accounting

The authenticated review used the isolated QA fixture with Better Auth, TOTP MFA and tenant-scoped API reads. No production or staging data was accessed. The previous Client Portal evidence is retained on the V1 branch and is linked in the comparison table below.

The requested `aivolvetech/smartvyapar` desktop repository was not present in this workspace and no remote checkout was performed. The audit therefore uses the existing `DESKTOP-TO-SAAS-FEATURE-MAPPING.md`, the prior Client Portal browser evidence, and the known desktop interaction principles recorded in the project documentation. This is an evidence limitation, not a claim of pixel parity with the desktop application.

## Design assessment

| Lens | Assessment | V2 decision |
| --- | --- | --- |
| Smart Vyapar Desktop | The useful reference is operational speed: short paths to masters and transactions, visible UOM/quantity, and a table that can be scanned without opening multiple cards. | Keep a compact operations sidebar, workspace tabs, dense tables, visible warehouse context and one-line entry rows. |
| Salesforce Lightning | Record hierarchy, persistent navigation, scoped selectors and predictable table actions are strong conventions for enterprise work. | Use breadcrumb + tabs + scoped selectors and keep row actions aligned to the record. |
| Modern SaaS | Restraint, consistent type scale, clear empty/loading/error states and responsive structure matter more than decorative effects. | Use charcoal navigation, purple only for active/primary states, 1px borders and compact surfaces; no gradients or fabricated metrics. |
| Distributor / retailer usability | Users need fast product lookup, clear party and warehouse context, and totals that do not imply an unposted financial result. | Put party, warehouse, product, quantity and UOM in the first scan; explain that pricing/GST/totals are server-authoritative. |
| AIVOLVE identity | Purple and charcoal provide a recognizable accent when used sparingly. | The supplied Smart Vyapar RDMS mark is used once in the shell with AIVOLVE attribution; avoid repeating brand color on every surface. |

## Screen-by-screen findings

| Screen | V2 refinement | Working evidence | Deliberate limitation |
| --- | --- | --- | --- |
| Dashboard | Reduced the page to operational counts, a recent-order queue and stock watch. Counts are live API reads and unavailable values remain explicit. | Better Auth + TOTP fixture, live products/customers/inventory/sales reads. | No invented revenue, margin or cash KPIs; secured Accounting remains the authority. |
| Product Master | Added a compact searchable table with product code, category, UOM, tax configuration and status in one scan line. | Live product records and search interaction. | Create/edit actions remain in the existing master-data workspace. |
| Sales Order Entry | Customer, warehouse, reference, product, quantity and UOM are visible before the review summary. Pricing and GST are clearly handed off to the Sales service. | Authenticated desktop and 390px mobile captures. | Save remains intentionally disabled in the visual prototype; no duplicate sales engine was introduced. |
| Purchase Order Entry | Added the missing authoring surface: supplier, warehouse, supplier reference, product, quantity and UOM selectors now share the Sales entry grammar. A searchable order history remains below. | Live supplier/product/warehouse reads and responsive entry layout. | Save remains intentionally disabled; existing Purchase service owns posting and calculations. |
| Inventory | Shows warehouse-scoped product, available and reserved quantities, valuation visibility and status with a clear restricted state. | Live inventory balance reads with warehouse selector. | Stock mutations continue through the existing Inventory workspace. |
| Accounting | Keeps report entry points and access context together, with explicit copy that this preview never calculates balances in React. | Authenticated role/branch/warehouse context capture. | Vouchers and financial reports continue through the secured Accounting workspace. |

## Previous portal versus V2

The previous screenshots are retained on the prior client UI branch. The links below make the comparison reviewable without copying or modifying that branch:

| Area | Previous evidence | V2 evidence | Design change |
| --- | --- | --- | --- |
| Dashboard | [V1 1366](https://github.com/aivolvetech/smartvyapar-saas/blob/feature/ui-client-portal-redesign/docs/evidence/client-portal/dashboard-1366.png) | [V2 1366](./evidence/client-portal-v2/workspace-1366.png) | Operational queue and live scope context replace generic dashboard filler. |
| Product Master | [V1 1366](https://github.com/aivolvetech/smartvyapar-saas/blob/feature/ui-client-portal-redesign/docs/evidence/client-portal/products-1366.png) | [V2 1366](./evidence/client-portal-v2/product-master-1366.png) | Product code, category, UOM, tax and status are aligned into a compact scan. |
| Sales Order | [V1 1366](https://github.com/aivolvetech/smartvyapar-saas/blob/feature/ui-client-portal-redesign/docs/evidence/client-portal/sales-order-1366.png) | [V2 1366](./evidence/client-portal-v2/sales-order-1366.png) | Party/warehouse context and server-calculation boundary are visible before entry. |
| Sales Order mobile | [V1 390](https://github.com/aivolvetech/smartvyapar-saas/blob/feature/ui-client-portal-redesign/docs/evidence/client-portal/sales-order-390.png) | [V2 390](./evidence/client-portal-v2/sales-order-390.png) | Same workflow stacks without losing quantity, UOM or summary context. |

## Classic and Modern modes

The preview uses one component tree and one API contract. `Modern` changes spacing and purple active states; `Classic` uses denser charcoal navigation and flatter primary actions. There are no duplicate screens, calculations or business rules. This lets a retailer choose density without creating two products to maintain.

## Accessibility and interaction notes

- Native labels and select controls keep party, warehouse and product selection keyboard reachable.
- Search fields remain in the table toolbar and preserve horizontal table scanning on mobile.
- Loading, live-data notices and empty authorized-scope states are explicit.
- Server-authoritative pricing, tax and totals are named in the entry surface; the browser does not infer financial values.
- Long names are clipped only in the compact stock list; full table cells retain readable record text.

## Rollout plan after visual approval

1. Migrate the approved shell and shared table/form primitives into the existing Client Portal workspace.
2. Migrate operational screens in this order: Product Master, Sales, Purchase, Inventory, then Accounting entry/report routes.
3. Reuse existing secured domain services and API client methods; do not create frontend balance or posting logic.
4. Add authenticated Chromium coverage for each migrated mutation using separate users and the existing MFA fixture.
5. Retire the preview query flag only after visual review, regression tests and Product Owner approval.

## Approval status

V2 is a review-ready representative prototype, not a full Client Portal rollout. Purchase entry has now been brought to parity with Sales visually, but transactional save, posting, accounting and inventory mutations remain in the existing secured workspaces. PR #10 should remain draft until the Product Owner approves this six-screen design.
