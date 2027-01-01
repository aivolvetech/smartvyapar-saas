-- M10.4.2: Sales Order Backend Completion — Retailer Outlet Types,
-- Persistent Sales Order Templates (with FORCE RLS & WITH CHECK),
-- and Sales Template RBAC Permissions.
-- NOTE ON MIGRATION SEQUENCING:
--   Provisional prefix `060` on `feature/sales-order-completion` after frozen PR #42 (`059_purchase_scheme_engine.sql`).
--   Upon combined integration after frozen Vyapar AI 2.0 (`059_vyapar_ai_2_0_copilot.sql`)
--   and Purchase Schemes (`060_purchase_scheme_engine.sql`), this unapplied migration becomes `061_sales_order_completion.sql`.
--   Applied migrations `000`..`056` and prior branch migrations remain untouched.

BEGIN;

-- 1. Additive Retailer / Customer Outlet Classification for Sales Selection Filters
ALTER TABLE sv_data.customer
  ADD COLUMN IF NOT EXISTS outlet_type text NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_outlet_type_chk') THEN
    ALTER TABLE sv_data.customer
      ADD CONSTRAINT customer_outlet_type_chk
      CHECK (
        outlet_type IS NULL OR outlet_type IN (
          'KIRANA',
          'GENERAL_TRADE',
          'MODERN_TRADE',
          'CHEMIST',
          'HORECA',
          'WHOLESALE',
          'SUPERMARKET',
          'INSTITUTIONAL',
          'OTHER'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS customer_tenant_type_outlet_idx
  ON sv_data.customer (tenant_id, customer_type, outlet_type)
  WHERE archived = false;

-- 2. Dedicated Sales Template Permissions (reusing least-privilege RBAC & OWNER trigger)
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('sales.template.read', 'sales_order_template', 'READ', 'Read authorized sales order templates'),
  ('sales.template.create', 'sales_order_template', 'CREATE', 'Create sales order templates'),
  ('sales.template.edit', 'sales_order_template', 'UPDATE', 'Edit, clone, archive or restore sales order templates'),
  ('sales.template.delete', 'sales_order_template', 'DELETE', 'Delete archived sales order templates safely')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION sv_control.sales_owner_grant_codes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY[
    'sales.read','sales.order.create','sales.order.edit','sales.approve',
    'sales.reserve','sales.delivery.post','sales.invoice.post','sales.pos',
    'sales.pos.manage','sales.discount.override','sales.price.override',
    'sales.credit.override','sales.credit.manage','sales.return',
    'sales.credit.issue','sales.credit.allocate','sales.cancel','sales.reverse',
    'sales.cost.read',
    'sales.template.read','sales.template.create','sales.template.edit','sales.template.delete'
  ]::text[]
$$;

UPDATE sv_control.membership
SET grants = ARRAY(SELECT DISTINCT unnest(grants || sv_control.sales_owner_grant_codes()))
WHERE role = 'OWNER' AND active AND 'admin.access' = ANY(grants);

-- Propagate granular template grants to existing active non-owner Sales users
UPDATE sv_control.membership
SET grants = ARRAY(
  SELECT DISTINCT unnest(
    grants
    || CASE WHEN 'sales.read' = ANY(grants) THEN ARRAY['sales.template.read']::text[] ELSE ARRAY[]::text[] END
    || CASE WHEN 'sales.order.create' = ANY(grants) THEN ARRAY['sales.template.create']::text[] ELSE ARRAY[]::text[] END
    || CASE WHEN 'sales.order.edit' = ANY(grants) THEN ARRAY['sales.template.edit','sales.template.delete']::text[] ELSE ARRAY[]::text[] END
  )
)
WHERE active
  AND role <> 'OWNER'
  AND ('sales.read' = ANY(grants) OR 'sales.order.create' = ANY(grants) OR 'sales.order.edit' = ANY(grants));

-- 3. Tenant-Scoped Persistent Sales Order Templates (non-authoritative drafts/blueprints)
CREATE TABLE IF NOT EXISTS sv_data.sales_order_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  customer_id uuid NULL,
  organization_id uuid NULL,
  branch_id uuid NULL,
  warehouse_id uuid NULL,
  visibility text NOT NULL DEFAULT 'PERSONAL' CHECK (visibility IN ('PERSONAL', 'SHARED')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  owner_user_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  archived_by uuid NULL,
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES sv_data.customer(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  CHECK (warehouse_id IS NULL OR (organization_id IS NOT NULL AND branch_id IS NOT NULL)),
  CHECK (branch_id IS NULL OR organization_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS sales_template_personal_name
  ON sv_data.sales_order_template (tenant_id, owner_user_id, lower(btrim(name)))
  WHERE visibility = 'PERSONAL' AND status = 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS sales_template_shared_name
  ON sv_data.sales_order_template (
    tenant_id,
    coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(btrim(name))
  )
  WHERE visibility = 'SHARED' AND status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS sales_template_lookup
  ON sv_data.sales_order_template (tenant_id, status, updated_at DESC, id);

CREATE TABLE IF NOT EXISTS sv_data.sales_order_template_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  template_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, template_id, line_number),
  UNIQUE (tenant_id, template_id, product_id, uom_id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES sv_data.sales_order_template(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS sales_template_line_template
  ON sv_data.sales_order_template_line (tenant_id, template_id, line_number);

-- 4. Forced Row-Level Security with Explicit USING & WITH CHECK + Strict Role Grants
ALTER TABLE sv_data.sales_order_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.sales_order_template FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_data.sales_order_template_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.sales_order_template_line FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_sales_template_scope ON sv_data.sales_order_template;
CREATE POLICY tenant_sales_template_scope ON sv_data.sales_order_template TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND owner_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS tenant_sales_template_line_scope ON sv_data.sales_order_template_line;
CREATE POLICY tenant_sales_template_line_scope ON sv_data.sales_order_template_line TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_data.sales_order_template t
      WHERE t.tenant_id = sv_control.request_tenant()
        AND t.id = template_id
    )
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS sales_template_migrator ON sv_data.sales_order_template;
CREATE POLICY sales_template_migrator ON sv_data.sales_order_template TO CURRENT_USER USING (true);
DROP POLICY IF EXISTS sales_template_line_migrator ON sv_data.sales_order_template_line;
CREATE POLICY sales_template_line_migrator ON sv_data.sales_order_template_line TO CURRENT_USER USING (true);

REVOKE ALL ON sv_data.sales_order_template, sv_data.sales_order_template_line
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON sv_data.sales_order_template, sv_data.sales_order_template_line
  TO sv_tenant_api;

COMMIT;
