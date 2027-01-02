# 08 — Automation, Customization & Reports Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| AUT-01 | Approval Rules, Escalation Inbox & Maker-Checker Decisions | Assigned approver decides step (`201`); self-approval rejected (`409`/`403`) | Verified in `m08-automation-live`, `m10-3-purchase-live`, `sales-order-e2e-browser` | PG18 Live + Chromium | PASS |
| AUT-02 | Custom Objects, Record Types, Layouts, Dynamic Records & FLS Masking | Runtime `effectiveRead`/`effectiveEdit` enforced; zero unprivileged field exposure | Verified in `m07-customization-unit`, `enterprise-object-view.test.mjs`, `enterprise-object-view-browser.mjs` | PG18 Chromium + Unit | PASS |
| AUT-03 | Universal ObjectListView, RecordDetail, Single-Expand Sidebar & 6-Viewport Layout | 0 overflow & non-overlapping table actions across 1920/1440/1366/1280/768/390 | Verified in `enterprise-object-view-browser.mjs` | PG18 Chromium | PASS |
| AUT-04 | Live authenticated Automation & Custom Object operations on `staging.aivolvetech.in` | Create & run workflow/custom object in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
