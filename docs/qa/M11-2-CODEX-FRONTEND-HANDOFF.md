# M11.2 Vyapar AI Business Intelligence — Codex Frontend Handoff

## 1. Backward Compatibility
`POST /v1/tenants/:tenantId/m11/vyapar-ai/ask` continues to return all original M11 fields (`assistantName`, `providerMode`, `language`, `routeContext`, `businessType`, `completionPercent`, `summary`, `nextSteps`, `navigationLinks`, `suggestedQuestions`) so existing `VyaparAiDrawer.tsx` keeps working without breaking.

## 2. Typed Contracts (`@sv/shared-types` & `@sv/api-client`)
All request/response types live in `packages/shared-types/src/vyapar-ai.ts` (`VyaparAiStructuredAnswer`, `VyaparAiConversationSummaryDto`, `VyaparAiConversationMessageDto`, `VyaparAiProviderStatusDto`):
- **Ask Endpoint:** `api.askVyaparAi(tenantId, { question, language?, routeContext?, organizationId?, branchId?, warehouseId?, conversationId? })`
- **Provider Status:** `api.getAiProviderStatus(tenantId)` -> returns `{ aiEnabled, configuredProviderMode, effectiveProviderMode, geminiConfiguredOnServer, openaiCompatibleConfiguredOnServer, allowExternalDataSharing, providerModel, monthlyRequestQuota, requestsThisMonth, dailyRateLimit, retentionDays, concurrentLimit }`
- **Conversation History:**
  - `api.listAiConversations(tenantId)`
  - `api.getAiConversationMessages(tenantId, conversationId)`
  - `api.deleteAiConversation(tenantId, conversationId)`

## 3. Supported `responseType` UI Cards
- `KPI_SUMMARY` -> Render `kpis[]` (`label`, `value`, `unitOrCurrency`, `hint`) + `provenance` footer (date range, scope, timezone, included statuses, retrieval timestamp).
- `DATA_TABLE` -> Render `table` (`columns`, `rows`, `truncated`) alongside summary `kpis[]`.
- `TREND_CHART` -> Render `chart` (`title`, `points: [{ label, value, formattedValue }]`, `unitOrCurrency`).
- `PERIOD_COMPARISON` -> Render `comparison` (`currentLabel`, `previousLabel`, `isPartialPeriod`, `partialPeriodNote`, `metrics[{ label, currentValue, previousValue, absoluteChange, growthPercent, zeroDenominatorNote }]`).
- `RECORD_REFERENCE` -> Render `recordReferences[]` with click-to-navigate `route`.
- `CLARIFICATION` -> Render `clarificationOptions[]` as clickable follow-up chips.
- `PERMISSION_DENIED` / `NO_DATA` / `PROVIDER_UNAVAILABLE` -> Render clear banner with `answer` and `fallbackReason` (if applicable).

## 4. Platform Admin AI Config Extension
`PATCH /v1/platform/tenants/:id/ai-config` now additionally accepts optional fields:
- `providerModel?: string | null`
- `allowExternalDataSharing?: boolean` (default `false` — must be enabled before tenant data leaves server to Gemini/OpenAI-compatible)
- `concurrentLimit?: number` (`1..20`)
- `inputCostPer1kUsd?: string` / `outputCostPer1kUsd?: string`
