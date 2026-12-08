-- Smart Vyapar RDMS — M05 License, Subscription & Entitlement Engine
-- Execute as sv_migrator. Additive, non-destructive upgrade on 001..007.

BEGIN;

-- 1. Configurable License Types (sv_control.license_type)
CREATE TABLE IF NOT EXISTS sv_control.license_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  allowed_modules text[] NOT NULL DEFAULT '{}',
  max_permissions integer NOT NULL DEFAULT 100 CHECK (max_permissions >= 1),
  default_validity_days integer NOT NULL DEFAULT 365 CHECK (default_validity_days >= 1),
  user_capacity integer NOT NULL DEFAULT 100 CHECK (user_capacity >= 1),
  api_access boolean NOT NULL DEFAULT false,
  desktop_access boolean NOT NULL DEFAULT false,
  mobile_access boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sv_control.license_type
  (code, name, description, allowed_modules, max_permissions, default_validity_days, user_capacity, api_access, desktop_access, mobile_access)
VALUES
  ('full_business_user', 'Full Business User', 'Complete access across enabled RDMS modules', ARRAY['sales_orders','sales_invoices','purchase_orders','purchase_invoices','inventory','warehouse_management','accounting','reports'], 500, 365, 1000, true, true, true),
  ('sales_user', 'Sales User', 'Sales orders, invoices, returns, and customer management', ARRAY['sales_orders','sales_invoices','sales_returns','customer_management','reports'], 150, 365, 1000, false, true, true),
  ('inventory_user', 'Inventory User', 'Inventory, warehouse management, and stock operations', ARRAY['inventory','warehouse_management','purchase_orders','reports'], 150, 365, 1000, false, true, true),
  ('accounting_user', 'Accounting User', 'Accounting, GST, credit/debit notes, and financial reports', ARRAY['accounting','gst_management','credit_notes','debit_notes','reports'], 200, 365, 500, false, true, false),
  ('pos_user', 'POS User', 'Point-of-sale billing and sales returns', ARRAY['pos','sales_invoices','sales_returns','inventory'], 80, 365, 2000, false, true, true),
  ('read_only_user', 'Read Only User', 'View-only access to reports and dashboards', ARRAY['reports','dashboards'], 40, 365, 5000, false, false, true),
  ('api_integration_user', 'API Integration User', 'Headless API and integration access', ARRAY['api_integration'], 100, 365, 200, true, false, false),
  ('custom_license', 'Custom License', 'Configurable custom entitlement license', ARRAY['reports'], 250, 365, 1000, false, false, false)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE sv_control.license
  ADD COLUMN IF NOT EXISTS license_type_id uuid REFERENCES sv_control.license_type(id);

ALTER TABLE sv_control.license_assignment
  ADD COLUMN IF NOT EXISTS license_type_id uuid REFERENCES sv_control.license_type(id),
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- 2. License Assignment & Capacity History
CREATE TABLE IF NOT EXISTS sv_control.license_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  user_id uuid,
  license_type_id uuid REFERENCES sv_control.license_type(id),
  action text NOT NULL CHECK (action IN ('ASSIGNED','REVOKED','TRANSFERRED','CAPACITY_ADJUSTED')),
  actor uuid NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Subscription Lifecycle & History
ALTER TABLE sv_control.subscription
  DROP CONSTRAINT IF EXISTS subscription_status_check;

ALTER TABLE sv_control.subscription
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'MONTHLY'
    CHECK (billing_cycle IN ('MONTHLY','QUARTERLY','ANNUAL','CUSTOM')),
  ADD COLUMN IF NOT EXISTS grace_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE sv_control.subscription
  ADD CONSTRAINT subscription_status_check
  CHECK (status IN ('TRIAL','ACTIVE','GRACE_PERIOD','PAST_DUE','SUSPENDED','EXPIRED','CANCELLED'));

CREATE TABLE IF NOT EXISTS sv_control.subscription_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  subscription_id uuid NOT NULL REFERENCES sv_control.subscription(id),
  action text NOT NULL CHECK (action IN ('CREATED','RENEWED','UPGRADED','DOWNGRADED','SUSPENDED','CANCELLED','EXPIRED','GRACE_ENTERED')),
  previous_plan_id uuid REFERENCES sv_control.subscription_plan(id),
  new_plan_id uuid REFERENCES sv_control.subscription_plan(id),
  previous_status text,
  new_status text NOT NULL,
  actor uuid NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Client Upgrade Requests (Client Admins request; only Platform Admins approve/modify subscriptions)
CREATE TABLE IF NOT EXISTS sv_control.upgrade_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  requested_by uuid NOT NULL,
  target_plan_id uuid NOT NULL REFERENCES sv_control.subscription_plan(id),
  requested_seats integer NOT NULL CHECK (requested_seats >= 1),
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  reviewed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Usage Quota Tracking
CREATE TABLE IF NOT EXISTS sv_control.tenant_quota_usage (
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  metric_code text NOT NULL CHECK (metric_code IN (
    'active_users','organizations','branches','warehouses',
    'custom_objects','custom_fields','api_requests','file_storage_mb','automation_executions'
  )),
  used_count bigint NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  limit_value bigint NOT NULL DEFAULT 0 CHECK (limit_value >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, metric_code)
);

-- 6. RLS & Strict Privilege Separation
ALTER TABLE sv_control.license_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.license_history FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.subscription_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.subscription_history FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.upgrade_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.upgrade_request FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_quota_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_quota_usage FORCE ROW LEVEL SECURITY;

-- Platform control-plane policies
CREATE POLICY platform_license_history ON sv_control.license_history FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_subscription_history ON sv_control.subscription_history FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_upgrade_request ON sv_control.upgrade_request FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);
CREATE POLICY platform_quota_usage ON sv_control.tenant_quota_usage FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);

-- Tenant-scoped policies (sv_tenant_api)
CREATE POLICY tenant_subscription_read ON sv_control.subscription
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = subscription.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ));

CREATE POLICY tenant_license_assignment_manage ON sv_control.license_assignment
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = license_assignment.tenant_id AND m.user_id = sv_control.request_user() AND m.active AND m.role IN ('OWNER','ADMIN')
  ))
  WITH CHECK (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = license_assignment.tenant_id AND m.user_id = sv_control.request_user() AND m.active AND m.role IN ('OWNER','ADMIN')
  ));

CREATE POLICY tenant_license_history_rw ON sv_control.license_history
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = license_history.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ));

CREATE POLICY tenant_license_history_insert ON sv_control.license_history
  FOR INSERT TO sv_tenant_api
  WITH CHECK (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = license_history.tenant_id AND m.user_id = sv_control.request_user() AND m.active AND m.role IN ('OWNER','ADMIN')
  ));

CREATE POLICY tenant_quota_read ON sv_control.tenant_quota_usage
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = tenant_quota_usage.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ));

CREATE POLICY tenant_upgrade_request_rw ON sv_control.upgrade_request
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = upgrade_request.tenant_id AND m.user_id = sv_control.request_user() AND m.active
  ))
  WITH CHECK (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = upgrade_request.tenant_id AND m.user_id = sv_control.request_user() AND m.active AND m.role IN ('OWNER','ADMIN')
  ));

-- Explicit Grants
GRANT SELECT, INSERT, UPDATE ON
  sv_control.license_type, sv_control.subscription, sv_control.license_history,
  sv_control.subscription_history, sv_control.upgrade_request, sv_control.tenant_quota_usage
TO sv_platform_api;

GRANT SELECT ON
  sv_control.license_type, sv_control.subscription_plan, sv_control.subscription,
  sv_control.feature_catalog, sv_control.tenant_quota_usage, sv_control.license_history
TO sv_tenant_api;
GRANT INSERT, UPDATE ON sv_control.license_assignment TO sv_tenant_api;
GRANT INSERT ON sv_control.license_history TO sv_tenant_api;
GRANT SELECT, INSERT ON sv_control.upgrade_request TO sv_tenant_api;

COMMIT;
