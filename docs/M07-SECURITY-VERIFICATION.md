# M07 Security Verification Report (Including Phase 0 M06 Security Closure)

**Product**: Smart Vyapar RDMS  
**Company**: AIVOLVE Tech  
**Branch**: `feature/enterprise-saas-foundation`  
**Date**: 2026-12-09  

---

## 1. Phase 0 — Targeted M06 Security Closure (`017_m07_phase0_security_closure.sql`)

| Finding | Remediation | Verified Evidence |
|---|---|---|
| `NULL` actor role in `sv_control.update_tenant_member_role()` | Explicitly rejects `NOT FOUND`, `v_actor_role IS NULL`, or invalid actor/target role (`SQLSTATE 42501`) | Live DB test in `tests/m06-admin-security.test.mjs` (`2/2 passed`) |
| Global Better Auth sessions visible/revocable across tenants or platform operators | Added `sv_control.tenant_session_revocation` (`FORCE RLS`), filtered session/event queries to tenant membership, blocked operator session revocation (`PLATFORM_OPERATOR_SESSION_PROTECTED` -> `403`) | Live multi-tenant & operator isolation tests in `tests/m06-admin-security.test.mjs` |
| Stored `mfa_required_for_all` & `session_timeout_minutes` not enforced at runtime | Enforced in `verifyTenantContext()` (`apps/api/src/common/tenant-guard.helper.ts`) returning `403` (`aal !== 'aal2'`) and `401` on stale sessions | Live API enforcement assertions in `tests/m06-admin-security.test.mjs` |
| Profile / delegation escalation & read-only license bypass | Enforced bounded delegation (`canDelegate`), `OWNER`-only target check, branch/warehouse membership check, and read-only profile compatibility in `OrganizationController` & `AccessController` | Live privilege escalation assertions (`403` / `400`) in `tests/m06-admin-security.test.mjs` |

---

## 2. M07 Dynamic Customization Security Controls (`018_m07_dynamic_customization_engine.sql`)

1. **Zero Arbitrary SQL / Dynamic DDL / JS `eval`**:
   - Custom objects and records live in Hybrid Relational + JSONB schema (`sv_data.dynamic_record`) with GIN index (`dynamic_record_data_gin_idx`).
   - Declarative validation rules use strict discriminated JSON ASTs validated by `validateRuleExpressionAst()` (`packages/authorization/src/customization.ts`), blocking `eval`, `Function`, `__proto__`, `constructor`, SQL injection tokens, and nesting depth > 6.
   - List view & ad-hoc filtering/sorting in `DynamicRecordsController` parameterizes all field keys and literal values via PostgreSQL bind parameters.
2. **PostgreSQL `FORCE ROW LEVEL SECURITY` & Restricted Roles**:
   - All 13 M07 tables under `sv_data` have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` enforced via `current_tenant_id()`.
   - `sv_platform_api` has no access to customer `sv_data` customization or record tables.
3. **Field-Level Security (FLS) & Object Permissions**:
   - Runtime bundle (`GET /runtime`), list queries (`GET /records`), single record (`GET /records/:recordId`), and history (`dynamic_record_history`) strip fields where `can_read = false`.
   - `filterField`, `sortField`, and `POST/PATCH /views` reject non-readable fields with `403 Forbidden` (blocking FLS side-channel probing).
   - `POST/PATCH /records` rejects writes to FLS-non-editable / `read_only` / `AUTO_NUMBER` fields (`403`), and Page Layout UI flags never override server FLS.
4. **Atomic Quotas (`custom_objects`, `custom_fields`) & Uniqueness**:
   - Replaced reserved status for `custom_objects` and `custom_fields` inside `sv_control.consume_tenant_quota()` with authoritative live-count enforcement; reserved metrics (`api_requests`, `file_storage_mb`, `automation_executions`) remain fail-closed (`0A000`).
   - Archiving an object/field releases its quota atomically only after `status = 'ARCHIVED'` update inside the transaction.
   - Unique fields use relational `sv_data.dynamic_record_unique_index` (`PRIMARY KEY`), mapping conflicts cleanly to HTTP `409`.
5. **Cross-Tenant & Record Type Isolation + Optimistic Concurrency**:
   - Lookup targets are verified on the server against `(tenant_id, lookup_object_id, id, archived = false)`.
   - Record types enforce profile allowlists (`403`) and server-side picklist overrides (`400`).
   - Record updates require matching `version` (`409` on concurrent stale modification).

---

## 3. Verification Summary

- **Secret Scan (`npm run security:secrets`)**: Passed (`0 findings`)
- **Dependency Audit (`npm audit --omit=dev --audit-level=high`)**: Passed (`0 vulnerabilities`)
- **Lint (`npm run lint`)**: Passed (`0 errors`)
- **Build & Typecheck (`npm run build` & `npm run typecheck`)**: Passed across all 9 workspaces
- **Prisma Validate (`npx --workspace=@sv/database prisma validate`)**: Valid
- **Unit Tests (`npm run test:unit`)**: **68/68 passed** (0 failed, 0 skipped)
- **Live Neon PostgreSQL & API E2E Integration Tests**: **18/18 passed** across targeted Neon runs (`db-integration` 6/6, `e2e-flows` 4/4, `m05-1-live-security` 2/2, `m05-2-security-closure` 3/3, `m06-admin-security` 2/2, `m07-customization-live` 1/1 including full Service Request persistence across API restart)
- **Browser Acceptance Tooling**: Blocked locally (`DevToolsActivePort=False; Playwright=False`)
