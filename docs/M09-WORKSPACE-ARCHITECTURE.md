# M09 — Application & Workspace Customization Architecture

Product: **Smart Vyapar RDMS** (Company: **AIVOLVE Tech**)
Milestone: **M09 — Application & Workspace Customization (+ Phase 0 M08 Closure)**
Database Migration: **`024_m09_workspace_and_m08_closure.sql`**

---

## 1. Phase 0 — Targeted M08 Security & Reliability Closure

Before adding M09 workspace features, M08's automation runtime was hardened across three targeted areas:

1. **Non-Interactive Worker Execution Identity (`WORKER_DELEGATED`)**
   - Removed synthetic `aal2` derivation from `sv_auth.user.mfa_enabled` inside `AutomationWorkerService`.
   - Added `verifyWorkerExecutionContext()` in [tenant-guard.helper.ts](../apps/api/src/common/tenant-guard.helper.ts) which calls `verifyTenantContext` with `aal: 'aal1'`, `admin: false`, and `nonInteractiveWorker: true`.
   - Re-evaluates live user status, tenant lifecycle, active membership, subscription status, non-read-only license, tenant-wide session revocations (`sv_control.tenant_session_revocation`), and delegated `admin: false` grants on every worker job without impersonating human MFA.

2. **Recoverable Atomic Scheduling Leases (`sv_data.workflow_definition`)**
   - Added `schedule_lock_until` and `schedule_locked_by` columns plus `workflow_definition_schedule_due_idx` in migration `024`.
   - `sv_control.claim_due_scheduled_workflows(p_worker_id, p_limit)` leases due workflows using `FOR UPDATE SKIP LOCKED` for 60 seconds **without** advancing `next_run_at`.
   - `sv_control.complete_scheduled_workflow_enqueue(...)` advances `next_run_at` strictly after durable outbox rows commit (`p_advance = true`); on crash or failure (`p_advance = false`), the lease clears cleanly so a subsequent sweep recovers without silent skips.

3. **Workflow Pinning & Multi-Page Timezone-Aware `DATE_BASED` Polling**
   - Added `target_workflow_id` and `target_version_number` to `sv_data.automation_outbox` so `AutomationEngineService.dispatchOutboxItem()` executes only the intended workflow version rather than fanning out across sibling workflows sharing the same object/trigger type.
   - `resolveTenantCalendarDate(timeZone, offsetDays)` resolves dates in `sv_data.company_profile.timezone` (via restricted `worker_company_profile_read` policy on `sv_worker_api`), while keyset cursor pagination (`id > $lastRecordId LIMIT 50`) processes unlimited matching batches safely.

---

## 2. M09 Data Model & Row-Level Security (`sv_data` / `sv_control`)

All M09 tenant tables enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` scoped to `sv_tenant_api`, composite `(tenant_id, ...)` foreign keys, zero `BYPASSRLS`, and immutable `sv_control.audit` logs:

| Table | Purpose | RLS Policy |
| :--- | :--- | :--- |
| `sv_data.business_application` | Configurable RDMS domain/custom applications (`DRAFT`/`PUBLISHED` snapshots, `nav_items_json`, `allowed_profile_ids`, `default_route`, `sort_order`, `active`). | `tenant_isolation` (requires active tenant membership) |
| `sv_data.dashboard_definition` | Configurable `PERSONAL` and `SHARED` dashboards (`widgets_json`, `published_widgets_json`, `allowed_profile_ids`, `default_filters_json`). | `tenant_isolation` (`SHARED` or `owner_user_id = request_user()`; `WITH CHECK` enforces `is_active_tenant_admin` for `SHARED`) |
| `sv_data.workspace_preference` | Per-user/per-tenant state (`default_app_id`, `default_dashboard_id`, `favourite_app_ids`, `favourite_routes`, `recent_routes`, `recent_records`, `recent_searches`, `saved_nav_json`, `open_tabs_json`, `table_columns_json`, `theme`, `density`). | `tenant_user_isolation` (`tenant_id = request_tenant() AND user_id = request_user()`) |
| `sv_data.page_layout_definition` | Extended with `highlights_fields_json` and `quick_actions_json`. | Existing M07 `tenant_isolation` |
| `sv_data.company_profile` | Extended with `app_display_name`, `primary_color`, `default_theme`, `default_density`, `default_dashboard_id`. | Existing M06 `tenant_isolation` + `worker_company_profile_read` (`SELECT` only for `sv_worker_api`) |

Permission `admin.apps` was added to `sv_control.permission` and granted to active `OWNER`/`ADMIN` memberships (as well as inside `accept_tenant_invitation` and `update_tenant_member_role` preserving M06.1–M07 security invariants).

---

## 3. Server-Side Workspace Engine (`apps/api/src/workspace/`)

- **Application Manager**: Supports seeding starter RDMS applications (`Retail Management`, `Distribution Management`, `Sales Management`, `Inventory Management`, `Accounting`, `Service Management`), creating, editing, cloning, publishing immutable config snapshots, and toggling active state (`CORE_ADMIN` + `admin.apps` + `aal2` MFA). Application visibility strictly filters UI menus and **never** elevates object, field, or module permissions.
- **Dashboard Execution Engine**: Executes `KPI`, `BAR`, `LINE`, `PIE`, `TABLE`, `RECENT_RECORDS`, `PENDING_APPROVALS`, `ASSIGNED_TASKS`, and `WORKFLOW_SUMMARY` widgets directly against PostgreSQL using parameterized JSONB filters/aggregations. Every object widget checks Object CRUD (`can_read`), FLS (`can_read` per `valueField`/`groupByField`), and user org/branch/warehouse scopes (`allowedOrganizations`, `allowedBranches`, `allowedWarehouses`), returning explicit denial messages on unauthorized widgets without leaking field values or aggregates.
- **Universal Search**: Grouped search across Applications, Standard Navigation Items, Published Custom Objects, Dynamic Records, My Tasks, Approval Requests, and Setup Tools (`admin.apps`/admin role gated). Record search inspects ONLY FLS-readable fields plus record `name`/`record_number` under record scope filtering.
- **Customer Branding Validation**: `validateTenantLogoValue()` strictly accepts `https://` URLs (`<= 512` chars) or base64 `image/png` / `image/jpeg` / `image/webp` URIs (`<= 350,000` chars), blocking `image/svg+xml`, `javascript:`, `<script`, and unencrypted `http://`. Always retains `Smart Vyapar RDMS` and `AIVOLVE Tech` attribution.
- **Record Insights**: `GET /v1/tenants/:id/workspace/records/:objectApiName/:recordId/insights` re-verifies object read and record scope via `DynamicRecordsService.getRecord()` and aggregates FLS/object-authorized reverse `LOOKUP` child record lists, approvals, tasks, and workflow executions.

---

## 4. Client Shell & Workspace UX (`apps/client-web/src/`)

- **Browser-Style Workspace Tab Bar (`RdmsWorkspace.tsx`)**: Preserves mounted tab state across tab switches (`display: block/none` per active tab) so unsaved form inputs remain intact. Supports Pin/Unpin, drag/drop reorder, Close / Close Others / Close All, unsaved dirty confirmation (`window.confirm`), deduplication per record/route, overflow summary menu, and tenant-scoped authorized tab restoration without storing sensitive record payloads in `localStorage`.
- **Classic & Modern Unified Modes**: Both `CLASSIC` (high-density tables, `compact` layout, zero animations) and `MODERN` (highlights strip, SVG dashboard widgets, responsive cards) execute the exact same `@sv/api-client` endpoints and server metadata.
