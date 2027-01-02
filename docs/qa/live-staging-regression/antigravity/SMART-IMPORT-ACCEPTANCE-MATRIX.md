# Smart Import Acceptance Matrix (14 Entities — CSV & XLSX)

**Modules Verified:** `apps/api/src/onboarding-readiness/smart-import.service.ts`, `smart-import-ai.controller.ts`  
**Test Suites:** `tests/m11-onboarding-ai-unit.test.mjs`, `tests/m11-intelligent-onboarding-live.test.mjs`  
**56 Sample Templates Verified:** `docs/user-manual/sample-imports/m11/` (CSV + XLSX blank & filled)

---

## 1. Defects Resolved in PR #40 (`DEF-BE-02` & `DEF-BE-03`)

- **`DEF-BE-02` Permission Catalog Alignment:** Replaced unseeded strings (`products.edit`, `customers.edit`, `suppliers.edit`, `tax.manage`, `pricing.manage`) and fixed `DISTRIBUTION_MASTER` (was `distribution.read`, now requires canonical `distribution.territory.manage`/`distribution.route.manage` alongside `distribution.read` read access).
- **`DEF-BE-03` Import Policy, Normalization, Precision & Multi-Org Scoping:**
  - `PRICE_BOOK` and `CUSTOMER_ADDRESS` now enforce `CREATE_ONLY`, `SKIP_EXISTING`, and `UPDATE_EXISTING`.
  - Master `UPDATE_EXISTING` keeps `normalized_name` synchronized and `PRODUCT` `UPDATE_EXISTING` preserves existing selling/purchase prices when blank CSV cells are uploaded.
  - `TAX_RATE` CGST/SGST auto-split uses exact `BigInt` math (`rateBig / 2n`).
  - `OPENING_STOCK` derives `organization_id, branch_id` from `sv_data.warehouse` when org/branch defaults are omitted.

---

## 2. Per-Entity Verification Matrix

| # | Entity | CSV & XLSX Parse | Duplicate Policy (`CREATE_ONLY` / `SKIP_EXISTING` / `UPDATE_EXISTING`) | Security / RLS / Permission | PG18 Live Status | Live Hosted Staging |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | `UNIT_OF_MEASURE` | Verified | Verified | `master_data.create/update` | PASS | Pending Auth Staging |
| 2 | `CATEGORY` | Verified | Verified | `categories.create/update` | PASS | Pending Auth Staging |
| 3 | `BRAND` | Verified | Verified | `brands.create/update` | PASS | Pending Auth Staging |
| 4 | `TAX_RATE` | Verified | Exact `BigInt` split + `UPDATE_EXISTING` | `tax.create/update` | PASS | Pending Auth Staging |
| 5 | `PRODUCT` | Verified | Preserves prices on blank update + `normalized_name` (`DEF-BE-03`) | `products.create/update` | PASS | Pending Auth Staging |
| 6 | `CUSTOMER` | Verified | Verified + `normalized_name` | `customers.create/update` | PASS | Pending Auth Staging |
| 7 | `SUPPLIER` | Verified | Verified + `normalized_name` | `suppliers.create/update` | PASS | Pending Auth Staging |
| 8 | `CUSTOMER_ADDRESS` | Verified | `CREATE_ONLY` / `SKIP_EXISTING` / `UPDATE_EXISTING` (`DEF-BE-03`) | `customers.create/update` + tenant RLS | PASS | Pending Auth Staging |
| 9 | `SUPPLIER_PRODUCT` | Verified | Verified | `suppliers.create/update` | PASS | Pending Auth Staging |
| 10 | `PRICE_BOOK` | Verified | `CREATE_ONLY` / `SKIP_EXISTING` / `UPDATE_EXISTING` (`DEF-BE-03`) | `pricing.create/update` | PASS | Pending Auth Staging |
| 11 | `OPENING_STOCK` | Verified | Multi-org warehouse derivation (`DEF-BE-03`) + `InventoryTransactionService` | `inventory.opening_stock.post` + `aal2` (when `REQUIRED`) | PASS | Pending Auth Staging |
| 12 | `OPENING_CUSTOMER_BALANCE` | Verified | Balanced offset `3000` + idempotency | Accounting + AR boundary | PASS | Pending Auth Staging |
| 13 | `OPENING_SUPPLIER_BALANCE` | Verified | Balanced offset `3000` + idempotency | Accounting + AP boundary | PASS | Pending Auth Staging |
| 14 | `DISTRIBUTION_MASTER` | Verified | Canonical write permission enforced (`DEF-BE-02`) | `distribution.territory.manage` / `route.manage` | PASS | Pending Auth Staging |
