# Smart Vyapar RDMS — M11 Backend Final Acceptance & Security Closure

- **Repository:** `aivolvetech/smartvyapar-saas`
- **Integration Branch:** `feature/enterprise-saas-foundation` (`c7af70143e65daec12c75c37f53224be31b1a76d`)
- **M11 Branch:** `feature/m11-intelligent-onboarding-ai-guide`
- **Draft PR:** `https://github.com/aivolvetech/smartvyapar-saas/pull/26`
- **Verified CI Baseline Run (`1777aa27a53a0dc92bac4ce788c57f5521f29e6b`):** `https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52497638765` (Conclusion: `SUCCESS`, all 5 jobs passed)

## 1. XLSX Parser Security Review (`xlsx-ooxml.helper.ts`)
- **Decision:** Retain custom bounded `node:zlib` OOXML parser/generator.
- **Controls Verified:** `MAX_XLSX_BYTES = 4 MB`, `MAX_UNCOMPRESSED_XLSX_BYTES = 16 MB`, `MAX_XLSX_ENTRIES = 64`, `MAX_XLSX_ROWS = 2,000`, `MAX_SHARED_STRINGS = 100,000`, `MAX_CELLS_PER_SHEET = 100,000`; rejects path traversal (`..`, `/`, `\`, `\0`), XXE (`<!DOCTYPE`, `<!ENTITY`), and malformed ZIPs while accepting valid `xl/*` OOXML paths; preserves leading zeros and neutralizes formulas (`=,+,-,@`).

## 2. Practice Mode & AI Provider Honest Scope
- **Practice Mode (`sv_data.demo_practice_state`):** Supports **isolated synthetic sample master data** (`DEMO001`–`DEMO005`, 3 demo customers, 2 demo suppliers, 1 demo warehouse) and exercise-completion tracking. **Full isolated transactional Purchase/Sales/Accounting practice sandboxes are NOT implemented**; demo state never touches real `sv_data` inventory or journals.
- **Vyapar AI Providers:** **`DETERMINISTIC` guidance is implemented and active** (multilingual `en`, `hi`, `hinglish`, atomic monthly quota & daily rate limit, prompt-injection & PII redaction, immutable `sv_control.ai_usage_log`). **`GEMINI` and `OPENAI_COMPATIBLE` are configuration/metering placeholders only** in `sv_control.ai_tenant_config`—no live external LLM HTTP calls are active.

## 3. Migration `052` & PR #25 / PR #26 Conflict Matrix
- **Migration `052_m11_intelligent_onboarding_ai_guide.sql`:** Exists only on `feature/m11-intelligent-onboarding-ai-guide` (not merged to `feature/enterprise-saas-foundation`, `main`, or any shared staging/production DB).
- **PR #25 vs PR #26 Overlap:** Only `package.json` (`test:unit`/`test:live`) and `docs/ENGINEERING-MEMORY.md` overlap; zero schema or application-code conflicts. Merge PR #25 first, then rebase PR #26 (or merge PR #26 and resolve the 2-line `package.json` + memory append).

## 4. Coordinated Deployment & Recovery Runbook (Neon, Render, Vercel)
1. **Pre-Deployment:** Freeze backend scope on PR #26; complete Codex Gate 7 UI acceptance on `feature/ui-m11-premium-integration`; obtain explicit Product Owner approval.
2. **Neon PostgreSQL 18:** Create a pre-migration Neon PITR branch snapshot; run `db:migrate` as `sv_migrator` (`052` only); verify `000`–`051` checksums unchanged and `FORCE ROW LEVEL SECURITY` on all 4 new `sv_data` tables.
3. **Render API (`@sv/api`):** Deploy after `052` completes; verify `GET /v1/health/ready` returns `200` and `/v1/tenants/:id/m11/wizard` responds.
4. **Vercel Web (`@sv/client-web`, `@sv/platform-admin`):** Deploy after API readiness is confirmed.
5. **Rollback Limitations:** Render/Vercel app deployments can roll back to the prior release, whereas PostgreSQL DDL in `052` cannot auto-rollback—restore from the pre-migration Neon PITR branch if database rollback is required.
