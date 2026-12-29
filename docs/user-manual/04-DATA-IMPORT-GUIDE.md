# 04. Master Data & Opening Stock CSV Import Guide

> **Important Phase 1 Note:** Smart Vyapar RDMS supports **CSV (`.csv`)** uploads with dry-run validation (`VALIDATE`) and transactional commit (`COMMIT`). Direct Excel (`.xlsx`) upload is not implemented in Phase 1—save Excel sheets as **CSV UTF-8** before importing.

## Step 1: Prepare Your CSV Files
Use the ready-made templates in `docs/user-manual/sample-imports/`:
- `products.csv`: `product_code,name,hsn_sac_code,base_uom_code,tax_rate_code,purchase_price,selling_price,mrp`
- `customers.csv`: `customer_code,name,customer_type,gstin,phone,email,credit_limit,credit_days,city,state`
- `suppliers.csv`: `supplier_code,name,gstin,phone,email,payment_terms_days,city,state`
- `opening-stock.csv`: `product_code,quantity,unit_cost,batch_number,expiry_date`

## Step 2: Dry-Run Preview (`VALIDATE`)
1. Open **Setup -> Go-Live Readiness -> Data Imports**.
2. Choose entity (`PRODUCT`, `CUSTOMER`, `SUPPLIER`, or `OPENING_STOCK`).
3. Click **Validate CSV**. Fix any row-level errors shown in the preview table (0 rows are saved during `VALIDATE`).

## Step 3: Commit Import (`COMMIT`)
1. Click **Commit Import**.
2. For **Opening Stock**, select the target **Warehouse** and **Effective Date**.
3. Stock is posted through `InventoryTransactionService` so the **Stock Ledger** and **Inventory Valuation** remain 100% reconciled.
