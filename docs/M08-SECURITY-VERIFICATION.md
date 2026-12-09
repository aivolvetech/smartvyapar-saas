# M08 Security Verification Report

**Product:** Smart Vyapar RDMS  
**Company:** AIVOLVE Tech  
**Target Security Standard:** OWASP ASVS Level 2  
**Database Engine:** Neon PostgreSQL 18 (`000`–`023` migrations verified idempotent)  

---

## 1. Security Controls Verified in Live Execution

1. **No Arbitrary Code Execution or Dynamic SQL**:
   - `validateWorkflowGraph()` and `validateRuleExpressionAst()` allow only whitelisted declarative AST operators (`AND`, `OR`, `NOT`, `IS_BLANK`, `IS_NOT_BLANK`, `NUMERIC_COMPARE`, `DATE_COMPARE`, `FIELD_COMPARE`, `EQUALS_VALUE`, `IN_LIST`, `FIELD_CHANGED`, `PREVIOUS_VALUE`) and reject `eval`, SQL fragments, excess AST depth (`> 6`), cycles, dangling/unreachable topology, and unconfigured messaging stubs (`EMAIL_STUB`, `SMS_STUB`, `WHATSAPP_STUB`) with HTTP `400`.
2. **Least-Privilege Worker Role (`sv_worker_api`) Under `FORCE ROW LEVEL SECURITY`**:
   - Confirmed via `db-integration` + `m08-automation-unit` + `m08-automation-live`: `sv_worker_api` has ZERO `SUPERUSER`, ZERO `BYPASSRLS`, ZERO schema ownership, and operates solely via transaction-local GUCs (`app.current_tenant_id`, `app.current_user_id`) under `FORCE ROW LEVEL SECURITY` on all 10 M08 tables (`019`) and control/identity tables (`020`).
   - Confirmed cross-tenant `sv_worker_api` query (`Tenant B` session querying `Tenant A` workflows) returns `0` rows, and cross-tenant API request returns `403`.
3. **Permission Re-Evaluation & FLS Inside Automation Actions**:
   - `AutomationWorkerService` re-evaluates `verifyTenantContext(...)` live on every claimed outbox/execution item against active user status, membership, subscription validity, license validity, and role/profile permissions.
   - `AutomationEngineService` delegates record mutations strictly to `DynamicRecordsService` using the execution caller's `VerifiedTenantContext`. Verified live: attempts to mutate FLS-forbidden field `internal_audit_notes` via `MANUAL` flow fail synchronously with `403`, and via async `RECORD_UPDATED` outbox retry up to `max_retries` and land in `DEAD_LETTER` without altering the protected field.
4. **Approval Integrity, Self-Approval Block, Locking & Optimistic Concurrency**:
   - While `approval_request.status = 'PENDING'` and `record_lock_on_submit = true`, direct record edits return `409 Conflict`, while final Approve/Reject outcome updates cleanly bypass the user edit lock internally (`bypassApprovalLock: true`).
   - Verified self-approval blocked (`403`), unauthorized bystander tenant member decision blocked (`403`), non-admin manager/role eligibility resolved safely via `sv_control.is_active_tenant_member()` & `resolve_role_approver_user_id()` (`021`), and concurrent duplicate step decisions yield exactly one success (`201`) and one conflict (`409`).
5. **Durable Outbox, Restart Recovery, Backoff & Recursion Guards**:
   - Verified transactional outbox idempotency (`RECORD_CREATED:<id>:v<n>`) produces exactly `1` execution per event; persisted `WAITING` delay steps resume and complete cleanly via `sv_worker_api` after full NestJS process restart; failed outbox items increment retries and enter `DEAD_LETTER`; `SCHEDULED` workflows enqueue via `claim_due_scheduled_workflows()`.
6. **Atomic Monthly `automation_executions` Quota & Regression Preservation**:
   - Verified monthly billing period enforcement in `sv_control.consume_tenant_quota()`, blocking negative deltas at PostgreSQL level (`UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT`) and rejecting over-quota workflow execution (`409 Conflict`).
   - Preserved `017` `update_tenant_member_role` (`022`) and `018` `accept_tenant_invitation` (`023`) error codes and M05.1–M07 security invariants across all regression suites (**72/72 unit + 19/19 live**).

---

## 2. Residual Limitations & Blocked Items

- **External Messaging Delivery**: Email, SMS, and WhatsApp provider adapters are intentionally disabled until real tenant-verified provider credentials/integrations exist; workflows referencing them cannot be published or executed.
- **Automated Headless Browser Verification**: Blocked locally because Chromium `DevToolsActivePort` and Playwright are not installed on this workstation (`DevToolsActivePort=False`, `playwright=false`). Verification relies on production Vite/TypeScript builds (`@sv/client-web`, `@sv/platform-admin`) plus live backend E2E execution against Neon PostgreSQL.
