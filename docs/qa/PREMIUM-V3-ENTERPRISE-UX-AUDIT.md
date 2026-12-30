# Premium V3 enterprise UX audit

Audit baseline: PR #28, `feature/ui-premium-enterprise-v3`, `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`. QA-only branch: `qa/premium-v3-enterprise-ux-audit`. Evidence window: 2026-12-29T18:14:50.721Z to 2026-12-29T18:16:46.762Z. Runtime source, manifests/lockfile, auth, backend, database, financial logic and deployment configuration remain unchanged. No integration branch was checked out, merged or edited.

## Outcome

The approved V3 direction is retained. The canonical branding, restrained charcoal/purple/teal palette, compact shell and shared surfaces are coherent. **Do not approve scanner-led billing yet:** UX-001 reproduced an unrelated cached product being added after an unknown barcode plus immediate Enter in all three trials. No order/invoice was saved or posted. Transaction draft closure, mobile popover placement, Universal Search focus and pinned-tab capacity also require review. See the [prioritized backlog](PREMIUM-V3-UX-IMPROVEMENT-BACKLOG.md) for complete reproduction, impact, evidence and source links.

The 15 backlog entries comprise one P0, five P1 (including one explicitly unconfirmed source-review candidate), seven P2 and two P3. This is an audit of existing behavior, not a claim that V3 introduced each issue. No findings were implemented.

## Baseline and prior work

- PR #28 latest head and audited baseline: `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`; initial runtime source checkpoint `ea9b278c2c3c00fda0d4d63d6b88344a5ca5ebc3` is unchanged by its final documentation commit.
- Baseline [full CI 52576586991](https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52576586991), [V3 parity 52576587147](https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52576587147) and [M11 component acceptance 52576594183](https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52576594183) were independently rechecked as successful. These are prior baseline runs, not new authenticated audit executions.
- #26 `8a2abaa66b34e05acd40eeb11e14c9a6d8a34662` and #27 `91e685e891eb72eec3bd91871485c3c2f2207b8c` remain separately reviewed prerequisites at audit start. Their CI is green. New integration/release worktrees were detected and left untouched. The release ref observed at start was `d8d3a47703d14aaad9ea843fa71a04a1dbcc793a`; it was not used as the audit baseline.
- Read [PR #28 acceptance](PREMIUM-ENTERPRISE-UI-V3-ACCEPTANCE.md) and reused PR #25 [UAT](https://github.com/aivolvetech/smartvyapar-saas/blob/22e5c9a7061322db246ebb0c015a42c6ecefc7f8/docs/qa/MANUAL-UAT-CHECKLIST.md), [UI audit](https://github.com/aivolvetech/smartvyapar-saas/blob/22e5c9a7061322db246ebb0c015a42c6ecefc7f8/docs/qa/UI-UX-AUDIT.md), [performance](https://github.com/aivolvetech/smartvyapar-saas/blob/22e5c9a7061322db246ebb0c015a42c6ecefc7f8/docs/qa/PERFORMANCE-REPORT.md), [defect register](https://github.com/aivolvetech/smartvyapar-saas/blob/22e5c9a7061322db246ebb0c015a42c6ecefc7f8/docs/qa/DEFECT-REGISTER.md) at `22e5c9a7061322db246ebb0c015a42c6ecefc7f8`. The supplement does not duplicate its full financial/security suite or binary manuals. Its CSV-only import scope is superseded by the M11 guide where supported.

## Evidence classes and actual execution

| Evidence | Actual scope | Limit |
| --- | --- | --- |
| Source inventory | 56 Client/shared/Platform TSX components; 75 standard destinations and 17 Setup sections | Inventory is not exhaustive semantic review of every possible metadata/profile combination |
| New synthetic browser execution | 73 non-dashboard/non-Setup destinations rendered, plus Dashboard and all 17 Setup sections; 156 sanitized captures; 0 final page errors | Unsupported fixture APIs return explicit 403/503; rendered error/empty states are not successful business workflows |
| Manual visual inspection | Selected mobile popup, sales entry, master, M11, dashboard and Platform screenshots | Not every long-form state or real device was manually inspected |
| New production-load lab | Six actual built-login samples, normal and constrained profiles | No production/staging host, authenticated dashboard or field metrics |
| Prior authenticated CI | Baseline Client/Accounting/Distribution and live PostgreSQL jobs passed | Reused provenance only; not executed again by this local audit |
| New authenticated business UAT | **BLOCKED locally**: Docker ENOENT from disposable setup | No customer, production or shared-staging data used; no bypass session |
| Owner / unified candidate UAT | **PENDING** | Rerun the supplemental checklist after integration at a recorded SHA |

Axe and Lighthouse were not installed in the locked dependency set. No dependencies were changed. Custom DOM contrast/label/bounds probes, Chrome Accessibility Tree, keyboard interaction and manual screenshots were used. They do not certify full WCAG conformance. Harness-only import/fixture-shape/timing issues were corrected before this final result; they are not reported as application defects.

## Visual and responsive assessment

Actual captured dimensions: 1920×1080, 1440×900, 1366×768, 1024×768, 768×1024, 390×844, 360×800, 360×844. The required seven viewport sizes are included. There are 0 body-overflow captures, but body width alone missed the four off-left mobile popup cases. UX-003 documents element bounds and screenshots. Forms, tables, financial entry controls, workspace tabs and mobile navigation were sampled; controls remain present, with deliberate internal table scrolling where applicable. Empty/loading/error states are distinguished from enabled operations.

The generic Business Reports placeholder, obsolete party-ledger milestone text and 102.5px Remove control are the clearest unfinished/inconsistent surfaces. Dashboard values remain authorized workspace counts; a missing configured business chart is an honest empty state, not fabricated revenue.

## Business workflow entry/friction measurements

Clicks below are executed pointer activations: focus search, select destination, then open the existing action when available. Fill/select operations are separate. Entry traces include the harness's 320ms debounce-settle wait and synthetic API latency. **They are not human completion times, accounting performance or persisted business success.** Scope/order selection, approvals, validation and posting add steps that were not measurable without the authenticated disposable backend.

| Trace | Role | Clicks | Text fills | Automation elapsed ms | Actual result |
| --- | --- | ---: | ---: | ---: | --- |
| sale-draft-guard | Sales executive | 1 | 1 | 112.1 | FAIL — draft lost |
| purchase-draft-guard | Distributor | 1 | 1 | 107.8 | FAIL — draft lost |
| create-customer | Retail shop owner | 3 | 1 | 606.5 | PENDING end-to-end; entry/component only |
| create-product | Tenant administrator | 3 | 1 | 598.4 | PENDING end-to-end; entry/component only |
| create-purchase-order | Distributor | 3 | 1 | 570.8 | PENDING end-to-end; entry/component only |
| receive-stock | Warehouse operator | 2 | 1 | 528.8 | PENDING end-to-end; entry/component only |
| create-sales-order | Sales executive | 3 | 1 | 620.1 | PENDING end-to-end; entry/component only |
| create-invoice | Sales executive | 3 | 1 | 615.4 | PENDING end-to-end; entry/component only |
| pos-billing | Retail cashier | 3 | 1 | 629.5 | PENDING end-to-end; entry/component only |
| payment-voucher | Accountant | 3 | 1 | 588.6 | PENDING end-to-end; entry/component only |
| receipt-voucher | Accountant | 3 | 1 | 561.4 | PENDING end-to-end; entry/component only |
| check-inventory | Warehouse operator | 2 | 1 | 527.7 | PENDING end-to-end; entry/component only |
| outstanding-balances | Accountant | 2 | 1 | 535.3 | PENDING end-to-end; entry/component only |
| view-reports | Accountant | 2 | 1 | 521.3 | PENDING end-to-end; entry/component only |
| configure-users | Tenant administrator | 2 | 0 | 155.0 | PENDING end-to-end; entry/component only |
| complete-setup-wizard | Tenant administrator | 1 | 0 | 63.7 | PENDING end-to-end; entry/component only |
| import-supported-data | Tenant administrator | 1 | 0 | 62.6 | PENDING end-to-end; entry/component only |

Barcode and editable-quantity paths exist; quantity edits invalidate line previews in source. Bulk multi-product selection was not found in the audited SalesEntry path and is not claimed. Alt+K opens Universal Search; its dialog keyboard recovery fails UX-004. Product create requires eight additional Tabs to reach Product Code. Approval gates, exact totals, duplicate-posting protection, receipts and document printing require the existing authenticated suites and owner UAT; an intercepted 503 cannot establish them. Source-review quote invalidation candidate UX-015 needs confirmation.

## Platform Admin compatibility

The historical `feature/ui-platform-admin-redesign` branch was merged as [PR #9](https://github.com/aivolvetech/smartvyapar-saas/pull/9), merge `235fcf522b3fe1c0cea82f81d8ce3b0563804d69`; the head was `2ad2dbb490526fa9fecb5f57affbc902801d4b54`. Remote branch searches for platform/admin/redesign returned no active branch. The merge is an ancestor of this baseline. Existing visual-review documentation is historical evidence, not evidence of an unmerged redesign.

Current actual Platform login was rendered at all seven sizes. Protected Platform business screens were source-reviewed and prior screenshots/reports consulted, but fresh authenticated Platform browser execution is blocked. Its bundle remains 293,151 bytes JS / 52,381 bytes CSS and does not import V3 enterprise CSS; hashes match PR #28's baseline. Client uses Inter and a solid primary; Platform retains system typography/legacy primary. UX-012/014 distinguish a contrast candidate and optional shared-token governance from a regression. Do not merge or modify Platform redesign work.

## Coverage inventory

17 Setup sections rendered: Setup Home; Go-live Readiness; User Management; Roles & Hierarchy; Profiles; Permission Sets; Effective Access Inspector; Company & Organization Settings; Security Center & Audit; Subscription & Licensing; Object Manager; Page Layout Builder; Record Types & Rules; Workflows & Flow Builder; Approval Processes; Application Manager; Branding & Theme Settings. Dynamic custom objects, tenant-specific layouts/FLS/record types and all permission permutations are source-only / pending authenticated UAT.

| Registry group | Standard route | Browser coverage |
| --- | --- | --- |
| Workspace | dashboard | Dashboard / Setup browser coverage |
| Workspace | approvals | RENDERED |
| Master Data | products | RENDERED |
| Master Data | categories | RENDERED |
| Master Data | brands | RENDERED |
| Master Data | units | RENDERED |
| Master Data | customers | RENDERED |
| Master Data | suppliers | RENDERED |
| Master Data | price-lists | RENDERED |
| Master Data | tax | RENDERED |
| Sales Management | sales-dashboard | RENDERED |
| Sales Management | sales-delivery | RENDERED |
| Sales Management | sales-pos | RENDERED |
| Sales Management | sales-held | RENDERED |
| Sales Management | sales-sessions | RENDERED |
| Sales Management | sales-orders | RENDERED |
| Sales Management | sales-invoices | RENDERED |
| Sales Management | sales-returns | RENDERED |
| Sales Management | credit-notes | RENDERED |
| Purchase Management | purchase-dashboard | RENDERED |
| Purchase Management | purchase-orders | RENDERED |
| Purchase Management | purchase-receipts | RENDERED |
| Purchase Management | purchase-invoices | RENDERED |
| Purchase Management | purchase-returns | RENDERED |
| Purchase Management | debit-notes | RENDERED |
| Inventory | stock-overview | RENDERED |
| Inventory | stock-ledger | RENDERED |
| Inventory | stock-adjustments | RENDERED |
| Inventory | stock-transfers | RENDERED |
| Inventory | warehouse-management | RENDERED |
| Accounting | accounting-dashboard | RENDERED |
| Accounting | chart-of-accounts | RENDERED |
| Accounting | general-ledger | RENDERED |
| Accounting | journal-entries | RENDERED |
| Accounting | receipt-vouchers | RENDERED |
| Accounting | payment-vouchers | RENDERED |
| Accounting | contra-vouchers | RENDERED |
| Accounting | journal-vouchers | RENDERED |
| Accounting | expense-vouchers | RENDERED |
| Accounting | opening-balances | RENDERED |
| Accounting | pending-approvals | RENDERED |
| Accounting | customer-ledger | RENDERED |
| Accounting | supplier-ledger | RENDERED |
| Accounting | receivable-aging | RENDERED |
| Accounting | payable-aging | RENDERED |
| Accounting | allocations | RENDERED |
| Accounting | cash-book | RENDERED |
| Accounting | bank-book | RENDERED |
| Accounting | bank-accounts | RENDERED |
| Accounting | bank-import | RENDERED |
| Accounting | bank-reconciliation | RENDERED |
| Accounting | trial-balance | RENDERED |
| Accounting | profit-loss | RENDERED |
| Accounting | balance-sheet | RENDERED |
| Accounting | financial-periods | RENDERED |
| Accounting | accounting-events | RENDERED |
| Accounting | banking | RENDERED |
| Accounting | payments | RENDERED |
| Accounting | receipts | RENDERED |
| Accounting | outstanding | RENDERED |
| Distribution Management | distribution-dashboard | RENDERED |
| Distribution Management | distribution-territories | RENDERED |
| Distribution Management | distribution-routes | RENDERED |
| Distribution Management | distribution-stops | RENDERED |
| Distribution Management | distribution-orders | RENDERED |
| Distribution Management | distribution-collections | RENDERED |
| Distribution Management | distribution-hierarchy | RENDERED |
| Distribution Management | distribution-field-force | RENDERED |
| Distribution Management | distribution-schemes | RENDERED |
| Distribution Management | distribution-claims | RENDERED |
| Distribution Management | distribution-targets | RENDERED |
| Distribution Management | distribution-replenishment | RENDERED |
| Distribution Management | distribution-reports | RENDERED |
| Administration | administration | Dashboard / Setup browser coverage |
| Reports | reports | RENDERED |

## Delivery and limitations

Evidence: [browser measurements](evidence/premium-v3-ux-audit/browser-results.json); [source inventory](evidence/premium-v3-ux-audit/source-inventory.json); [accessibility sample](evidence/premium-v3-ux-audit/accessibility-tree-sample.json); [performance samples](evidence/premium-v3-ux-audit/production-load.json). Companion reports: [accessibility](PREMIUM-V3-ACCESSIBILITY-REPORT.md), [performance](PREMIUM-V3-PERFORMANCE-ASSESSMENT.md), [owner checklist](PREMIUM-V3-OWNER-UAT-CHECKLIST.md).

No production source, backend, contract, schema, migration, permission, financial rule, dependency or deployment configuration changed. No PR was merged and nothing was deployed. Recommendations await product-owner approval. QA documentation/evidence and isolated test-only artifacts belong only to this QA branch.
