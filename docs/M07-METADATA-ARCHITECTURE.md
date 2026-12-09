# Smart Vyapar RDMS — M07 Dynamic Customization Storage & Metadata Architecture

**Product:** Smart Vyapar RDMS (`v0.1.0`)
**Company:** AIVOLVE Tech
**Repository:** `aivolvetech/smartvyapar-saas` (`feature/enterprise-saas-foundation`)
**Baseline:** Phase 0 Security Closure (`017_m07_phase0_security_closure.sql`)

---

## 1. Architectural Evaluation: Why Hybrid Relational + Indexed JSONB

Two PostgreSQL storage models were evaluated for tenant-defined custom objects and fields:

1. **Tenant-Triggered Dynamic DDL (`CREATE TABLE` / `ALTER TABLE` per tenant):**
   - **Rejected.** Allowing runtime DDL increases SQL-injection surface, causes catalog bloat across hundreds of tenants, fragments RLS policies, breaks Prisma/typed schema guarantees, and introduces long lock waits.
2. **Metadata-Driven Relational Core + Typed JSONB Document Model (Selected):**
   - Every tenant custom record lives in a strictly RLS-enforced table `sv_data.dynamic_record` keyed by `(tenant_id, object_id, id)` with typed structural columns (`record_number`, `name`, `record_type_id`, `organization_id`, `branch_id`, `warehouse_id`, `owner_user_id`, `archived`, `version`) alongside a validated `data_json jsonb` payload indexed with PostgreSQL GIN (`jsonb_path_ops`).
   - Transactional uniqueness on configured unique fields is enforced at the database layer via a dedicated relational index table `sv_data.dynamic_record_unique_index` with `PRIMARY KEY (tenant_id, object_id, field_api_name, normalized_value)` updated atomically inside the create/update transaction.
   - Zero dynamic DDL, zero arbitrary SQL, zero JavaScript `eval` / `Function`.

---

## 2. Metadata & Versioning Schema (`sv_data`)

All customization tables reside strictly inside `sv_data` (completely inaccessible to `sv_platform_api`) and enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with active tenant membership validation:

1. **`sv_data.custom_object_definition`**
   - Stores object identity (`api_name` immutable once published), `singular_label`, `plural_label`, `description`, `help_text`, `record_name_label`, `record_name_type` (`TEXT` | `AUTO_NUMBER`), `auto_number_format` (e.g. `SR-{0000}`), `auto_number_next`, `status` (`DRAFT` | `PUBLISHED` | `ARCHIVED`), `active`, `published_version`.
   - Object-level permissions (`<api_name>.read`, `<api_name>.create`, `<api_name>.update`, `<api_name>.delete`) are evaluated cleanly alongside tenant license/profile/permission-set rules via server-side metadata + standard object/profile mappings (`sv_data.profile_permission`, `sv_data.field_permission`).
2. **`sv_data.custom_object_version`**
   - Append-only published snapshots (`tenant_id, object_id, version_number, snapshot_json, published_by, published_at`) preserving compatibility history.
3. **`sv_data.custom_field_definition`**
   - Supports all 16 M07 field types: `TEXT`, `LONG_TEXT`, `INTEGER`, `DECIMAL`, `CURRENCY`, `PERCENTAGE`, `CHECKBOX`, `DATE`, `DATETIME`, `EMAIL`, `PHONE`, `URL`, `PICKLIST`, `MULTI_PICKLIST`, `LOOKUP`, `AUTO_NUMBER`.
   - Stores validation constraints (`required`, `unique_enforced`, `read_only`, `max_length`, `precision`, `scale`, `default_value_json`, `picklist_values`, `lookup_object_id`, `help_text`, `status`: `DRAFT` | `PUBLISHED` | `ARCHIVED`). Formula, roll-up summary, and master-detail fields remain explicitly deferred to future milestones.
4. **`sv_data.record_type_definition`**
   - Controls `developer_name`, `label`, `active`, `is_default`, `layout_id`, `picklist_restrictions_json`, and `allowed_profile_ids` (enforced server-side during record creation and updates).
5. **`sv_data.page_layout_definition` & `sv_data.page_layout_version`**
   - Configures sections (`1` or `2` columns), field positions, required/read-only UI hints, related record sections, layout mode (`CREATE` | `EDIT` | `DETAIL` | `ALL`), draft/published states, version history, and `profile_assignments_json`.
   - Page layout metadata **never overrides server-side Field-Level Security (FLS)**.
6. **`sv_data.list_view_definition`**
   - Stores personal or shared views (`visibility`: `PERSONAL` | `SHARED`, `owner_user_id`), `columns_json`, structured declarative filters (`filters_json`, `filter_logic`: `AND` | `OR`), default sort, and `is_default`.
   - Backend filters out unauthorized fields before querying, filtering, sorting, or serializing records.
7. **`sv_data.validation_rule_definition`**
   - Declarative JSON AST rules supporting `REQUIRED`, `NUMERIC_COMPARE`, `DATE_COMPARE`, `FIELD_COMPARE`, and boolean combinators (`AND`, `OR`, `NOT`) with `maxDepth` and node count execution limits. Zero `eval` / `Function` / raw SQL expressions permitted.
8. **`sv_data.custom_tab_definition`**
   - Binds published objects to RDMS left navigation with `label`, approved icon key allowlist, `sort_order`, and `allowed_profile_ids`.

---

## 3. Dynamic Record Persistence, Relationships & History

1. **`sv_data.dynamic_record`**
   - Enforces tenant isolation (`tenant_id`), composite FKs (`(tenant_id, object_id)`), optimistic concurrency (`version` checked atomically on `PATCH`), optional organizational/branch/warehouse scope, `owner_user_id`, `created_by`, `updated_by`, and soft `archived` state (with restore support).
   - Indexed by `(tenant_id, object_id, archived, updated_at DESC)`, `(tenant_id, object_id, record_number)`, and GIN index on `data_json`.
2. **`sv_data.dynamic_record_unique_index`**
   - Relational uniqueness index refreshed inside the transaction on insert, update, archive (`DELETE` from unique index if archived? Retained or released consistently with restore checks!), and restore (`CONFLICT 409` on duplicate unique field value).
3. **`sv_data.dynamic_record_history`**
   - Records field-level change events (`CREATED`, `UPDATED`, `ARCHIVED`, `RESTORED`) with changed fields JSONB and actor attribution.
4. **Atomic Lookup Isolation**
   - Lookup field values (`uuid`) are validated server-side against `sv_data.dynamic_record` **within the same `tenant_id` and target `lookup_object_id`**, preventing cross-tenant or cross-object lookup reference forgery.

---

## 4. Authoritative Quota & Entitlement Enforcement

- **`custom_objects` and `custom_fields`** are promoted in `sv_control.consume_tenant_quota()` (`018_m07_dynamic_customization_engine.sql`) from reserved status to full transactional enforcement anchored against actual counts in `sv_data.custom_object_definition` and `sv_data.custom_field_definition` (and `subscription_plan.max_custom_objects` / `max_custom_fields`, defaulting gracefully if unseeded in existing plans).
- `api_requests`, `file_storage_mb`, and `automation_executions` remain reserved (`0A000 RESERVED_QUOTA_METRIC`) until their runtime modules ship.
- All metadata mutations require **MFA (`aal2`)**, `CORE_ADMIN` (`admin.customization` / `admin.access`), active subscription, active license, and fail closed on invalid expressions or unauthorized scopes.
