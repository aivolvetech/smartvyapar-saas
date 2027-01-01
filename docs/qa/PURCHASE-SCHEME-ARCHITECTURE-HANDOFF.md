# Purchase Scheme Architecture Handoff

## Current finding

The existing distribution scheme engine is outbound/customer-facing and its
utilization is tied to sales documents. The purchase service currently supports
server-validated unit prices and per-unit discounts, GST snapshots, UOM
conversion, inventory posting, invoice matching and exact decimal arithmetic,
but it has no supplier-funded purchase-offer model or purchase-scheme API.

No purchase scheme calculation was added in this checkpoint. Reusing outbound
scheme budgets for procurement would be a financial integrity defect.

## Required Antigravity contracts before implementation

Additive, tenant-scoped APIs and tables are required for:

- `GET/POST/PATCH /v1/tenants/:tenantId/purchase/schemes`
- `GET /v1/tenants/:tenantId/purchase/schemes/eligible`
- `POST /v1/tenants/:tenantId/purchase/orders/:id/lines/:lineId/scheme`
- `DELETE /v1/tenants/:tenantId/purchase/orders/:id/lines/:lineId/scheme`
- `POST /v1/tenants/:tenantId/purchase/orders/:id/recalculate-schemes`

The contract must define approved supplier-funded scheme types, eligibility
scope, UOM thresholds, minimum purchase values, stacking/exclusivity, maximum
benefits, approval status, effective dates, and immutable applied snapshots.
It must also define how free quantities affect taxable value, inventory
valuation, GRN quantity, invoice matching, returns and debit notes.

## Approval blocker

Implementing those semantics without an approved decision would risk changing
GST, inventory valuation, supplier payables and accounting reconciliation.
Antigravity/Product Owner approval is required for the authoritative calculation
rules and migration numbering before scheme code is added. The existing sales
scheme engine and Vyapar AI registry remain untouched.
