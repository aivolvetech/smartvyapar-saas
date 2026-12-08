# Platform Admin Architecture — Smart Vyapar RDMS (M04)

## Control-Plane Isolation
- **Frontend**: `apps/platform-admin` (`http://127.0.0.1:5174`) — 12-section control center (Overview, Tenants, Subscriptions, License Management, Plans, Feature Management, Platform Operators, Audit Logs, System Health, Usage Monitoring, Support Center, Platform Settings).
- **Backend**: `PlatformController` & `PlatformGovernanceController` (`/v1/platform/*`), backed by the restricted `sv_platform_api` database role.
- **Zero Business Data Access**: `sv_platform_api` has `REVOKE ALL ON SCHEMA sv_data`. Initial organization provisioning during onboarding uses a narrow `SECURITY DEFINER` function (`sv_control.provision_initial_organization`) with `SET search_path = pg_catalog`.
