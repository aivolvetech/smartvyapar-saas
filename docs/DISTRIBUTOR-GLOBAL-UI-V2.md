# Distributor Global UI V2 — development checkpoint

## Implemented in the initial feature branch

- Client-only navy / purple / blue-grey presentation tokens, with existing tenant branding, dark theme, density, and Classic mode retained. No Platform Admin styling changes are intended.
- Shared workspace page header, metric grid and record form layout. Existing record list and detail components gain shared toolbar, pagination, tabs and responsive field layout.
- Dashboard renders its actual scoped organization, branch, warehouse and authorized module counts, not invented financial KPIs. Existing configurable dashboards remain available with a compact toolbar.
- Product Master provides separate list, detail, create/edit/clone views with back navigation, the existing backend filters, record API and form handlers, plus a sticky action row. Loaded-page search/sort remains local; the catalog filters and pagination use the existing server API. The Product list shows category, brand and selling price without adding unsupported bulk actions. No new write endpoints or permission changes.
- Product detail selection is protected against an older async request overwriting a newer request.

## Planned, not implemented

- Financial/operational business KPI dashboard using authorized API data, action shortcuts, chart/report validation.
- Complete list-view saved filters, columns and bulk actions, standard create/edit field sections, unsaved-change UX, and roll-out of dedicated pages to other business modules.
- Browser acceptance for all screens and mobile sizes against disposable PostgreSQL, including Classic/dark and restricted roles.

## Manual verification

1. Sign into the Distributor portal. Check colors, navigation, existing theme/density preferences, dashboard scope selectors, custom dashboard and locations.
2. Products → list: search/category/brand/type/archive filters, server paging, barcode match and View.
3. Record detail: Back to Products, Details/Related/Activity, stock visibility, edit, clone, archive/restore, alternate UOM/barcodes.
4. New Product and Edit/Clone: validation, cancel, save, return to actual record, tab dirty state, mobile overflow.
5. Verify restricted users and another tenant cannot acquire extra access; UI styling is not authorization.
6. Verify Platform Admin and invitation/MFA flows are unchanged.

Only the first checkpoint is included. Do not merge until quality gates and browser/DB acceptance are reviewed.

## Approved category navigation
- Main rail groups Workspace, Operations (Master Data, Sales, POS, Purchase, Inventory, Distribution), Finance (Accounting, Banking & Cash, Reports), and System (Administration, Account).
- A contextual secondary menu groups existing screens by business process; Administration retains its own existing setup rail. Shortcuts, custom modules and published app navigation remain accessible.
- The Dashboard tab is pinned and restored even from older preferences; tab labels are visible, and the open-tab cap no longer evicts dirty/pinned tabs.
- Route visibility uses tenant entitlement codes and the existing owner/admin role check. Effective profile/permission-set evaluation remains server-side; the tenant context does not expose the full effective permission matrix. No authorization, posting, database, or API contracts changed.
- Banking is a legacy Bank Book alias and remains available to existing saved routes; legacy Payments/Receipts/Outstanding views are grouped separately. Business Reports remains explicitly forthcoming.

## Internal screen consistency
- A route owns its page heading unless the module has no dedicated header. Standard labels are resolved from the navigation catalog, including accounting/banking/report tabs; the tab chooser is a compact native dropdown rather than a second full-width tab strip.
- Products, Categories, Brands, Units, Tax Configuration, Customers, Suppliers, Price Lists, Warehouse Storage Locations and Stock Transfers open in list mode, with explicit record detail and form modes. Back and cancel return to the correct screen; successful writes retain the selected record. Existing API handlers and validation are unchanged.
- Sales and Purchase use separate list/detail/entry surfaces with explicit back controls; POS register and posting flows remain intact. Server-paged lists no longer apply a second local search/pagination when server controls already exist.
- Shared list templates preserve headers in empty/loading states and can omit duplicate filters; detail tabs are rendered only when related content exists. Client-scoped control heights, spacing, table overflow, status chips, forms, responsive split grids, accounting and distribution surfaces use one visual standard.
- Accounting, distribution, inventory operation dashboards and Setup/custom-object screens retain their existing specialized workflows. Full visual QA and deeper workflow-specific form redesign remain pending; do not infer business logic changes from styling.
