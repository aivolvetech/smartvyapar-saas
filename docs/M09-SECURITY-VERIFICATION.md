# M09 Security Verification Report

**Product:** Smart Vyapar RDMS  
**Company:** AIVOLVE Tech  
**Target Security Standard:** OWASP ASVS Level 2  
**Database Engine:** Neon PostgreSQL 18 (`000`–`024` migrations verified)  

---

## 1. Security Controls Verified in Live Execution

1. **Zero Synthetic MFA Elevation in Background Automation (`Phase 0`)**:
   - `verifyWorkerExecutionContext()` (`apps/api/src/common/tenant-guard.helper.ts`) enforces non-interactive `WORKER_DELEGATED` execution at `aal: 'aal1'`, `admin: false`, and `nonInteractiveWorker: true`, never fabricating human `aal2` claims from `sv_auth.user.mfa_enabled`.
   - Unit and live Neon verification confirm that suspended users, expired licenses, canceled subscriptions, or tenant-wide session revocations (`sv_control.tenant_session_revocation`) immediately block background worker dispatches.
2. **Recoverable Scheduling Leases & Workflow Pinning (`Phase 0`)**:
   - Verified live on Neon (`tests/m09-workspace-live.test.mjs`): an interrupted `SCHEDULED` lease in `sv_data.workflow_definition` recovers after lease expiry without skipping `next_run_at`, and dispatches pinned via `target_workflow_id` / `target_version_number` never trigger unrelated sibling workflows on the same object.
   - Verified keyset cursor pagination on 52 `DATE_BASED` records evaluated in the tenant's configured `sv_data.company_profile.timezone` without duplicate or missed enqueues.
3. **Tenant Isolation & `FORCE ROW LEVEL SECURITY` (`024_m09_workspace_and_m08_closure.sql`)**:
   - Verified `business_application`, `dashboard_definition`, and `workspace_preference` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` scoped strictly to `sv_tenant_api`.
   - Cross-tenant API attempts to access another tenant's dashboards, apps, universal search, branding, or preferences fail closed (`403`/`404`) with zero data leakage.
   - `sv_data.workspace_preference` strictly isolates each user's tabs, recent searches, and defaults within the same tenant (`user_id = request_user()`).
4. **Object & Field-Level Security in Universal Search, Dashboards & Record Insights**:
   - Verified live on Neon: restricted users denied read access to protected custom fields (e.g., FLS `readable = false`) cannot see or infer restricted field values via Universal Search (`/workspace/search`), Dashboard Chart/KPI aggregations (`/workspace/dashboards/:id/execute`), or Record Insights highlights.
   - Unpermitted custom objects are omitted completely from Universal Search and workspace app navigation execution without altering backend RBAC (`application visibility never elevates backend permissions`).
   - Non-admin users cannot author or modify `SHARED` dashboards (`RLS WITH CHECK` + `admin.apps` / dashboard checks).
5. **Customer Branding XSS & Upload Hardening**:
   - Verified unit and live validation (`validateTenantLogoValue`): rejects `image/svg+xml`, `javascript:` URLs, insecure HTTP (non-localhost) external links, malformed URIs, and oversized data payloads; permits only sanitized `https://` logos or bounded raster image data URIs (`png`/`jpeg`/`webp`/`gif`).
   - Brand hex color and display name length/format are validated server-side before database persistence and audited in immutable `sv_control.audit`.
6. **Isolated Browser Acceptance Security (`tests/m09-browser-acceptance.mjs`)**:
   - Exercised full end-to-end flows against running local `:3100` / `:5173` / `:5174` servers using an isolated ephemeral Chromium profile (`--user-data-dir` in OS temp, zero access to personal Chrome profiles): Platform Admin login with TOTP `aal2`, 7-step Tenant Onboarding Wizard, Client Admin single-use invitation registration + TOTP enrollment, Application Manager provisioning, Custom Object publication, state-preserving multi-tab editing, Dashboard Builder widgets, Universal Search (`Alt+K`), Classic/Modern + Light/Dark switching, and Tablet/Mobile responsiveness.
   - Verified CORS preflight and cookie-authenticated Better Auth session transport work strictly within configured frontend origins without exposing bearer tokens or credentials in client storage.

---

## 2. Residual Scope & Planned Controls

- Real ERP/RDMS financial and operational modules (Sales Orders/Invoices, Purchases, Stock Ledger, GST Accounting, POS) and formula/roll-up summary fields remain intentionally gated and unimplemented until **M10+**.
- External Email, SMS, and WhatsApp workflow adapters remain disabled until verified external provider integrations are provisioned.
- Full external OWASP ASVS Level 2 penetration testing remains scheduled prior to production deployment approval.
