# Smart Vyapar RDMS — Manual UAT Acceptance Checklist

| ID | Area | Test Scenario | Expected Result | Priority |
| :--- | :--- | :--- | :--- | :--- |
| UAT-01 | Platform Admin | Login as SUPER_ADMIN with TOTP MFA | Dashboard & tenant list load at `aal2` | P0 |
| UAT-02 | Tenant Onboarding | Create `AIVOLVE Demo Distributors Pvt. Ltd.` & send invite | Branded invite email dispatched; no plaintext password | P0 |
| UAT-03 | Activation & MFA | Open invite link, set password, enroll TOTP | Account activates; single-use token consumed | P0 |
| UAT-04 | Risk-Based MFA | Attempt privileged Setup action without `aal2` | Blocked (`403`); read-only non-admin works at `aal1` | P0 |
| UAT-05 | Org/Branch/WH | Create 2 branches & 3 warehouses under Organization | Hierarchy saved; dropdowns scoped correctly | P0 |
| UAT-06 | Operational Bootstrap | Run Go-Live Readiness -> Operational Bootstrap | UOMs, GST rates, price book, accounting book seeded | P0 |
| UAT-07 | CSV Imports | Dry-run & commit `products.csv`, `customers.csv`, `suppliers.csv` | Preview shows 0 errors; commit creates 5 rows each | P0 |
| UAT-08 | Opening Stock CSV | Dry-run & commit `opening-stock.csv`; retry same key | Stock ledger updated once; retry returns `replayed: true` | P0 |
| UAT-09 | Purchase-to-Pay | Create PO -> Approve -> GRN -> Purchase Invoice -> Payment | Stock & AP subledger increase accurately | P0 |
| UAT-10 | Inventory Transfer | Transfer stock between Mumbai Main & Pune Depot | Source decreases, destination increases; ledger balanced | P0 |
| UAT-11 | Order-to-Cash | Sales Order -> Approve -> Invoice -> Receipt -> Return -> Credit Note | Exact GST, COGS, AR, and inventory restoration | P0 |
| UAT-12 | Classic & Modern POS | Switch Classic/Modern mode & complete POS sale | Keyboard shortcuts & receipt print work cleanly | P1 |
| UAT-13 | Distribution Schemes | Create & activate 10% / Buy-2-Get-1 scheme; place order | Discount & free goods applied; cancel releases budget | P0 |
| UAT-14 | Accounting & Bank | View Trial Balance, Balance Sheet, reconcile bank statement | Debits = Credits; subledgers match GL | P0 |
| UAT-15 | Setup & Customization | Add custom field, page layout, approval rule | Dynamic field appears on form & enforces rule | P1 |
| UAT-16 | Security Isolation | Access another tenant's URL or unauthorized warehouse | Strictly rejected with HTTP `403` | P0 |
