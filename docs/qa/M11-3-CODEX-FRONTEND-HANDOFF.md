# M11.3 — Codex Frontend Handoff & Typed API Contracts

**Backend Branch:** `feature/m11-3-vyapar-ai-business-action-agent`  
**Shared Types:** `@sv/shared-types` (`packages/shared-types/src/vyapar-ai.ts`)  
**Typed Client:** `@sv/api-client` (`packages/api-client/src/index.ts`)

## 1. New Typed API Client Methods
- `client.listAiActionCapabilities(tenantId)` -> `GET /v1/tenants/:id/m11/vyapar-ai/actions/capabilities`
- `client.previewAiAction(tenantId, body)` -> `POST /v1/tenants/:id/m11/vyapar-ai/actions/preview`
- `client.confirmAiAction(tenantId, planId, { confirmationToken, payloadHash, ... })` -> `POST /v1/tenants/:id/m11/vyapar-ai/actions/:planId/confirm`
- `client.cancelAiAction(tenantId, planId)` -> `POST /v1/tenants/:id/m11/vyapar-ai/actions/:planId/cancel`
- `client.previewAiWorkflow(tenantId, body)` -> `POST /v1/tenants/:id/m11/vyapar-ai/workflows/preview`
- `client.confirmAiWorkflow(tenantId, workflowId, { confirmationToken, payloadHash, ... })` -> `POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/confirm`
- `client.cancelAiWorkflow(tenantId, workflowId)` -> `POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/cancel`
- `client.listAiActionHistory(tenantId, limit?)` -> `GET /v1/tenants/:id/m11/vyapar-ai/actions/history`

## 2. Conversational Integration (`/m11/vyapar-ai/ask`)
When a user sends an action or workflow prompt to `askVyaparAi`, the `VyaparAiStructuredAnswer` response may include:
- `responseType: 'ACTION_PREVIEW'` with `actionPlan` (including `payloadHash`, `confirmationToken`, `preview`, `requiresMfa`).
- `responseType: 'CLARIFICATION'` with `actionPlan.clarification` (`prompt`, `missingFields`, `options`).
- `responseType: 'WORKFLOW_PLAN'` with `workflowPlan` (including `steps[]`, `payloadHash`, `confirmationToken`).
- `responseType: 'PERMISSION_DENIED'` if `action_agent_enabled` is false, user lacks permission, or prompt was blocked.

## 3. UI Integration Notes for Codex
- Always display `actionPlan.preview` (affected records, financial/stock impact, warnings, MFA badge) with explicit **Confirm** and **Cancel** buttons.
- Never auto-confirm an action or workflow without an explicit user click.
- Pass `actionPlan.confirmationToken` and `actionPlan.payloadHash` verbatim to `confirmAiAction` / `confirmAiWorkflow`.
- In Platform Admin AI Settings, expose toggles for `actionAgentEnabled`, `multiStepWorkflowEnabled`, `maxWorkflowSteps`, and `dailyActionLimit` on `PATCH /v1/platform/tenants/:id/ai-config`.
