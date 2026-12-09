-- Smart Vyapar RDMS — M08.2 Least-Privilege Approval Member Resolution Helpers
-- Additive migration preserving 000..020 checksums.
-- Enables non-admin tenant members & sv_worker_api to verify target approver eligibility
-- within their own active tenant scope without loosening membership RLS.

BEGIN;

CREATE OR REPLACE FUNCTION sv_control.is_active_tenant_member(
  p_tenant_id uuid,
  p_target_user_id uuid
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid := sv_control.request_tenant();
  v_req_user uuid := sv_control.request_user();
BEGIN
  IF p_tenant_id IS NULL OR p_target_user_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL THEN
    RETURN false;
  END IF;
  IF v_req_tenant <> p_tenant_id THEN
    RETURN false;
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sv_control.membership m_caller
    WHERE m_caller.tenant_id = p_tenant_id
      AND m_caller.user_id = v_req_user
      AND m_caller.active = true
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM sv_control.membership m_target
    WHERE m_target.tenant_id = p_tenant_id
      AND m_target.user_id = p_target_user_id
      AND m_target.active = true
  ) AND sv_auth.is_user_active(p_target_user_id);
END;
$$;

REVOKE ALL ON FUNCTION sv_control.is_active_tenant_member(uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.is_active_tenant_member(uuid, uuid)
  TO sv_tenant_api, sv_worker_api;

CREATE OR REPLACE FUNCTION sv_control.resolve_role_approver_user_id(
  p_tenant_id uuid,
  p_role_id uuid,
  p_prefer_not_user_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_req_tenant uuid := sv_control.request_tenant();
  v_req_user uuid := sv_control.request_user();
  v_assignee uuid;
BEGIN
  IF p_tenant_id IS NULL OR p_role_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_req_tenant <> p_tenant_id THEN
    RETURN NULL;
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sv_control.membership m_caller
    WHERE m_caller.tenant_id = p_tenant_id
      AND m_caller.user_id = v_req_user
      AND m_caller.active = true
  ) THEN
    RETURN NULL;
  END IF;

  SELECT ua.user_id INTO v_assignee
  FROM sv_data.user_access_assignment ua
  JOIN sv_control.membership m
    ON m.tenant_id = ua.tenant_id AND m.user_id = ua.user_id
  WHERE ua.tenant_id = p_tenant_id
    AND ua.role_id = p_role_id
    AND m.active = true
    AND sv_auth.is_user_active(ua.user_id)
  ORDER BY (p_prefer_not_user_id IS NOT NULL AND ua.user_id = p_prefer_not_user_id) ASC, ua.user_id ASC
  LIMIT 1;

  RETURN v_assignee;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.resolve_role_approver_user_id(uuid, uuid, uuid)
  FROM PUBLIC, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.resolve_role_approver_user_id(uuid, uuid, uuid)
  TO sv_tenant_api, sv_worker_api;

COMMIT;
