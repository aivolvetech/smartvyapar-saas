# M07 Implementation Report — Dynamic Customization Engine

**Product**: Smart Vyapar RDMS (`aivolvetech/smartvyapar-saas`)  
**Company**: AIVOLVE Tech  
**Branch**: `feature/enterprise-saas-foundation`  
**Date**: 2026-12-09  

---

## 1. Executive Summary

Milestone 07 delivers both:
1. **Phase 0 — Targeted M06 Security Closure (`017_m07_phase0_security_closure.sql`)**: Fixed `NULL` actor role authorization in `sv_control.update_tenant_member_role()`, isolated global Better Auth session visibility/revocation across multi-tenant users and platform operators (`sv_control.tenant_session_revocation`), enforced `mfa_required_for_all` (`403`) and `session_timeout_minutes` (`401`) at runtime in `verifyTenantContext()`, and enforced bounded delegation + read-only profile compatibility checks in `OrganizationController` & `AccessController`.
2. **M07 Dynamic Customization Engine (`018_m07_dynamic_customization_engine.sql`)**: Implemented a metadata-driven, Salesforce-inspired customization engine stored in Hybrid Relational + JSONB PostgreSQL tables (`sv_data.*`) under `ENABLE + FORCE ROW LEVEL SECURITY`, zero dynamic DDL, and strict AST declarative validation rules.

---

## 2. Database Migrations & Schema

| Migration | Scope | Status |
|---|---|---|
| `017_m07_phase0_security_closure.sql` | `update_tenant_member_role` NULL guard, `sv_control.tenant_session_revocation`, multi-tenant & operator-protected session listing/revocation | Applied cleanly & idempotent |
| `018_m07_dynamic_customization_engine.sql` | `admin.customization` permission, `subscription_plan` `max_custom_objects`/`max_custom_fields`, atomic `consume_tenant_quota` support for `custom_objects`/`custom_fields`, 13 `sv_data` customization tables with `FORCE ROW LEVEL SECURITY` | Applied cleanly & idempotent |

`packages/database/prisma/schema.prisma` was synchronized across all models and validated with `prisma validate`.

---

## 3. Backend APIs (`@sv/api`)

### 3.1 Metadata Administration (`CustomizationController` — `/v1/tenants/:id/customization/...`)
Requires `verifyTenantContext(..., { category: 'CORE_ADMIN', admin: true, requiredPermission: 'admin.customization' })` (except `GET objects` and `GET tabs`, which filter by user profile):
- `GET /objects`, `POST /objects/sync-standard`, `POST /objects`, `PATCH /objects/:objectId`, `POST /objects/:objectId/publish`, `POST /objects/:objectId/archive`, `GET /objects/:objectId/versions`
- `GET /objects/:objectId/permissions`, `PUT /objects/:objectId/permissions`
- `GET /objects/:objectId/fields`, `POST /objects/:objectId/fields`, `PATCH /fields/:fieldId`, `POST /fields/:fieldId/archive`
- `GET /objects/:objectId/layouts`, `POST /objects/:objectId/layouts`, `PATCH /layouts/:layoutId`, `POST /layouts/:layoutId/publish`, `GET /layouts/:layoutId/versions`
- `GET /objects/:objectId/record-types`, `POST /objects/:objectId/record-types`, `PATCH /record-types/:rtId`
- `GET /objects/:objectId/validation-rules`, `POST /objects/:objectId/validation-rules`, `PATCH /validation-rules/:ruleId`
- `GET /tabs`, `PUT /tabs/:objectId`

### 3.2 Dynamic Runtime (`DynamicRecordsController` — `/v1/tenants/:id/objects/:objectApiName/...`)
- `GET /runtime` — Returns published object metadata, caller CRUD permissions, FLS-filtered fields, profile-allowed active record types, published layouts (with FLS-hidden fields stripped), and authorized list views.
- `GET /views`, `POST /views`, `PATCH /views/:viewId`, `DELETE /views/:viewId` — Personal and Admin-managed Shared list views with strict FLS validation on columns, filters, and sort fields.
- `GET /records`, `GET /records/:recordId` — Parameterized JSONB queries, branch/warehouse scope filtering, FLS read-stripping, and per-field change history.
- `POST /records`, `PATCH /records/:recordId`, `POST /records/:recordId/archive`, `POST /records/:recordId/restore` — Enforces CRUD permissions, read-only license rejection, record type profile & picklist restrictions, FLS write rejection, atomic `AUTO_NUMBER` increment, all 16 field validators, cross-tenant lookup checks, declarative validation rule ASTs, relational uniqueness (`sv_data.dynamic_record_unique_index` -> HTTP `409`), optimistic concurrency `version` checks, and `sv_data.dynamic_record_history` + `sv_control.audit` logging.

---

## 4. Client Portal Setup & Runtime UI (`@sv/client-web`)

- **Setup Workspace (`apps/client-web/src/setup/SetupWorkspace.tsx`)**: Added **Customization (M07)** category:
  - `ObjectManagerPanel` (`apps/client-web/src/customization/ObjectManagerPanel.tsx`): Object CRUD, Standard Object registry sync, 16-type Field Builder, Profile CRUD permissions matrix, Navigation Tab configurator, and Version History.
  - `PageLayoutBuilderPanel` (`apps/client-web/src/customization/PageLayoutBuilderPanel.tsx`): Drag-and-drop & keyboard-accessible 1/2-column layout designer, related sections, profile assignments, interactive Layout Preview, Draft/Publish, and Version History.
  - `RecordTypesRulesPanel` (`apps/client-web/src/customization/RecordTypesRulesPanel.tsx`): Record Types + picklist restrictions + Declarative Validation Rules AST builder.
- **RDMS Workspace (`apps/client-web/src/RdmsWorkspace.tsx` + `DynamicObjectWorkspace.tsx`)**: Dynamic sidebar Custom Modules tabs, global search integration, favorites/recents compatibility, saved List Views, RecordList/RecordDetail reuse, dynamic Create/Edit forms respecting FLS and Record Types, and Record Change History timeline.
