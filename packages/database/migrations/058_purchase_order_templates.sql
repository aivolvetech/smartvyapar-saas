-- M10.3.2: tenant-scoped reusable purchase order templates.
-- Additive only. Templates are not authoritative purchase documents and never
-- mutate historical purchase snapshots, inventory, tax or accounting records.
BEGIN;

INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('purchase.template.read', 'purchase_order_template', 'READ', 'Read authorized purchase order templates'),
  ('purchase.template.create', 'purchase_order_template', 'CREATE', 'Create purchase order templates'),
  ('purchase.template.edit', 'purchase_order_template', 'UPDATE', 'Edit, clone, archive or restore purchase order templates'),
  ('purchase.template.delete', 'purchase_order_template', 'DELETE', 'Delete archived purchase order templates safely')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE sv_data.purchase_order_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  supplier_id uuid,
  organization_id uuid,
  branch_id uuid,
  warehouse_id uuid,
  visibility text NOT NULL DEFAULT 'PERSONAL' CHECK (visibility IN ('PERSONAL', 'SHARED')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  owner_user_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES sv_data.supplier(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  CHECK (warehouse_id IS NULL OR (organization_id IS NOT NULL AND branch_id IS NOT NULL)),
  CHECK (branch_id IS NULL OR organization_id IS NOT NULL)
);

CREATE UNIQUE INDEX purchase_template_personal_name
  ON sv_data.purchase_order_template (tenant_id, owner_user_id, lower(btrim(name)))
  WHERE visibility = 'PERSONAL' AND status = 'ACTIVE';
CREATE UNIQUE INDEX purchase_template_shared_name
  ON sv_data.purchase_order_template (tenant_id, coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)))
  WHERE visibility = 'SHARED' AND status = 'ACTIVE';
CREATE INDEX purchase_template_lookup
  ON sv_data.purchase_order_template (tenant_id, status, updated_at DESC, id);

CREATE TABLE sv_data.purchase_order_template_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  template_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, template_id, line_number),
  UNIQUE (tenant_id, template_id, product_id, uom_id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES sv_data.purchase_order_template(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);
CREATE INDEX purchase_template_line_template ON sv_data.purchase_order_template_line (tenant_id, template_id, line_number);

CREATE OR REPLACE FUNCTION sv_control.purchase_owner_grant_codes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY[
    'purchase.read','purchase.order.create','purchase.order.edit','purchase.order.approve',
    'purchase.receipt.post','purchase.invoice.post','purchase.return.post','purchase.debit_note.create',
    'purchase.cancel','purchase.reverse','purchase.cost.read','purchase.settings.manage',
    'purchase.template.read','purchase.template.create','purchase.template.edit','purchase.template.delete'
  ]::text[]
$$;
UPDATE sv_control.membership
SET grants = ARRAY(SELECT DISTINCT unnest(grants || sv_control.purchase_owner_grant_codes()))
WHERE role = 'OWNER' AND active AND 'admin.access' = ANY(grants);

ALTER TABLE sv_data.purchase_order_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_order_template FORCE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_order_template_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_order_template_line FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_purchase_template_scope ON sv_data.purchase_order_template TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = sv_control.request_tenant() AND m.user_id = sv_control.request_user() AND m.active
  ));
CREATE POLICY tenant_purchase_template_line_scope ON sv_data.purchase_order_template_line TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = sv_control.request_tenant() AND m.user_id = sv_control.request_user() AND m.active
  ));
CREATE POLICY purchase_template_migrator ON sv_data.purchase_order_template TO CURRENT_USER USING (true);
CREATE POLICY purchase_template_line_migrator ON sv_data.purchase_order_template_line TO CURRENT_USER USING (true);

REVOKE ALL ON sv_data.purchase_order_template, sv_data.purchase_order_template_line FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.purchase_order_template, sv_data.purchase_order_template_line TO sv_tenant_api;

COMMIT;
