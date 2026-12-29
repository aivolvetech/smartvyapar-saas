# M11 Import Regression Report

> The original list below is historical. Current frontend safety gates, unavailable entities, actual test evidence and backend limitations are documented in [premium frontend acceptance](M11-PREMIUM-FRONTEND-ACCEPTANCE.md). Listing 14 entities is not evidence that all 14 persist rows. Update Existing, Smart opening stock and Smart opening balances remain unavailable pending backend verification.

## Confirmed Existing Defects Resolved
1. **No File Upload UI:** Replaced paste-only `<textarea>` with `.csv` and `.xlsx` `<input type="file">` upload in `SmartImportCenter.tsx`.
2. **Missing `.xlsx` Support:** Added zero-dependency, ZIP-bomb-bounded OOXML `.xlsx` parser & generator (`xlsx-ooxml.helper.ts`) preserving leading zeros and neutralizing spreadsheet formulas.
3. **Code-Only Lookup Failures:** Added unambiguous name & GST % resolution alongside exact code lookup, rejecting ambiguous matches explicitly.
4. **No Column Mapping / Duplicate Policies / History:** Added `column-mapping.helper.ts`, `CREATE_ONLY` / `UPDATE_EXISTING` / `SKIP_EXISTING`, `sv_data.import_job` history, and `rejected_rows_csv` export.
5. **Technical Constraint Errors:** Added `toActionableImportError` translating missing UOM/Category/Brand/Tax errors into plain guidance with Setup links and zero SQL leakage.
