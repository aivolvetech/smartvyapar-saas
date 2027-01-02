# Vyapar AI 2.0 — Architecture, Capability Matrix, Tool Registry & User Manual

**Product:** Smart Vyapar RDMS (AIVOLVE Tech)  
**Branch:** `feature/vyapar-ai-2-0-enterprise-copilot` (based cleanly on verified PR #40 `8dc24d3ee42c39e38a1304a6b561e17804646192`)  
**Catalog Version:** `2027.01-vyapar-ai-2.0` · **Additive Migration:** `057_vyapar_ai_2_0_copilot.sql` (unapplied; during combined integration with Codex `057_financial_year_lifecycle.sql`, coordinate sequencing `057` FY lifecycle -> `058` Vyapar AI 2.0, keeping `000`–`056` unchanged)

---

## 1. Existing vs Vyapar AI 2.0 Capability Matrix

| Engine | M11 / M11.3.1 Baseline | Vyapar AI 2.0 Extension |
| :--- | :--- | :--- |
| **System Knowledge & Guidance** | 12 Help topics, 21 tours, 17 wizard steps (`guidance-registry.ts`) | `SYSTEM_KNOWLEDGE_CATALOG` (`system-knowledge.catalog.ts`): structured modules, processes, canonical permissions, object names, dependencies, navigation routes, explicit Phase 1 boundaries + `GET /m11/vyapar-ai/system-knowledge`. |
| **Error Diagnosis** | Import CSV row errors only (`error-recovery.helper.ts`) | `ErrorDiagnosisService`: live authorized inspection of Financial Years (missing/overlapping/closed periods), branch/warehouse user scopes, warehouse/tax setup, stock availability, credit limits, pending approvals, RBAC/MFA gates, and failed imports (`POST /m11/vyapar-ai/diagnose`). Distinguishes `VERIFIED` vs `POSSIBLE` causes. |
| **Tenant Knowledge Base** | Not implemented | `TenantKnowledgeBaseService` + `057` (`sv_data.ai_knowledge_document` & `ai_knowledge_chunk`, `FORCE RLS`): ingest/version `TEXT`/`MARKDOWN`/`CSV`/`XLSX`/`DOCX`/text-layer `PDF`, parameterized Postgres FTS, untrusted-data prompt isolation (`[UNTRUSTED_TENANT_REFERENCE_DATA]`), RBAC (`ai.knowledge.read`/`manage`). |
| **Contextual Awareness** | `routeContext`, `organizationId`, `branchId`, `warehouseId` | Added `pageContext` (`activeRoute`, `activeModule`, `financialYearCode`, `selectedRecord`, `validationErrors`, `formFieldsSummary`) stripped of passwords/tokens/TOTP/OTP via `sanitizePageContext`. |
| **Business Intelligence (BI)** | 8 read-only BI tools (`sales`, `purchase`, `inventory`, `accounting`, `outstanding`, `distribution`, `lookup`, `compare`) | Enhanced NL routing (`profitability`, `margin`, `cash flow`, `scheme utilization`, `warehouse performance`) grounded in authoritative BigInt reports with provenance & scope. |
| **Business Action & Workflow Engine** | 66 allowlisted actions (`+ 6` deferred) with SHA-256 confirm + `aal2` MFA | Added `master_data.clone_product` and `master_data.restore_record` (**68 allowlisted actions total**, all 68 verified in `m11-3-1-all-66-actions-live.test.mjs`, `0` unseeded permissions). |
| **Proactive Recommendations** | None | `RecommendationsService` (`GET /m11/vyapar-ai/recommendations`): permission-gated alerts for low stock, 30-day expiring batches, overdue AR/AP, pending approvals, open orders, incomplete setup, and failed imports. |
| **Feedback & Tool Registry (MCP-Ready)** | Actions capabilities only | `POST /m11/vyapar-ai/feedback` (`ai_interaction_feedback`) + `GET /m11/vyapar-ai/tools` exposing MCP-compatible JSON schemas (`mcpTransportImplemented: false`). |

---

## 2. Security, Tenant Knowledge Base Isolation & MCP Governance

1. **Row-Level & Cross-Tenant Isolation (`057`):** All new `sv_data.*` tables (`ai_knowledge_document`, `ai_knowledge_chunk`, `ai_interaction_feedback`, `ai_mcp_connection_registry`) enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` scoped by `sv_control.request_tenant()` (and `request_user()` where user-scoped). Zero grants exist for `sv_platform_api`.
2. **Untrusted Tenant Content Protection:** Uploaded KB documents are parsed inside strict size bounds (DOCX OOXML traversal/XXE blocked; encrypted PDFs rejected; CSV formula neutralization via M11 parsers; prompt-injection strings rejected on upload), never treated as model training or executable instructions, and formatted under `[UNTRUSTED_TENANT_REFERENCE_DATA]`.
3. **MCP Governance Boundary:** `ai_mcp_connection_registry` stores Client Portal-only configuration metadata (`protocol_status = 'REGISTRY_ONLY'`, `active = false`). External MCP transport is explicitly **not implemented** and is never claimed live.

---

## 3. Quick User Manual (English / Hindi / Hinglish)

- **Compact Drawer (`360px` desktop rail / mobile sheet):** Click **Help & Vyapar AI** or **AI** in the header for quick contextual Q&A, step-by-step tours, Help Center search, or Practice Mode (`DEMO001`–`DEMO005`).
- **Expanded Workspace (`Expand workspace`):** Ask natural-language questions across System Docs (`"Is NIC e-Invoice supported?"`), Errors (`"Diagnose insufficient stock"`), Internal SOPs (`"What is our Wholesale Credit SOP?"`), BI Reports (`"Show this month profitability"`, `"Aaj kitna bikri hua"`), Recommendations (`"What should I review today?"`), Actions (`"Clone product PRD-101"`), or Multi-step Workflows (`"Create customer ... and then create product ..."`). Review the preview card before clicking **Confirm and execute** / **Confirm workflow**.
- **Phase 1 Honest Boundaries:** GST CGST/SGST/IGST calculations and exports work; live NIC e-Invoice IRN, e-Way Bill government APIs, automated GSTN filing, external SMS/WhatsApp dispatch, and live external MCP servers remain unimplemented.
