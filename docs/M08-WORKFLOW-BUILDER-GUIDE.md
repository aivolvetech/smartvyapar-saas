# M08 Workflow, Visual Flow Builder & Approval Guide

**Product:** Smart Vyapar RDMS  
**Company:** AIVOLVE Tech  
**Milestone:** M08 — Workflow, Automation & Approval Engine  

---

## 1. Access & Workspace Locations

1. **Administrator Configuration (`Client Setup -> Automation (M08)`):**
   - **Workflows & Flow Builder**: Create, edit, clone, validate, publish, activate, and deactivate workflows; design visual flows; inspect immutable published version history (`v1`, `v2`, ...); inspect durable execution step logs; cancel running/waiting executions; and trigger an on-demand worker sweep.
   - **Approval Processes**: Configure sequential multi-level approval chains (`USER`, `ROLE`, or dynamic `MANAGER`), record locking on pending approvals, self-approval protection, recall permissions, final approval/rejection actions, and per-user direct manager assignments.
   - **Security Requirement**: Creating/updating/publishing workflows and approval processes requires an active tenant `OWNER` or `ADMIN` session with verified MFA (`aal2`) and `admin.automation` permission.
2. **Business User Inbox (`Workspace -> My Approvals & Tasks` & Header Notification Bell):**
   - **Pending My Approval**: View assigned steps, enter decision comments, Approve, Reject, or Reassign (when authorized).
   - **Submitted Requests**: Track approval progress and Recall pending requests (when `allowRecall` is enabled).
   - **Assigned Tasks**: Manage automated and manual workflow tasks (`OPEN`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`).
   - **In-App Notifications**: Real-time unread count in the RDMS header and deep navigation links directly to target dynamic object workspaces.

---

## 2. Trigger Types Supported

- `RECORD_CREATED`: Fires transactionally via `sv_data.automation_outbox` when a dynamic record is committed.
- `RECORD_UPDATED`: Fires transactionally when a dynamic record is updated.
- `RECORD_ARCHIVED`: Fires when a record is archived.
- `FIELD_CHANGED`: Evaluates field delta between `before_data_json` and `after_data_json` (`triggerFieldApiName` or AST `FIELD_CHANGED` / `PREVIOUS_VALUE`).
- `MANUAL`: Triggered explicitly on a record via `POST /v1/tenants/:id/automation/workflows/:workflowId/run` respecting user object/field permissions.
- `SCHEDULED`: Enqueued periodically by `sv_control.claim_due_scheduled_workflows(...)` using configured `scheduleCron` (`@hourly`, `@daily`).
- `DATE_BASED`: Evaluates record date fields with `dateOffsetDays` offset and enqueues matching records into the persistent outbox.

---

## 3. Visual Flow Builder Nodes

| Node Type | Purpose | Safety & Topology Rules |
| :--- | :--- | :--- |
| `START` | Flow entry point | Exactly 1 `START` node required per graph |
| `DECISION` | Declarative AST branching | Uses `@sv/authorization` `ValidationRuleNode` (`NUMERIC_COMPARE`, `DATE_COMPARE`, `FIELD_COMPARE`, `EQUALS_VALUE`, `IN_LIST`, `FIELD_CHANGED`, `PREVIOUS_VALUE`, `AND`, `OR`, `NOT`). Falls back to `DEFAULT` outcome edge when no conditional outcome matches. |
| `ACTION` | Permission-aware side effects | `CREATE_RECORD`, `UPDATE_RECORD`, `ASSIGN_OWNER`, `CREATE_TASK`, `CREATE_NOTIFICATION`, `SUBMIT_APPROVAL`, `SET_VARIABLE`. |
| `APPROVAL` | Pauses execution for approval | Creates `approval_request` & sequential `approval_step_instance`s; transitions execution to `PAUSED_APPROVAL` and automatically resumes upon final approval/rejection. |
| `WAIT` | Durable persisted delay | Computes `resume_at = now() + waitMinutes` in PostgreSQL (`WAITING` status); recovered automatically by `sv_worker_api` even across server restarts. |
| `END` | Terminal node | At least 1 `END` node required; every path from `START` must terminate cleanly without cycles. |

> [!IMPORTANT]
> External messaging actions (`EMAIL_STUB`, `SMS_STUB`, `WHATSAPP_STUB`) remain **disabled by default** until a real configured provider integration is active (`GET /v1/tenants/:id/automation/messaging-providers`). Graphs containing unconfigured messaging stubs are rejected during publication and never fabricate delivery confirmation.

---

## 4. Dry-Run & Debug Mode

Use **Save & Validate Flow -> Run Dry-Run Simulation** in the Visual Flow Builder (`POST /v1/tenants/:id/automation/workflows/:workflowId/dry-run`) to simulate node-by-node branching against sample JSON or an existing record **without mutating records, queuing jobs, or consuming monthly `automation_executions` quota**.
