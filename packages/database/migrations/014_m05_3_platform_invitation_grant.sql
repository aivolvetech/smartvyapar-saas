-- Smart Vyapar RDMS — M05.3 Platform Invitation Onboarding Schema Grant Closure
-- Execute as migration owner (sv_migrator). Never modifies applied checksums 000..013.

BEGIN;

GRANT USAGE ON SCHEMA sv_auth TO sv_platform_api;
GRANT SELECT (id) ON sv_auth.user_invitation TO sv_platform_api;

DROP POLICY IF EXISTS platform_invitation_select ON sv_auth.user_invitation;
CREATE POLICY platform_invitation_select ON sv_auth.user_invitation
  FOR SELECT TO sv_platform_api USING (true);

COMMIT;
