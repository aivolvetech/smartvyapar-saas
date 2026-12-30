# Smart Setup Guide (M11 Business Setup Wizard)

1. Sign in to the Client Portal and open **Setup -> Go-Live Readiness**.
2. Choose your **Business Type** (`RETAILER`, `WHOLESALER`, `DISTRIBUTOR`, `MANUFACTURER`, or `TRADING`).
3. Follow the 17 dependency-aware steps (`Business Profile` -> `Organization` -> `Financial Year & Accounting` -> `Branches` -> `Warehouses` -> `Units` -> `Categories` -> `Brands` -> `Tax Rates` -> `Products` -> `Customers` -> `Suppliers` -> `Price Books` -> `Opening Balances` -> `Opening Stock` -> `Users & Permissions` -> `Readiness Validation`).
4. The Getting Started guide reads completion percentages and statuses from the backend. Choose a step to persist your resume position; choose the business type to save it. Returning customers can review completed setup without repeating it. Required steps cannot be skipped; **Skip optional step** appears only for optional pending steps.
5. Read **Complete first** and the step explanation. **Create manually / open setup** opens the applicable existing workspace; **Import data** scrolls to Smart Import; **Show me how** opens guidance; **Try a demo** opens isolated conceptual practice. Unavailable imports explain their backend limitation instead of reporting false success.
6. Select organization, branch and warehouse in their hierarchy. Use **Refresh setup** after manual changes. Smart Import success refreshes readiness and the setup guide. Readiness is authoritative as reported by the backend; some backend counts are currently tenant-wide and opening-balance completion needs correction. See the acceptance report before treating this score as release certification.

Classic and Modern UI preferences are preserved. Setup remains an administrative workspace with existing role/MFA requirements. The assistant's collapse button or Escape returns you to the active workspace. Practice actions save learning progress only; they do not create stock, sales or accounting transactions.
