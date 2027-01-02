# 05 — Inventory & Warehouse Operations Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| INV-01 | Stock Ledger, Warehouse Locations, Batches & Serial Tracking | Append-only stock ledger; negative stock blocked unless explicitly enabled | Verified in `m10-2-inventory-live.test.mjs` & `m10-2-inventory-unit.test.mjs` | PG18 Live + Unit | PASS |
| INV-02 | Inter-Warehouse Stock Transfers & Physical Stock Counts | Atomic movement within transaction; exact decimal UOM conversion | Verified in `m10-2-inventory-live.test.mjs` | PG18 Live | PASS |
| INV-03 | Opening Stock Bulk Import & Stock Reconciliation | Import routes through `InventoryTransactionService` without direct balance mutation | Verified in `m10-9-onboarding-readiness-live.test.mjs` & `financial-reconciliation-exact-live.test.mjs` | PG18 Live | PASS |
| INV-04 | Live authenticated Inventory operations on `staging.aivolvetech.in` | Verify transfers & ledger in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
