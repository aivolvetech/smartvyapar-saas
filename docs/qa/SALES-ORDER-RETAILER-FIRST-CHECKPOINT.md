# Sales Order retailer-first checkpoint

## Implemented

- New Sales Order starts with the existing secured `listCustomers` endpoint using `customerType=RETAILER`, `activeOnly=true`, bounded `limit`/`offset`, and tenant-scoped search.
- Retailer profile displays only fields returned by the Customer DTO and loads warehouse-scoped `salesExposure` from the existing Sales API. Credit decisions remain server-side and are revalidated by quote/save.
- Existing edit-draft, quotation, invoice and POS flows do not enter the retailer-only picker.
- Sales Order entry has Quick Entry and bounded Bulk Catalogue modes. Bulk quantities are held only in the current draft and are merged through the existing line-entry path.
- Unknown barcode lookup is rejected with an error; it never adds an unrelated cached product.
- Clear-all requires explicit confirmation and only clears the unsaved editor state.

## Existing contracts preserved

- `POST /v1/tenants/:tenantId/sales/quote` remains authoritative for price, GST, discount, credit and distribution-scheme evaluation.
- `POST /v1/tenants/:tenantId/sales/documents/ORDER` remains the order creation boundary with existing idempotency, permissions, approvals and inventory controls.
- `GET /v1/tenants/:tenantId/master-data/customers` and `GET /v1/tenants/:tenantId/sales/customers/:id/exposure` are used through typed `@sv/api-client` methods.

## Not implemented on this checkpoint

- Persistent Sales Order templates: no Sales template database/API contract exists in this baseline. Purchase template endpoints are intentionally not reused for Sales semantics.
- XLSX/CSV Sales import validation: the existing import service is entity-import oriented and the Purchase preview API is purchase-specific. A Sales import contract must be approved before adding one.
- Route, beat, territory, sales-representative and outlet-type filters: those fields are not present in `CustomerDto` or the current customer-list query contract.
- Product-level scheme selection UI: quote already delegates to the Distribution Scheme Engine, but the existing client quote DTO does not expose a typed eligible-scheme/action contract.

These are explicit Antigravity/Product Owner handoff items; no browser storage, fabricated financial values or duplicate scheme engine was introduced.

## Verification

- `npm.cmd run typecheck --workspace @sv/client-web`: passed.
- `tests/sales-order-workspace-unit.test.mjs`: added for retailer-first routing, authoritative exposure and barcode/bulk safety.
- Hosted staging, authenticated Chromium, PostgreSQL live acceptance and full repository gates remain pending until authorized isolated environments are available.
