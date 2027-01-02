# 03 — Master Data, Pricing & Tax Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| MD-01 | Suppliers, Retailers/Customers, Products, Categories, Brands, UOMs & Conversions | Validated creation, GSTIN/PAN checksum validation, dependency-guarded deletes | Verified in `m10-1-master-data-live.test.mjs`, `master-data-lifecycle-unit.test.mjs` | PG18 Live + Unit (`197/197`) | PASS |
| MD-02 | Price Books & Tax Rates (GST CGST/SGST/IGST/CESS, effective dates, rounding) | Server-authoritative resolution & exact decimal rounding | Verified in `m10-1-master-data-live.test.mjs`, `tests/m11-intelligent-onboarding-live.test.mjs` | PG18 Live | PASS |
| MD-03 | Smart CSV/XLSX Import (14 entities, dry-run preview, policies, OOXML security) | Invalid rows reported safely, XXE/ZIP traversal blocked, `mutatedDatabase: false` on preview | Verified in `tests/m11-intelligent-onboarding-live.test.mjs` (`ok 50`) & `tests/m11-onboarding-ai-unit.test.mjs` | PG18 Live + Unit | PASS |
| MD-04 | Products & Masters UI rendering, search, forms & 6-viewport parity | Zero horizontal overflow, zero table action overlap | Verified in `client-portal-prototype-browser.mjs`, `enterprise-object-view-browser.mjs`, `premium-v3-browser.mjs` | PG18 Chromium + Synthetic | PASS |
| MD-05 | Live authenticated Master Data & CSV import on `staging.aivolvetech.in` | Import and manage master records in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
