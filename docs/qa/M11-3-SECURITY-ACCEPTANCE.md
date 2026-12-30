# M11.3 — Security Acceptance Report

## Verified Security Controls
1. **Default-Disabled Policy:** `action_agent_enabled` and `multi_step_workflow_enabled` default to `false` for all tenants; Platform Admin must explicitly enable them via `PATCH /v1/platform/tenants/:id/ai-config`.
2. **RBAC & Module Entitlements:** Every action checks `ctx.effectivePermissions`, `ctx.allowedModules`, and endpoint permissions (`ai.action.use`, `ai.workflow.execute`).
3. **MFA Enforcement (`aal2`):** High/Critical actions (`organization.*`, `sales.create_and_post_invoice`, `sales.allocate_payment`, `accounting.initialize_books`, `accounting.reverse_journal`, `accounting.control_period`) require `actorAal === 'aal2'` at execution time.
4. **Tamper & Replay Protection:** Confirmation rejects modified `payloadHash` (`403 Forbidden`) and rejects reused/expired tokens (`409 Conflict`).
5. **PostgreSQL FORCE RLS:** All 5 M11.3 tables enforce `tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user()`.
6. **Immutable Audit Trail:** `sv_data.ai_action_audit` revokes `UPDATE, DELETE, TRUNCATE` and enforces `sv_control.prevent_history_mutation()`.
7. **Prompt Injection & Unsafe Action Refusal:** Override/RLS-bypass/raw-SQL/posted-journal-deletion/direct-balance-edit prompts are blocked deterministically.
