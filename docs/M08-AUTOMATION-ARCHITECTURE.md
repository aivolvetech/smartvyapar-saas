# M08 Workflow, Automation & Approval Engine Architecture

**Product**: Smart Vyapar RDMS (`aivolvetech/smartvyapar-saas`)  
**Company**: AIVOLVE Tech  
**Branch**: `feature/enterprise-saas-foundation`  
**Migrations**: `019_m08_workflow_approval_engine.sql` – `023_m08_4_restore_accept_invitation_guards.sql` (additive on `000`–`018`)  

---

## 1. Phase 0 M07 Scope & Query Hardening

1. **Separated Count & Row SQL Parameter Arrays**: `DynamicRecordsService.listRecords()` evaluates `count(*)` strictly against `whereParams` before appending `ORDER BY` custom-field API name, `LIMIT`, and `OFFSET` parameters, eliminating PostgreSQL `08P01` parameter-count mismatches. Numeric JSONB sorting/filtering uses regex-guarded `CASE WHEN ... ~ '^-?[0-9]+(\.[0-9]+)?$'` casts.
2. **Hierarchical Organization → Branch → Warehouse Integrity**: `validateAndResolveScopeRefs()` validates parent-child membership across `sv_data.organization`, `sv_data.branch`, and `sv_data.warehouse` and derives missing ancestor IDs from child references.
3. **Zero NULL-Scope Bypass**: Non-admin users with assigned `allowedOrganizations`, `allowedBranches`, or `allowedWarehouses` cannot list, view, edit, archive, restore, or bind `LOOKUP` fields to `NULL`-scoped or out-of-scope records.

---

## 2. Database-Backed Durable Automation Architecture (Zero Redis Dependency)

To avoid unapproved external broker dependencies and ensure zero committed-event loss on worker restarts, M08 implements an authoritative **PostgreSQL Transactional Outbox + Worker Execution Queue**:

1. **Transactional Outbox (`sv_data.automation_outbox`)**:
   - Whenever `DynamicRecordsService` creates, updates, or archives a record, `AutomationOutboxService` inserts outbox events **inside the exact same database transaction**.
   - Uniqueness constraint `(tenant_id, idempotency_key)` prevents duplicate event emission.
   - Events commit only when the business transaction commits; rolled-back mutations emit zero workflows.
2. **Restricted Worker Role (`sv_worker_api`, `NOBYPASSRLS`)**:
   - `sv_worker_api` connects via `WORKER_DATABASE_URL` and is verified at boot by `assertRestrictedDatabaseRoles()`.
   - `sv_worker_api` executes locked-down `SECURITY DEFINER` leasing functions (`sv_control.claim_due_automation_jobs`, `sv_control.claim_due_scheduled_workflows`) verified strictly via `session_user = 'sv_worker_api'` with `search_path = pg_catalog` using `FOR UPDATE SKIP LOCKED`.
   - Each claimed job runs inside an explicit **tenant-scoped transaction** (`SET LOCAL sv.tenant_id`, `SET LOCAL sv.user_id = execution_user_id`) governed by `FORCE ROW LEVEL SECURITY`.
   - Before running any workflow node, the worker calls `verifyTenantContext()` with **live re-evaluation** of user status, membership, subscription lifecycle, license validity/read-only status, and feature entitlements.
3. **Reliability & Safeguards**:
   - **Retry & Exponential Backoff**: Transient failures increment `retry_count` and push `available_at = now() + interval '5 seconds' * (2 ^ retry_count)` up to `max_retries`, then transition to `DEAD_LETTER`.
   - **Delayed `Wait` Nodes & `SCHEDULED`/`DATE_BASED` Triggers**: Persisted in PostgreSQL (`resume_at`, `next_run_at`), never authoritative in-memory timers, surviving worker restarts automatically.
   - **Recursion & Depth Guard**: Every chained execution increments `depth`; executions exceeding `workflow.max_depth` (max 5) fail closed.
   - **Execution Time Limits**: Long-running workflows respect `timeout_at` (`TIMED_OUT`).

---

## 3. Reusable Domain Services & Security Model

- **`DynamicRecordsService`**: Single authoritative path for BOTH REST API requests and `CREATE_RECORD` / `UPDATE_RECORD` / `ASSIGN_OWNER` workflow actions, guaranteeing full CRUD permission, FLS, validation rule, lookup isolation, and optimistic concurrency enforcement.
- **Declarative Condition Reuse**: Workflow `Decision` outcomes & trigger entry conditions reuse `@sv/authorization`'s `validateRuleExpressionAst()` and `evaluateRuleExpressionAst()`, extended cleanly with `PREVIOUS_VALUE`, `FIELD_CHANGED`, `IS_NULL`, and `IN_LIST` (no JavaScript `eval` or dynamic SQL).
- **Approval Process Engine (`sv_data.approval_process_definition`, `sv_data.approval_request`, `sv_data.approval_step_instance`)**:
  - Sequential & multi-level steps supporting `USER`, `ROLE`, and `MANAGER` (`user_access_assignment.manager_user_id`) approvers.
  - Authoritative self-approval check (`submitted_by === decision_by` blocked unless `allow_self_approval = true`).
  - Optimistic concurrency `version` on `approval_step_instance` prevents duplicate/concurrent approval decisions.
  - Record locking (`sv_data.dynamic_record.approval_locked = true`) blocks mutations during `PENDING` approvals and releases atomically on final approval/rejection/recall.

---

## 4. Authoritative Monthly Automation Quota

- `automation_executions` is activated in `sv_control.consume_tenant_quota()` using monthly billing-period anchoring (`date_trunc('month', now())`), `max_automation_executions` on `sv_control.subscription_plan`, and anti-tamper blocking of client-side negative counter manipulation.
