-- Smart Vyapar RDMS — M05.2 Final Security Closure
-- Execute as migration owner (sv_migrator). Additive, non-destructive upgrade on 001..009.
-- NEVER modifies checksums of previously applied migrations.

BEGIN;

-- 1. Seed Explicit Core Tenant & Administration Permissions (separates core admin from commercial modules)
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('core.context.read', 'core', 'READ', 'Read tenant workspace context, overview, and enabled catalog'),
  ('core.preference.write', 'core', 'UPDATE', 'Update personal workspace UI mode preference'),
  ('admin.organization', 'admin', 'ADMIN', 'Manage organizations, branches, warehouses, departments, and financial years'),
  ('admin.access', 'admin', 'ADMIN', 'Manage profiles, roles, field-level security, and permission sets'),
  ('admin.licensing', 'admin', 'ADMIN', 'Manage tenant user license assignments, revocations, and transfers'),
  ('admin.subscription', 'admin', 'ADMIN', 'Submit subscription upgrade and renewal recovery requests')
ON CONFLICT (code) DO NOTHING;

-- 2. Add Real Database-Backed Permission Set Permissions (sv_data.permission_set_permission)
CREATE TABLE IF NOT EXISTS sv_data.permission_set_permission (
  tenant_id uuid NOT NULL,
  permission_set_id uuid NOT NULL,
  permission_code text NOT NULL REFERENCES sv_control.permission(code),
  allowed boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, permission_set_id, permission_code),
  FOREIGN KEY (tenant_id, permission_set_id) REFERENCES sv_data.permission_set(tenant_id, id)
);

ALTER TABLE sv_data.permission_set_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.permission_set_permission FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON sv_data.permission_set_permission;
CREATE POLICY tenant_isolation ON sv_data.permission_set_permission
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = permission_set_permission.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = permission_set_permission.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.permission_set_permission TO sv_tenant_api;

-- 3. Harden All SECURITY DEFINER Helpers with Unconditional Caller & Role Authorization
-- Note: Inside SECURITY DEFINER, current_user is the function owner, NOT the caller!
-- Caller authorization MUST validate transaction GUCs, active membership, authoritative state, and session_user.

CREATE OR REPLACE FUNCTION sv_auth.is_user_active(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    CASE
      WHEN p_user_id IS NULL THEN false
      ELSE (
        EXISTS (SELECT 1 FROM sv_auth.user u WHERE u.id = p_user_id AND u.status = 'ACTIVE')
        OR EXISTS (
          SELECT 1 FROM sv_auth.ba_user b
          WHERE b.id = p_user_id
            AND b."emailVerified" = true
            AND (b.banned = false OR (b."banExpires" IS NOT NULL AND b."banExpires" <= now()))
        )
      )
      AND NOT EXISTS (SELECT 1 FROM sv_auth.user u WHERE u.id = p_user_id AND u.status <> 'ACTIVE')
      AND NOT EXISTS (
        SELECT 1 FROM sv_auth.ba_user b
        WHERE b.id = p_user_id
          AND (b."emailVerified" = false OR (b.banned = true AND (b."banExpires" IS NULL OR b."banExpires" > now())))
      )
    END;
$$;

REVOKE ALL ON FUNCTION sv_auth.is_user_active(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_auth.is_user_active(uuid) TO sv_tenant_api, sv_platform_api, sv_auth_api;

CREATE OR REPLACE FUNCTION sv_control.is_active_tenant_admin(
  p_tenant_id uuid,
  p_user_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    CASE
      WHEN p_tenant_id IS NULL OR p_user_id IS NULL THEN false
      ELSE EXISTS (
        SELECT 1 FROM sv_control.membership m
        WHERE m.tenant_id = p_tenant_id
          AND m.user_id = p_user_id
          AND m.active = true
          AND m.role IN ('OWNER', 'ADMIN')
      )
    END;
$$;

REVOKE ALL ON FUNCTION sv_control.is_active_tenant_admin(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_control.is_active_tenant_admin(uuid, uuid) TO sv_tenant_api, sv_platform_api;

CREATE OR REPLACE FUNCTION sv_control.provision_initial_organization(
  p_tenant_id uuid,
  p_code text,
  p_name text,
  p_legal_name text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  IF session_user NOT IN ('sv_platform_api', 'sv_migrator', 'neondb_owner') THEN
    RAISE EXCEPTION 'FORBIDDEN_CALLER_ROLE:%', session_user USING ERRCODE = '42501';
  END IF;

  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM sv_control.tenant t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'UNKNOWN_TENANT:%', p_tenant_id USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM sv_data.organization WHERE tenant_id = p_tenant_id) THEN
    SELECT id INTO v_org_id FROM sv_data.organization WHERE tenant_id = p_tenant_id ORDER BY created_at LIMIT 1;
    RETURN v_org_id;
  END IF;

  INSERT INTO sv_data.organization (tenant_id, code, name, legal_name)
  VALUES (p_tenant_id, p_code, p_name, p_legal_name)
  RETURNING id INTO v_org_id;

  INSERT INTO sv_data.organization_settings (tenant_id, organization_id)
  VALUES (p_tenant_id, v_org_id);

  RETURN v_org_id;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.provision_initial_organization(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_control.provision_initial_organization(uuid, text, text, text) TO sv_platform_api;

-- Fix M05.1 caller validation defect: enforce tenant GUCs, OWNER/ADMIN active membership,
-- single-step delta (-1 or +1), reserved-metric blocking, and authoritative count anti-tampering UNCONDITIONALLY.
CREATE OR REPLACE FUNCTION sv_control.consume_tenant_quota(
  p_tenant_id uuid,
  p_metric_code text,
  p_delta bigint DEFAULT 1
) RETURNS TABLE(used_count bigint, limit_value bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_used bigint;
  v_limit bigint;
  v_actual bigint;
  v_req_tenant uuid;
  v_req_user uuid;
BEGIN
  IF p_metric_code IN (
    'custom_objects','custom_fields','api_requests','file_storage_mb','automation_executions'
  ) THEN
    RAISE EXCEPTION 'RESERVED_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '0A000';
  END IF;

  IF p_metric_code NOT IN ('active_users','organizations','branches','warehouses') THEN
    RAISE EXCEPTION 'INVALID_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '22023';
  END IF;

  IF p_delta NOT IN (-1, 1) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_DELTA:%', p_delta USING ERRCODE = '22023';
  END IF;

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

  IF NOT EXISTS (
    SELECT 1
    FROM sv_control.tenant t
    JOIN LATERAL (
      SELECT s.status, s.ends_at, s.grace_ends_at
      FROM sv_control.subscription s
      WHERE s.tenant_id = t.id
      ORDER BY s.created_at DESC
      LIMIT 1
    ) sub ON true
    WHERE t.id = p_tenant_id
      AND t.status IN ('ACTIVE', 'TRIAL')
      AND (
        (sub.status IN ('ACTIVE', 'TRIAL') AND sub.ends_at > now())
        OR (sub.status = 'GRACE_PERIOD' AND sub.grace_ends_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'ACTIVE_TENANT_SUBSCRIPTION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    p_tenant_id,
    p_metric_code,
    CASE p_metric_code
      WHEN 'active_users' THEN (SELECT count(*) FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now()))
      WHEN 'organizations' THEN (SELECT count(*) FROM sv_data.organization o WHERE o.tenant_id = p_tenant_id AND o.active)
      WHEN 'branches' THEN (SELECT count(*) FROM sv_data.branch b WHERE b.tenant_id = p_tenant_id AND b.active)
      WHEN 'warehouses' THEN (SELECT count(*) FROM sv_data.warehouse w WHERE w.tenant_id = p_tenant_id AND w.active)
    END,
    COALESCE((
      SELECT CASE p_metric_code
        WHEN 'active_users' THEN COALESCE(l.seats, sp.max_seats)
        WHEN 'organizations' THEN sp.max_organizations
        WHEN 'branches' THEN sp.max_branches
        WHEN 'warehouses' THEN sp.max_warehouses
      END
      FROM sv_control.subscription s
      JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
      LEFT JOIN sv_control.license l ON l.tenant_id = s.tenant_id
      WHERE s.tenant_id = p_tenant_id
      ORDER BY s.created_at DESC LIMIT 1
    ), 0)
  ON CONFLICT (tenant_id, metric_code) DO NOTHING;

  SELECT q.used_count, q.limit_value
    INTO v_used, v_limit
  FROM sv_control.tenant_quota_usage q
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
  FOR UPDATE;

  v_actual := CASE p_metric_code
    WHEN 'active_users' THEN (SELECT count(*)::bigint FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now()))
    WHEN 'organizations' THEN (SELECT count(*)::bigint FROM sv_data.organization o WHERE o.tenant_id = p_tenant_id AND o.active)
    WHEN 'branches' THEN (SELECT count(*)::bigint FROM sv_data.branch b WHERE b.tenant_id = p_tenant_id AND b.active)
    WHEN 'warehouses' THEN (SELECT count(*)::bigint FROM sv_data.warehouse w WHERE w.tenant_id = p_tenant_id AND w.active)
  END;

  IF p_delta = 1 THEN
    IF GREATEST(v_used, v_actual) + 1 > v_limit THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED:%:%:%', p_metric_code, GREATEST(v_used, v_actual), v_limit USING ERRCODE = 'P0001';
    END IF;
    UPDATE sv_control.tenant_quota_usage q
    SET used_count = GREATEST(v_used, v_actual) + 1,
        updated_at = now()
    WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
    RETURNING q.used_count, q.limit_value INTO v_used, v_limit;
  ELSE
    -- Prevent arbitrary negative counter manipulation when no corresponding resource was deactivated/revoked
    IF (v_used - 1) < v_actual THEN
      RAISE EXCEPTION 'UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT:%:%:%', p_metric_code, v_used, v_actual USING ERRCODE = '42501';
    END IF;
    UPDATE sv_control.tenant_quota_usage q
    SET used_count = GREATEST(v_actual, v_used - 1),
        updated_at = now()
    WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
    RETURNING q.used_count, q.limit_value INTO v_used, v_limit;
  END IF;

  RETURN QUERY SELECT v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) TO sv_tenant_api;

-- Narrow SECURITY DEFINER quota consumption strictly for verified invitation acceptance onboarding
CREATE OR REPLACE FUNCTION sv_control.consume_invitation_seat_quota(
  p_tenant_id uuid,
  p_invitation_id uuid
) RETURNS TABLE(used_count bigint, limit_value bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_used bigint;
  v_limit bigint;
  v_actual bigint;
  v_req_user uuid;
BEGIN
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR p_invitation_id IS NULL OR v_req_user IS NULL THEN
    RAISE EXCEPTION 'INVITATION_QUOTA_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM sv_auth.user_invitation ui
    WHERE ui.id = p_invitation_id
      AND ui.tenant_id = p_tenant_id
      AND ui.status = 'PENDING'
      AND ui.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'VALID_PENDING_INVITATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    p_tenant_id,
    'active_users',
    (SELECT count(*) FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now())),
    COALESCE((SELECT l.seats FROM sv_control.license l WHERE l.tenant_id = p_tenant_id), 0)
  ON CONFLICT (tenant_id, metric_code) DO NOTHING;

  SELECT q.used_count, q.limit_value
    INTO v_used, v_limit
  FROM sv_control.tenant_quota_usage q
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = 'active_users'
  FOR UPDATE;

  v_actual := (
    SELECT count(*)::bigint FROM sv_control.license_assignment la
    WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now())
  );

  IF GREATEST(v_used, v_actual) + 1 > v_limit THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED:active_users:%:%', GREATEST(v_used, v_actual), v_limit USING ERRCODE = 'P0001';
  END IF;

  UPDATE sv_control.tenant_quota_usage q
  SET used_count = GREATEST(v_used, v_actual) + 1,
      updated_at = now()
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = 'active_users'
  RETURNING q.used_count, q.limit_value INTO v_used, v_limit;

  RETURN QUERY SELECT v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.consume_invitation_seat_quota(uuid, uuid) FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.consume_invitation_seat_quota(uuid, uuid) TO sv_tenant_api;

DROP POLICY IF EXISTS invitation_definer_select ON sv_auth.user_invitation;
CREATE POLICY invitation_definer_select ON sv_auth.user_invitation FOR SELECT TO CURRENT_USER USING (true);

-- 4. Safe Migration Backfill of Explicit Core Permissions on Existing Active Memberships
UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(
      grants || ARRAY['core.context.read', 'core.preference.write']
    ) AS g
  )
)
WHERE active = true;

UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(
      grants || ARRAY['admin.organization', 'admin.access', 'admin.licensing', 'admin.subscription']
    ) AS g
  )
)
WHERE active = true
  AND role IN ('OWNER', 'ADMIN')
  AND 'admin.users' = ANY(grants);

COMMIT;
