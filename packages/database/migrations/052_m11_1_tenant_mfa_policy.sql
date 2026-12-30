-- M11.1: Platform-controllable tenant MFA policy (default-ON for onboarded tenants, toggleable by Platform Admin or Client Admin)
-- Preserves sv_platform_api isolation from sv_data tables while allowing sv_tenant_api read access via existing SELECT grant.

ALTER TABLE sv_control.tenant_settings
  ADD COLUMN IF NOT EXISTS mfa_required_for_all boolean,
  ADD COLUMN IF NOT EXISTS mfa_policy_updated_at timestamptz;
