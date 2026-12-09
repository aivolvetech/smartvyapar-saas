-- Smart Vyapar RDMS — M08.4 Restore 018 accept_tenant_invitation Guards with M08 Grants
-- Preserves checksums of 000..022. Additive migration restoring atomic
-- consume_invitation_seat_quota() binding, quota checks, license_history & audit
-- alongside M07+M08 default OWNER/ADMIN grants.

BEGIN;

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
        'admin.company',
        'admin.customization',
        'admin.automation'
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
