# 02 — Client Onboarding & Company Setup Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ONB-01 | Readiness evaluator & idempotent operational bootstrap (`HQ_ORG`, branch, warehouse, FY) | Re-running bootstrap does not duplicate rows or fail | Verified in `m10-9-onboarding-readiness` & `m11-intelligent-onboarding-live.test.mjs` (`ok 50`) | PG18 Live | PASS |
| ONB-02 | Financial Year lifecycle (create, overlap prevention, edit, close, dependency-checked delete) | Overlapping FY blocked (`057`); close & unused delete succeed | Verified in `financial-year-lifecycle-unit.test.mjs` & `master-data-lifecycle-unit.test.mjs` | Unit (`197/197`) | PASS |
| ONB-03 | `DEF-APP-01` reproduction: `company_profile.gstin` set while `HQ_ORG.gstin = NULL` | GST purchase must not bypass validation or silently copy `company_profile.gstin` | Reproduced HTTP `400` in `m10-3-purchase-live.test.mjs`; updated `PurchaseOrderService` to specifically name buying organization (`HQ_ORG`) | PG18 Live + Unit | PASS |
| ONB-04 | Explicit Organization GSTIN API (`GET`/`POST`/`PATCH /organizations`) | `GET` returns `gstin`; invalid GSTIN rejected `400`; valid `PATCH` updates `HQ_ORG.gstin` | Verified in `m10-3-purchase-live.test.mjs` (`badOrgGstin=400`, `setOrgGstin=200`, normalized `27AAPFU0939F1ZV`) | PG18 Live | PASS |
| ONB-05 | UI Organization GSTIN create/display/edit (`CompanyOrgSettingsPanel.tsx`) | User can enter & edit `organization.gstin` directly in Organization Structure UI | **Defect `DEF-UI-01`:** UI lacks `gstin` input & edit action; handed off to Codex (`CODEX-UI-DEFECT-HANDOFF.md`) | Code & UI Audit | FAIL (`DEF-UI-01`) |
| ONB-06 | Live authenticated onboarding wizard on `staging.aivolvetech.in` | Complete Company, Org, Branch, Warehouse, FY setup in hosted sandbox | Pending authorized QA tenant credentials | Staging Auth Sandbox | BLOCKED |
