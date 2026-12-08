-- Smart Vyapar RDMS — M03 Authentication & Enterprise Access Management
-- Execute as migration owner (sv_migrator), NEVER as a runtime role.

BEGIN;

-- 1. Better Auth Core + Two-Factor Tables in sv_auth
CREATE TABLE IF NOT EXISTS sv_auth.ba_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT '',
  email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  two_factor_enabled boolean NOT NULL DEFAULT false,
  banned boolean NOT NULL DEFAULT false,
  ban_reason text,
  ban_expires timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_auth.ba_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sv_auth.ba_user(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ba_session_user_idx ON sv_auth.ba_session(user_id);

CREATE TABLE IF NOT EXISTS sv_auth.ba_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sv_auth.ba_user(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  access_token text,
  refresh_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  id_token text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);

CREATE TABLE IF NOT EXISTS sv_auth.ba_verification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_auth.ba_two_factor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sv_auth.ba_user(id) ON DELETE CASCADE,
  secret text NOT NULL,
  backup_codes text NOT NULL
);

-- 2. Salesforce-Inspired Field-Level Security & User Access Assignment (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.field_permission (
  tenant_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  object_name text NOT NULL CHECK (object_name ~ '^[a-z][a-z0-9_]{0,63}$'),
  field_name text NOT NULL CHECK (field_name ~ '^[a-z][a-z0-9_]{0,63}$'),
  can_read boolean NOT NULL DEFAULT false,
  can_edit boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, profile_id, object_name, field_name),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES sv_data.profile(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.user_access_assignment (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  profile_id uuid,
  role_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES sv_data.profile(tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES sv_data.role(tenant_id, id)
);

-- 3. Enable & Force RLS
ALTER TABLE sv_auth.ba_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_user FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_session FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_account FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_verification ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_verification FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_two_factor ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.ba_two_factor FORCE ROW LEVEL SECURITY;

CREATE POLICY ba_user_auth_api ON sv_auth.ba_user FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY ba_session_auth_api ON sv_auth.ba_session FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY ba_account_auth_api ON sv_auth.ba_account FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY ba_verification_auth_api ON sv_auth.ba_verification FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY ba_two_factor_auth_api ON sv_auth.ba_two_factor FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  sv_auth.ba_user, sv_auth.ba_session, sv_auth.ba_account,
  sv_auth.ba_verification, sv_auth.ba_two_factor
TO sv_auth_api;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['field_permission', 'user_access_assignment']
  LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON sv_data.%I
      FOR ALL TO sv_tenant_api
      USING (
        tenant_id = sv_control.request_tenant()
        AND EXISTS (
          SELECT 1 FROM sv_control.membership m
          WHERE m.tenant_id = %I.tenant_id
            AND m.user_id = sv_control.request_user()
            AND m.active
        )
      )
      WITH CHECK (
        tenant_id = sv_control.request_tenant()
        AND EXISTS (
          SELECT 1 FROM sv_control.membership m
          WHERE m.tenant_id = %I.tenant_id
            AND m.user_id = sv_control.request_user()
            AND m.active
        )
      )
    $p$, tbl, tbl, tbl);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  sv_data.field_permission, sv_data.user_access_assignment
TO sv_tenant_api;

COMMIT;
