-- Smart Vyapar RDMS — M10.6 Distribution Management
-- Additive distribution orchestration. Existing sales, inventory and accounting
-- posting services remain authoritative for stock and financial balances.
BEGIN;

INSERT INTO sv_control.feature_catalog (code, label, category, implementation_available, depends_on)
VALUES ('distribution_management', 'Distribution Management', 'SALES', true,
        ARRAY['customer_management','sales_orders','inventory'])
ON CONFLICT (code) DO UPDATE SET
  label = excluded.label,
  category = excluded.category,
  implementation_available = true,
  depends_on = excluded.depends_on;

UPDATE sv_control.license_type
SET allowed_modules = ARRAY(
  SELECT DISTINCT m FROM unnest(allowed_modules || ARRAY['distribution_management']) AS m
)
WHERE code IN ('full_business_user','sales_user','inventory_user','accounting_user');

INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('distribution.read', 'distribution', 'READ', 'View distribution territories, routes, orders and collections'),
  ('distribution.territory.manage', 'distribution_territory', 'UPDATE', 'Create and manage distribution territories'),
  ('distribution.route.manage', 'distribution_route', 'UPDATE', 'Create routes, beats and retailer stops'),
  ('distribution.order.create', 'distribution_order', 'CREATE', 'Capture distributor and retailer secondary orders'),
  ('distribution.order.approve', 'distribution_order', 'APPROVE', 'Approve captured distribution orders'),
  ('distribution.order.dispatch', 'distribution_order', 'POST', 'Mark approved distribution orders ready for fulfillment'),
  ('distribution.collection.create', 'distribution_collection', 'CREATE', 'Record distributor and retailer collections'),
  ('distribution.collection.reverse', 'distribution_collection', 'POST', 'Reverse a posted collection with a reason'),
  ('distribution.report.read', 'distribution_report', 'READ', 'View distribution dashboards and reports')
ON CONFLICT (code) DO UPDATE SET
  object_name = excluded.object_name,
  action = excluded.action,
  description = excluded.description;

CREATE TABLE IF NOT EXISTS sv_data.distribution_territory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  owner_user_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_route (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  territory_id uuid NOT NULL,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  day_of_week smallint CHECK (day_of_week IS NULL OR day_of_week BETWEEN 0 AND 6),
  assigned_user_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, territory_id, code),
  FOREIGN KEY (tenant_id, territory_id) REFERENCES sv_data.distribution_territory(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_route_stop (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  route_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  stop_sequence integer NOT NULL CHECK (stop_sequence > 0),
  visit_frequency_days integer NOT NULL DEFAULT 7 CHECK (visit_frequency_days BETWEEN 1 AND 365),
  last_visit_date date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, route_id, customer_id),
  UNIQUE (tenant_id, route_id, stop_sequence),
  FOREIGN KEY (tenant_id, route_id) REFERENCES sv_data.distribution_route(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES sv_data.customer(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  order_number text NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  distributor_id uuid,
  retailer_id uuid NOT NULL,
  route_id uuid,
  sales_document_id uuid,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','DISPATCH_READY','FULFILLED','CANCELLED')),
  order_date date NOT NULL DEFAULT current_date,
  requested_delivery_date date,
  currency char(3) NOT NULL DEFAULT 'INR',
  subtotal numeric(20,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_total numeric(20,4) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_total numeric(20,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total numeric(20,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  notes text NOT NULL DEFAULT '',
  owner_user_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_number),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, distributor_id) REFERENCES sv_data.customer(tenant_id, id),
  FOREIGN KEY (tenant_id, retailer_id) REFERENCES sv_data.customer(tenant_id, id),
  FOREIGN KEY (tenant_id, route_id) REFERENCES sv_data.distribution_route(tenant_id, id),
  FOREIGN KEY (tenant_id, sales_document_id) REFERENCES sv_data.sales_document(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_order_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  order_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit_price numeric(20,4) NOT NULL CHECK (unit_price >= 0),
  discount numeric(20,4) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax_rate numeric(9,4) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  line_total numeric(20,4) NOT NULL CHECK (line_total >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, line_number),
  FOREIGN KEY (tenant_id, order_id) REFERENCES sv_data.distribution_order(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_collection (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  distributor_id uuid,
  retailer_id uuid NOT NULL,
  amount numeric(20,4) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  collection_date date NOT NULL DEFAULT current_date,
  method text NOT NULL CHECK (method IN ('CASH','BANK_TRANSFER','UPI_REFERENCE','CHEQUE','OTHER')),
  reference text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')),
  reversal_reason text,
  created_by uuid NOT NULL,
  reversed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, distributor_id) REFERENCES sv_data.customer(tenant_id, id),
  FOREIGN KEY (tenant_id, retailer_id) REFERENCES sv_data.customer(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS distribution_route_stop_customer_idx ON sv_data.distribution_route_stop(tenant_id, customer_id, active);
CREATE INDEX IF NOT EXISTS distribution_order_status_idx ON sv_data.distribution_order(tenant_id, branch_id, status, order_date DESC);
CREATE INDEX IF NOT EXISTS distribution_collection_party_idx ON sv_data.distribution_collection(tenant_id, retailer_id, collection_date DESC);

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_order() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status IN ('APPROVED','DISPATCH_READY','FULFILLED','CANCELLED') THEN
    IF to_jsonb(NEW) - ARRAY['status','updated_by','updated_at']
       <> to_jsonb(OLD) - ARRAY['status','updated_by','updated_at'] THEN
      RAISE EXCEPTION 'DISTRIBUTION_ORDER_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'DRAFT' AND NEW.status IN ('SUBMITTED','CANCELLED')) OR
    (OLD.status = 'SUBMITTED' AND NEW.status IN ('APPROVED','CANCELLED')) OR
    (OLD.status = 'APPROVED' AND NEW.status = 'DISPATCH_READY') OR
    (OLD.status = 'DISPATCH_READY' AND NEW.status = 'FULFILLED')
  ) THEN
    RAISE EXCEPTION 'DISTRIBUTION_ORDER_INVALID_STATUS_TRANSITION' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS distribution_order_guard ON sv_data.distribution_order;
CREATE TRIGGER distribution_order_guard BEFORE UPDATE ON sv_data.distribution_order
FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_order();

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_order_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE order_status text;
BEGIN
  SELECT status INTO order_status FROM sv_data.distribution_order
  WHERE tenant_id = OLD.tenant_id AND id = OLD.order_id;
  IF order_status IS NULL OR order_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'DISTRIBUTION_ORDER_LINES_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS distribution_order_line_guard ON sv_data.distribution_order_line;
CREATE TRIGGER distribution_order_line_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_order_line
FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_order_line();

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_collection() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'REVERSED' THEN
    IF NEW.reversal_reason IS NULL OR length(trim(NEW.reversal_reason)) < 3
       OR NEW.reversed_by IS NULL OR NEW.reversed_at IS NULL THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_REVERSAL_REASON_REQUIRED' USING ERRCODE = '22023';
    END IF;
    IF to_jsonb(NEW) - ARRAY['status','reversal_reason','reversed_by','reversed_at']
       <> to_jsonb(OLD) - ARRAY['status','reversal_reason','reversed_by','reversed_at'] THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_FINANCIAL_FIELDS_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS distribution_collection_guard ON sv_data.distribution_collection;
CREATE TRIGGER distribution_collection_guard BEFORE UPDATE ON sv_data.distribution_collection
FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_collection();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'distribution_territory','distribution_route','distribution_route_stop',
    'distribution_order','distribution_order_line','distribution_collection'
  ] LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS distribution_scope_%I ON sv_data.%I', table_name, table_name);
    EXECUTE format(
      'CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id = sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = sv_control.request_tenant() AND m.user_id = sv_control.request_user() AND m.active)) WITH CHECK (tenant_id = sv_control.request_tenant())',
      table_name, table_name
    );
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON sv_data.%I TO sv_tenant_api', table_name);
  END LOOP;
END;
$$;

COMMIT;
