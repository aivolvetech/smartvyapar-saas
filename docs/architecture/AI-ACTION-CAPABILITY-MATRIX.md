# M11.3 — AI Action Capability Matrix

## 1. Implemented Allowlisted Business Actions

| Action ID | Category | Risk | MFA (`aal2`) | Required Permission(s) | Authoritative Service |
|---|---|---|---|---|---|
| `master_data.create_product` | MASTER_DATA | LOW | No | `master_data.products.create` | `MasterDataCatalogService.createProduct` |
| `master_data.update_product` | MASTER_DATA | LOW | No | `master_data.products.update` | `MasterDataCatalogService.updateProduct` |
| `master_data.toggle_product_status` | MASTER_DATA | MEDIUM | No | `master_data.products.update` | `MasterDataCatalogService.setProductArchived` |
| `master_data.create_customer` | MASTER_DATA | LOW | No | `master_data.customers.create` | `MasterDataPartyService.createCustomer` |
| `master_data.update_customer` | MASTER_DATA | LOW | No | `master_data.customers.update` | `MasterDataPartyService.updateCustomer` |
| `master_data.create_supplier` | MASTER_DATA | LOW | No | `master_data.suppliers.create` | `MasterDataPartyService.createSupplier` |
| `master_data.update_supplier` | MASTER_DATA | LOW | No | `master_data.suppliers.update` | `MasterDataPartyService.updateSupplier` |
| `master_data.create_category` | MASTER_DATA | LOW | No | `master_data.categories.create` | `MasterDataCatalogService.createCategory` |
| `master_data.create_brand` | MASTER_DATA | LOW | No | `master_data.brands.create` | `MasterDataCatalogService.createBrand` |
| `organization.create_organization` | ORGANIZATION | MEDIUM | Yes | `admin.organization` | `sv_data.organization` + quota |
| `organization.create_branch` | ORGANIZATION | MEDIUM | Yes | `admin.organization` | `sv_data.branch` + quota |
| `organization.create_warehouse` | ORGANIZATION | MEDIUM | Yes | `admin.organization` | `sv_data.warehouse` + quota |
| `organization.create_financial_year` | ORGANIZATION | HIGH | Yes | `admin.organization` | `sv_data.financial_year` |
| `organization.invite_user` | ORGANIZATION | HIGH | Yes | `admin.users` | `sv_auth.user_invitation` |
| `sales.create_quotation` | SALES | MEDIUM | No | `sales.quotations.create` | `SalesDocumentService.prepare/insert` |
| `sales.create_order` | SALES | MEDIUM | No | `sales.orders.create` | `SalesDocumentService.prepare/insert` |
| `sales.create_and_post_invoice` | SALES | HIGH | Yes | `sales.invoices.create` | `SalesDocumentService` + `SalesPostingService.post` |
| `sales.transition_document` | SALES | HIGH | No | `sales.orders.update` | `SalesPostingService.action` |
| `sales.allocate_payment` | SALES | HIGH | Yes | `sales.invoices.post` | `SalesSettlementService.allocate` |
| `purchase.create_order` | PURCHASE | MEDIUM | No | `purchase.orders.create` | `PurchaseOrderService.saveOrder` |
| `purchase.transition_order` | PURCHASE | HIGH | No | `purchase.orders.update` | `PurchaseOrderService.orderTransition` |
| `purchase.receive_goods` | PURCHASE | HIGH | No | `purchase.receipts.post` | `PurchaseReceiptService.post` |
| `inventory.create_opening_stock` | INVENTORY | HIGH | No | `inventory.transactions.create` | `InventoryTransactionService.createTransaction` |
| `inventory.create_adjustment` | INVENTORY | HIGH | No | `inventory.transactions.create` | `InventoryTransactionService.createTransaction` |
| `inventory.create_reservation` | INVENTORY | MEDIUM | No | `inventory.reservations.manage` | `InventoryOperationsService.createReservation` |
| `inventory.create_transfer` | INVENTORY | HIGH | No | `inventory.transfers.manage` | `InventoryOperationsService.createTransfer` |
| `accounting.initialize_books` | ACCOUNTING | HIGH | Yes | `accounting.books.manage` | `AccountingService.initialize` |
| `accounting.reverse_journal` | ACCOUNTING | CRITICAL | Yes | `accounting.journals.post` | `AccountingService.reverseJournal` |
| `accounting.control_period` | ACCOUNTING | CRITICAL | Yes | `accounting.periods.manage` | `AccountingService.periodControl` |
| `distribution.create_territory` | DISTRIBUTION | LOW | No | `distribution.territories.manage` | `DistributionService.createTerritory` |
| `distribution.create_order` | DISTRIBUTION | MEDIUM | No | `distribution.orders.create` | `DistributionService.createOrder` |
| `distribution.create_collection` | DISTRIBUTION | HIGH | No | `distribution.collections.manage` | `DistributionService.createCollection` |
| `data_import.csv_import` | IMPORT_REPORTS | MEDIUM | No | `onboarding.import` | `OnboardingReadinessService.importMasterDataCsv` |

## 2. Explicit `RESTRICTED` / `DEFERRED` / `UNAVAILABLE` Matrix

| Capability | Status | Reason |
|---|---|---|
| `accounting.delete_posted_journal` | UNAVAILABLE | Posted financial ledger entries are immutable; use `accounting.reverse_journal`. |
| `inventory.direct_balance_edit` | UNAVAILABLE | Inventory balances are ledger projections; use `inventory.create_adjustment` or `inventory.create_transfer`. |
| `sales.nic_einvoice_irn_submit` | DEFERRED | Live NIC e-Invoice IRN and e-Way Bill statutory portal integration is outside Phase 1. |
| `accounting.live_bank_feed_sync` | DEFERRED | Live bank feed synchronization is outside Phase 1. |
| `platform.admin_operations` | RESTRICTED | Platform Admin operations are never exposed to tenant-scoped AI agents. |
