# Smart Data Import Center Architecture (M11)

## 1. Supported Formats & Security Bounds
- **CSV (RFC 4180):** `MAX_CSV_BYTES = 2 MB`, `MAX_CSV_ROWS = 500`, BOM stripping, formula-injection neutralization (`sanitizeCsvCell`).
- **Excel (`.xlsx` OOXML):** Zero-dependency `zlib` parser/generator (`xlsx-ooxml.helper.ts`), `MAX_XLSX_BYTES = 4 MB`, `MAX_UNCOMPRESSED_XLSX_BYTES = 16 MB`, `MAX_XLSX_ENTRIES = 64`, `MAX_XLSX_ROWS = 2000`, leading-zero string preservation, worksheet selection.

## 2. Supported Entities (14)
`UNIT_OF_MEASURE`, `CATEGORY`, `BRAND`, `TAX_RATE`, `PRODUCT`, `CUSTOMER`, `SUPPLIER`, `CUSTOMER_ADDRESS`, `SUPPLIER_PRODUCT`, `PRICE_BOOK`, `OPENING_STOCK`, `OPENING_CUSTOMER_BALANCE`, `OPENING_SUPPLIER_BALANCE`, `DISTRIBUTION_MASTER`.

## 3. Pipeline & Financial Safety
1. **Preview & Column Mapping:** Suggests standard Indian trade header mappings (`Item Name` -> `name`, `Item Code` -> `product_code`, `Sale Rate` -> `selling_price`, `Purchase Rate` -> `purchase_price`, `GST %` -> `tax_rate_code`) with explicit confirmation flags.
2. **Dry-Run (`VALIDATE`) & Dependency Detection:** Executes inside PostgreSQL `SAVEPOINT` and rolls back; reports `missingDependencies` (`units`, `categories`, `brands`, `taxRates`) and actionable row errors without DB stack traces.
3. **Authorized Commit (`COMMIT`):** Enforces `executeIdempotent`, `duplicatePolicy` (`CREATE_ONLY`, `UPDATE_EXISTING`, `SKIP_EXISTING`), `InventoryTransactionService` for stock, `AccountingService` balanced journals for opening AR/AP, and persists `sv_data.import_job` history + `rejected_rows_csv`.
