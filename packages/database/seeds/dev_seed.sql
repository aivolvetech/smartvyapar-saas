-- DEVELOPMENT-ONLY SEED DATA FOR SMART VYAPAR RDMS (M02)
-- Guarded by scripts/seed-dev.mjs: MUST NEVER execute in production.
-- Contains NO passwords, NO real customer PII, and NO live credentials.

BEGIN;

-- Fixed deterministic dev UUIDs for repeatable local/CI integration testing
-- Tenant A: Alpha Retail Pvt Ltd
-- Tenant B: Beta Distributors LLP

INSERT INTO sv_control.subscription_plan
  (id, code, name, description, billing_interval, max_seats, max_organizations, max_branches, max_warehouses, storage_limit_mb, api_rate_limit_rpm, trial_days, monthly_price_minor, currency_code)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'starter', 'Starter', 'Single-branch retail starter plan', 'MONTHLY', 5, 1, 2, 2, 2048, 120, 14, 299900, 'INR'),
  ('10000000-0000-4000-8000-000000000002', 'professional', 'Professional', 'Multi-branch retail and distribution', 'MONTHLY', 20, 3, 10, 10, 10240, 300, 14, 799900, 'INR'),
  ('10000000-0000-4000-8000-000000000003', 'enterprise', 'Enterprise', 'Full multi-organization enterprise RDMS', 'ANNUAL', 100, 20, 100, 100, 102400, 1200, 30, 1999900, 'INR'),
  ('10000000-0000-4000-8000-000000000004', 'custom', 'Custom', 'Bespoke enterprise entitlement plan', 'CUSTOM', 500, 50, 500, 500, 512000, 3000, 30, 0, 'INR')
ON CONFLICT (code) DO NOTHING;

INSERT INTO sv_control.plan_feature (plan_id, feature_code, enabled)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'sales', true),
  ('10000000-0000-4000-8000-000000000001', 'inventory', true),
  ('10000000-0000-4000-8000-000000000002', 'sales', true),
  ('10000000-0000-4000-8000-000000000002', 'purchase', true),
  ('10000000-0000-4000-8000-000000000002', 'inventory', true),
  ('10000000-0000-4000-8000-000000000002', 'reports', true)
ON CONFLICT DO NOTHING;

-- Tenants
INSERT INTO sv_control.tenant (id, name, slug, status)
VALUES
  ('20000000-0000-4000-8000-000000000001', 'Alpha Retail Pvt Ltd (Demo)', 'alpha-retail-demo', 'ACTIVE'),
  ('20000000-0000-4000-8000-000000000002', 'Beta Distributors LLP (Demo)', 'beta-dist-demo', 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sv_control.tenant_settings (tenant_id, timezone, currency_code, locale, fiscal_start_month)
VALUES
  ('20000000-0000-4000-8000-000000000001', 'Asia/Kolkata', 'INR', 'en-IN', 4),
  ('20000000-0000-4000-8000-000000000002', 'Asia/Kolkata', 'INR', 'en-IN', 4)
ON CONFLICT (tenant_id) DO NOTHING;

INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
SELECT v.tenant_id, v.status, v.seats, lt.id, v.expires_at
FROM (VALUES
  ('20000000-0000-4000-8000-000000000001'::uuid, 'ACTIVE', 10, now() + interval '365 days'),
  ('20000000-0000-4000-8000-000000000002'::uuid, 'ACTIVE', 5, now() + interval '365 days')
) AS v(tenant_id, status, seats, expires_at)
JOIN sv_control.license_type lt ON lt.code = 'full_business_user'
ON CONFLICT (tenant_id) DO NOTHING;

INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
SELECT t.id, sp.id, 'ACTIVE', 'ANNUAL', now() - interval '1 day', now() + interval '365 days'
FROM (VALUES
  ('20000000-0000-4000-8000-000000000001'::uuid, 'enterprise'),
  ('20000000-0000-4000-8000-000000000002'::uuid, 'starter')
) AS t(id, plan_code)
JOIN sv_control.subscription_plan sp ON sp.code = t.plan_code
WHERE NOT EXISTS (SELECT 1 FROM sv_control.subscription s WHERE s.tenant_id = t.id);

INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
SELECT l.tenant_id, lt.id, l.seats, true
FROM sv_control.license l
CROSS JOIN sv_control.license_type lt
WHERE l.tenant_id IN ('20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002')
  AND lt.code IN ('full_business_user', 'sales_user', 'read_only_user')
ON CONFLICT (tenant_id, license_type_id) DO NOTHING;

INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
VALUES
  ('20000000-0000-4000-8000-000000000001', 'sales', true),
  ('20000000-0000-4000-8000-000000000001', 'inventory', true),
  ('20000000-0000-4000-8000-000000000002', 'sales', true)
ON CONFLICT (tenant_id, feature_code) DO NOTHING;

-- Demo Users (no passwords stored; external auth provider manages credentials)
INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
VALUES
  ('30000000-0000-4000-8000-000000000001', 'admin.alpha@demo.invalid', 'Alpha Admin', 'ACTIVE', true),
  ('30000000-0000-4000-8000-000000000002', 'user.alpha@demo.invalid', 'Alpha Operator', 'ACTIVE', false),
  ('30000000-0000-4000-8000-000000000003', 'admin.beta@demo.invalid', 'Beta Admin', 'ACTIVE', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('core.context.read', 'core', 'READ', 'Read tenant workspace context, overview, and enabled catalog'),
  ('core.preference.write', 'core', 'UPDATE', 'Update personal workspace UI mode preference'),
  ('admin.organization', 'admin', 'ADMIN', 'Manage organizations, branches, warehouses, departments, and financial years'),
  ('admin.access', 'admin', 'ADMIN', 'Manage profiles, roles, field-level security, and permission sets'),
  ('admin.licensing', 'admin', 'ADMIN', 'Manage tenant user license assignments, revocations, and transfers'),
  ('admin.subscription', 'admin', 'ADMIN', 'Submit subscription upgrade and renewal recovery requests')
ON CONFLICT (code) DO NOTHING;

INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
VALUES
  ('20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', true, 'OWNER', ARRAY['core.context.read','core.preference.write','sales.read','sales.create','sales.post','admin.users','admin.organization','admin.access','admin.licensing','admin.subscription']),
  ('20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002', true, 'OPERATOR', ARRAY['core.context.read','core.preference.write','sales.read','sales.create']),
  ('20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', true, 'OWNER', ARRAY['core.context.read','core.preference.write','sales.read','admin.users','admin.organization','admin.access','admin.licensing','admin.subscription'])
ON CONFLICT (tenant_id, user_id) DO NOTHING;

INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
SELECT v.tenant_id, v.user_id, 'ACTIVE', lt.id, now() + interval '365 days', v.assigned_by
FROM (VALUES
  ('20000000-0000-4000-8000-000000000001'::uuid, '30000000-0000-4000-8000-000000000001'::uuid, '30000000-0000-4000-8000-000000000001'::uuid),
  ('20000000-0000-4000-8000-000000000001'::uuid, '30000000-0000-4000-8000-000000000002'::uuid, '30000000-0000-4000-8000-000000000001'::uuid),
  ('20000000-0000-4000-8000-000000000002'::uuid, '30000000-0000-4000-8000-000000000003'::uuid, '30000000-0000-4000-8000-000000000003'::uuid)
) AS v(tenant_id, user_id, assigned_by)
JOIN sv_control.license_type lt ON lt.code = 'full_business_user'
ON CONFLICT DO NOTHING;

-- Organizations, Branches, Warehouses
INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name)
VALUES
  ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'ALPHA_NORTH', 'Alpha North Division', 'Alpha Retail Pvt Ltd'),
  ('40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 'ALPHA_SOUTH', 'Alpha South Division', 'Alpha Retail Pvt Ltd'),
  ('40000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', 'BETA_WEST', 'Beta West Division', 'Beta Distributors LLP')
ON CONFLICT (tenant_id, id) DO NOTHING;

INSERT INTO sv_data.branch (id, tenant_id, organization_id, code, name)
VALUES
  ('50000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'DEL_HQ', 'Delhi HQ Branch'),
  ('50000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'BLR_01', 'Bengaluru Branch'),
  ('50000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', 'MUM_01', 'Mumbai Central Branch')
ON CONFLICT (tenant_id, id) DO NOTHING;

INSERT INTO sv_data.warehouse (id, tenant_id, organization_id, branch_id, code, name)
VALUES
  ('60000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'WH_DEL_1', 'Delhi Main Warehouse'),
  ('60000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', 'WH_BLR_1', 'Bengaluru Hub'),
  ('60000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', 'WH_MUM_1', 'Mumbai Cold Storage')
ON CONFLICT (tenant_id, id) DO NOTHING;

INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id, is_default)
VALUES
  ('20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', true),
  ('20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', true)
ON CONFLICT DO NOTHING;

INSERT INTO sv_data.number_sequence (tenant_id, organization_id, branch_id, document_type, prefix, next_value, padding)
VALUES
  ('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'SALES_INVOICE', 'DEL-INV-', 1, 6),
  ('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', 'SALES_INVOICE', 'MUM-INV-', 1, 6)
ON CONFLICT DO NOTHING;

COMMIT;
