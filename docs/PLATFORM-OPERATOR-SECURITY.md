# Platform Operator Security — Smart Vyapar RDMS (M04)

## Granular Roles (`sv_control.operator.role`)
- `SUPER_ADMIN`: Full control plane, including operator management.
- `PLATFORM_ADMIN`: Tenant onboarding, lifecycle, and feature entitlements.
- `BILLING_ADMIN`: Subscription plans and license capacity.
- `SUPPORT_ADMIN`: Time-limited, metadata-only `support_session` creation.
- `SECURITY_AUDITOR`: Read-only access to audit logs, operators, and health.
- `READ_ONLY`: Read-only control-plane visibility.

## Controls
- Mandatory MFA (`aal2`) enforced by `verifyPlatformOperator()` on every `/v1/platform/*` route.
- Last active `SUPER_ADMIN` cannot be suspended or demoted (`409 Conflict`).
- Support access is time-limited, reason-required, and metadata-only (`METADATA_ONLY` / `DIAGNOSTICS`).
