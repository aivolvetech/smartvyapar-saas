# 09 — Vyapar AI 2.0 Copilot & AI Action Engine Acceptance

| Case ID | Scenario | Expected Result | Actual Result | Evidence Type | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| AI-01 | System Knowledge Catalog, Error Diagnosis & Contextual Recommendations | Honest system boundaries; zero secret/TOTP leakage in `sanitizePageContext` | Verified in `vyapar-ai-2-0-unit.test.mjs` & `vyapar-ai-2-0-live.test.mjs` (`ok 55`) | PG18 Live + Unit (`197/197`) | PASS |
| AI-02 | Tenant Knowledge Base (`059` `FORCE RLS`), Safe DOCX/Text Parse & XXE/Traversal Block | XXE, encrypted PDF, and path traversal rejected; FTS isolated by tenant | Verified in `vyapar-ai-2-0-unit.test.mjs` & `vyapar-ai-2-0-live.test.mjs` | PG18 Live + Unit | PASS |
| AI-03 | Read-Only BI & 68 Allowlisted Actions (`m11-3-1-all-66-actions-live.test.mjs` + 2 new) | Requires explicit confirmation, enforces RBAC/FLS/branch scope & effective MFA policy | Verified in `m11-3-1-all-66-actions-live.test.mjs` & `vyapar-ai-2-0-live.test.mjs` (`ok 55`) | PG18 Live | PASS |
| AI-04 | Compact `VyaparAiDrawer` & Expanded `UnifiedVyaparAiWorkspace` UI | Zero blank-page crash on submit; clean drawer + workspace navigation | Verified in `unified-vyapar-ai-legacy-browser.mjs` & `m11-premium-browser.mjs` | Synthetic Chromium | PASS |
| AI-05 | Live authenticated Vyapar AI Copilot on `staging.aivolvetech.in` | Query BI, KB, and action confirmation in hosted sandbox QA tenant | Pending authorized staging QA credentials | Staging Auth Sandbox | BLOCKED |
