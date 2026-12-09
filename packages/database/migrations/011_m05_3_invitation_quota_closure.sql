-- Smart Vyapar RDMS — M05.3 Invitation Binding, Single-Use Seat Quota & Acceptance Closure
-- Execute as migration owner (sv_migrator). Additive, non-destructive upgrade on 001..010.
-- NEVER modifies checksums of previously applied migrations.

BEGIN;

-- 1. Track single-use seat quota consumption per invitation row
ALTER TABLE sv_auth.user_invitation
  ADD COLUMN IF NOT EXISTS quota_consumed_at timestamptz;

-- 2. Narrow CURRENT_USER RLS policies so sv_migrator SECURITY DEFINER functions
--    work reliably on FORCE ROW LEVEL SECURITY tables without granting direct table rights to sv_tenant_api
DROP POLICY IF EXISTS invitation_definer_update ON sv_auth.user_invitation;
CREATE POLICY invitation_definer_update ON sv_auth.user_invitation
  FOR UPDATE TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS auth_user_definer_write ON sv_auth.user;
CREATE POLICY auth_user_definer_write ON sv_auth.user
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS membership_definer_write ON sv_control.membership;
CREATE POLICY membership_definer_write ON sv_control.membership
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS license_history_definer_insert ON sv_control.license_history;
CREATE POLICY license_history_definer_insert ON sv_control.license_history
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

DROP POLICY IF EXISTS audit_definer_insert ON sv_control.audit;
CREATE POLICY audit_definer_insert ON sv_control.audit
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

-- 3. Harden sv_control.consume_invitation_seat_quota:
--    - Requires active authenticated request user (sv.user_id + is_user_active)
--    - Locks the invitation row FOR UPDATE
--    - Binds recipient to the caller's verified email (lower(email))
--    - Prevents replay / repeated quota consumption (quota_consumed_at IS NULL)
--    - Prevents duplicate active license consumption in the same tenant
--    - Verifies active tenant, valid subscription, active license & atomic seat cap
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
  v_inv_tenant_id uuid;
  v_inv_email text;
  v_inv_status text;
  v_inv_expires_at timestamptz;
  v_inv_consumed_at timestamptz;
  v_email_matches boolean;
BEGIN
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR p_invitation_id IS NULL OR v_req_user IS NULL THEN
    RAISE EXCEPTION 'INVITATION_QUOTA_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT ui.tenant_id, ui.email, ui.status, ui.expires_at, ui.quota_consumed_at
    INTO v_inv_tenant_id, v_inv_email, v_inv_status, v_inv_expires_at, v_inv_consumed_at
  FROM sv_auth.user_invitation ui
  WHERE ui.id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_inv_tenant_id <> p_tenant_id
     OR v_inv_status <> 'PENDING'
     OR v_inv_expires_at <= now() THEN
    RAISE EXCEPTION 'VALID_PENDING_INVITATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_inv_consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_QUOTA_ALREADY_CONSUMED' USING ERRCODE = '42501';
  END IF;

  v_email_matches := (
    EXISTS (
      SELECT 1 FROM sv_auth.ba_user b
      WHERE b.id = v_req_user
        AND b."emailVerified" = true
        AND (b.banned = false OR (b."banExpires" IS NOT NULL AND b."banExpires" <= now()))
        AND lower(b.email) = lower(v_inv_email)
    )
    OR (
      NOT EXISTS (SELECT 1 FROM sv_auth.ba_user b WHERE b.id = v_req_user)
      AND EXISTS (
        SELECT 1 FROM sv_auth.user u
        WHERE u.id = v_req_user
          AND u.status = 'ACTIVE'
          AND lower(u.email) = lower(v_inv_email)
      )
    )
  );

  IF NOT v_email_matches THEN
    RAISE EXCEPTION 'INVITATION_RECIPIENT_MISMATCH' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM sv_control.license_assignment la
    WHERE la.tenant_id = p_tenant_id
      AND la.user_id = v_req_user
      AND la.status = 'ACTIVE'
      AND (la.expires_at IS NULL OR la.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'USER_ALREADY_HAS_ACTIVE_LICENSE' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  IF NOT EXISTS (
    SELECT 1
    FROM sv_control.tenant t
    JOIN sv_control.license l ON l.tenant_id = t.id
    LEFT JOIN LATERAL (
      SELECT s.status, s.ends_at, s.grace_ends_at
      FROM sv_control.subscription s
      WHERE s.tenant_id = t.id
      ORDER BY s.created_at DESC
      LIMIT 1
    ) sub ON true
    WHERE t.id = p_tenant_id
      AND t.status IN ('ACTIVE', 'TRIAL')
      AND l.status = 'ACTIVE'
      AND l.expires_at > now()
      AND (
        (sub.status IN ('ACTIVE', 'TRIAL') AND sub.ends_at > now())
        OR (sub.status = 'GRACE_PERIOD' AND sub.grace_ends_at IS NOT NULL AND sub.grace_ends_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'ACTIVE_TENANT_SUBSCRIPTION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    p_tenant_id,
    'active_users',
    (
      SELECT count(*) FROM sv_control.license_assignment la
      WHERE la.tenant_id = p_tenant_id
        AND la.status = 'ACTIVE'
        AND (la.expires_at IS NULL OR la.expires_at > now())
    ),
    COALESCE((SELECT l.seats FROM sv_control.license l WHERE l.tenant_id = p_tenant_id), 0)
  ON CONFLICT (tenant_id, metric_code) DO NOTHING;

  SELECT q.used_count, q.limit_value
    INTO v_used, v_limit
  FROM sv_control.tenant_quota_usage q
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = 'active_users'
  FOR UPDATE;

  v_actual := (
    SELECT count(*)::bigint FROM sv_control.license_assignment la
    WHERE la.tenant_id = p_tenant_id
      AND la.status = 'ACTIVE'
      AND (la.expires_at IS NULL OR la.expires_at > now())
  );

  IF GREATEST(v_used, v_actual) + 1 > v_limit THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED:active_users:%:%', GREATEST(v_used, v_actual), v_limit USING ERRCODE = 'P0001';
  END IF;

  UPDATE sv_auth.user_invitation
  SET quota_consumed_at = now()
  WHERE id = p_invitation_id;

  UPDATE sv_control.tenant_quota_usage q
  SET used_count = GREATEST(v_used, v_actual) + 1,
      updated_at = now()
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = 'active_users'
  RETURNING q.used_count, q.limit_value INTO v_used, v_limit;

  RETURN QUERY SELECT v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.consume_invitation_seat_quota(uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.consume_invitation_seat_quota(uuid, uuid) TO sv_tenant_api;

-- 4. Atomic SECURITY DEFINER invitation acceptance for authenticated recipient
--    Allows a newly verified invitee (without prior tenant membership under RLS) to:
--    1. Validate PENDING non-expired token_hash bound to caller's verified email
--    2. Consume single-use invitation seat quota atomically
--    3. Provision sv_auth.user, sv_control.membership, sv_control.license_assignment,
--       append-only license_history + audit, and transition invitation to ACCEPTED
CREATE OR REPLACE FUNCTION sv_control.accept_tenant_invitation(
  p_token_hash text,
  p_display_name text
) RETURNS TABLE(tenant_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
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

  -- Enforce email match, single-use seat quota, active tenant/subscription/license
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
        'admin.subscription'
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

COMMIT;
