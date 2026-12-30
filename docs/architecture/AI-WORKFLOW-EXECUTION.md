# M11.3 — Multi-Step AI Workflow Execution Architecture

## 1. Workflow Lifecycle
1. **Plan & Preview (`POST /v1/tenants/:id/m11/vyapar-ai/workflows/preview`):**
   - Requires `ai.workflow.execute` permission, `action_agent_enabled = true`, and `multi_step_workflow_enabled = true`.
   - Enforces `steps.length <= max_workflow_steps` (default `6`).
   - Validates every step's authorization and generates previews; steps with `inputBindings` (e.g. `customerId` from step 1) display their binding dependency and undergo live revalidation once prior steps succeed.
   - Persists `sv_data.ai_workflow_plan` + `sv_data.ai_workflow_step` rows and issues a single-use `confirmationToken` + canonical SHA-256 `payloadHash`.
2. **Confirm & Execute (`POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/confirm`):**
   - Verifies `payloadHash`, single-use `confirmationToken`, expiry (15 minutes), and `daily_action_limit`.
   - Executes steps sequentially inside the transaction, resolving `inputBindings` from prior step outputs (`result.data`).
   - Updates each `ai_workflow_step` (`PENDING` -> `EXECUTING` -> `SUCCEEDED` | `FAILED`) and writes an immutable `ai_action_audit` event per step.
3. **Cancel (`POST /v1/tenants/:id/m11/vyapar-ai/workflows/:workflowId/cancel`):**
   - Marks `ai_workflow_plan` as `CANCELLED` and pending steps as `CANCELLED`.
4. **Compensations:**
   - Each step records `compensation_action_id` from the action definition's `reversalActionId` (e.g., `master_data.toggle_product_status`, `sales.transition_document`, `purchase.transition_order`). Posted financial/ledger records are never deleted.
