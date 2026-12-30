-- Smart Vyapar RDMS — P0 Security Hotfix: Client and Platform Admin Authentication Isolation
-- Additive migration preserving checksums 000..052 cleanly.
-- Execute as migration owner (sv_migrator / neondb_owner).

BEGIN;

-- 1. Stamp every Better Auth session with server-authoritative portal scope.
-- Defaults safely to 'CLIENT' so existing client sessions can never access Platform Admin endpoints.
ALTER TABLE sv_auth.ba_session
  ADD COLUMN IF NOT EXISTS "portalScope" text NOT NULL DEFAULT 'CLIENT'
    CHECK ("portalScope" IN ('CLIENT', 'PLATFORM'));

CREATE INDEX IF NOT EXISTS ba_session_user_portal_idx
  ON sv_auth.ba_session ("userId", "portalScope");

-- 2. Narrow SECURITY DEFINER lookup for Better Auth and Platform Admin session validation.
-- Returns an active, authorized operator row ONLY when both sv_control.operator and sv_auth user status are active.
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

COMMIT;
