-- Smart Vyapar RDMS — M02 Database Foundation & Multi-Tenant Security
-- Upgrades non-destructively from 001_foundation.sql.
-- Execute as migration owner (sv_migrator), NEVER as a runtime role.

BEGIN;

-- 1. Dedicated Identity Schema (sv_auth)
CREATE SCHEMA IF NOT EXISTS sv_auth;
REVOKE ALL ON SCHEMA sv_auth FROM PUBLIC;

-- 2. Extend Platform Control-Plane Entities (sv_control)
ALTER TABLE sv_control.tenant
  ADD COLUMN IF NOT EXISTS slug text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','ARCHIVED')),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS tenant_slug_uidx ON sv_control.tenant(slug) WHERE slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS sv_control.tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  currency_code char(3) NOT NULL DEFAULT 'INR',
  locale text NOT NULL DEFAULT 'en-IN',
  fiscal_start_month smallint NOT NULL DEFAULT 4 CHECK (fiscal_start_month BETWEEN 1 AND 12),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_control.tenant_domain (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  domain text NOT NULL CHECK (length(domain) BETWEEN 3 AND 255),
  verified boolean NOT NULL DEFAULT false,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (domain),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_control.tenant_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  previous_status text NOT NULL,
  new_status text NOT NULL,
  reason text NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_control.subscription_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  name text NOT NULL,
  max_seats integer NOT NULL CHECK (max_seats BETWEEN 1 AND 100000),
  monthly_price_minor bigint NOT NULL CHECK (monthly_price_minor >= 0),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_control.subscription (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  plan_id uuid NOT NULL REFERENCES sv_control.subscription_plan(id),
  status text NOT NULL CHECK (status IN ('TRIAL','ACTIVE','PAST_DUE','CANCELLED')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at < ends_at),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_control.plan_feature (
  plan_id uuid NOT NULL REFERENCES sv_control.subscription_plan(id),
  feature_code text NOT NULL REFERENCES sv_control.feature_catalog(code),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (plan_id, feature_code)
);

CREATE TABLE IF NOT EXISTS sv_control.license_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE','REVOKED')),
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS license_assignment_active_uidx
  ON sv_control.license_assignment(tenant_id, user_id)
  WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS sv_control.permission (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_.-]{0,95}$'),
  object_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('READ','CREATE','UPDATE','DELETE','APPROVE','POST','EXPORT','ADMIN')),
  description text NOT NULL
);

ALTER TABLE sv_control.audit
  ADD COLUMN IF NOT EXISTS entity_type text,
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS request_id text;

-- 3. Identity Management Entities (sv_auth — vendor-neutral / Better Auth compatible)
CREATE TABLE IF NOT EXISTS sv_auth.user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 320),
  display_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','LOCKED')),
  mfa_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_auth.user_identity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sv_auth.user(id),
  provider text NOT NULL CHECK (provider IN ('better_auth','supabase','oidc')),
  provider_subject text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_subject)
);

CREATE TABLE IF NOT EXISTS sv_auth.user_invitation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  role text NOT NULL CHECK (role IN ('OWNER','ADMIN','OPERATOR')),
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REVOKED','EXPIRED')),
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- 4. Organization Management Entities (sv_data — strictly tenant-owned)
CREATE TABLE IF NOT EXISTS sv_data.organization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  legal_name text NOT NULL,
  tax_id text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.branch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, organization_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.department (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, organization_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.warehouse (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, organization_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.financial_year (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  code text NOT NULL CHECK (length(code) BETWEEN 2 AND 32),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED','LOCKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_on < ends_on),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, organization_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.organization_settings (
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  base_currency char(3) NOT NULL DEFAULT 'INR',
  price_precision smallint NOT NULL DEFAULT 2 CHECK (price_precision BETWEEN 0 AND 6),
  qty_precision smallint NOT NULL DEFAULT 3 CHECK (qty_precision BETWEEN 0 AND 6),
  default_owd_access text NOT NULL DEFAULT 'PRIVATE' CHECK (default_owd_access IN ('PRIVATE','READ_ONLY','READ_WRITE')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, organization_id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.user_branch_assignment (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, branch_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.user_warehouse_assignment (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, warehouse_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id)
);

-- 5. Salesforce-Inspired Authorization Foundation (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.role (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,64}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.role_hierarchy (
  tenant_id uuid NOT NULL,
  parent_role_id uuid NOT NULL,
  child_role_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, parent_role_id, child_role_id),
  CHECK (parent_role_id <> child_role_id),
  FOREIGN KEY (tenant_id, parent_role_id) REFERENCES sv_data.role(tenant_id, id),
  FOREIGN KEY (tenant_id, child_role_id) REFERENCES sv_data.role(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.profile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,64}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.profile_permission (
  tenant_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  permission_code text NOT NULL REFERENCES sv_control.permission(code),
  allowed boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, profile_id, permission_code),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES sv_data.profile(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.permission_set (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,64}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS sv_data.permission_set_assignment (
  tenant_id uuid NOT NULL,
  permission_set_id uuid NOT NULL,
  user_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, permission_set_id, user_id),
  FOREIGN KEY (tenant_id, permission_set_id) REFERENCES sv_data.permission_set(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS sv_data.record_sharing_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  object_name text NOT NULL,
  rule_type text NOT NULL CHECK (rule_type IN ('OWNER','CRITERIA','MANUAL')),
  source_role_id uuid,
  target_role_id uuid,
  access_level text NOT NULL CHECK (access_level IN ('READ','WRITE')),
  criteria_json jsonb NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, source_role_id) REFERENCES sv_data.role(tenant_id, id),
  FOREIGN KEY (tenant_id, target_role_id) REFERENCES sv_data.role(tenant_id, id),
  UNIQUE (tenant_id, id)
);

-- 6. System Management Entities (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.system_settings (
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id),
  date_format text NOT NULL DEFAULT 'DD/MM/YYYY',
  number_format text NOT NULL DEFAULT 'en-IN',
  audit_retention_days integer NOT NULL DEFAULT 365 CHECK (audit_retention_days BETWEEN 30 AND 3650),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_data.number_sequence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  document_type text NOT NULL CHECK (document_type ~ '^[A-Z0-9_]{2,32}$'),
  prefix text NOT NULL CHECK (length(prefix) BETWEEN 1 AND 16),
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  padding smallint NOT NULL DEFAULT 6 CHECK (padding BETWEEN 1 AND 12),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  UNIQUE (tenant_id, organization_id, branch_id, document_type)
);

CREATE TABLE IF NOT EXISTS sv_data.idempotency_record (
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  operation text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED','FAILED')),
  response_status integer,
  response_body jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sv_data.integration_configuration (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9_-]{2,64}$'),
  display_name text NOT NULL,
  config_json jsonb NOT NULL DEFAULT '{}',
  -- Store only external secret manager references (e.g. vault://... or env://...), never plaintext secrets.
  secret_ref text NOT NULL CHECK (secret_ref ~ '^(vault|kms|env|sm)://[A-Za-z0-9_./:-]+$'),
  enabled boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider_code)
);

-- 7. Enable and Force Row-Level Security on ALL New Tables
ALTER TABLE sv_control.tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_domain ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_domain FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_status_history FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.subscription FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.license_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.license_assignment FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user_identity FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user_invitation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_auth.user_invitation FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'organization', 'branch', 'department', 'warehouse', 'financial_year',
    'organization_settings', 'user_branch_assignment', 'user_warehouse_assignment',
    'role', 'role_hierarchy', 'profile', 'profile_permission',
    'permission_set', 'permission_set_assignment', 'record_sharing_rule',
    'system_settings', 'number_sequence', 'idempotency_record', 'integration_configuration'
  ]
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

-- Control-plane policies for sv_platform_api and read-only tenant metadata
CREATE POLICY platform_tenant_settings ON sv_control.tenant_settings FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_tenant_domain ON sv_control.tenant_domain FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_tenant_status_history ON sv_control.tenant_status_history FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_subscription ON sv_control.subscription FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_license_assignment ON sv_control.license_assignment FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);

CREATE POLICY tenant_settings_read ON sv_control.tenant_settings
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = tenant_settings.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ));

CREATE POLICY tenant_license_assignment_read ON sv_control.license_assignment
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = license_assignment.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ));

-- Auth runtime policies (sv_auth_api)
CREATE POLICY auth_user_all ON sv_auth.user FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY auth_identity_all ON sv_auth.user_identity FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);
CREATE POLICY auth_invitation_all ON sv_auth.user_invitation FOR ALL TO sv_auth_api USING (true) WITH CHECK (true);

-- Explicit Grants
GRANT USAGE ON SCHEMA sv_auth TO sv_auth_api;
GRANT SELECT, INSERT, UPDATE ON sv_auth.user, sv_auth.user_identity, sv_auth.user_invitation TO sv_auth_api;
GRANT USAGE ON SCHEMA sv_control TO sv_auth_api;
GRANT SELECT ON sv_control.membership, sv_control.tenant TO sv_auth_api;

GRANT SELECT ON sv_control.tenant_settings, sv_control.license_assignment, sv_control.permission TO sv_tenant_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  sv_data.organization, sv_data.branch, sv_data.department, sv_data.warehouse,
  sv_data.financial_year, sv_data.organization_settings,
  sv_data.user_branch_assignment, sv_data.user_warehouse_assignment,
  sv_data.role, sv_data.role_hierarchy, sv_data.profile, sv_data.profile_permission,
  sv_data.permission_set, sv_data.permission_set_assignment, sv_data.record_sharing_rule,
  sv_data.system_settings, sv_data.number_sequence, sv_data.idempotency_record,
  sv_data.integration_configuration
TO sv_tenant_api;

GRANT SELECT, INSERT, UPDATE ON
  sv_control.tenant, sv_control.tenant_settings, sv_control.tenant_domain,
  sv_control.subscription_plan, sv_control.subscription, sv_control.plan_feature,
  sv_control.license_assignment
TO sv_platform_api;
GRANT SELECT, INSERT ON sv_control.tenant_status_history TO sv_platform_api;
GRANT SELECT ON sv_control.permission TO sv_platform_api;

-- Platform runtime MUST NEVER access sv_data customer business tables
REVOKE ALL ON SCHEMA sv_data FROM sv_platform_api;

-- Seed baseline permission catalog
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('sales.read', 'sales', 'READ', 'Read sales orders and invoices'),
  ('sales.create', 'sales', 'CREATE', 'Create sales orders'),
  ('sales.post', 'sales', 'POST', 'Post sales invoices'),
  ('purchase.read', 'purchase', 'READ', 'Read purchase orders and bills'),
  ('inventory.read', 'inventory', 'READ', 'Read inventory balances'),
  ('admin.users', 'admin', 'ADMIN', 'Manage tenant users and assignments')
ON CONFLICT (code) DO NOTHING;

COMMIT;
