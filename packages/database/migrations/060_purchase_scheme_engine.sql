-- M10.3.3: Supplier-Funded Purchase Scheme Engine + Template RLS WITH CHECK Hardening
-- NOTE ON MIGRATION SEQUENCING:
--   Provisional prefix `059` on `feature/purchase-order-import-and-schemes` after Codex's
--   `057_financial_year_lifecycle.sql` and `058_purchase_order_templates.sql`.
--   Upon combined integration after frozen Vyapar AI 2.0 (`059_vyapar_ai_2_0_copilot.sql`),
--   this unapplied migration becomes `060_purchase_scheme_engine.sql`.
--   Applied migrations `000`..`056` and Codex's `058` checksums remain untouched.

BEGIN;

-- 1. Harden Codex 058 template RLS policies additively with explicit WITH CHECK predicates
DROP POLICY IF EXISTS tenant_purchase_template_scope ON sv_data.purchase_order_template;
CREATE POLICY tenant_purchase_template_scope ON sv_data.purchase_order_template TO sv_tenant_api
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

DROP POLICY IF EXISTS tenant_purchase_template_line_scope ON sv_data.purchase_order_template_line;
CREATE POLICY tenant_purchase_template_line_scope ON sv_data.purchase_order_template_line TO sv_tenant_api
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
      SELECT 1 FROM sv_data.purchase_order_template t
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

-- 2. Seed dedicated supplier-funded Purchase Scheme permissions (disjoint from Sales/Distribution schemes)
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('purchase.scheme.read', 'purchase_scheme', 'READ', 'View supplier-funded purchase schemes and eligible offers'),
  ('purchase.scheme.manage', 'purchase_scheme', 'CREATE', 'Create, edit and submit supplier-funded purchase schemes'),
  ('purchase.scheme.approve', 'purchase_scheme', 'APPROVE', 'Approve or reject supplier-funded purchase schemes'),
  ('purchase.scheme.activate', 'purchase_scheme', 'POST', 'Activate or deactivate approved supplier-funded purchase schemes')
ON CONFLICT (code) DO UPDATE SET description = excluded.description;

UPDATE sv_control.membership
SET grants = ARRAY(
  SELECT DISTINCT unnest(
    grants || ARRAY['purchase.scheme.read', 'purchase.scheme.manage', 'purchase.scheme.approve', 'purchase.scheme.activate']::text[]
  )
)
WHERE role = 'OWNER' AND active AND 'admin.access' = ANY(grants);

-- 3. Immutable history mutation guard for purchase scheme audit logs
CREATE OR REPLACE FUNCTION sv_data.prevent_purchase_scheme_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Purchase scheme audit history is append-only';
END;
$$;

-- 4. Dedicated Supplier-Funded Purchase Scheme Catalog (configuration & commercial tracking)
CREATE TABLE IF NOT EXISTS sv_data.purchase_scheme (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL,
  branch_id uuid NULL,
  supplier_id uuid NOT NULL,
  product_id uuid NULL,
  category_id uuid NULL,
  brand_id uuid NULL,
  uom_id uuid NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  scheme_type text NOT NULL CHECK (
    scheme_type IN (
      'PERCENT', 'FIXED', 'PER_UNIT', 'QUANTITY_SLAB', 'VALUE_SLAB',
      'BUY_X_GET_Y', 'FREE_PRODUCT', 'PROMOTIONAL_PRICE', 'SUPPLIER_PRODUCT_OFFER'
    )
  ),
  commercial_mode text NOT NULL DEFAULT 'INTERNAL_OFFER' CHECK (
    commercial_mode IN ('INTERNAL_OFFER', 'SUPPLIER_CONFIRMED')
  ),
  supplier_agreement_ref text NULL CHECK (supplier_agreement_ref IS NULL OR length(btrim(supplier_agreement_ref)) BETWEEN 2 AND 120),
  confirmed_by_name text NULL CHECK (confirmed_by_name IS NULL OR length(btrim(confirmed_by_name)) BETWEEN 2 AND 120),
  confirmed_at timestamptz NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  min_quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
  min_value numeric(20,4) NOT NULL DEFAULT 0 CHECK (min_value >= 0),
  discount_percent numeric(10,4) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  discount_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  per_unit_discount numeric(20,4) NOT NULL DEFAULT 0 CHECK (per_unit_discount >= 0),
  promotional_unit_price numeric(14,4) NULL CHECK (promotional_unit_price IS NULL OR promotional_unit_price >= 0),
  slab_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  buy_quantity numeric(20,6) NULL CHECK (buy_quantity IS NULL OR buy_quantity > 0),
  free_quantity numeric(20,6) NULL CHECK (free_quantity IS NULL OR free_quantity > 0),
  free_product_id uuid NULL,
  free_uom_id uuid NULL,
  maximum_benefit numeric(20,4) NULL CHECK (maximum_benefit IS NULL OR maximum_benefit > 0),
  budget_cap numeric(20,4) NULL CHECK (budget_cap IS NULL OR budget_cap > 0),
  reserved_benefit numeric(20,4) NOT NULL DEFAULT 0 CHECK (reserved_benefit >= 0),
  priority integer NOT NULL DEFAULT 100 CHECK (priority >= 0),
  stackable boolean NOT NULL DEFAULT false,
  exclusive boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  lifecycle_status text NOT NULL DEFAULT 'INACTIVE' CHECK (lifecycle_status IN ('INACTIVE', 'ACTIVE', 'EXPIRED', 'CANCELLED')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  approved_by uuid NULL,
  approved_at timestamptz NULL,
  activated_by uuid NULL,
  activated_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on),
  CHECK (budget_cap IS NULL OR reserved_benefit <= budget_cap),
  CHECK (NOT (exclusive AND stackable)),
  CHECK (num_nonnulls(product_id, category_id, brand_id) <= 1),
  CHECK (
    scheme_type NOT IN ('BUY_X_GET_Y', 'FREE_PRODUCT')
    OR (buy_quantity IS NOT NULL AND free_quantity IS NOT NULL AND free_product_id IS NOT NULL)
  ),
  CHECK (scheme_type <> 'PROMOTIONAL_PRICE' OR promotional_unit_price IS NOT NULL),
  CHECK (commercial_mode <> 'SUPPLIER_CONFIRMED' OR supplier_agreement_ref IS NOT NULL),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, organization_id, code),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES sv_data.supplier(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES sv_data.product_category(tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES sv_data.brand(tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id),
  FOREIGN KEY (tenant_id, free_product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, free_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS purchase_scheme_lookup_idx
  ON sv_data.purchase_scheme (tenant_id, supplier_id, organization_id, lifecycle_status, status, starts_on, ends_on, priority);

ALTER TABLE sv_data.purchase_scheme ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_scheme FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_purchase_scheme_scope ON sv_data.purchase_scheme;
CREATE POLICY tenant_purchase_scheme_scope ON sv_data.purchase_scheme TO sv_tenant_api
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
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS purchase_scheme_migrator ON sv_data.purchase_scheme;
CREATE POLICY purchase_scheme_migrator ON sv_data.purchase_scheme TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_data.purchase_scheme FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE ON sv_data.purchase_scheme TO sv_tenant_api;

-- 5. Immutable audit trail for scheme configuration / maker-checker transitions
CREATE TABLE IF NOT EXISTS sv_data.purchase_scheme_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  scheme_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'ACTIVATED', 'DEACTIVATED')),
  old_status text NULL,
  new_status text NOT NULL,
  old_lifecycle_status text NULL,
  new_lifecycle_status text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid NOT NULL,
  happened_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES sv_data.purchase_scheme(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS purchase_scheme_history_idx
  ON sv_data.purchase_scheme_history (tenant_id, scheme_id, happened_at DESC);

DROP TRIGGER IF EXISTS purchase_scheme_history_immutable ON sv_data.purchase_scheme_history;
CREATE TRIGGER purchase_scheme_history_immutable
  BEFORE UPDATE OR DELETE ON sv_data.purchase_scheme_history
  FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_purchase_scheme_mutation();

DROP TRIGGER IF EXISTS purchase_scheme_history_no_truncate ON sv_data.purchase_scheme_history;
CREATE TRIGGER purchase_scheme_history_no_truncate
  BEFORE TRUNCATE ON sv_data.purchase_scheme_history
  FOR EACH STATEMENT EXECUTE FUNCTION sv_data.prevent_purchase_scheme_mutation();

ALTER TABLE sv_data.purchase_scheme_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_scheme_history FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_purchase_scheme_history_scope ON sv_data.purchase_scheme_history;
CREATE POLICY tenant_purchase_scheme_history_scope ON sv_data.purchase_scheme_history TO sv_tenant_api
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
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS purchase_scheme_history_migrator ON sv_data.purchase_scheme_history;
CREATE POLICY purchase_scheme_history_migrator ON sv_data.purchase_scheme_history TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_data.purchase_scheme_history FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT ON sv_data.purchase_scheme_history TO sv_tenant_api;

-- 6. Product-level draft Purchase Order applied scheme snapshot (does NOT mutate posted GST/GRN/AP before Financial Approval Gate signoff)
CREATE TABLE IF NOT EXISTS sv_data.purchase_applied_scheme (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL,
  purchase_line_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'APPLIED' CHECK (status IN ('APPLIED', 'REMOVED')),
  financial_settlement_status text NOT NULL DEFAULT 'PENDING_FINANCIAL_APPROVAL' CHECK (
    financial_settlement_status IN ('PENDING_FINANCIAL_APPROVAL', 'SETTLED')
  ),
  preview_discount_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK (preview_discount_amount >= 0),
  preview_free_quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK (preview_free_quantity >= 0),
  preview_free_product_id uuid NULL,
  preview_net_unit_price numeric(14,4) NOT NULL DEFAULT 0 CHECK (preview_net_unit_price >= 0),
  snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  applied_by uuid NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  removed_by uuid NULL,
  removed_at timestamptz NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, purchase_line_id, scheme_id),
  FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES sv_data.purchase_document(tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_line_id) REFERENCES sv_data.purchase_document_line(tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES sv_data.purchase_scheme(tenant_id, id),
  FOREIGN KEY (tenant_id, preview_free_product_id) REFERENCES sv_data.product(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS purchase_applied_scheme_order_idx
  ON sv_data.purchase_applied_scheme (tenant_id, purchase_order_id, status);

ALTER TABLE sv_data.purchase_applied_scheme ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_applied_scheme FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_purchase_applied_scheme_scope ON sv_data.purchase_applied_scheme;
CREATE POLICY tenant_purchase_applied_scheme_scope ON sv_data.purchase_applied_scheme TO sv_tenant_api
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
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS purchase_applied_scheme_migrator ON sv_data.purchase_applied_scheme;
CREATE POLICY purchase_applied_scheme_migrator ON sv_data.purchase_applied_scheme TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_data.purchase_applied_scheme FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE ON sv_data.purchase_applied_scheme TO sv_tenant_api;

-- 7. Append-only history for applied/removed/recalculated scheme events per Purchase Order
CREATE TABLE IF NOT EXISTS sv_data.purchase_applied_scheme_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL,
  purchase_line_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('APPLIED', 'RECALCULATED', 'REMOVED', 'REJECTED')),
  preview_discount_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK (preview_discount_amount >= 0),
  preview_free_quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK (preview_free_quantity >= 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 2 AND 500),
  snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid NOT NULL,
  happened_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES sv_data.purchase_document(tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_line_id) REFERENCES sv_data.purchase_document_line(tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES sv_data.purchase_scheme(tenant_id, id)
);

DROP TRIGGER IF EXISTS purchase_applied_scheme_history_immutable ON sv_data.purchase_applied_scheme_history;
CREATE TRIGGER purchase_applied_scheme_history_immutable
  BEFORE UPDATE OR DELETE ON sv_data.purchase_applied_scheme_history
  FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_purchase_scheme_mutation();

DROP TRIGGER IF EXISTS purchase_applied_scheme_history_no_truncate ON sv_data.purchase_applied_scheme_history;
CREATE TRIGGER purchase_applied_scheme_history_no_truncate
  BEFORE TRUNCATE ON sv_data.purchase_applied_scheme_history
  FOR EACH STATEMENT EXECUTE FUNCTION sv_data.prevent_purchase_scheme_mutation();

ALTER TABLE sv_data.purchase_applied_scheme_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.purchase_applied_scheme_history FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_purchase_applied_scheme_history_scope ON sv_data.purchase_applied_scheme_history;
CREATE POLICY tenant_purchase_applied_scheme_history_scope ON sv_data.purchase_applied_scheme_history TO sv_tenant_api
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
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = sv_control.request_tenant()
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS purchase_applied_scheme_history_migrator ON sv_data.purchase_applied_scheme_history;
CREATE POLICY purchase_applied_scheme_history_migrator ON sv_data.purchase_applied_scheme_history TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_data.purchase_applied_scheme_history FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT ON sv_data.purchase_applied_scheme_history TO sv_tenant_api;

COMMIT;
