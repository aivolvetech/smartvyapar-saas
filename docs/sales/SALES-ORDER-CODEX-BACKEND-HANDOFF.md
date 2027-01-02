# Sales Order Backend Completion & Codex API Handoff (`054bcde`)

**Backend Branch:** `feature/sales-order-completion` (isolated from frozen Purchase Order checkpoint `bb2178d365b45f71602367c897e99ec4b8ccfafd`)  
**Coordinated Frontend Checkpoint:** Codex commit `054bcde9e8eaf01b5a0aead7b4afdf4b6f6875f0` (`apps/client-web/src/sales/RetailerSelection.tsx`, `SalesEntry.tsx`, `SalesWorkspace.tsx`)

---

## 1. Compatibility With Existing `054bcde` UI Calls

All endpoints used by Codex commit `054bcde` remain **100% backward compatible**:
- `GET /v1/tenants/:id/master-data/customers` (`api.listCustomers`)
- `GET /v1/tenants/:id/sales/customers/:id/exposure` (`api.salesExposure`)
- `POST /v1/tenants/:id/sales/quote` (`api.quoteSale`)
- `POST /v1/tenants/:id/sales/documents/ORDER` (`api.salesCommand`)
- `GET /v1/tenants/:id/master-data/products/by-barcode/:code` (`api.lookupProductByBarcode`)

---

## 2. Newly Completed Backend Capabilities & Typed Client Contracts

### A. Retailer-First Filters & Customer Metadata Enrichment
- **`CustomerOutletType`:** `'KIRANA' | 'GENERAL_TRADE' | 'MODERN_TRADE' | 'CHEMIST' | 'HORECA' | 'WHOLESALE' | 'SUPERMARKET' | 'INSTITUTIONAL' | 'OTHER'`
- **`GET /v1/tenants/:id/sales/retailer-filters`** (`api.getSalesRetailerFilters(tenantId)`):
  - Returns `{ territories, routes, beatPlans, salesReps, outletTypes }` scoped to the caller's authorized organization/branch.
  - Requires `sales.read` + `customers.read`.
- **`GET /v1/tenants/:id/master-data/customers`** (`api.listCustomers(tenantId, query)`):
  - New optional query parameters: `outletType`, `territoryId`, `routeId`, `beatPlanId`, `salesRepUserId`, `organizationId`, `branchId`.
  - Returned `CustomerDto` includes optional read-only fields:
    `outlet_type`, `primary_territory_id`, `primary_territory_name`, `primary_route_id`, `primary_route_name`, `primary_sales_rep_user_id`.
- **`POST /customers` & `PATCH /customers/:customerId`**: Accept optional `outletType`.

### B. Persistent Sales Order Templates (`sales.template.*` RBAC)
- `GET /v1/tenants/:tenantId/sales/templates` -> `api.listSalesTemplates(tenantId, { search?, status?, customerId?, warehouseId?, limit?, offset? })`
- `GET /v1/tenants/:tenantId/sales/templates/:templateId` -> `api.getSalesTemplate(tenantId, templateId)` (resolves live `current_selling_price` gated by `unit_price` FLS + `active`/`archived` status)
- `POST /v1/tenants/:tenantId/sales/templates` -> `api.createSalesTemplate(tenantId, input)`
- `PATCH /v1/tenants/:tenantId/sales/templates/:templateId` -> `api.editSalesTemplate(tenantId, templateId, input)`
- `POST /v1/tenants/:tenantId/sales/templates/:templateId/clone` -> `api.cloneSalesTemplate(tenantId, templateId, { name, visibility })`
- `POST /v1/tenants/:tenantId/sales/templates/:templateId/archive` -> `api.archiveSalesTemplate(tenantId, templateId, version)`
- `POST /v1/tenants/:tenantId/sales/templates/:templateId/restore` -> `api.restoreSalesTemplate(tenantId, templateId, version)`
- `DELETE /v1/tenants/:tenantId/sales/templates/:templateId` -> `api.deleteSalesTemplate(tenantId, templateId, version)` (`status === 'ARCHIVED'` required)
- Template visibility/mutation rules: `PERSONAL` visible & mutable only by creator (`OWNER`/`ADMIN` override on `SHARED` templates; non-owner blocked `403`).

### C. Authoritative XLSX & CSV Sales Order Import Preview
- `GET /v1/tenants/:tenantId/sales/orders/import-template?format=XLSX|CSV` -> `api.getSalesOrderImportTemplate(tenantId, format)`
  - Columns: `Product Code`, `Product Name`, `Quantity`, `UOM`, `Selling Rate`, `Discount`, `Scheme Code`, `Remarks`.
- `POST /v1/tenants/:tenantId/sales/orders/import-preview` -> `api.previewSalesOrderImport(tenantId, request)`
  - Reuses hardened OOXML XLSX/CSV parser (`<= 500` rows, `<= 4 MB` XLSX, `<= 1.5 MB` CSV, rejects formula prefixes, path traversal, XXE, malformed archives).
  - Resolves products (`code`/`sku`/`barcode`), permitted sales UOM conversions, duplicate lines, `PricingService` selling rates, optional `sales.price.override` / `sales.discount.override` checks (`403` when unauthorized), and `DistributionService` scheme previews.
  - Computes authoritative quote (`currency`, `tax`, `total`, `appliedSchemes`) and **always returns `mutatedDatabase: false`**.

### D. Product-Level Scheme Selection & Typed Quote Contract
- **`saleInput.lines[i]` additions:**
  - Optional `selectedSchemeIds?: string[]`:
    - Omitted (`undefined`): automatic priority/stackability scheme evaluation applies for `DISTRIBUTOR` (`PRIMARY`/`BOTH`) and `RETAILER` (`SECONDARY`/`BOTH`) when `distribution_management` is enabled.
    - Empty `[]`: opts out of schemes for that line.
    - `[schemeId, ...]`: applies only those validated active eligible schemes; returns `400`/`409` on ineligible, exclusive-conflict, or budget-exhausted selection.
  - Top-level optional `applySchemes?: boolean` (defaults to `true`).
- **`POST /v1/tenants/:tenantId/sales/quote` (`SalesQuoteResponseDto`) additions:**
  - Retains `{ total, currency, lines, appliedSchemes }`.
  - Adds `{ subtotal, taxTotal, discountTotal, availableSchemes }`, where `availableSchemes` lists every active scheme in product/channel scope with `eligible`, `ineligibleReason`, `applied`, `previewMonetaryBenefit`, `previewDiscountPerUnit`, `previewFreeQuantity`, `previewFreeProductId`, `remainingBudget`, `startsOn`, `endsOn`.
- **`GET /v1/tenants/:tenantId/sales/documents/ORDER/:id` (`SalesDocumentDetail`):**
  - Now includes optional `applied_schemes?: SalesAppliedSchemeSummaryDto[]`.

---

## 3. Migration Sequencing Note

| Order | Branch Migration | Combined Integration Order |
| :--- | :--- | :--- |
| `000`–`056` | Applied foundation + PR #40 | `000`–`056` (Locked) |
| `057` | `057_financial_year_lifecycle.sql` | `057` |
| `058` | `058_purchase_order_templates.sql` | `058` |
| — | Frozen PR #41 (`057_vyapar_ai_2_0_copilot.sql`) | `059_vyapar_ai_2_0_copilot.sql` |
| `059` | `059_purchase_scheme_engine.sql` (PR #42) | `060_purchase_scheme_engine.sql` |
| `060` | `060_sales_order_completion.sql` (`feature/sales-order-completion`) | `061_sales_order_completion.sql` |
