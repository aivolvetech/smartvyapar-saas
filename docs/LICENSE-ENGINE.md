# License & Entitlement Engine (M04)

## Implemented
- **Subscription Plans (`sv_control.subscription_plan`)**: Starter, Professional, Enterprise, Custom (configurable seats, org/branch/warehouse limits, storage, API RPM, trial days, pricing in minor units).
- **License Capacity (`sv_control.license` & `license_assignment`)**: `pg_advisory_xact_lock` prevents concurrent seat assignments from exceeding purchased capacity and blocks capacity reductions below active assignments (`409 Conflict`).
- **Audit**: Every license and plan change is logged in `sv_control.audit`.

## Planned (M05+)
- Automated billing, payment gateway webhooks, and scheduled license expiry transitions.
