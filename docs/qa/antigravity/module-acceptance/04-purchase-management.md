# 04 — Purchase Management & Supplier Schemes Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PO-01 | `DEF-APP-01` Missing buying org GSTIN while `company_profile.gstin` & `supplier.gstin` set | Reject HTTP `400` with explicit buying organization (`HQ_ORG`) GSTIN diagnostic | Reproduced & fixed in `PurchaseOrderService`; verified in `m10-3-purchase-live.test.mjs` | PG18 Live + Unit | PASS |
| PO-02 | Explicit `PATCH /organizations/:orgId { gstin }` unblocks GST Purchase Quote & PO | `POST /purchase/quote` succeeds (`201`) with CGST/SGST | Verified in `m10-3-purchase-live.test.mjs` (`validQuoteAfterOrgGstin.total > 100`) | PG18 Live | PASS |
| PO-03 | PO Lifecycle: Quote → Draft → Approval (Maker-Checker) → Confirm → GRN → Invoice → Return | 3-way & 2-way matching; GRN & Invoice do not double-receive stock | Verified in `m10-3-purchase-live.test.mjs` | PG18 Live | PASS |
| PO-04 | PO Templates, XLSX/CSV Import Preview & Supplier-Funded Purchase Scheme Engine | Templates enforce FLS/owner checks; financial settlement stays `PENDING_FINANCIAL_APPROVAL` | Verified in `purchase-import-scheme-live.test.mjs` (`ok 51`) | PG18 Live + Unit | PASS |
| PO-05 | `PurchaseOrderForm.tsx` Buying Organization & Supplier GSTIN display | Display org & supplier GSTIN status before submitting quote | **Defect `DEF-UI-02`:** Not displayed in PO form; handed off to Codex (`CODEX-UI-DEFECT-HANDOFF.md`) | Code & UI Audit | FAIL (`DEF-UI-02`) |
| PO-06 | Live authenticated Purchase workflow on `staging.aivolvetech.in` | Execute PO → GRN → Invoice in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
