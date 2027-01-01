# Financial & Inventory Reconciliation Report — Enterprise V1

**Baseline:** `6cd9a8081cdc4bc7768e78bfcb5510238ad7069b` / Draft PR #40 (`bf316e75df581795946b2870c2354fe23770d5be`)  
**Suites Executed in CI `53083877501`:** `tests/financial-reconciliation-exact-live.test.mjs`, `tests/m10-5-1-accounting-integrity-live.test.mjs`, `tests/m10-3-purchase-live.test.mjs`, `tests/m10-4-sales-live.test.mjs`, `tests/m10-2-inventory-live.test.mjs`

---

## 1. Exact 10-Step PG18 INR Reconciliation Summary (`financial-reconciliation-exact-live.test.mjs`)

- **Scenario Flow Tested Against PostgreSQL 18:**
  1. Operational bootstrap (UOM, tax rates, standard objects, price book, accounting chart).
  2. Opening balance & opening stock posting (`100` qty @ `₹100` = `₹10,000.0000`).
  3. Purchase Order -> Goods Receipt -> Purchase Invoice (taxable + `18%` GST).
  4. Purchase Return / Supplier Debit Note & partial settlement.
  5. Sales Order -> Delivery -> Sales Invoice (`18%` GST) -> Customer Receipt & Allocation.
  6. Sales Return / Credit Note preserving original issue costs and open-item allocation reversals.
  7. Accounting period lock (`accounting.control_period`) & voucher posting/reversal immutability.

| Account / Ledger | Expected Exact Balance | Verified PG18 Result | Live Hosted Staging |
| :--- | :---: | :---: | :--- |
| Inventory Valuation (`1200`) | `₹7,500.0000` (`75.000000` units) | PASS (Exact match) | Pending Auth Staging |
| Accounts Receivable (`1100`) | `₹2,425.0000` | PASS (Exact match) | Pending Auth Staging |
| Accounts Payable (`2000`) | `-₹6,800.0000` | PASS (Exact match) | Pending Auth Staging |
| Net Sales Revenue (`4000`) | `-₹3,750.0000` | PASS (Exact match) | Pending Auth Staging |
| Cost of Goods Sold (`5000`) | `₹2,500.0000` | PASS (Exact match Gross Profit `₹1,250.0000`) | Pending Auth Staging |
| Output GST (`2100`) / Input GST (`1300`) | `-₹675.0000` / `₹1,800.0000` | PASS (Exact match; `sum(debit) === sum(credit)`) | Pending Auth Staging |

---

## 2. Safeguards Preserved in PR #40

- `DEF-BE-01` adds `TenantAuthGuard` pre-DTO without modifying financial calculation, decimal scaling (`BigInt`), stock ledger transactions, or double-entry balancing.
- `DEF-BE-02` aligns RBAC permissions in AI handlers without loosening financial approval/posting separation of duties or MFA gates.
- `DEF-BE-03` ensures `TAX_RATE` CGST/SGST split uses exact `BigInt` (`rateBig / 2n`) instead of floating-point division.
