# M11 Acceptance Report — Intelligent Onboarding, AI Guide & Smart Data Import

> Correction after frontend integration review: the broad capability claims below describe the original implementation intent, not independently verified production acceptance. Four auxiliary entities have no row persistence, Smart stock/balance semantics need correction, and AI provider/quota enforcement is not implemented. Use [M11 premium frontend acceptance](M11-PREMIUM-FRONTEND-ACCEPTANCE.md) and the [backend handoff](M11-BACKEND-HANDOFF.md) for current verified scope and blocked gates.

- **Branch:** `feature/m11-intelligent-onboarding-ai-guide`
- **Base Foundation:** `feature/enterprise-saas-foundation` (`c7af70143e65daec12c75c37f53224be31b1a76d`)
- **Migration:** `052_m11_intelligent_onboarding_ai_guide.sql` (additive; `000`–`051` preserved)

## Verified Capabilities
- **Gate 1–2 (Import Defects & Fixes):** Added file upload (`.csv` & `.xlsx`), worksheet selection, code + unambiguous name lookup, duplicate policies, actionable error recovery, rejected rows download, and persistent `import_job` history.
- **Gate 3 (Setup Wizard & Guidance):** 17-step dependency-aware wizard (`sv_data.onboarding_wizard_state`) + live DB completion scoring.
- **Gate 4 (Smart Import Center):** 14 entities, column-mapping suggestions, missing dependency detection + authorized inline creation, `AccountingService` balanced opening AR/AP journals, `InventoryTransactionService` opening stock.
- **Gate 5–6 (Tours, Practice Mode, Vyapar AI):** 21 interactive tours, 12 help topics, isolated `DEMO001`–`DEMO005` practice state, multilingual (`en`/`hi`/`hinglish`) Vyapar AI Assistant with prompt-injection & PII redaction, and Platform Admin AI config (`sv_control.ai_tenant_config`).
