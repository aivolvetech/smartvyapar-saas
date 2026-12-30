-- 055_tenant_mfa_policy.sql
-- Authoritative tenant-scoped MFA policy (REQUIRED | OPTIONAL | DISABLED) + personal MFA disable audit support.
-- Preserves existing mfa_required_for_all = true tenants as REQUIRED and keeps sv_platform_api isolated from sv_data.

ALTER TABLE sv_control.tenant_settings
  ADD COLUMN IF NOT EXISTS mfa_required_for_all boolean,
  ADD COLUMN IF NOT EXISTS mfa_policy text NOT NULL DEFAULT 'OPTIONAL',
  ADD COLUMN IF NOT EXISTS mfa_policy_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_policy_updated_by uuid,
  ADD COLUMN IF NOT EXISTS mfa_policy_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'tenant_settings_mfa_policy_check'
      AND conrelid = 'sv_control.tenant_settings'::regclass
  ) THEN
    ALTER TABLE sv_control.tenant_settings
      ADD CONSTRAINT tenant_settings_mfa_policy_check
      CHECK (mfa_policy IN ('REQUIRED', 'OPTIONAL', 'DISABLED'));
  END IF;
END $$;

ALTER TABLE sv_data.system_settings
  ADD COLUMN IF NOT EXISTS mfa_policy text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'system_settings_mfa_policy_check'
      AND conrelid = 'sv_data.system_settings'::regclass
  ) THEN
    ALTER TABLE sv_data.system_settings
      ADD CONSTRAINT system_settings_mfa_policy_check
      CHECK (mfa_policy IS NULL OR mfa_policy IN ('REQUIRED', 'OPTIONAL', 'DISABLED'));
  END IF;
END $$;

-- Backfill legacy tenants that already enforced mfa_required_for_all = true so no existing tenant becomes less secure.
INSERT INTO sv_control.tenant_settings (tenant_id, mfa_required_for_all, mfa_policy)
SELECT ss.tenant_id, true, 'REQUIRED'
FROM sv_data.system_settings ss
WHERE ss.mfa_required_for_all = true
ON CONFLICT (tenant_id) DO UPDATE
SET mfa_policy = CASE
      WHEN sv_control.tenant_settings.mfa_policy_updated_at IS NULL THEN 'REQUIRED'
      ELSE sv_control.tenant_settings.mfa_policy
    END,
    mfa_required_for_all = CASE
      WHEN sv_control.tenant_settings.mfa_policy_updated_at IS NULL THEN true
      ELSE sv_control.tenant_settings.mfa_required_for_all
    END;

UPDATE sv_data.system_settings
SET mfa_policy = CASE
  WHEN mfa_required_for_all = true THEN 'REQUIRED'
  ELSE 'OPTIONAL'
END
WHERE mfa_policy IS NULL;

-- Extend sv_auth.auth_event event_type CHECK to include MFA_DISABLED.
ALTER TABLE sv_auth.auth_event
  DROP CONSTRAINT IF EXISTS auth_event_event_type_check;
ALTER TABLE sv_auth.auth_event
  ADD CONSTRAINT auth_event_event_type_check
  CHECK (event_type IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'MFA_VERIFIED', 'MFA_ENROLLED', 'MFA_DISABLED', 'SESSION_REVOKED'));

-- Least-privilege helper for sv_tenant_api to check whether a user has an active personal TOTP factor
-- without granting direct table access to sv_auth.ba_user or sv_auth.ba_two_factor.
CREATE OR REPLACE FUNCTION sv_auth.is_user_mfa_enrolled(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, sv_auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM sv_auth.ba_user u
    WHERE u.id = p_user_id::text
      AND COALESCE(u."twoFactorEnabled", false) = true
  )
  OR EXISTS (
    SELECT 1
    FROM sv_auth.ba_two_factor tf
    WHERE tf."userId" = p_user_id::text
  );
$$;

REVOKE ALL ON FUNCTION sv_auth.is_user_mfa_enrolled(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_auth.is_user_mfa_enrolled(uuid) TO sv_tenant_api, sv_auth_api;
