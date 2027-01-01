# Codex Frontend Handoff — UI Findings Observed During Enterprise V1 QA

**Prepared by:** Antigravity QA / Backend Engineering  
**Baseline:** `6cd9a8081cdc4bc7768e78bfcb5510238ad7069b` / Draft PR #40  
**Policy:** Per repository ownership rules, Antigravity did **not** modify Codex-owned UI components (`apps/client-web`, `apps/platform-admin`).

---

## Confirmed Frontend Defects & UI Gaps for Codex

1. **`DEF-05` — Disabled Financial Year Selector in Client Header**
   - **Observed State:** Header financial year selector renders as non-interactive/disabled rather than allowing switching across active/open tenant financial years (`GET/POST /v1/tenants/:id/accounting/financial-years`).
   - **Recommended Fix:** Bind active financial year selector to tenant financial years API and pass selected FY context where applicable.

2. **`DEF-UI-01` — Disabled Header Action Buttons on Inline Panel & Prototype Routes (`apps/client-web/src/RdmsWorkspace.tsx`)**
   - **Observed State:**
     - On `accounting-*` and `distribution-*` routes with inline panels, the primary header `"Create <Entity>"` button is rendered disabled (`hasInlineCreatePanel`, `RdmsWorkspace.tsx:1448`), which can appear broken to users expecting a modal or scroll-to-form focus.
     - Inside `PrototypeView` (`RdmsWorkspace.tsx:463-466`), `"Create record"` and `"Import CSV / Excel"` buttons are rendered disabled next to a `"COMING SOON"` badge.
   - **Recommended Fix:** Either scroll/focus the inline creation form cleanly when header action is clicked (or omit the disabled header button where inline create is the primary pattern) and hide/route disabled prototype placeholders behind live feature routes as modules complete.

3. **Object Metadata & View Coverage Gaps (`docs/qa/ENTERPRISE-OBJECT-VIEW-COVERAGE.md`, `docs/qa/ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md`)**
   - **Observed State:**
     - `sales_quotation` routes to `'sales-orders'` rather than a dedicated Quotation list/detail route (`ENTERPRISE-OBJECT-VIEW-COVERAGE.md`).
     - Related lists, record activity feeds, and object-specific quick actions across Client Portal (`RdmsWorkspace.tsx`) and Platform Admin (`apps/platform-admin/src/main.tsx`) currently summarize from existing list DTOs pending optional dedicated `/related` or `/activity` endpoints if richer timeline UX is desired (`ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md`).

---

## Backend API Compatibility Notes for Codex

- **AI Permissions Fixed (`DEF-BE-02`):** `GET /v1/tenants/:id/m11/vyapar-ai/actions/capabilities` now accurately reflects seeded canonical `sv_control.permission` codes (`products.update`, `customers.update`, `suppliers.update`, `tax.create`/`tax.update`, `pricing.create`/`pricing.update`, `accounting.voucher.create`, `distribution.territory.manage`, `distribution.route.manage`, etc.) instead of unseeded legacy strings. Frontend role builders/permission selectors do not need any workaround or alias.
- **Tri-State MFA Preview Flag (`DEF-BE-04`):** `POST /v1/tenants/:id/m11/vyapar-ai/actions/preview` now persists `requiresMfa` (`requires_mfa`) dynamically from `isActionMfaRequired(ctx, definition)` so `DISABLED` tenant policies return `requiresMfa: false` consistently between preview and confirm steps.
- **Pre-DTO Auth Enforcement (`DEF-BE-01`):** Unauthenticated calls to `/accounting/*`, `/distribution/*`, `/purchase/*`, and `/sales/*` now return HTTP `401` immediately via `TenantAuthGuard` rather than HTTP `400` DTO validation errors.
