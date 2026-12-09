-- Smart Vyapar RDMS — M05.3 Tenant Onboarding RLS Closure
-- Execute as migration owner (sv_migrator). Never modifies applied checksums 000..012.
-- Restores SECURITY DEFINER insert capability for provision_initial_organization
-- and platform operator invitation creation during atomic 7-step onboarding.

BEGIN;

DROP POLICY IF EXISTS org_definer_insert ON sv_data.organization;
CREATE POLICY org_definer_insert ON sv_data.organization
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

DROP POLICY IF EXISTS org_settings_definer_insert ON sv_data.organization_settings;
CREATE POLICY org_settings_definer_insert ON sv_data.organization_settings
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

DROP POLICY IF EXISTS platform_invitation_insert ON sv_auth.user_invitation;
CREATE POLICY platform_invitation_insert ON sv_auth.user_invitation
  FOR INSERT TO sv_platform_api WITH CHECK (true);

COMMIT;
