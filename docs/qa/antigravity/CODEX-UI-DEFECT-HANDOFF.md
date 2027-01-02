# Codex UI Defect Handoff — Full Application QA (`f763b02`)

**Author:** Antigravity (Backend / QA)  
**Target UI Owner:** Codex  
**Foundation Baseline:** `f763b028d2064cbe30b25597661f1fcf570dbb8d`  
**QA & Backend Fix Branch:** `qa/antigravity-full-app-test-fix`  

---

## DEF-UI-01 (P0) — `CompanyOrgSettingsPanel.tsx`: Missing Organization GSTIN Create/Display/Edit Controls

### Observed Problem (Pal Sons LLP / `HQ_ORG` Reproduction)
When a tenant administrator configures a GSTIN on **Setup → Company & Organizations → Company Legal & GSTIN**, `PUT /v1/tenants/:id/company-profile` writes `gstin` into `sv_data.company_profile.gstin`. However, GST Purchase and Sales tax calculations validate the **buying/selling organization's** `sv_data.organization.gstin` (e.g. `HQ_ORG`), which starts as `NULL` after onboarding/bootstrap.

Even though `PATCH /v1/tenants/:id/organizations/:orgId` supported `gstin`, `CompanyOrgSettingsPanel.tsx`:
1. Had no `GSTIN` input in the **Create Organization** form (`POST /organizations`).
2. Did not display `organization.gstin` in the **Organizations** `SetupEntityList`.
3. Provided no UI action to edit/set `organization.gstin` on an existing organization (`HQ_ORG`).
4. Gave no visual clarification that **Company Legal & GSTIN** (`company_profile`) is separate from per-organization GSTINs (`sv_data.organization.gstin`).

### Backend API Contract Fixed First (Ready on `qa/antigravity-full-app-test-fix`)
- `OrganizationDto` (`packages/shared-types/src/index.ts`): now includes `gstin?: string | null` and `phone?: string | null`.
- `api.createOrganization` (`packages/api-client/src/index.ts`): now accepts optional `gstin?: string | null`.
- `GET /v1/tenants/:id/organizations`: now selects and returns `gstin` and `phone`.
- `POST /v1/tenants/:id/organizations`: now accepts optional `gstin`, validates via `validateIndianGstinAndPan`, and persists normalized uppercase `gstin`.
- `PATCH /v1/tenants/:id/organizations/:orgId`: validates `gstin` via `validateIndianGstinAndPan` and persists updates cleanly.
- `PurchaseOrderService`: now returns explicit error diagnostics differentiating missing buying organization GSTIN vs missing supplier GSTIN without bypassing GST validation or silently copying `company_profile.gstin` across legal entities.

### Required UI Changes in `apps/client-web/src/setup/CompanyOrgSettingsPanel.tsx`
1. Add optional uppercase `GSTIN` input (`placeholder="27AABCA1234F1Z5"`) to the **Create Organization** form and pass `gstin: orgGstin.trim() || null` to `api.createOrganization(...)`.
2. Display `GSTIN: item.gstin ?? 'Not configured'` in the `Organizations` `SetupEntityList` fields.
3. Add an **Edit GSTIN** row action on each organization that opens an inline/dialog editor calling `api.updateOrganization(tenantId, org.id, { gstin: nextGstin.trim() || null })`.
4. Add a helper note under **Company Legal & GSTIN** clarifying that Company Legal GSTIN does not auto-assign an organization GSTIN, and that buying/selling organizations (`HQ_ORG`, etc.) maintain their own GSTINs under **Organization Structure** (if offering a shortcut button like *"Apply Company GSTIN to selected organization"*, require explicit user click + confirmation; never copy silently).

---

## DEF-UI-02 (P2) — `PurchaseOrderForm.tsx`: Show Selected Buying Organization & Supplier GSTINs

### Observed Problem
During Purchase Order / Direct Purchase entry (`apps/client-web/src/purchase/PurchaseOrderForm.tsx`), the user selects a warehouse (which resolves `warehouse.organization_id`) and a supplier, but neither the selected buying organization's `gstin` nor the selected supplier's `gstin` is visible in the form header/summary prior to submitting `POST /purchase/quote`.

### Required UI Changes in `apps/client-web/src/purchase/PurchaseOrderForm.tsx`
1. Fetch or read `organizations` for the current tenant (filtering to `warehouse.organization_id`) and display `Buying Organization GSTIN: org?.gstin ?? 'Not configured'`.
2. Display the selected `supplier?.gstin ?? 'Not configured'` beside the supplier selector so operators immediately identify missing GSTINs before quoting.
