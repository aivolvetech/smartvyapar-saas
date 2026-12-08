# Tenant Lifecycle — Smart Vyapar RDMS (M04)

## Validated State Machine (`isValidTenantTransition`)
- `TRIAL` → `ACTIVE` | `SUSPENDED` | `EXPIRED` | `ARCHIVED`
- `ACTIVE` → `SUSPENDED` | `EXPIRED` | `ARCHIVED`
- `SUSPENDED` → `ACTIVE` | `ARCHIVED`
- `EXPIRED` → `ACTIVE` | `SUSPENDED` | `ARCHIVED`
- `ARCHIVED` → *(terminal state — prevents accidental permanent deletion of customer records)*

Every transition via `PATCH /v1/platform/tenants/:id/status` requires `aal2` MFA, a written `reason`, records `tenant_status_history`, and logs `before_state`/`after_state` in `sv_control.audit`.
