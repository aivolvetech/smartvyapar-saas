# 03. Initial Company, Branch & Warehouse Setup

## Accessing Setup
Click the **Setup** gear icon in the top header to open the **Setup Workspace** (`17` configuration sections separated from daily transactions).

## Core Setup Steps
1. **Company Information:** Enter legal name, GSTIN (e.g., `27AABCU9603R1ZM`), address, and contact details.
2. **Organizations & Branches:** Create your head office and regional branches (e.g., *Mumbai Head Office*, *Pune Regional Branch*).
3. **Warehouses & Storage Locations:** Link one or more warehouses to each branch (e.g., *Mumbai Main Depot*, *Mumbai Cold Storage*, *Pune Main Depot*).
4. **Financial Year:** Ensure the active financial year (e.g., `FY26-27`, `2026-04-01` to `2027-03-31`) is `OPEN`.
5. **Operational Bootstrap:** In **Go-Live Readiness**, run **Operational Bootstrap** once. Retrying with the same key is safely idempotent and will not duplicate accounts or tax rates.

![Mobile Readiness View](screenshots/29-mobile-readiness.png)
