# Secure Tenant Onboarding — Smart Vyapar RDMS (M04)

## 7-Step Wizard & Atomic Provisioning
1. Company Information
2. Subscription Plan Selection
3. User License Configuration
4. Feature & Module Selection
5. Primary Organization Configuration
6. Initial Administrator Invitation
7. Review & Confirmation

## Atomicity & Idempotency (`POST /v1/platform/tenants/onboard`)
- Protected by `idempotencyKey` (`sv_control.onboarding_job` `FOR UPDATE` lock) so retries never create duplicate tenants.
- Atomically creates `tenant`, `tenant_settings`, `subscription`, `license`, `entitlement` rows, initial `sv_data.organization` (via `provision_initial_organization`), `sv_auth.user_invitation`, `onboarding_job`, and `audit` inside a single `BEGIN ... COMMIT` transaction.
- External email delivery is queued post-commit via `onboarding_job` (`email_status = 'PENDING'`).
