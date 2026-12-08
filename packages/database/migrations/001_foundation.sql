-- Run once as a dedicated migration owner, never using a runtime database role.
-- Before running, provision sv_tenant_api and sv_platform_api LOGIN roles separately,
-- with NO SUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, and no owner membership.
BEGIN;
CREATE SCHEMA IF NOT EXISTS sv_control;
CREATE SCHEMA IF NOT EXISTS sv_data;
REVOKE ALL ON SCHEMA sv_control, sv_data FROM PUBLIC;

CREATE TABLE sv_control.tenant(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sv_control.operator(
  user_id uuid PRIMARY KEY,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE sv_control.license(
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id),
  status text NOT NULL CHECK(status IN ('ACTIVE','READ_ONLY','SUSPENDED')),
  seats integer NOT NULL CHECK(seats BETWEEN 1 AND 100000),
  expires_at timestamptz NOT NULL
);

CREATE TABLE sv_control.membership(
  tenant_id uuid REFERENCES sv_control.tenant(id),
  user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  role text NOT NULL CHECK(role IN ('OWNER','ADMIN','OPERATOR')),
  grants text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY(tenant_id,user_id)
);
CREATE INDEX ON sv_control.membership(user_id,tenant_id);

CREATE TABLE sv_control.feature_catalog(
  code text PRIMARY KEY CHECK(code ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  label text NOT NULL
);

CREATE TABLE sv_control.entitlement(
  tenant_id uuid REFERENCES sv_control.tenant(id),
  feature_code text REFERENCES sv_control.feature_catalog(code),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY(tenant_id,feature_code)
);

CREATE TABLE sv_control.audit(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid REFERENCES sv_control.tenant(id),
  actor uuid NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Tenant-local UI preferences, not permission grants.
CREATE TABLE sv_data.user_preference(
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  ui_mode text NOT NULL CHECK(ui_mode IN ('CLASSIC','MODERN')),
  PRIMARY KEY(tenant_id,user_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES sv_control.membership(tenant_id,user_id)
);

CREATE FUNCTION sv_control.request_user() RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT nullif(current_setting('sv.user_id',true),'')::uuid
$$;

CREATE FUNCTION sv_control.request_tenant() RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT nullif(current_setting('sv.tenant_id',true),'')::uuid
$$;

REVOKE ALL ON FUNCTION sv_control.request_user(),sv_control.request_tenant() FROM PUBLIC;

ALTER TABLE sv_control.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.operator ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.operator FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.membership FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.license ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.license FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.entitlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.entitlement FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.audit FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_data.user_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.user_preference FORCE ROW LEVEL SECURITY;

CREATE POLICY membership_self ON sv_control.membership
  FOR SELECT TO sv_tenant_api
  USING (user_id=sv_control.request_user() AND active);

CREATE POLICY tenant_self ON sv_control.tenant
  FOR SELECT TO sv_tenant_api
  USING (EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=id AND m.user_id=sv_control.request_user() AND m.active));

CREATE POLICY license_self ON sv_control.license
  FOR SELECT TO sv_tenant_api
  USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=license.tenant_id AND m.user_id=sv_control.request_user() AND m.active));

CREATE POLICY entitlement_self ON sv_control.entitlement
  FOR SELECT TO sv_tenant_api
  USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=entitlement.tenant_id AND m.user_id=sv_control.request_user() AND m.active));

CREATE POLICY preference_read ON sv_data.user_preference
  FOR SELECT TO sv_tenant_api
  USING (tenant_id=sv_control.request_tenant() AND user_id=sv_control.request_user() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=user_preference.tenant_id AND m.user_id=user_preference.user_id AND m.active));

CREATE POLICY preference_write ON sv_data.user_preference
  FOR INSERT TO sv_tenant_api
  WITH CHECK (
    tenant_id=sv_control.request_tenant()
    AND user_id=sv_control.request_user()
    AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=user_preference.tenant_id AND m.user_id=user_preference.user_id AND m.active)
    AND EXISTS (SELECT 1 FROM sv_control.license l WHERE l.tenant_id=user_preference.tenant_id AND l.status='ACTIVE' AND l.expires_at>now())
  );

CREATE POLICY preference_update ON sv_data.user_preference
  FOR UPDATE TO sv_tenant_api
  USING (tenant_id=sv_control.request_tenant() AND user_id=sv_control.request_user())
  WITH CHECK (
    tenant_id=sv_control.request_tenant()
    AND user_id=sv_control.request_user()
    AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=user_preference.tenant_id AND m.user_id=user_preference.user_id AND m.active)
    AND EXISTS (SELECT 1 FROM sv_control.license l WHERE l.tenant_id=user_preference.tenant_id AND l.status='ACTIVE' AND l.expires_at>now())
  );

CREATE POLICY platform_operator ON sv_control.operator FOR SELECT TO sv_platform_api USING (true);
CREATE POLICY platform_tenant ON sv_control.tenant FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_membership ON sv_control.membership FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_license ON sv_control.license FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_entitlement ON sv_control.entitlement FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_audit_insert ON sv_control.audit FOR INSERT TO sv_platform_api WITH CHECK (true);
CREATE POLICY platform_audit_select ON sv_control.audit FOR SELECT TO sv_platform_api USING (true);

REVOKE UPDATE, DELETE, TRUNCATE ON sv_control.audit FROM PUBLIC, sv_tenant_api, sv_platform_api;

GRANT USAGE ON SCHEMA sv_control,sv_data TO sv_tenant_api;
GRANT EXECUTE ON FUNCTION sv_control.request_user(),sv_control.request_tenant() TO sv_tenant_api;
GRANT SELECT ON sv_control.tenant,sv_control.membership,sv_control.license,sv_control.entitlement TO sv_tenant_api;
GRANT SELECT,INSERT,UPDATE ON sv_data.user_preference TO sv_tenant_api;

GRANT USAGE ON SCHEMA sv_control TO sv_platform_api;
GRANT SELECT ON sv_control.operator,sv_control.feature_catalog,sv_control.tenant,sv_control.membership,sv_control.license,sv_control.entitlement TO sv_platform_api;
GRANT INSERT,UPDATE ON sv_control.license,sv_control.entitlement TO sv_platform_api;
GRANT INSERT ON sv_control.audit TO sv_platform_api;
GRANT USAGE ON SEQUENCE sv_control.audit_id_seq TO sv_platform_api;

INSERT INTO sv_control.feature_catalog VALUES
  ('sales','Sales'),
  ('purchase','Purchases'),
  ('inventory','Inventory'),
  ('banking','Banking'),
  ('reports','Reports'),
  ('advanced_schemes','Advanced Schemes');
COMMIT;
