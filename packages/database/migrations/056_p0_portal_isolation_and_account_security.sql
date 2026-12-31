-- 056_p0_portal_isolation_and_account_security.sql
-- Reconciles P0 portal session isolation (from PR #34) cleanly as additive migration 056,
-- adds per-tenant personal MFA preferences without destroying shared TOTP secrets,
-- and adds Enterprise Account Takeover Protection & Security Control Center tables.

-- 1. P0 Portal Isolation: portalScope on Better Auth sessions + active platform operator lookup
ALTER TABLE sv_auth.ba_session
  ADD COLUMN IF NOT EXISTS "portalScope" text NOT NULL DEFAULT 'CLIENT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ba_session_portal_scope_check'
      AND conrelid = 'sv_auth.ba_session'::regclass
  ) THEN
    ALTER TABLE sv_auth.ba_session
      ADD CONSTRAINT ba_session_portal_scope_check
      CHECK ("portalScope" IN ('CLIENT', 'PLATFORM'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ba_session_user_portal_idx
  ON sv_auth.ba_session ("userId", "portalScope");

CREATE OR REPLACE FUNCTION sv_control.get_active_platform_operator(
  p_user_id uuid
) RETURNS TABLE(user_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT o.user_id, o.role::text
  FROM sv_control.operator o
  WHERE p_user_id IS NOT NULL
    AND o.user_id = p_user_id
    AND o.active = true
    AND o.role IN (
      'SUPER_ADMIN',
      'PLATFORM_ADMIN',
      'BILLING_ADMIN',
      'SUPPORT_ADMIN',
      'SECURITY_AUDITOR',
      'READ_ONLY'
    )
    AND sv_auth.is_user_active(o.user_id);
$$;

REVOKE ALL ON FUNCTION sv_control.get_active_platform_operator(uuid)
  FROM PUBLIC, sv_tenant_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.get_active_platform_operator(uuid)
  TO sv_auth_api, sv_platform_api;

-- 2. Per-tenant personal MFA preference (supports multi-tenant memberships without deleting shared TOTP secrets)
CREATE TABLE IF NOT EXISTS sv_data.user_mfa_preference (
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  mfa_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (tenant_id, user_id)
);

ALTER TABLE sv_data.user_mfa_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.user_mfa_preference FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_mfa_preference_tenant_isolation ON sv_data.user_mfa_preference;
CREATE POLICY user_mfa_preference_tenant_isolation ON sv_data.user_mfa_preference
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

REVOKE ALL ON sv_data.user_mfa_preference FROM PUBLIC, sv_platform_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE ON sv_data.user_mfa_preference TO sv_tenant_api;

-- Narrow CURRENT_USER read policies so SECURITY DEFINER helpers can check operator and tenant MFA policies across FORCE RLS
DROP POLICY IF EXISTS operator_definer_select ON sv_control.operator;
CREATE POLICY operator_definer_select ON sv_control.operator
  FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS tenant_settings_definer_select ON sv_control.tenant_settings;
CREATE POLICY tenant_settings_definer_select ON sv_control.tenant_settings
  FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS system_settings_definer_select ON sv_data.system_settings;
CREATE POLICY system_settings_definer_select ON sv_data.system_settings
  FOR SELECT TO CURRENT_USER USING (true);

-- Check whether any OTHER active REQUIRED tenant or active platform operator assignment relies on a user's shared TOTP factor
CREATE OR REPLACE FUNCTION sv_control.user_requires_shared_mfa_elsewhere(
  p_user_id uuid,
  p_exclude_tenant_id uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, sv_control, sv_data
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM sv_control.operator o
    WHERE o.user_id = p_user_id
      AND o.active = true
  )
  OR EXISTS (
    SELECT 1
    FROM sv_control.membership m
    JOIN sv_control.tenant t ON t.id = m.tenant_id
    LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = m.tenant_id
    LEFT JOIN sv_data.system_settings ss ON ss.tenant_id = m.tenant_id
    WHERE m.user_id = p_user_id
      AND m.active = true
      AND t.status IN ('ACTIVE', 'TRIAL')
      AND (p_exclude_tenant_id IS NULL OR m.tenant_id <> p_exclude_tenant_id)
      AND COALESCE(
        CASE
          WHEN ts.mfa_policy IS NOT NULL
           AND ts.mfa_policy_updated_at IS NOT NULL
           AND (ss.updated_at IS NULL OR ts.mfa_policy_updated_at >= ss.updated_at)
            THEN ts.mfa_policy
          WHEN ss.mfa_policy IS NOT NULL THEN ss.mfa_policy
          WHEN COALESCE(ss.mfa_required_for_all, false) THEN 'REQUIRED'
          ELSE COALESCE(ts.mfa_policy, 'OPTIONAL')
        END,
        'OPTIONAL'
      ) = 'REQUIRED'
  );
$$;

REVOKE ALL ON FUNCTION sv_control.user_requires_shared_mfa_elsewhere(uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.user_requires_shared_mfa_elsewhere(uuid, uuid)
  TO sv_tenant_api, sv_auth_api;

-- 3. Enterprise Account Security Configuration (Control Plane)
CREATE TABLE IF NOT EXISTS sv_control.security_policy_config (
  scope_key text PRIMARY KEY,
  tenant_id uuid UNIQUE REFERENCES sv_control.tenant(id) ON DELETE CASCADE,
  max_failed_attempts integer NOT NULL DEFAULT 5 CHECK (max_failed_attempts BETWEEN 3 AND 20),
  lockout_duration_minutes integer NOT NULL DEFAULT 15 CHECK (lockout_duration_minutes BETWEEN 1 AND 1440),
  progressive_delay_ms integer NOT NULL DEFAULT 400 CHECK (progressive_delay_ms BETWEEN 0 AND 5000),
  suspicious_failure_threshold integer NOT NULL DEFAULT 3 CHECK (suspicious_failure_threshold BETWEEN 2 AND 20),
  new_device_alert_enabled boolean NOT NULL DEFAULT true,
  suspicious_alert_enabled boolean NOT NULL DEFAULT true,
  password_min_length integer NOT NULL DEFAULT 12 CHECK (password_min_length BETWEEN 10 AND 64),
  block_compromised_passwords boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

INSERT INTO sv_control.security_policy_config (scope_key, tenant_id)
VALUES ('global', NULL)
ON CONFLICT (scope_key) DO NOTHING;

ALTER TABLE sv_control.security_policy_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.security_policy_config FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS security_policy_config_read ON sv_control.security_policy_config;
CREATE POLICY security_policy_config_read ON sv_control.security_policy_config
  FOR SELECT TO sv_platform_api, sv_auth_api, sv_tenant_api
  USING (true);

DROP POLICY IF EXISTS security_policy_config_platform_write ON sv_control.security_policy_config;
CREATE POLICY security_policy_config_platform_write ON sv_control.security_policy_config
  FOR ALL TO sv_platform_api
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON sv_control.security_policy_config FROM PUBLIC, sv_worker_api;
GRANT SELECT ON sv_control.security_policy_config TO sv_auth_api, sv_tenant_api;
GRANT SELECT, INSERT, UPDATE ON sv_control.security_policy_config TO sv_platform_api;

-- 4. Account Takeover Protection tables (sv_auth)
CREATE TABLE IF NOT EXISTS sv_auth.login_attempt_throttle (
  throttle_key text PRIMARY KEY,
  email_hash text NOT NULL,
  failed_count integer NOT NULL DEFAULT 0,
  first_failed_at timestamptz NOT NULL DEFAULT now(),
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_auth.known_user_device (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  device_fingerprint_hash text NOT NULL,
  device_label text NOT NULL,
  user_agent text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_fingerprint_hash)
);

CREATE TABLE IF NOT EXISTS sv_auth.security_alert (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid,
  user_id uuid NOT NULL,
  email text NOT NULL DEFAULT '',
  alert_type text NOT NULL CHECK (
    alert_type IN (
      'NEW_DEVICE_LOGIN',
      'SUSPICIOUS_ACTIVITY',
      'REPEATED_AUTH_FAILURES',
      'PASSWORD_CHANGED',
      'MFA_PREFERENCE_CHANGED',
      'MFA_DISABLED',
      'MFA_POLICY_CHANGED',
      'SESSION_REVOKED',
      'ACCOUNT_SUSPENDED',
      'ACCOUNT_RECOVERED'
    )
  ),
  severity text NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  title text NOT NULL,
  summary text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  email_notification_sent boolean NOT NULL DEFAULT false,
  acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS known_user_device_user_idx ON sv_auth.known_user_device(user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS security_alert_user_idx ON sv_auth.security_alert(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS security_alert_created_idx ON sv_auth.security_alert(created_at DESC);

ALTER TABLE sv_auth.login_attempt_throttle ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.login_attempt_throttle FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.known_user_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.known_user_device FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.security_alert ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.security_alert FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS login_attempt_throttle_auth_api ON sv_auth.login_attempt_throttle;
CREATE POLICY login_attempt_throttle_auth_api ON sv_auth.login_attempt_throttle
  FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS known_user_device_auth_api ON sv_auth.known_user_device;
CREATE POLICY known_user_device_auth_api ON sv_auth.known_user_device
  FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS security_alert_auth_api ON sv_auth.security_alert;
CREATE POLICY security_alert_auth_api ON sv_auth.security_alert
  FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

REVOKE ALL ON sv_auth.login_attempt_throttle, sv_auth.known_user_device, sv_auth.security_alert
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_auth.login_attempt_throttle TO sv_auth_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_auth.known_user_device TO sv_auth_api;
GRANT SELECT, INSERT, UPDATE ON sv_auth.security_alert TO sv_auth_api;

-- Extend sv_auth.auth_event event_type CHECK for security lifecycle events
ALTER TABLE sv_auth.auth_event
  DROP CONSTRAINT IF EXISTS auth_event_event_type_check;
ALTER TABLE sv_auth.auth_event
  ADD CONSTRAINT auth_event_event_type_check
  CHECK (
    event_type IN (
      'LOGIN_SUCCESS',
      'LOGIN_FAILED',
      'MFA_VERIFIED',
      'MFA_ENROLLED',
      'MFA_DISABLED',
      'SESSION_REVOKED',
      'PASSWORD_CHANGED',
      'NEW_DEVICE_LOGIN',
      'SUSPICIOUS_LOGIN_DETECTED',
      'LOGIN_LOCKED',
      'ACCOUNT_SUSPENDED',
      'ACCOUNT_RECOVERED'
    )
  );
