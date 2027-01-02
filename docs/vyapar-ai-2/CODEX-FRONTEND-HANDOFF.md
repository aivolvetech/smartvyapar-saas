# Vyapar AI 2.0 — Codex Frontend Handoff & API Contracts

**Backend Branch:** `feature/vyapar-ai-2-0-enterprise-copilot`  
**Packages Updated:** `@sv/shared-types`, `@sv/api-client`, `apps/api`  
**Preserved UI Surface:** Keep existing compact `VyaparAiDrawer` (`360px` desktop rail / mobile sheet) and expanded `UnifiedVyaparAiWorkspace`; avoid creating duplicate chat UIs.

---

## 1. New Typed Endpoints (`@sv/api-client` + `SmartImportAiController`)

| Method & Path | ApiClient Method | Required Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST /v1/tenants/:id/m11/vyapar-ai/ask` | `askVyaparAi` | `ai.assistant.use` | Now accepts optional `pageContext` (`activeRoute`, `activeModule`, `financialYearCode`, `selectedRecord`, `validationErrors`, sanitized `formFieldsSummary`) and returns optional `diagnosis`, `recommendations`, `knowledgeCitations`, `systemKnowledge`. |
| `GET /v1/tenants/:id/m11/vyapar-ai/system-knowledge?q=&route=` | `searchAiSystemKnowledge` | `core.context.read` | Search curated versioned module docs, processes, required permissions, and limitations. |
| `POST /v1/tenants/:id/m11/vyapar-ai/diagnose` | `diagnoseAiIssue` | `ai.diagnostics.read` | Structured configuration & validation error diagnosis (`verifiedCauses` vs `possibleCauses`). |
| `GET /v1/tenants/:id/m11/vyapar-ai/recommendations` | `getAiRecommendations` | `ai.recommendations.read` | Permission-filtered proactive alerts with navigation routes & suggested prompts. |
| `GET /v1/tenants/:id/m11/vyapar-ai/knowledge` | `listAiKnowledgeDocuments` | `ai.knowledge.read` | List tenant-isolated uploaded policies/SOPs/docs. |
| `POST /v1/tenants/:id/m11/vyapar-ai/knowledge` | `upsertAiKnowledgeDocument` | `ai.knowledge.manage` | Upload/update versioned `TEXT`, `MARKDOWN`, `CSV`, `XLSX`, `DOCX`, or text-layer `PDF`. |
| `DELETE /v1/tenants/:id/m11/vyapar-ai/knowledge/:docId` | `deleteAiKnowledgeDocument` | `ai.knowledge.manage` | Remove a tenant Knowledge Base document. |
| `POST /v1/tenants/:id/m11/vyapar-ai/feedback` | `submitAiFeedback` | `core.context.read` | Record `HELPFUL` / `NOT_HELPFUL` feedback for a message. |
| `GET /v1/tenants/:id/m11/vyapar-ai/tools` | `listAiToolRegistry` | `core.context.read` | Inspect full BI + Action + Diagnostic + KB tool registry (`mcpTransportImplemented: false`). |

---

## 2. Frontend Guidelines for Codex

1. **Zero Secret Context Transmission:** Only pass sanitized visible field labels/codes and active route/FY metadata in `pageContext`. Never attach password fields, TOTP inputs, tokens, or auth headers to `formFieldsSummary`.
2. **Untrusted KB Labeling:** Always render tenant KB citations clearly as `"Tenant Knowledge Base citations (reference only)"`, matching `UnifiedVyaparAiWorkspace.tsx`.
3. **Graceful Legacy Compatibility:** Always render via `normalizeVyaparAiAnswer(...)` in `UnifiedVyaparAiWorkspace.tsx` and safe array fallbacks in `VyaparAiDrawer.tsx` so older backend deployments remain crash-free.
