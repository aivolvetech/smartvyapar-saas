# Smart Import Guide (CSV & Excel `.xlsx`)

1. Open **Setup -> Go-Live Readiness -> Smart Import Center**.
2. Select one of the 14 supported import types (`UNIT_OF_MEASURE`, `CATEGORY`, `BRAND`, `TAX_RATE`, `PRODUCT`, `CUSTOMER`, `SUPPLIER`, `CUSTOMER_ADDRESS`, `SUPPLIER_PRODUCT`, `PRICE_BOOK`, `OPENING_STOCK`, `OPENING_CUSTOMER_BALANCE`, `OPENING_SUPPLIER_BALANCE`, `DISTRIBUTION_MASTER`).
3. Download a **Blank CSV**, **Sample CSV**, or **Sample XLSX** template.
4. Upload your `.csv` or `.xlsx` file (select worksheet if multiple sheets exist) and confirm **Column Mapping Suggestions** (e.g., `Item Name` -> `name`, `Sale Rate` -> `selling_price`).
5. Choose a **Duplicate Policy** (`Create Only`, `Update Existing`, or `Skip Existing`).
6. Click **Validate & Detect Dependencies**:
   - Review missing Units, Categories, or Brands and resolve them inline (if authorized).
   - Fix any actionable row errors or **Download Rejected Rows** CSV.
7. Click **Commit Smart Import** (protected by idempotency and recorded in **Import History**).
