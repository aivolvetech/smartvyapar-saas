# Smart Vyapar RDMS — Financial Reconciliation Report

## 1. Controlled Financial Reconciliation Scenario (M10.5.1 Baseline)
Verified deterministically in `tests/m10-5-1-exact-financial-scenario.test.mjs` against disposable PostgreSQL 18:

| Step | Business Event | Accounting / Inventory Verification |
| :--- | :--- | :--- |
| 1 | Purchase 100 units @ ₹100 + 18% GST (₹11,800 payable) | Inventory asset `1200` +₹10,000; AP `2000` -₹11,800 |
| 2 | Sell 30 units @ ₹150 + 18% GST (₹5,310 receivable) | Revenue `4000` -₹4,500; COGS `5000` +₹3,000; AR `1100` +₹5,310 |
| 3 | Receive ₹2,000 from customer & allocate to invoice | AR `1100` reduced by ₹2,000 |
| 4 | Sales Return & Credit Note for 5 units (₹885.0000) | Exact credit note `885.0000`; Inventory restored 5 units @ ₹100 = ₹500 |
| 5 | Pay ₹5,000 to supplier & allocate to payable | AP `2000` net balance `-6800.0000` |

### Exact Reconciled Ledger & Stock Totals
- **Accounts Payable (`2000`):** `-6800.0000` (matches Supplier subledger `-6800.0000`)
- **Accounts Receivable (`1100`):** `2425.0000` (matches Customer subledger `2425.0000`)
- **Inventory Valuation (`1200`):** `7500.0000` (matches `sv_data.inventory_balance` `75.000000` qty × ₹100 = `7500.0000`)
- **GST Clearing (`2010`):** `0.0000`
- **Revenue (`4000`) vs COGS (`5000`):** `-3750.0000` revenue, `2500.0000` COGS -> Net Gross Margin = `₹1,250.00`
- **Journal Integrity:** Total Posted Debits = Total Posted Credits (`debit === credit`); Balance Sheet net sum = `0`.

## 2. Demo Business Opening Stock & Ledger Integrity
Verified in `tests/qa-full-e2e-demo-business.test.mjs`:
- Operational bootstrap initializes accounting book idempotently (`replayed: false` then `replayed: true`).
- Opening Stock CSV import posts via `InventoryTransactionService` (never direct balance updates) and replays idempotently without duplicate stock ledger entries.
