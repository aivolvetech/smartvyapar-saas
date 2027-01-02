# Tenant Structure Lifecycle Checkpoint

## Implemented

The Client Administration structure module now exposes safe lifecycle operations for Organizations, Branches, Warehouses and Departments through the existing `CORE_ADMIN` / `admin.organization` authorization path:

- Organizations: existing activate/deactivate plus dependency-guarded delete.
- Branches: existing activate/deactivate plus dependency-guarded delete.
- Warehouses: existing activate/deactivate plus dependency-guarded delete.
- Departments: update/deactivate and delete.

The Client Portal binds these APIs to the existing shared object lists with explicit confirmation and refresh behavior. Deletion is attempted inside a savepoint and database foreign-key failures are translated into a safe "deactivate instead" error. Quota accounting is decremented only after a successful delete of an active Organization, Branch or Warehouse.

## Security and data policy

All operations retain tenant scope, organization scope where applicable, centralized permissions, session MFA and subscription/licensing enforcement. No platform access, cross-tenant access or cascade deletion was added. Referenced records remain protected by foreign keys and are not deleted or rewritten.

## Contracts

| Method | Route | State |
| --- | --- | --- |
| `DELETE` | `/v1/tenants/:id/organizations/:orgId` | Deletes only if no dependent tenant records remain. |
| `DELETE` | `/v1/tenants/:id/branches/:branchId` | Deletes only if no dependent records remain. |
| `PATCH` | `/v1/tenants/:id/departments/:departmentId` | Updates name or active state. |
| `DELETE` | `/v1/tenants/:id/departments/:departmentId` | Deletes the department subject to FK protection. |
| `DELETE` | `/v1/tenants/:id/warehouses/:warehouseId` | Deletes only if no dependent records remain. |

## Verification

- Focused lifecycle and structure tests: 4/4 passed.
- Client and API typechecks: passed.
- Full PostgreSQL and authenticated Chromium acceptance: pending authorized isolated environments.
