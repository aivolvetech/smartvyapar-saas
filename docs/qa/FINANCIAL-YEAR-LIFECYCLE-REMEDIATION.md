# Financial Year Lifecycle Remediation

## Scope

Implemented the first CRUD/lifecycle checkpoint for tenant-owned Financial Years. The change is additive and does not modify or clean up existing FY26-27/FY2627 records.

## API contract

All routes are under `/v1/tenants/:tenantId` and require the existing `CORE_ADMIN` policy, `admin.organization` permission, tenant scope and administrative MFA/session controls:

| Method | Route | Behavior |
| --- | --- | --- |
| `GET` | `/financial-years` | Lists scoped years with `OPEN`, `CLOSED` or `LOCKED` status. |
| `POST` | `/financial-years` | Creates a year; schema and overlap trigger reject invalid ranges. |
| `PATCH` | `/financial-years/:id` | Edits an `OPEN` year. Date/organization changes are rejected after dependencies exist. |
| `POST` | `/financial-years/:id/close` | Controlled transition from `OPEN` to `CLOSED`; draft sales/purchase documents block closure. |
| `DELETE` | `/financial-years/:id` | Deletes only when no purchase, sales, inventory or accounting-period references exist. |

The frontend binds Edit, Close and Delete actions to the shared object list. Delete and close require explicit confirmation; server dependency validation remains authoritative. Dates are displayed using an `en-IN` human-readable format while submitted values remain ISO dates.

## Safety rules

- Migration `057_financial_year_lifecycle.sql` adds a trigger preventing new overlapping date ranges per tenant and organization. It intentionally does not rewrite or automatically resolve legacy overlaps.
- Posted or referenced history is never deleted. The API reports a clear dependency error.
- Closed and locked years are not editable. Close is one-way in this checkpoint; reopening requires a separately approved accounting-period policy.
- Purchase Order selection already requires exactly one `OPEN` year covering the purchase date and uses `FOR SHARE`; the focused regression protects that behavior.

## Verification

- Focused lifecycle tests: 3/3 passed.
- Client and API typechecks: passed.
- Authenticated live PostgreSQL/browser acceptance: pending authorized isolated QA credentials and database environment; no live result is claimed.
