# Combined Integration & Migration Reconciliation Plan

**Target Integration Branch:** `feature/enterprise-saas-foundation`  
**Isolated Feature Branch:** `feature/purchase-order-import-and-schemes`

---

## 1. Migration Sequence & Checksum Integrity

Applied migrations **`000`–`056`** in staging Neon and `feature/enterprise-saas-foundation` **MUST NOT** be edited, rewritten, or renumbered. [`scripts/db-migrate.mjs`](../../scripts/db-migrate.mjs) enforces unique prefixes, and [`tests/m04-1-verification.test.mjs`](../../tests/m04-1-verification.test.mjs) requires a contiguous `000..N-1` chain per branch.

| Seq | Migration File | Source Stream | Notes |
| :-: | :--- | :--- | :--- |
| **`000`–`056`** | Core M01–M11.3.1, MFA (`055`), P0 Isolation (`056`) | `feature/enterprise-saas-foundation` + PR #40 | **Applied / Locked — Do Not Touch** |
| **`057`** | `057_financial_year_lifecycle.sql` | Codex (`d8f888f`, preserved in PR #42 base) | Overlap-prevention trigger on `sv_data.financial_year` |
| **`058`** | `058_purchase_order_templates.sql` | Codex PO checkpoint (`cbb8141`) | Tenant-owned `purchase_order_template` + `_line`; RLS `WITH CHECK` hardened additively in `059`/`060` |
| **`059`** | `059_vyapar_ai_2_0_copilot.sql` (renamed from PR #41 `057` at integration) | Frozen PR #41 (`f31c71d12cdb5350de7c8b196eb4b0584b20a2eb`) | Renumbered strictly at combined integration so applied `000`–`056` and Codex `057`–`058` remain intact |
| **`060`** | `060_purchase_scheme_engine.sql` (provisionally `059_purchase_scheme_engine.sql` on standalone PO branch) | `feature/purchase-order-import-and-schemes` | Template RLS `WITH CHECK`, `purchase_scheme`, `purchase_scheme_history`, `purchase_applied_scheme`, `purchase_applied_scheme_history` |

---

## 2. Step-by-Step Combined Integration Sequence

1. **Preserve Checkpoints:** Keep PR #40 (`8dc24d3e`), PR #41 (`f31c71d1`), and Codex's active worktree untouched until integration approval.
2. **Coordinate Codex UI & PO Finalization:** Once Codex finishes the Knowledge Base / Feedback / Recommendations UI + PO scheme UI wiring cleanly and opens/updates PR commits, merge **PR #40** (`DEF-BE-01..04` + drawer fixes) into `feature/enterprise-saas-foundation` (or temporary release integration branch).
3. **Merge FY/Structure/Master Data/PO Templates (`057` + `058`) + Purchase Backend Security Fixes & XLSX Import:** Preserve PR #40 `TenantAuthGuard` in `purchase.controller.ts` & `app.module.ts`.
4. **Rebase Frozen PR #41 (`f31c71d1`):** Renumber `057_vyapar_ai_2_0_copilot.sql` -> `059_vyapar_ai_2_0_copilot.sql`, merge cleanly alongside Codex AI UI controls, keeping `UnifiedVyaparAiWorkspace` & compact `VyaparAiDrawer`.
5. **Rebase Purchase Scheme Migration (`059_purchase_scheme_engine.sql` -> `060_purchase_scheme_engine.sql`):** Verify `listOrderedMigrations()` yields `000..060` with 0 gaps and 0 duplicates.
6. **Run Full Combined CI Gate:** `security:secrets`, `npm audit`, `lint`, `build`, `typecheck`, `test:unit`, `prisma validate`, disposable PostgreSQL 18 `db-migrate` + full `test:live` suite, Docker container builds, and all 4 Chromium browser suites before requesting staging deployment approval.
