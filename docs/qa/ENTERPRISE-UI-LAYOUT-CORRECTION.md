# Premium Enterprise UI V3 — Layout Correction

Branch: `feature/enterprise-ui-layout-correction`  
Baseline: `feature/tenant-mfa-p0-integration` (`e68e63882e086d4bb6e764d578662f4f47f2d2ea`)

## Implemented

- Tightened the shared Client Portal shell spacing and page-title hierarchy.
- Standardized compact panels, KPI cards, form controls, actions, tables, record details and pagination.
- Added responsive toolbar/grid rules for 1920, 1440, 1366, 1024, 768 and 390px layouts.
- Kept horizontal overflow inside table containers rather than allowing page-level overflow.
- Updated Product Master to use a single full-width list/detail flow, removed the duplicated internal heading, removed the duplicated RecordList search, and corrected barcode toolbar sizing.
- Preserved API calls, authorization, validation, barcode operations and stored financial precision. Display-only decimal grouping and currency formatting do not mutate submitted values.
- Applied the corresponding compact table, toolbar, KPI and detail rules to the Platform Admin shell through shared UI styles.
- Replaced multi-expand primary module navigation with a controlled single-expand accordion in Client Portal and Platform Admin. Opening a module closes the prior group; clicking the open group closes it.
- Synchronized the expanded parent with active route changes, including client workspace tab selection/restoration and route visits initiated by search, favourites, recents and guidance. Preserved active route state and existing workspace tabs.
- Added accessible button-based group controls with `aria-expanded` and `aria-controls`, lightweight transitions, reduced-motion support, and collapsed-sidebar click handling that expands directly into the selected group.
- Added shared typed accordion state and route-parent helpers and regression coverage for toggling, route mapping, accessible control relationships and responsive/collapsed styles.
- Added the shared `ObjectListView` / `RecordList` and `RecordDetail` framework with a UI metadata registry for standard, custom-runtime and Platform Admin objects. The list surface supports configured columns, count, sorting, search/status filters, paging, states, record navigation and caller-authorized bulk actions. Detail surfaces support highlights, collapsible two-column sections, related/activity tabs, and explicit permission-gated inline-edit callbacks.
- Applied the shared views to Products, catalog masters, Customers, Suppliers, Price Books, Warehouse Locations, Inventory Transactions, Physical Stock Counts, Stock Transfers, custom objects, Sales, Purchase, accounting record lists, distribution record lists, organization setup and Platform Admin records. Record selection creates a workspace tab for supported Client object routes. POS, reports and transaction posting/editors remain specialized.
- Added `docs/qa/ENTERPRISE-OBJECT-VIEW-COVERAGE.md` with the source-derived object inventory, current coverage and unverified capabilities. Custom object list fields, layout sections and highlights now respect runtime `effectiveRead`; server authorization and edit validation remain authoritative.

## Verification

| Check | Result |
| --- | --- |
| Client typecheck | PASS |
| Full workspace production build | PASS (client bundle reports the existing >500 kB chunk advisory) |
| Full unit suite | PASS (157 passed, 0 failed, 0 skipped; run with loopback permission for the local SMTP fixture) |
| Full workspace typecheck | PASS |
| ESLint | PASS |
| Object-view and accordion regression tests | PASS (included in full 157-test unit suite) |
| Authenticated browser visual regression | Pending authorized isolated environment |
| Before/after screenshot capture | Pending authorized authenticated browser session |

The repository has no authorized live browser/database credentials in this worktree. Therefore no live business records were modified and no screenshot evidence is claimed here. The screenshot matrix to execute is: Products, Customers, Suppliers, Sales, Purchase, Inventory, Accounting, Distribution, Setup, Reports and Platform Admin at desktop/tablet/mobile widths.

Git index write access was restored for the isolated worktree. The connected GitHub account `028king280-spec` has repository read access and `push: false` in the repository permission response, so the local implementation cannot be pushed or submitted as a draft PR with that connection. The new commit has no GitHub CI run until authorized repository write access is available.

Per-object list/detail/create-edit/related/activity/permission/responsive/regression status is tracked in [ENTERPRISE-OBJECT-VIEW-COVERAGE.md](ENTERPRISE-OBJECT-VIEW-COVERAGE.md). Backend contract gaps are listed separately in [ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md](ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md). Platform and setup records now use the common list/detail surface; common related/audit DTOs, fully dedicated workspace tabs for every record kind and authenticated acceptance remain partial.

The SMTP invitation test initially failed inside the restricted sandbox with `connect EACCES 127.0.0.1:<ephemeral-port>`. The test uses an in-process mock server; rerunning with authorized local loopback access passed as part of the full suite. No email-service behavior was changed. The current full unit run passed 157/157 with no skipped tests.

## Files changed

- `apps/client-web/src/master-data/ProductMasterPanel.tsx`
- `apps/client-web/src/premium-v3.css`
- `packages/ui/src/RecordViews.tsx`
- `packages/ui/src/styles.css`
- `apps/client-web/src/RdmsWorkspace.tsx`
- `apps/platform-admin/src/main.tsx`
- `packages/ui/src/navigation.ts`
- `packages/ui/src/index.tsx`
- `packages/ui/src/object-metadata.ts`
- `docs/qa/ENTERPRISE-OBJECT-VIEW-COVERAGE.md`
- `tests/enterprise-object-view.test.mjs`
- `tests/enterprise-sidebar-accordion.test.mjs`
- `tests/m10-10-invitation-email.test.mjs` (includes failure detail in assertion output)
- `package.json`
