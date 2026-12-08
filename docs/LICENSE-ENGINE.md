# License & Entitlement Engine (M05)

## Implemented
- **Configurable License Types (`sv_control.license_type`)**: `full_business_user`, `sales_user`, `inventory_user`, `accounting_user`, `pos_user`, `read_only_user`, `api_integration_user`, `custom_license` (configurable modules, permission caps, validity, capacity, and API/Desktop/Mobile flags).
- **Atomic Seat Assignment, Revocation & Transfer**: `POST /v1/tenants/:id/licenses/assign`, `/revoke`, `/transfer` acquire `pg_advisory_xact_lock`, prevent capacity overflow (`409 Conflict`), and log `sv_control.license_history`.
- **Quota Tracking (`sv_control.tenant_quota_usage`)**: Supports `active_users`, `organizations`, `branches`, `warehouses`, `custom_objects`, `custom_fields`, `api_requests`, `file_storage_mb`, `automation_executions`.

## Planned (M05+)
- Automated billing, payment gateway webhooks, and scheduled license expiry transitions.
