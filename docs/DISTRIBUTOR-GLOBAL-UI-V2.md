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
