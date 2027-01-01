# 66 AI Actions Acceptance Matrix (Enterprise V1 + `DEF-BE-02` / `DEF-BE-04` Fixes)

**Suite:** `tests/m11-3-1-all-66-actions-live.test.mjs`, `tests/m11-3-1-universal-actions-unit.test.mjs`  
**Verified Baseline:** `bf316e75df581795946b2870c2354fe23770d5be` (`53083877501` — `52/52` PG18 live suites passed) + delegated `OPERATOR` Accountant live test added in PR #40.

---

## 1. Key Remediation Summary

1. **Permission Catalog Audit (`DEF-BE-02`):** Previously, `46/66` registered action handlers checked unseeded permission strings (`tax.manage`, `products.edit`, `customers.edit`, `suppliers.edit`, `pricing.manage`, `finance.voucher.create`, `inventory.adjustments.create`, `accounting.journals.post`, etc.) that never existed in `sv_control.permission`. All handlers are now mapped to canonical seeded permissions (`0` unseeded permissions enforced by unit test).
2. **Delegated Non-Admin Execution (`DEF-BE-02` Live Check):** Added live PG18 verification using a non-admin `OPERATOR` granted only canonical `accounting.voucher.create` + `ai.action.use` + `ai.workflow.execute`: verified `/capabilities` exposure, `/preview`, `/confirm` -> `SUCCEEDED`, and `403` denial on `sales.create_order`.
3. **Dynamic `requires_mfa` & NL Planner (`DEF-BE-04`):** `action-workflow-engine.service.ts` evaluates `this.registry.isActionMfaRequired(ctx, definition)` dynamically (persisting `requires_mfa = false` under `DISABLED` tenant policy), and `action-nlp-planner.helper.ts` supports additional natural-language phrasings.

---

## 2. Category Breakdown (`66 / 66` Verified in PG18 CI)

| Category | Count | Action Keys Verified (`SUCCEEDED` in `tests/m11-3-1-all-66-actions-live.test.mjs`) | RBAC Catalog Fix Applied (`DEF-BE-02`) | Live Hosted Staging |
| :--- | :---: | :--- | :--- | :--- |
| **Master Data** | 14 | `master.create_category`, `master.create_brand`, `master.create_uom`, `master.create_tax_rate`, `master.create_price_book`, `master.create_product`, `master.update_product`, `master.toggle_product_status`, `master.delete_unused_record`, `master.create_customer`, `master.update_customer`, `master.add_customer_address`, `master.create_supplier`, `master.update_supplier` | Replaced `*.edit`, `tax.manage`, `pricing.manage`, `*.manage` with canonical `*.update`, `tax.create/update`, `pricing.create/update`, `*.delete` | Pending Auth Staging |
| **Organization & Admin** | 7 | `admin.create_organization`, `admin.create_branch`, `admin.create_warehouse`, `admin.create_financial_year`, `admin.invite_user`, `admin.toggle_user_status`, `admin.assign_user_scope` | Verified against canonical `admin.*` seeds | Pending Auth Staging |
| **Smart Import** | 2 | `import.csv_import`, `import.smart_import` | Aligned `DISTRIBUTION_MASTER` + import entity permission map | Pending Auth Staging |
| **Custom Objects** | 3 | `custom_object.create_record`, `custom_object.update_record`, `custom_object.archive_record` | Enforces M07 `effectiveRead`/`effectiveEdit`/published layout | Pending Auth Staging |
| **Accounting** | 6 | `accounting.initialize_books`, `accounting.create_bank_account`, `accounting.create_and_post_journal`, `accounting.create_voucher`, `accounting.reverse_journal`, `accounting.control_period` | Aligned `accounting.voucher.*`, `accounting.journal.*`, `accounting.period.manage` | Pending Auth Staging |
| **Inventory** | 9 | `inventory.create_opening_stock`, `inventory.create_goods_receipt_or_issue`, `inventory.reverse_transaction`, `inventory.create_adjustment`, `inventory.create_reservation`, `inventory.release_reservation`, `inventory.create_transfer`, `inventory.transition_transfer`, `inventory.create_stock_count` | Aligned `inventory.adjustments.*` -> `inventory.adjust`, `inventory.transactions.*`, etc. | Pending Auth Staging |
| **Purchase** | 8 | `purchase.create_order`, `purchase.update_draft_order`, `purchase.transition_order`, `purchase.receive_goods`, `purchase.create_invoice`, `purchase.create_return`, `purchase.create_debit_note`, `purchase.reverse_document` | Aligned `purchase.*` canonical permission keys | Pending Auth Staging |
| **Sales** | 10 | `sales.create_quotation`, `sales.create_order`, `sales.update_draft_order`, `sales.transition_document`, `sales.create_delivery`, `sales.create_and_post_invoice`, `sales.create_return`, `sales.create_credit_note`, `sales.allocate_payment`, `sales.reverse_invoice` | Aligned `sales.*` & `accounting.allocation.create` canonical keys | Pending Auth Staging |
| **Distribution** | 7 | `distribution.create_territory`, `distribution.create_route`, `distribution.create_order`, `distribution.transition_order`, `distribution.create_collection`, `distribution.create_target`, `distribution.create_claim` | Aligned `distribution.territory.manage`, `distribution.route.manage`, `distribution.collection.manage`, `distribution.claim.manage`, `distribution.target.manage` | Pending Auth Staging |

**Total:** `66 / 66` allowlisted actions executed end-to-end (`SUCCEEDED`), `6` restricted/deferred capabilities remain explicitly blocked in `DEFERRED_OR_UNAVAILABLE_ACTIONS`.
