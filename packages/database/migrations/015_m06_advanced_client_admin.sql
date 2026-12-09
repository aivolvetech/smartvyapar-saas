-- Smart Vyapar RDMS — M06 Advanced Client Administration & Security Center
-- Execute as migration owner (sv_migrator). Additive upgrade on 000..014.
-- NEVER modifies checksums of previously applied migrations 000..014.

BEGIN;

-- 1. Extend Permission Catalog for Security Center & Company Administration
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('admin.security', 'admin', 'ADMIN', 'Inspect tenant login history, active sessions, audit logs, and revoke sessions'),
  ('admin.company', 'admin', 'ADMIN', 'Manage company legal profile, GSTIN, regional formats, and numbering settings'),
  ('reports.read', 'reports', 'READ', 'View authorized business reports and analytics workspace')
ON CONFLICT (code) DO NOTHING;

-- Backfill new core admin permissions onto existing active OWNER/ADMIN memberships
UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(grants || ARRAY['admin.security', 'admin.company']) AS g
  )
)
WHERE active = true
  AND role IN ('OWNER', 'ADMIN');

-- 2. Extend accept_tenant_invitation so newly onboarded OWNER/ADMIN receive M06 admin permissions
CREATE OR REPLACE FUNCTION sv_control.accept_tenant_invitation(
  p_token_hash text,
  p_display_name text
) RETURNS TABLE(tenant_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_req_user uuid;
  v_inv_id uuid;
  v_tenant_id uuid;
  v_email text;
  v_role text;
  v_status text;
  v_expires_at timestamptz;
  v_consumed_at timestamptz;
  v_license_expires_at timestamptz;
  v_license_type_id uuid;
  v_default_validity_days int;
  v_allocated_seats int;
  v_type_used bigint;
  v_resolved_expiry timestamptz;
  v_grants text[];
BEGIN
  v_req_user := sv_control.request_user();
  IF v_req_user IS NULL OR p_token_hash IS NULL OR length(trim(p_token_hash)) = 0 THEN
    RAISE EXCEPTION 'INVITATION_ACCEPT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT ui.id, ui.tenant_id, ui.email, ui.role, ui.status, ui.expires_at, ui.quota_consumed_at
    INTO v_inv_id, v_tenant_id, v_email, v_role, v_status, v_expires_at, v_consumed_at
  FROM sv_auth.user_invitation ui
  WHERE ui.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND OR v_status <> 'PENDING' OR v_expires_at <= now() THEN
    RAISE EXCEPTION 'VALID_PENDING_INVITATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_QUOTA_ALREADY_CONSUMED' USING ERRCODE = '42501';
  END IF;

  PERFORM * FROM sv_control.consume_invitation_seat_quota(v_tenant_id, v_inv_id);

  SELECT l.expires_at, l.license_type_id, lt.default_validity_days
    INTO v_license_expires_at, v_license_type_id, v_default_validity_days
  FROM sv_control.license l
  JOIN sv_control.license_type lt ON lt.id = l.license_type_id AND lt.active = true
  WHERE l.tenant_id = v_tenant_id
    AND l.status = 'ACTIVE'
    AND l.expires_at > now();

  IF v_license_type_id IS NULL THEN
    RAISE EXCEPTION 'ACTIVE_LICENSE_TYPE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT tla.allocated_seats INTO v_allocated_seats
  FROM sv_control.tenant_license_allocation tla
  WHERE tla.tenant_id = v_tenant_id
    AND tla.license_type_id = v_license_type_id
    AND tla.active = true;

  IF v_allocated_seats IS NOT NULL THEN
    v_type_used := (
      SELECT count(*)::bigint
      FROM sv_control.license_assignment la
      WHERE la.tenant_id = v_tenant_id
        AND la.license_type_id = v_license_type_id
        AND la.status = 'ACTIVE'
        AND (la.expires_at IS NULL OR la.expires_at > now())
    );
    IF v_type_used + 1 > v_allocated_seats THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED:license_type:%:%', v_type_used, v_allocated_seats USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_resolved_expiry := LEAST(
    v_license_expires_at,
    now() + pg_catalog.make_interval(days => COALESCE(v_default_validity_days, 365))
  );

  v_grants := CASE
    WHEN v_role IN ('OWNER', 'ADMIN') THEN
      ARRAY[
        'core.context.read',
        'core.preference.write',
        'admin.users',
        'admin.organization',
        'admin.access',
        'admin.licensing',
        'admin.subscription',
        'admin.security',
        'admin.company'
      ]
    ELSE
      ARRAY['core.context.read', 'core.preference.write']
  END;

  INSERT INTO sv_auth.user (id, email, display_name, status)
  VALUES (v_req_user, lower(v_email), trim(COALESCE(NULLIF(p_display_name, ''), split_part(v_email, '@', 1))), 'ACTIVE')
  ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name;

  INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
  VALUES (v_tenant_id, v_req_user, true, v_role, v_grants)
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET active = true, role = excluded.role, grants = excluded.grants;

  INSERT INTO sv_control.license_assignment (
    tenant_id, user_id, status, license_type_id, expires_at, assigned_by
  )
  VALUES (
    v_tenant_id, v_req_user, 'ACTIVE', v_license_type_id, v_resolved_expiry, v_req_user
  );

  INSERT INTO sv_control.license_history (
    tenant_id, user_id, license_type_id, action, actor, reason
  )
  VALUES (
    v_tenant_id, v_req_user, v_license_type_id, 'ASSIGNED', v_req_user, 'Invitation accepted onboarding'
  );

  UPDATE sv_auth.user_invitation
  SET status = 'ACCEPTED'
  WHERE id = v_inv_id;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    v_tenant_id,
    v_req_user,
    'INVITATION_ACCEPTED',
    'user_invitation',
    v_inv_id::text,
    pg_catalog.jsonb_build_object('role', v_role)
  );

  RETURN QUERY SELECT v_tenant_id, v_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.accept_tenant_invitation(text, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.accept_tenant_invitation(text, text) TO sv_tenant_api;

-- 3. Extend RBAC Profile, Role, and Permission Set Tables
ALTER TABLE sv_data.profile
  ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowed_modules text[] NOT NULL DEFAULT '{}';

ALTER TABLE sv_data.role
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

ALTER TABLE sv_data.permission_set
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

-- 4. Company & Extended Organization Settings Tables (Strictly Tenant-Owned sv_data)
ALTER TABLE sv_data.organization
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS address_json jsonb NOT NULL DEFAULT '{}';

ALTER TABLE sv_data.branch
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS address_json jsonb NOT NULL DEFAULT '{}';

ALTER TABLE sv_data.warehouse
  ADD COLUMN IF NOT EXISTS address_json jsonb NOT NULL DEFAULT '{}';

ALTER TABLE sv_data.system_settings
  ADD COLUMN IF NOT EXISTS time_format text NOT NULL DEFAULT '24h',
  ADD COLUMN IF NOT EXISTS default_locale text NOT NULL DEFAULT 'en-IN',
  ADD COLUMN IF NOT EXISTS session_timeout_minutes integer NOT NULL DEFAULT 720
    CHECK (session_timeout_minutes BETWEEN 15 AND 1440),
  ADD COLUMN IF NOT EXISTS mfa_required_for_all boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS sv_data.company_profile (
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id),
  legal_name text NOT NULL DEFAULT '',
  display_name text NOT NULL DEFAULT '',
  logo_url text,
  gstin text,
  tax_id text,
  email text,
  phone text,
  website text,
  billing_address_json jsonb NOT NULL DEFAULT '{}',
  shipping_address_json jsonb NOT NULL DEFAULT '{}',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  locale text NOT NULL DEFAULT 'en-IN',
  currency_code char(3) NOT NULL DEFAULT 'INR',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sv_data.company_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.company_profile FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON sv_data.company_profile;
CREATE POLICY tenant_isolation ON sv_data.company_profile
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = company_profile.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = company_profile.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS company_profile_definer_all ON sv_data.company_profile;
CREATE POLICY company_profile_definer_all ON sv_data.company_profile
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.company_profile TO sv_tenant_api;

INSERT INTO sv_data.company_profile (
  tenant_id, legal_name, display_name, email, phone, timezone, currency_code
)
SELECT
  t.id,
  COALESCE(NULLIF(t.company_name, ''), t.name),
  t.name,
  t.contact_email,
  t.contact_phone,
  COALESCE(ts.timezone, 'Asia/Kolkata'),
  COALESCE(ts.currency_code, 'INR')
FROM sv_control.tenant t
LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = t.id
ON CONFLICT (tenant_id) DO NOTHING;

-- 5. Security Events & Tenant-Scoped Audit / Session Introspection
CREATE TABLE IF NOT EXISTS sv_auth.auth_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  email text NOT NULL DEFAULT '',
  event_type text NOT NULL CHECK (
    event_type IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'MFA_VERIFIED', 'MFA_ENROLLED', 'SESSION_REVOKED')
  ),
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_event_created_idx ON sv_auth.auth_event(created_at DESC);
CREATE INDEX IF NOT EXISTS auth_event_email_idx ON sv_auth.auth_event(lower(email), created_at DESC);

ALTER TABLE sv_auth.auth_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.auth_event FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS auth_event_auth_api ON sv_auth.auth_event;
CREATE POLICY auth_event_auth_api ON sv_auth.auth_event
  FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS auth_event_definer_select ON sv_auth.auth_event;
CREATE POLICY auth_event_definer_select ON sv_auth.auth_event
  FOR SELECT TO CURRENT_USER USING (true);

GRANT SELECT, INSERT ON sv_auth.auth_event TO sv_auth_api;

-- Allow tenant admins to read ONLY their own tenant audit records (remains append-only)
GRANT SELECT ON sv_control.audit TO sv_tenant_api;
DROP POLICY IF EXISTS tenant_audit_select ON sv_control.audit;
CREATE POLICY tenant_audit_select ON sv_control.audit
  FOR SELECT TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.is_active_tenant_admin(audit.tenant_id, sv_control.request_user())
  );

-- Narrow CURRENT_USER policies for SECURITY DEFINER Security Center & Membership Role helpers
DROP POLICY IF EXISTS ba_session_definer_rw ON sv_auth.ba_session;
CREATE POLICY ba_session_definer_rw ON sv_auth.ba_session
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS ba_two_factor_definer_select ON sv_auth.ba_two_factor;
CREATE POLICY ba_two_factor_definer_select ON sv_auth.ba_two_factor
  FOR SELECT TO CURRENT_USER USING (true);

-- List active user sessions scoped strictly to current tenant members (never returns tokens/secrets)
CREATE OR REPLACE FUNCTION sv_control.list_tenant_security_sessions(
  p_tenant_id uuid
) RETURNS TABLE(
  session_id uuid,
  user_id uuid,
  email text,
  display_name text,
  aal text,
  mfa_verified_at timestamptz,
  mfa_enabled boolean,
  ip_address text,
  user_agent text,
  created_at timestamptz,
  expires_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid;
  v_req_user uuid;
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_control.is_active_tenant_admin(p_tenant_id, v_req_user) THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.id AS session_id,
    m.user_id,
    COALESCE(b.email, u.email, '') AS email,
    COALESCE(NULLIF(u.display_name, ''), b.name, '') AS display_name,
    COALESCE(s."aal", 'aal1') AS aal,
    s."mfaVerifiedAt" AS mfa_verified_at,
    COALESCE(b."twoFactorEnabled", false) AS mfa_enabled,
    s."ipAddress" AS ip_address,
    s."userAgent" AS user_agent,
    s."createdAt" AS created_at,
    s."expiresAt" AS expires_at
  FROM sv_control.membership m
  JOIN sv_auth.ba_session s ON s."userId" = m.user_id
  LEFT JOIN sv_auth.ba_user b ON b.id = m.user_id
  LEFT JOIN sv_auth.user u ON u.id = m.user_id
  WHERE m.tenant_id = p_tenant_id
    AND s."expiresAt" > now()
  ORDER BY s."createdAt" DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.list_tenant_security_sessions(uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.list_tenant_security_sessions(uuid) TO sv_tenant_api;

-- Revoke active session(s) for a user strictly belonging to the current tenant
CREATE OR REPLACE FUNCTION sv_control.revoke_tenant_user_session(
  p_tenant_id uuid,
  p_target_user_id uuid,
  p_session_id uuid DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid;
  v_req_user uuid;
  v_deleted integer := 0;
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR p_target_user_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_control.is_active_tenant_admin(p_tenant_id, v_req_user) THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = p_tenant_id AND m.user_id = p_target_user_id
  ) THEN
    RAISE EXCEPTION 'TARGET_NOT_TENANT_MEMBER' USING ERRCODE = '42501';
  END IF;

  DELETE FROM sv_auth.ba_session s
  WHERE s."userId" = p_target_user_id
    AND (p_session_id IS NULL OR s.id = p_session_id);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_req_user,
    'SESSION_REVOKED',
    'user_session',
    COALESCE(p_session_id::text, p_target_user_id::text),
    pg_catalog.jsonb_build_object('targetUserId', p_target_user_id, 'revokedCount', v_deleted)
  );

  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.revoke_tenant_user_session(uuid, uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.revoke_tenant_user_session(uuid, uuid, uuid) TO sv_tenant_api;

-- List authentication events scoped strictly to current tenant members/invitees
CREATE OR REPLACE FUNCTION sv_control.list_tenant_auth_events(
  p_tenant_id uuid
) RETURNS TABLE(
  id uuid,
  user_id uuid,
  email text,
  event_type text,
  ip_address text,
  user_agent text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid;
  v_req_user uuid;
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT sv_control.is_active_tenant_admin(p_tenant_id, v_req_user) THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT ae.id, ae.user_id, ae.email, ae.event_type, ae.ip_address, ae.user_agent, ae.created_at
  FROM sv_auth.auth_event ae
  WHERE (
    ae.user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id AND m.user_id = ae.user_id
    )
  ) OR (
    ae.email <> ''
    AND (
      EXISTS (
        SELECT 1
        FROM sv_control.membership m
        JOIN sv_auth.user u ON u.id = m.user_id
        WHERE m.tenant_id = p_tenant_id AND lower(u.email) = lower(ae.email)
      )
      OR EXISTS (
        SELECT 1
        FROM sv_auth.user_invitation ui
        WHERE ui.tenant_id = p_tenant_id AND lower(ui.email) = lower(ae.email)
      )
    )
  )
  ORDER BY ae.created_at DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.list_tenant_auth_events(uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.list_tenant_auth_events(uuid) TO sv_tenant_api;

-- Update tenant member role safely with anti-self-escalation and last-OWNER protection
CREATE OR REPLACE FUNCTION sv_control.update_tenant_member_role(
  p_tenant_id uuid,
  p_target_user_id uuid,
  p_new_role text
) RETURNS TABLE(user_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid;
  v_req_user uuid;
  v_actor_role text;
  v_target_role text;
  v_owner_count integer;
  v_new_grants text[];
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR p_target_user_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_new_role NOT IN ('OWNER', 'ADMIN', 'OPERATOR') THEN
    RAISE EXCEPTION 'INVALID_TENANT_ROLE' USING ERRCODE = '22023';
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_target_user_id = v_req_user THEN
    RAISE EXCEPTION 'SELF_ROLE_CHANGE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_actor_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id AND m.user_id = v_req_user AND m.active = true;

  IF v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_target_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id AND m.user_id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_NOT_TENANT_MEMBER' USING ERRCODE = '42501';
  END IF;

  IF (p_new_role = 'OWNER' OR v_target_role = 'OWNER') AND v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_PRIVILEGE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'OWNER' AND p_new_role <> 'OWNER' THEN
    SELECT count(*)::int INTO v_owner_count
    FROM (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id AND m.role = 'OWNER' AND m.active = true AND m.user_id <> p_target_user_id
      FOR UPDATE
    ) locked_owners;
    IF v_owner_count = 0 THEN
      RAISE EXCEPTION 'LAST_OWNER_PROTECTED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_grants := CASE
    WHEN p_new_role IN ('OWNER', 'ADMIN') THEN
      ARRAY[
        'core.context.read',
        'core.preference.write',
        'admin.users',
        'admin.organization',
        'admin.access',
        'admin.licensing',
        'admin.subscription',
        'admin.security',
        'admin.company'
      ]
    ELSE
      ARRAY['core.context.read', 'core.preference.write']
  END;

  UPDATE sv_control.membership
  SET role = p_new_role,
      grants = v_new_grants
  WHERE tenant_id = p_tenant_id AND user_id = p_target_user_id;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_req_user,
    'MEMBERSHIP_ROLE_UPDATED',
    'membership',
    p_target_user_id::text,
    pg_catalog.jsonb_build_object('previousRole', v_target_role, 'newRole', p_new_role)
  );

  RETURN QUERY SELECT p_target_user_id, p_new_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text) TO sv_tenant_api;

COMMIT;
