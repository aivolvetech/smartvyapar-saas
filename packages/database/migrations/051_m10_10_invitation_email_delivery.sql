-- Smart Vyapar RDMS — M10.10 Tenant Invitation Email Delivery & Preview Closure
-- Execute as migration owner (sv_migrator). Never modifies applied checksums 000..050.

BEGIN;

ALTER TABLE sv_auth.user_invitation
  ADD COLUMN IF NOT EXISTS recipient_name text,
  ADD COLUMN IF NOT EXISTS email_delivery_status text NOT NULL DEFAULT 'PENDING'
    CHECK (email_delivery_status IN ('PENDING', 'SENT', 'FAILED', 'NOT_CONFIGURED')),
  ADD COLUMN IF NOT EXISTS email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_error text,
  ADD COLUMN IF NOT EXISTS resend_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_resent_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_invitation_pending_email
  ON sv_auth.user_invitation (tenant_id, lower(email))
  WHERE status = 'PENDING';

-- Extend sv_platform_api column-level grants on sv_auth.user_invitation (never grant token_hash SELECT)
GRANT SELECT (
  id,
  tenant_id,
  email,
  recipient_name,
  role,
  status,
  expires_at,
  created_at,
  email_delivery_status,
  email_sent_at,
  email_error,
  resend_count,
  last_resent_at
) ON sv_auth.user_invitation TO sv_platform_api;

GRANT UPDATE (
  token_hash,
  status,
  expires_at,
  recipient_name,
  email_delivery_status,
  email_sent_at,
  email_error,
  resend_count,
  last_resent_at
) ON sv_auth.user_invitation TO sv_platform_api;

DROP POLICY IF EXISTS platform_invitation_update ON sv_auth.user_invitation;
CREATE POLICY platform_invitation_update ON sv_auth.user_invitation
  FOR UPDATE TO sv_platform_api
  USING (true)
  WITH CHECK (true);

-- Safe public-facing invitation preview for sv_auth_api without exposing sv_control tables directly
CREATE OR REPLACE FUNCTION sv_auth.preview_invitation(
  p_token_hash text
) RETURNS TABLE(
  valid boolean,
  status text,
  reason text,
  company_name text,
  tenant_name text,
  email text,
  recipient_name text,
  role text,
  expires_at timestamptz,
  account_exists boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_row record;
  v_account_exists boolean := false;
BEGIN
  IF p_token_hash IS NULL OR length(trim(p_token_hash)) = 0 THEN
    RETURN QUERY SELECT false, 'INVALID'::text, 'Invitation token is required.'::text,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT ui.status,
         ui.expires_at,
         ui.email,
         ui.recipient_name,
         ui.role,
         t.company_name,
         t.name AS tenant_name,
         t.status AS tenant_status
    INTO v_row
  FROM sv_auth.user_invitation ui
  JOIN sv_control.tenant t ON t.id = ui.tenant_id
  WHERE ui.token_hash = p_token_hash
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'INVALID'::text, 'Invitation link is invalid or unrecognized.'::text,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM sv_auth.ba_user bu WHERE lower(bu.email) = lower(v_row.email)
  ) INTO v_account_exists;

  IF v_row.status = 'ACCEPTED' THEN
    RETURN QUERY SELECT false, 'ACCEPTED'::text, 'This invitation has already been accepted.'::text,
      v_row.company_name, v_row.tenant_name, v_row.email, v_row.recipient_name, v_row.role, v_row.expires_at, v_account_exists;
    RETURN;
  END IF;

  IF v_row.status = 'REVOKED' THEN
    RETURN QUERY SELECT false, 'REVOKED'::text, 'This invitation has been revoked by an administrator.'::text,
      v_row.company_name, v_row.tenant_name, v_row.email, v_row.recipient_name, v_row.role, v_row.expires_at, v_account_exists;
    RETURN;
  END IF;

  IF v_row.status = 'EXPIRED' OR v_row.expires_at <= now() THEN
    RETURN QUERY SELECT false, 'EXPIRED'::text, 'This invitation has expired. Ask your administrator to resend a new invitation.'::text,
      v_row.company_name, v_row.tenant_name, v_row.email, v_row.recipient_name, v_row.role, v_row.expires_at, v_account_exists;
    RETURN;
  END IF;

  IF v_row.tenant_status NOT IN ('ACTIVE', 'TRIAL') THEN
    RETURN QUERY SELECT false, 'TENANT_INACTIVE'::text, 'This workspace is not currently active.'::text,
      v_row.company_name, v_row.tenant_name, v_row.email, v_row.recipient_name, v_row.role, v_row.expires_at, v_account_exists;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, v_row.status, NULL::text,
    v_row.company_name, v_row.tenant_name, v_row.email, v_row.recipient_name, v_row.role, v_row.expires_at, v_account_exists;
END;
$$;

REVOKE ALL ON FUNCTION sv_auth.preview_invitation(text)
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_auth.preview_invitation(text) TO sv_auth_api;

COMMIT;
