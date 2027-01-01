# Purchase Order Workspace Checkpoint

## Baseline

This checkpoint is based on `3ab8e994b86472be469f278ad2625e5c47041269` on
`qa/codex-enterprise-v1-live-browser-regression`. Existing Financial Year,
tenant structure and Master Data lifecycle commits are preserved.

## Implemented

- Preserved the existing Quick Entry, barcode lookup, quote, draft-save,
  approval and posting transaction paths.
- Added a compact Quick Entry/Bulk Catalogue switch inside the existing
  `PurchaseOrderForm`.
- Bulk catalogue uses the existing tenant-scoped `listProducts` API, active
  GOODS filtering, debounced search, bounded 500-row retrieval and independent
  quantity state. Adding a product merges with an existing same-product/UOM
  line instead of creating a duplicate line.
- Added a downloadable CSV template and a bounded client-side CSV preview.
  Product identity is resolved against active products already returned by the
  authoritative catalog API; invalid products, duplicate rows, malformed
  quantities, oversized files and missing required columns are surfaced before
  anything is added to the draft.
- Import requires an explicit **Merge valid rows**, **Replace with valid rows**,
  or **Cancel import** choice. It never submits, approves, posts stock or writes
  accounting records.
- The existing server-side quote and purchase-order validation remain the only
  authoritative pricing, tax, Financial Year, UOM and permission boundary.
- Added additive migration `058_purchase_order_templates.sql` with tenant-owned
  template/header and line tables, composite tenant references, forced RLS,
  scoped indexes, lifecycle status/version fields and owner template grants.
- Added guarded typed APIs for list/detail/create/edit/clone/archive/restore and
  safe delete of archived templates. Template loading re-fetches current product
  data and therefore does not treat historical template prices as authoritative.
- Added Client Portal template selection, save/update, clone, archive/restore
  and archived-template delete actions using the existing Purchase Order form.

## Deliberate backend dependencies / not fabricated

The audited branch still has no approved purchase-funded scheme semantics,
scheme eligibility/application API, or authoritative file-import preview API.
Purchase schemes require separate approval for tax, free-goods, valuation,
returns and accounting behavior; see `PURCHASE-SCHEME-ARCHITECTURE-HANDOFF.md`.
No outbound sales scheme engine or Vyapar AI registry was modified.

The current purchase API also exposes no permission-specific rate-override
capability. Uploaded Purchase Rate values are passed only as draft line input
through the existing API; server authorization and validation remain required.
No new tax, discount, free-goods, valuation, or scheme calculation was added.

## Verification

- Workspace TypeScript: passed.
- Focused source regression: 2/2 passed in `purchase-order-workspace-unit.test.mjs`.
- Full unit suite: 174/174 passed, no skipped tests.
- Secret scan: 0 findings. ESLint, production build, Prisma validation and npm audit (0 high vulnerabilities): passed.
- Authenticated Chromium, isolated PostgreSQL, six/nine-viewport visual
  acceptance and hosted staging regression: blocked because no authorized
  synthetic credentials/environment were supplied.
- No database migration, customer data, AI registry, or existing purchase
  document was modified.
