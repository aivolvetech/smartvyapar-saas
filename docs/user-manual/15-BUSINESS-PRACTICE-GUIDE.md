# 15. Business Practice Guide & Troubleshooting

## End-of-Day (EOD) Checklist for Distributors
1. Verify all **POS** and **Sales Invoices** for the day are `POSTED` (no stuck drafts).
2. Reconcile **Cash & Bank Receipts** against collected field cash/UPI/cheques.
3. Confirm **Pending Approvals** (discount overrides, purchase orders, scheme claims) are cleared.
4. Check **Low Stock / Replenishment** alerts before next-day beat dispatch.

## Month-End & Financial Year Closing Checklist
1. Complete **Physical Stock Count** variances and post adjustments.
2. Process all pending **Accounting Events** and verify **Trial Balance** (`Debits === Credits`).
3. Reconcile **Customer AR** and **Supplier AP** open items with **Balance Sheet** control accounts.
4. Review **Bank Reconciliation** for unpresented cheques and bank charges.

## Common Error Messages & How to Fix Them
| Symptom / Error | Root Cause | Solution |
| :--- | :--- | :--- |
| `403 Forbidden` on Setup or Bootstrap | Session is `aal1` (TOTP MFA not verified) or user lacks permission | Complete TOTP MFA verification (`aal2`) or ask Tenant Owner to grant permission. |
| CSV Import fails validation | Missing required column (`tax_rate_code`, `base_uom_code`) or duplicate code | Run **Validate CSV** first, fix highlighted row numbers, then **Commit**. |
| `replayed: true` on Bootstrap / Stock Import | Same `idempotencyKey` was submitted again | Safe retry protection worked—no duplicate data was created. |
| Cannot post Sales Invoice | Insufficient stock in selected warehouse or customer credit limit exceeded | Check Warehouse Stock / transfer stock, or request `sales.credit.override` approval. |
