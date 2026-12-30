# Smart Vyapar RDMS — M11.2 Vyapar AI Business Intelligence Implementation Report

- **Branch:** `feature/m11-2-vyapar-ai-business-intelligence`
- **Baseline:** Verified PR #30 head (`df6faff03f86785ee32ffb2efd8ae7d23b3d41b7`)
- **Migration Reconciliation Plan:**
  - `052` — `052_m11_intelligent_onboarding_ai_guide.sql` (PR #30, preserved intact)
  - `053` (this branch temporary contiguous slot for `m04-1-verification.test.mjs`) — `053_m11_2_vyapar_ai_bi.sql`; upon reconciling PR #32 (MFA Policy -> `053`) into `feature/enterprise-saas-foundation`, M11.2 becomes `054_m11_2_vyapar_ai_bi.sql`.
  - No historical migrations (`000`–`052`) modified; no PR #30/#31/#32 branch touched.

## 1. Read-Only BI Architecture & Authoritative Service Reuse
All metrics derive strictly from validated server-side PostgreSQL queries and authoritative services under `BiToolRegistryService`:
1. **`get_sales_summary`** (`sales_invoices`, `sales.read`): Posted `INVOICE` gross & net sales (GST-exclusive `taxable_amount`, GST `total_tax_amount`, GST-inclusive `gross_amount`), invoice counts & averages, posted `RETURN` & `CREDIT_NOTE` adjustments, separate approved open `ORDER` totals (never treated as recognized revenue), plus `branch`, `customer`, `product`, and `day` trend breakdowns.
2. **`get_purchase_summary`** (`purchase_orders`, `purchase.read`): Distinct lifecycle counts & totals across `ORDER`, pending receipts (`APPROVED`/`CONFIRMED`/`PARTIALLY_RECEIVED`), posted `RECEIPT` (GRN), posted `INVOICE`, `RETURN`, and `DEBIT_NOTE` — zero cross-stage double-counting.
3. **`get_inventory_summary`** (`inventory`, `inventory.read`, optional `inventory.cost.read`): Sellable, reserved, available, damaged/expired/quarantined quantities, valuation (gated by `inventory.cost.read`), warehouse balances, low-stock (`available_qty <= min_stock_level`), out-of-stock, expiring batches (`<= 60` days), transfers, and fast/slow-moving SKU movements.
4. **`get_accounting_summary`** (`accounting`, `accounting.read`): Authoritative Revenue, COGS, Gross Profit, Expenses, Net Profit, Open AR/AP, and Cash/Bank balances via `AccountingService` (`trialBalance`, `balanceSheet`, `aging`, `cashBook`) and `accounting_voucher` summaries.
5. **`get_party_outstanding`** (`accounting`, `accounting.read` + `customers.read`/`suppliers.read`): Open-item aging buckets (`CURRENT`, `1-30`, `31-60`, `61-90`, `OVER_90`) via `AccountingService.aging`.
6. **`get_distribution_performance`** (`distribution`, granular `distribution.report.read` / `scheme.read` / `claim.read` / `target.read`): Secondary orders, collections, distributor/retailer/route sales, schemes, claims, targets, and outlet visit coverage via `DistributionReportService` & `distribution_target`.
7. **`lookup_business_record`**: FLS-filtered lookup via `StandardObjectAdapterService.resolveStandardMetadata` & `isCoreFieldReadable` (masks `purchase_price`, `min_selling_price`, `credit_limit`, `gstin` when FLS denies; never exposes supplier bank details).
8. **`compare_business_periods`**: Exact BigInt growth calculation (`computeGrowthMetric`) handling partial periods and `0.00` denominators explicitly without division-by-zero.

## 2. Conversational Multilingual Planner & Provider Integration
- **Languages:** English, Hindi (Devanagari), and Hinglish (`bi-nlp-planner.helper.ts`), including multi-turn follow-up context (date range, branch, domain, top-N limits) and scope-change context invalidation.
- **Ambiguity & Clarification:** Ambiguous queries return `responseType: 'CLARIFICATION'` with selectable options instead of guessing financial figures.
- **Providers (`ai-provider-adapter.service.ts`):**
  - `DETERMINISTIC` safe default (`$0.00` cost, offline capable).
  - Real Google Gemini (`generateContent` tool calling & grounded synthesis) configured via `GEMINI_API_KEY` / `GEMINI_MODEL`.
  - Real OpenAI-compatible (`/chat/completions` tool calling & grounded synthesis) configured via `OPENAI_COMPATIBLE_API_KEY` / `OPENAI_COMPATIBLE_BASE_URL` / `OPENAI_COMPATIBLE_MODEL`.
  - Respects `sv_control.ai_tenant_config.allow_external_data_sharing` (blocks external transmission when `false`), logs actual token counts without fabrication, and safely falls back to deterministic BI on network/HTTP failure.
