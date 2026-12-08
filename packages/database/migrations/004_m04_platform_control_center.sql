-- Smart Vyapar RDMS — M04 Platform Super Admin Control Center
-- Additive, non-destructive upgrade on top of 001..003.
-- Execute as migration owner (sv_migrator), NEVER as a runtime role.

BEGIN;

-- 1. Extend Tenant Lifecycle & Profile Fields
ALTER TABLE sv_control.tenant
  DROP CONSTRAINT IF EXISTS tenant_status_check;

ALTER TABLE sv_control.tenant
  ADD COLUMN IF NOT EXISTS company_name text,
  ADD COLUMN IF NOT EXISTS contact_person text,
  ADD COLUMN IF NOT EXISTS contact_email text,
  ADD COLUMN IF NOT EXISTS contact_phone text,
  ADD COLUMN IF NOT EXISTS billing_address text,
  ADD COLUMN IF NOT EXISTS country_code char(2) NOT NULL DEFAULT 'IN',
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE sv_control.tenant
  ADD CONSTRAINT tenant_status_check
  CHECK (status IN ('TRIAL','ACTIVE','SUSPENDED','EXPIRED','ARCHIVED'));

ALTER TABLE sv_control.tenant_settings
  ADD COLUMN IF NOT EXISTS branding_json jsonb NOT NULL DEFAULT '{}';

-- 2. Extend Subscription Plans
ALTER TABLE sv_control.subscription_plan
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'MONTHLY' CHECK (billing_interval IN ('MONTHLY','ANNUAL','CUSTOM')),
  ADD COLUMN IF NOT EXISTS max_organizations integer NOT NULL DEFAULT 1 CHECK (max_organizations >= 1),
  ADD COLUMN IF NOT EXISTS max_branches integer NOT NULL DEFAULT 5 CHECK (max_branches >= 1),
  ADD COLUMN IF NOT EXISTS max_warehouses integer NOT NULL DEFAULT 5 CHECK (max_warehouses >= 1),
  ADD COLUMN IF NOT EXISTS storage_limit_mb integer NOT NULL DEFAULT 5120 CHECK (storage_limit_mb >= 100),
  ADD COLUMN IF NOT EXISTS api_rate_limit_rpm integer NOT NULL DEFAULT 120 CHECK (api_rate_limit_rpm >= 10),
  ADD COLUMN IF NOT EXISTS trial_days integer NOT NULL DEFAULT 14 CHECK (trial_days >= 0);

-- 3. Extend Feature Catalog & Entitlements
ALTER TABLE sv_control.feature_catalog
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'CORE',
  ADD COLUMN IF NOT EXISTS implementation_available boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS depends_on text[] NOT NULL DEFAULT '{}';

ALTER TABLE sv_control.entitlement
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. Extend Platform Operators with Granular Roles
ALTER TABLE sv_control.operator
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'PLATFORM_ADMIN'
    CHECK (role IN ('SUPER_ADMIN','PLATFORM_ADMIN','BILLING_ADMIN','SUPPORT_ADMIN','SECURITY_AUDITOR','READ_ONLY')),
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- 5. Extend Audit Log with Outcome, Reason, Sanitized State Diffs
ALTER TABLE sv_control.audit
  ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'SUCCESS' CHECK (outcome IN ('SUCCESS','DENIED','FAILED')),
  ADD COLUMN IF NOT EXISTS reason text,
  ADD COLUMN IF NOT EXISTS before_state jsonb,
  ADD COLUMN IF NOT EXISTS after_state jsonb;

-- 6. Time-Limited, Audited Support Access & Idempotent Onboarding Outbox
CREATE TABLE IF NOT EXISTS sv_control.support_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  operator_user_id uuid NOT NULL REFERENCES sv_control.operator(user_id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
  access_scope text NOT NULL CHECK (access_scope IN ('METADATA_ONLY','DIAGNOSTICS')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED','EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sv_control.onboarding_job (
  idempotency_key text PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  admin_email text NOT NULL,
  invitation_id uuid,
  email_status text NOT NULL DEFAULT 'PENDING' CHECK (email_status IN ('PENDING','SENT','FAILED')),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Narrow SECURITY DEFINER Provisioning Helper for Initial Organization Only
-- sv_platform_api still has ZERO SELECT/UPDATE/DELETE access to sv_data tables.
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

-- 8. RLS & Grants for New Control-Plane Tables
ALTER TABLE sv_control.support_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.support_session FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.onboarding_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.onboarding_job FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_support_session ON sv_control.support_session FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_onboarding_job ON sv_control.onboarding_job FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON
  sv_control.operator, sv_control.support_session, sv_control.onboarding_job, sv_control.feature_catalog
TO sv_platform_api;
GRANT INSERT ON sv_auth.user_invitation TO sv_platform_api;

-- 9. Seed 27 Commercial Features (implementation_available=false until business modules ship)
INSERT INTO sv_control.feature_catalog (code, label, category, implementation_available, depends_on) VALUES
  ('sales_orders', 'Sales Orders', 'SALES', false, '{}'),
  ('sales_invoices', 'Sales Invoices', 'SALES', false, ARRAY['sales_orders']),
  ('purchase_orders', 'Purchase Orders', 'PURCHASE', false, '{}'),
  ('purchase_invoices', 'Purchase Invoices', 'PURCHASE', false, ARRAY['purchase_orders']),
  ('inventory', 'Inventory', 'INVENTORY', false, '{}'),
  ('warehouse_management', 'Warehouse Management', 'INVENTORY', false, ARRAY['inventory']),
  ('sales_returns', 'Sales Returns', 'SALES', false, ARRAY['sales_invoices']),
  ('purchase_returns', 'Purchase Returns', 'PURCHASE', false, ARRAY['purchase_invoices']),
  ('credit_notes', 'Credit Notes', 'ACCOUNTING', false, ARRAY['sales_invoices']),
  ('debit_notes', 'Debit Notes', 'ACCOUNTING', false, ARRAY['purchase_invoices']),
  ('accounting', 'Accounting', 'ACCOUNTING', false, '{}'),
  ('gst_management', 'GST Management', 'COMPLIANCE', false, ARRAY['accounting']),
  ('e_invoice', 'E-Invoice', 'COMPLIANCE', false, ARRAY['gst_management','sales_invoices']),
  ('e_way_bill', 'E-Way Bill', 'COMPLIANCE', false, ARRAY['gst_management','sales_invoices']),
  ('pos', 'POS', 'SALES', false, ARRAY['sales_invoices','inventory']),
  ('customer_management', 'Customer Management', 'MASTER_DATA', false, '{}'),
  ('supplier_management', 'Supplier Management', 'MASTER_DATA', false, '{}'),
  ('reports', 'Reports', 'ANALYTICS', false, '{}'),
  ('dashboards', 'Dashboards', 'ANALYTICS', false, ARRAY['reports']),
  ('custom_objects', 'Custom Objects', 'CUSTOMIZATION', false, '{}'),
  ('custom_fields', 'Custom Fields', 'CUSTOMIZATION', false, '{}'),
  ('custom_layouts', 'Custom Layouts', 'CUSTOMIZATION', false, ARRAY['custom_fields']),
  ('workflow_automation', 'Workflow Automation', 'AUTOMATION', false, '{}'),
  ('approval_processes', 'Approval Processes', 'AUTOMATION', false, ARRAY['workflow_automation']),
  ('api_integration', 'API Integration', 'INTEGRATION', false, '{}'),
  ('mobile_access', 'Mobile Access', 'CHANNELS', false, '{}'),
  ('desktop_access', 'Desktop Access', 'CHANNELS', false, '{}')
ON CONFLICT (code) DO UPDATE SET
  label = excluded.label,
  category = excluded.category,
  depends_on = excluded.depends_on;

COMMIT;
