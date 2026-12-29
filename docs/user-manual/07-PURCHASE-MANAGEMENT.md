# 07. Purchase Management (PO, GRN, Invoice, Debit Note)

## Standard Purchase-to-Pay Workflow
1. **Purchase Order (PO):** Create a draft PO with supplier, warehouse, products, UOM, and unit cost. Submit for approval if required.
2. **Goods Receipt Note (GRN):** Receive stock into the target warehouse. Inventory increases immediately via `InventoryTransactionService`.
3. **Purchase Invoice:** Match invoice against the posted GRN (or use direct purchase for spot bills). Matching against a posted GRN **never** adds stock a second time.
4. **Purchase Return & Debit Note:** Return damaged/excess goods and issue a debit note; inventory and Accounts Payable update in lockstep.
5. **Supplier Payment:** Record payment vouchers and allocate against open payable items.

![Purchase Order](screenshots/13-purchase-order.png)
