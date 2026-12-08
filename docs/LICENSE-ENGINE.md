# License & Entitlement Engine

## Implemented (Milestone 01)
- **License States (`sv_control.license`)**:
  - `ACTIVE`: Full read/write access within seat limits and expiry.
  - `READ_ONLY`: Read-only access allowed; writes return `DENIED_READ_ONLY` (`403`).
  - `SUSPENDED` / Expired: All tenant access denied (`DENIED_LICENSE`).
- **Seat Enforcement**:
  - `PATCH /v1/platform/tenants/:id/license` acquires a tenant transaction advisory lock (`pg_advisory_xact_lock`) and rejects seat reductions below currently active memberships (`409 Conflict`).
- **Feature Entitlements (`sv_control.feature_catalog` & `sv_control.entitlement`)**:
  - Catalog seeds: `sales`, `purchase`, `inventory`, `banking`, `reports`, `advanced_schemes`.
  - Features are deny-by-default unless explicitly enabled for the tenant.

## Planned (Future Milestones)
- Subscription plans, billing cycles, grace periods, and automated expiry transitions.
- Seat assignment/revocation APIs sharing the exact same tenant advisory lock.
- Add-on / custom module entitlements per client.
