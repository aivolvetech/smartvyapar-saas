# 09. Sales, GST Billing, POS & Returns

## Order-to-Cash Workflow
1. **Sales Order:** Select customer, branch, warehouse, and items. Server-side pricing resolves active price books and GST (`CGST`/`SGST` intra-state or `IGST` inter-state).
2. **Submit, Approve & Confirm:** Enforce credit-limit and discount-override permissions before confirmation.
3. **Delivery & Tax Invoice:** Post delivery or derive tax invoice directly. Delivery-backed invoices never deduct inventory twice.
4. **POS Billing:** Use **POS** for rapid counter sales with barcode/SKU lookup and instant receipt printing.
5. **Sales Return & Credit Note:** Derive return from invoice, post stock return at original issue cost, and issue/allocate the credit note.

> **Phase 1 GST Boundary:** GST tax calculation and HSN/GSTIN fields on invoices are supported. Live NIC/GSTN e-invoice IRN generation and e-way bill portal APIs are **not** included in Phase 1.

![Sales Order Modern](screenshots/15-sales-order-modern.png)
![Sales Order Classic](screenshots/16-sales-order-classic.png)
![POS Billing](screenshots/17-pos-billing.png)
![Sales Return Print](screenshots/18-sales-return-print.png)
![Mobile Sales Order](screenshots/30-mobile-sales-order.png)
