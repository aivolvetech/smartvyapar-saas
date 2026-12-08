# Subscription Engine — Smart Vyapar RDMS (M05)

## Billing Cycles & Lifecycle States
- **Billing Cycles (`sv_control.subscription.billing_cycle`)**: `MONTHLY`, `QUARTERLY`, `ANNUAL`, `CUSTOM`.
- **Lifecycle States**: `TRIAL`, `ACTIVE`, `GRACE_PERIOD`, `PAST_DUE`, `SUSPENDED`, `EXPIRED`, `CANCELLED`.
- **History (`sv_control.subscription_history`)**: Records `CREATED`, `RENEWED`, `UPGRADED`, `DOWNGRADED`, `SUSPENDED`, `CANCELLED`, `EXPIRED`, `GRACE_ENTERED`.

## Governance Boundary
- Client Administrators (`sv_tenant_api`) have read-only access to `sv_control.subscription` and submit `sv_control.upgrade_request` rows for platform review.
- Only Platform Operators (`BILLING_ADMIN` / `SUPER_ADMIN` with `aal2` MFA) can renew, upgrade, downgrade, or change subscription status.
