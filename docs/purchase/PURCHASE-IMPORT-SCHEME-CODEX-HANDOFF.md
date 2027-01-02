# Codex Frontend Handoff — PO XLSX/CSV Import, Template Hardening & Supplier Purchase Schemes

**Backend Branch:** `feature/purchase-order-import-and-schemes`  
**Shared Contracts Updated:** `@sv/shared-types` (`packages/shared-types/src/purchase.ts`), `@sv/api-client` (`packages/api-client/src/index.ts`), `apps/api/src/purchase/`  
**Codex Worktree Preserved:** Zero edits to Codex's active worktree files (`PurchaseOrderForm.tsx` / `purchase.css` / `main.tsx`).

---

## 1. Authoritative PO XLSX & CSV Import Contracts

Existing `downloadPurchaseTemplateXlsx` (`GET /purchase/templates/download/xlsx`) and raw `previewPurchaseImport` (`POST /purchase/imports/preview`) remain backward-compatible. Upgrade `PurchaseOrderForm.tsx` to use the authoritative validation & quote endpoints when full PO header context is present:

| Endpoint | ApiClient Method | Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET /v1/tenants/:tenantId/purchase/orders/import-template?format=CSV\|XLSX` | `downloadPurchaseOrderImportTemplate(tenantId, format)` | `purchase.order.create` | Downloads standardized 8-column CSV or XLSX template (`Product Code`, `Product Name`, `Quantity`, `UOM`, `Purchase Rate`, `Discount`, `Scheme Code`, `Remarks`). |
| `POST /v1/tenants/:tenantId/purchase/orders/import-preview` | `previewPurchaseOrderImport(tenantId, input)` | `purchase.order.create` (+ cost FLS when overriding rate) | Parses XLSX/CSV securely (`<=500` rows, `<=4 MB` XLSX, `<=1.5 MB` CSV; OOXML ZIP-bomb/traversal/XXE/formula-prefix rejection), validates supplier, active `GOODS` catalog, `supplier_product` mapping, `purchase_allowed` UOM conversion, duplicates, optional `Scheme Code`, and computes authoritative server PO quote (`currency`, `tax`, `total`) **without mutating DB**. |

### UI Rules for Import Preview
- Keep mandatory user confirmation (**Merge valid rows**, **Replace with valid rows**, **Cancel import**).
- Never bypass server validation: pass `validLines` returned by `previewPurchaseOrderImport` into draft state (`unitPrice ?? '0'`), and display `errors[]` (`rowNumber`, `productCode`, `field`, `message`) inline.
- If the caller lacks `purchase.cost.read`, `rateSource` is `'RESTRICTED'` and `unitPrice` / `authoritativeQuote.total` are `null` — mask price inputs accordingly.

---

## 2. Purchase Order Template Security Fixes (Transparent to UI)

`PurchaseTemplateService` (`058_purchase_order_templates.sql`) now enforces:
1. **Exact `6`-decimal Quantity Persistence:** Fixed $10^6\times$ quantity scaling bug (`"5"` now persists `"5.000000"`, not `"5000000"`).
2. **Ownership on `SHARED` Templates:** `PATCH`, `POST .../archive|restore`, and `DELETE` require `owner_user_id === actor` or `OWNER`/`ADMIN` role (`403 Forbidden` otherwise).
3. **Cost FLS Respect:** `detail().lines[*].current_purchase_price` returns `null` if caller lacks `purchase.cost.read` or `unit_price` FLS read access.
4. **Conflict HTTP 409:** Duplicate active personal/shared template names return HTTP `409 Conflict` instead of `500`.

---

## 3. Supplier-Funded Purchase Scheme APIs (`purchase.scheme.*`)

Disjoint from Distribution/Sales schemes (`distribution.scheme.*`):

| Method & Path | ApiClient Method | Permission | Notes |
| :--- | :--- | :--- | :--- |
| `GET /purchase/schemes` | `listPurchaseSchemes` | `purchase.scheme.read` | Filter by supplier, org, branch, product, approval status, lifecycle status. |
| `GET /purchase/schemes/:schemeId` | `getPurchaseScheme` | `purchase.scheme.read` | Full commercial offer detail (`INTERNAL_OFFER` vs `SUPPLIER_CONFIRMED`). |
| `POST /purchase/schemes` | `createPurchaseScheme` | `purchase.scheme.manage` | Create DRAFT offer across 9 types (`PERCENT`, `FIXED`, `PER_UNIT`, `QUANTITY_SLAB`, `VALUE_SLAB`, `BUY_X_GET_Y`, `FREE_PRODUCT`, `PROMOTIONAL_PRICE`, `SUPPLIER_PRODUCT_OFFER`). |
| `PATCH /purchase/schemes/:schemeId` | `updatePurchaseScheme` | `purchase.scheme.manage` | Edit inactive/draft scheme with optimistic `version`; resets approval to `DRAFT`. |
| `POST /purchase/schemes/:schemeId/submit` | `submitPurchaseScheme` | `purchase.scheme.manage` | Submit DRAFT/REJECTED -> `PENDING_APPROVAL` (`reason` required). |
| `POST /purchase/schemes/:schemeId/approve\|reject` | `approvePurchaseScheme` / `rejectPurchaseScheme` | `purchase.scheme.approve` | Maker-checker enforced (`approver !== creator`) + admin/MFA gate (`aal2` when required). |
| `POST /purchase/schemes/:schemeId/activate\|deactivate` | `activatePurchaseScheme` / `deactivatePurchaseScheme` | `purchase.scheme.activate` | Activate/deactivate APPROVED schemes (`reason` + MFA gate). |
| `GET /purchase/schemes/eligible` | `discoverEligiblePurchaseSchemes` | `purchase.scheme.read` | Returns active approved offers qualifying for `(supplierId, productId, uomId, quantity, unitPrice, documentDate)`. |
| `POST /purchase/schemes/preview` | `previewPurchaseSchemeBenefit` | `purchase.scheme.read` | Server-computed BigInt benefit preview (`previewDiscountAmount`, `previewFreeQuantity`, `previewNetUnitPrice`). |
| `POST /purchase/orders/:id/lines/:lineId/scheme` | `applyPurchaseOrderLineScheme` | `purchase.order.edit` | Attaches validated scheme offer onto a `DRAFT` PO line; checks exclusivity/stackability & budget cap. |
| `DELETE /purchase/orders/:id/lines/:lineId/scheme` | `removePurchaseOrderLineScheme` | `purchase.order.edit` | Removes draft offer & releases budget reservation. |
| `POST /purchase/orders/:id/recalculate-schemes` | `recalculatePurchaseOrderSchemes` | `purchase.order.edit` | Re-evaluates draft PO attached schemes after line edits. |
| `GET /purchase/orders/:id/schemes/history` | `listPurchaseOrderSchemeHistory` | `purchase.read` | Lists active attached offers + append-only history events. |

**UI Disclosure Requirement:** Display `"Draft Scheme Offer Preview (Pending Financial Sign-Off)"` on attached PO line scheme badges (`affectsPostedValuationOrGst: false`) until the Financial Architecture Approval Matrix (`docs/purchase/PURCHASE-SCHEME-FINANCIAL-ARCHITECTURE.md`) is approved and settled totals are enabled in Phase 2.
