# 14. Platform Super Admin Guide

## Platform Operator Portal (`apps/platform-admin`)
AIVOLVE Tech Platform Operators use the Platform Admin portal (`aal2` MFA enforced) to manage multi-tenant SaaS operations without ever accessing customer `sv_data` business tables:
- **Overview & Health:** Monitor active tenants, subscriptions, and API readiness.
- **Tenants:** Create new customer companies, inspect tenant lifecycle (`TRIAL`, `ACTIVE`, `SUSPENDED`), and send/resend/revoke primary admin invitations.
- **Subscriptions & Licenses:** Manage subscription plans, license type allocations, and capacity pools.
- **Feature Flags & Audit History:** Control tenant feature entitlements and review immutable platform audit logs.

![Platform Admin Login](screenshots/01-platform-admin-login.png)
![Platform Admin Overview](screenshots/02-platform-admin-overview.png)
![Platform Admin Tenants](screenshots/03-platform-admin-tenants.png)
![Platform Admin Subscriptions](screenshots/04-platform-admin-subscriptions.png)
