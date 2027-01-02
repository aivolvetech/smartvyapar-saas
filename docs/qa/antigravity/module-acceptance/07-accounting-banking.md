# 07 — Accounting, Banking & Reconciliation Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ACC-01 | Chart of Accounts, Journals, Vouchers, AP/AR Payments & Reversals | Balanced debits/credits, exact BigInt INR totals, period lock enforcement | Verified in `m10-5-accounting-live.test.mjs` & `financial-reconciliation-exact-live.test.mjs` | PG18 Live | PASS |
| ACC-02 | Bank Accounts, Bank Statement Import & Reconciliation Match/Reverse | Bank statement review creates no premature journal; match & reverse pass in Chromium | Verified in `m10-5-1-accounting-browser.mjs` (stabilized networkidle load) | PG18 Chromium E2E | PASS |
| ACC-03 | Trial Balance, P&L, Balance Sheet, AR/AP Aging & Unauthenticated Guard (`DEF-BE-01`) | Unauthenticated `/accounting/reports/trial-balance` returns `401`; authorized reports balance | Live staging probe returned `401` (`TenantAuthGuard`); PG18 live report checks passed | Staging Probe + PG18 Live | PASS |
| ACC-04 | Live authenticated Accounting & Bank Reconciliation on `staging.aivolvetech.in` | Reconcile vouchers & trial balance in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
