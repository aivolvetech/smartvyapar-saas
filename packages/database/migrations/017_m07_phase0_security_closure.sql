-- Smart Vyapar RDMS — M07 Phase 0 Targeted M06 Security Closure
-- Preserves checksums of 000..016. Additive security hardening only.

BEGIN;

-- 1. Fix NULL authorization three-valued logic in sv_control.update_tenant_member_role()
CREATE OR REPLACE FUNCTION sv_control.update_tenant_member_role(
  p_tenant_id uuid,
  p_target_user_id uuid,
  p_new_role text
) RETURNS TABLE(user_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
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
  IF p_new_role IS NULL OR p_new_role NOT IN ('OWNER', 'ADMIN', 'OPERATOR') THEN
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
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = v_req_user
    AND m.active = true;

  -- Explicit NULL check: NULL NOT IN (...) in SQL evaluates to NULL (falsy) otherwise!
  IF NOT FOUND OR v_actor_role IS NULL OR v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_target_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_target_role IS NULL THEN
    RAISE EXCEPTION 'TARGET_NOT_TENANT_MEMBER' USING ERRCODE = '42501';
  END IF;

  IF (p_new_role = 'OWNER' OR v_target_role = 'OWNER') AND v_actor_role IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_PRIVILEGE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'OWNER' AND p_new_role <> 'OWNER' THEN
    SELECT count(*)::int INTO v_owner_count
    FROM (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id
        AND m.role = 'OWNER'
        AND m.active = true
        AND m.user_id <> p_target_user_id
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

  UPDATE sv_control.membership m
  SET role = p_new_role,
      grants = v_new_grants
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_target_user_id;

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

-- 2. Tenant-Scoped Session Revocation Table (protects multi-tenant users & platform operators)
CREATE TABLE IF NOT EXISTS sv_control.tenant_session_revocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  user_id uuid NOT NULL,
  revoked_session_id uuid,
  revoked_before timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenant_sess_rev_idx
  ON sv_control.tenant_session_revocation(tenant_id, user_id, revoked_before DESC);

ALTER TABLE sv_control.tenant_session_revocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_session_revocation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_sess_rev_select ON sv_control.tenant_session_revocation;
CREATE POLICY tenant_sess_rev_select ON sv_control.tenant_session_revocation
  FOR SELECT TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND (
      user_id = sv_control.request_user()
      OR sv_control.is_active_tenant_admin(tenant_id, sv_control.request_user())
    )
  );

DROP POLICY IF EXISTS tenant_sess_rev_definer ON sv_control.tenant_session_revocation;
CREATE POLICY tenant_sess_rev_definer ON sv_control.tenant_session_revocation
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_control.tenant_session_revocation
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT ON sv_control.tenant_session_revocation TO sv_tenant_api;

-- Narrow read policy on sv_control.operator for SECURITY DEFINER definer checks
DROP POLICY IF EXISTS operator_definer_select ON sv_control.operator;
CREATE POLICY operator_definer_select ON sv_control.operator
  FOR SELECT TO CURRENT_USER USING (true);

-- 3. Harden Security Session Visibility (active tenant members only, excludes platform operators & revoked sessions)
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
#variable_conflict use_column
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
    AND m.active = true
    AND s."expiresAt" > now()
    AND NOT EXISTS (
      SELECT 1 FROM sv_control.operator op
      WHERE op.user_id = m.user_id AND op.active = true
    )
    AND NOT EXISTS (
      SELECT 1 FROM sv_control.tenant_session_revocation r
      WHERE r.tenant_id = p_tenant_id
        AND r.user_id = m.user_id
        AND (
          r.revoked_session_id = s.id
          OR (r.revoked_session_id IS NULL AND s."createdAt" <= r.revoked_before)
        )
    )
  ORDER BY s."createdAt" DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.list_tenant_security_sessions(uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.list_tenant_security_sessions(uuid) TO sv_tenant_api;

-- 4. Tenant-Scoped Session Revocation (preserves global sessions for multi-tenant users, protects platform operators)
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
  v_matching_sessions integer := 0;
  v_has_other_tenants boolean := false;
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

  -- Tenant admins must NEVER revoke or affect platform operator sessions
  IF EXISTS (
    SELECT 1 FROM sv_control.operator op
    WHERE op.user_id = p_target_user_id AND op.active = true
  ) THEN
    RAISE EXCEPTION 'PLATFORM_OPERATOR_SESSION_PROTECTED' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::int INTO v_matching_sessions
  FROM sv_auth.ba_session s
  WHERE s."userId" = p_target_user_id
    AND s."expiresAt" > now()
    AND (p_session_id IS NULL OR s.id = p_session_id);

  IF v_matching_sessions > 0 OR p_session_id IS NULL THEN
    INSERT INTO sv_control.tenant_session_revocation (
      tenant_id, user_id, revoked_session_id, revoked_before, revoked_by
    )
    VALUES (
      p_tenant_id, p_target_user_id, p_session_id, now(), v_req_user
    );
  END IF;

  -- Preserve global Better Auth session if the user holds active memberships in other tenants
  SELECT EXISTS (
    SELECT 1 FROM sv_control.membership om
    WHERE om.user_id = p_target_user_id
      AND om.tenant_id <> p_tenant_id
      AND om.active = true
  ) INTO v_has_other_tenants;

  IF NOT v_has_other_tenants AND v_matching_sessions > 0 THEN
    DELETE FROM sv_auth.ba_session s
    WHERE s."userId" = p_target_user_id
      AND (p_session_id IS NULL OR s.id = p_session_id);
  END IF;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_req_user,
    'SESSION_REVOKED',
    'user_session',
    COALESCE(p_session_id::text, p_target_user_id::text),
    pg_catalog.jsonb_build_object(
      'targetUserId', p_target_user_id,
      'revokedCount', v_matching_sessions,
      'scope', CASE WHEN v_has_other_tenants THEN 'TENANT_SCOPED' ELSE 'GLOBAL_SINGLE_TENANT' END
    )
  );

  RETURN v_matching_sessions;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.revoke_tenant_user_session(uuid, uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.revoke_tenant_user_session(uuid, uuid, uuid) TO sv_tenant_api;

-- 5. Exclude Platform Operators from Tenant Auth Events Feed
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
#variable_conflict use_column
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
    ae.user_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM sv_control.operator op
      WHERE op.user_id = ae.user_id AND op.active = true
    )
  )
  AND (
    (
      ae.user_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM sv_control.membership m
        WHERE m.tenant_id = p_tenant_id AND m.user_id = ae.user_id AND m.active = true
      )
    ) OR (
      ae.email <> ''
      AND (
        EXISTS (
          SELECT 1
          FROM sv_control.membership m
          JOIN sv_auth.user u ON u.id = m.user_id
          WHERE m.tenant_id = p_tenant_id AND m.active = true AND lower(u.email) = lower(ae.email)
        )
        OR EXISTS (
          SELECT 1
          FROM sv_auth.user_invitation ui
          WHERE ui.tenant_id = p_tenant_id AND lower(ui.email) = lower(ae.email)
        )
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

COMMIT;
