# Smart Vyapar RDMS — M11 + Premium Enterprise V3 Integration Acceptance

- **Integration Branch:** `integration/m11-premium-enterprise-v3`
- **Foundation Baseline:** `feature/enterprise-saas-foundation` (`c7af70143e65daec12c75c37f53224be31b1a76d`)
- **Integrated Source PRs:**
  - PR #26 (`feature/m11-intelligent-onboarding-ai-guide`, `8a2abaa66b34e05acd40eeb11e14c9a6d8a34662`)
  - PR #27 (`feature/ui-m11-premium-integration`, `91e685e891eb72eec3bd91871485c3c2f2207b8c`)
  - PR #28 (`feature/ui-premium-enterprise-v3`, `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`)

## 1. Gate 5 P0/P1 Blocker Revalidation Summary
| Finding | Status on `8a2abaa` | Final Classification on `integration/m11-premium-enterprise-v3` |
| :--- | :--- | :--- |
| Auxiliary import persistence (`CUSTOMER_ADDRESS`, `SUPPLIER_PRODUCT`, `PRICE_BOOK`, `DISTRIBUTION_MASTER`) | Resolved in `0d3e294` | **Verified resolved** |
| Smart `OPENING_STOCK` honoring `uom_code`, `location_code`, `batch_number`, `expiry_date` | Confirmed open | **Resolved in integration** (`smart-import.service.ts`) |
| Opening AR/AP `balance_type` (`DEBIT`/`CREDIT`) & strict `3000` control offset (no `1000` fallback) | Confirmed open | **Resolved in integration** (`smart-import.service.ts`) |
| `UPDATE_EXISTING` requiring `*.edit` / `master_data.update` instead of `*.create` | Confirmed open | **Resolved in integration** (`smart-import-ai.controller.ts`) |
| `resolve-dependencies` gated by `master_data.create` instead of `products.create` | Confirmed open | **Resolved in integration** (`smart-import-ai.controller.ts`) |
| Failed `COMMIT` `import_job` audit survival after business transaction rollback | Confirmed open | **Resolved in integration** (`smart-import-ai.controller.ts`) |
| Atomic AI quota, daily rate limit & immutable `ai_usage_log` | Resolved in `bcac31c`/`8a2abaa` | **Verified resolved** |
| Wizard organization-scoped counts & `opening_balances` completion check | Confirmed open | **Resolved in integration** (`vyapar-ai.service.ts`) |
| Guidance registry selectors & route aliases | Frontend allowlist & route mapping in PR #27/#28 | **Verified mitigated** |

## 2. Explicit Scope Boundaries & Limitations
- **Practice Mode:** Isolated synthetic sample master data (`DEMO001`–`DEMO005`, 3 customers, 2 suppliers, 1 warehouse) + exercise tracking; full isolated transactional billing/accounting sandboxes are not implemented.
- **Vyapar AI Providers:** `DETERMINISTIC` guidance is active (`\$0.00` external cost); `GEMINI` and `OPENAI_COMPATIBLE` remain configuration/metering placeholders.
- **GST Statutory Portals & SMS/WhatsApp:** Live NIC e-Invoice IRN, e-Way Bill APIs, statutory GSTR filing, and SMS/WhatsApp dispatch are outside Phase 1.
