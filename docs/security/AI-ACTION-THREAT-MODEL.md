# M11.3 — AI Business Action Engine Threat Model

| Threat | Mitigation Implemented | Verification |
|---|---|---|
| **Prompt injection / instruction override** | `detectPromptInjection` + `planActionIntentDeterministically` block override/RLS-bypass/raw-SQL/immutable-mutation prompts before any tool or action runs. | `m11-3-action-agent-unit.test.mjs` |
| **Unconfirmed / accidental LLM mutation** | External LLMs can only call `propose_business_action` to suggest an allowlisted `actionId`; execution requires server-side `CONFIRMATION_REQUIRED` + `payloadHash` + single-use `confirmationToken`. | `ActionWorkflowEngineService` + live tests |
| **Payload tampering between preview and confirm** | Server computes SHA-256 `payloadHash` over canonicalized action/workflow payload; confirmation rejects mismatched `payloadHash` with `403 Forbidden` and logs `ACTION_CONFIRMATION_TAMPERED`. | `m11-3-action-agent-live.test.mjs` |
| **Confirmation replay / race condition** | `ai_action_confirmation` row locked `FOR UPDATE`, `consumed_at` set atomically; second confirm returns `409 Conflict`. | `m11-3-action-agent-live.test.mjs` |
| **Privilege escalation / missing RBAC or module** | `BusinessActionRegistryService.assertActionAuthorized` checks `ctx.effectivePermissions`, `ctx.allowedModules`, and `actorAal === 'aal2'` for MFA-gated actions. | `m11-3-action-agent-live.test.mjs` |
| **Cross-tenant data or plan access** | All 5 M11.3 tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` scoped by `tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user()`. | Migration `054` + live tests |
| **Audit log tampering** | `sv_data.ai_action_audit` revokes `UPDATE, DELETE, TRUNCATE` and attaches `sv_control.prevent_history_mutation()`. | `m11-3-action-agent-live.test.mjs` |
| **Plaintext password exposure on user invite** | `organization.invite_user` creates a hashed single-use `sv_auth.user_invitation` token and never generates or returns plaintext passwords. | `action-master-org-handlers.helper.ts` |
