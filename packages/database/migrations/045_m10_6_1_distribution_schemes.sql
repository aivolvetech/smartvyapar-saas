-- M10.6.1 approved schemes and immutable order application snapshots.
BEGIN;
INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('distribution.scheme.read','distribution_scheme','READ','View eligible distribution schemes'),
 ('distribution.scheme.manage','distribution_scheme','CREATE','Create and submit distribution schemes'),
 ('distribution.scheme.approve','distribution_scheme','APPROVE','Approve distribution schemes'),
 ('distribution.scheme.activate','distribution_scheme','POST','Activate or cancel approved schemes')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE IF NOT EXISTS sv_data.distribution_scheme (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 organization_id uuid NOT NULL,
 branch_id uuid NOT NULL,
 code text NOT NULL CHECK(length(trim(code)) BETWEEN 1 AND 32),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 160),
 scheme_type text NOT NULL CHECK(scheme_type IN ('PERCENT','FIXED','QUANTITY_SLAB','VALUE_SLAB','BUY_X_GET_Y','FREE_PRODUCT')),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PENDING_APPROVAL','APPROVED','ACTIVE','EXPIRED','CANCELLED')),
 channel text NOT NULL DEFAULT 'SECONDARY' CHECK(channel IN ('PRIMARY','SECONDARY','BOTH')),
 product_id uuid,
 category_id uuid,
 brand_id uuid,
 distributor_id uuid,
 retailer_id uuid,
 starts_on date NOT NULL,
 ends_on date NOT NULL,
 priority integer NOT NULL DEFAULT 100 CHECK(priority>=0),
 exclusive boolean NOT NULL DEFAULT false,
 stackable boolean NOT NULL DEFAULT false,
 discount_percent numeric(10,4) NOT NULL DEFAULT 0 CHECK(discount_percent BETWEEN 0 AND 100),
 discount_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK(discount_amount>=0),
 min_quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK(min_quantity>=0),
 min_value numeric(20,4) NOT NULL DEFAULT 0 CHECK(min_value>=0),
 buy_quantity numeric(20,6),
 free_quantity numeric(20,6),
 free_product_id uuid,
 maximum_benefit numeric(20,4),
 budget_amount numeric(20,4),
 reserved_benefit numeric(20,4) NOT NULL DEFAULT 0 CHECK(reserved_benefit>=0),
 created_by uuid NOT NULL,
 approved_by uuid,
 approved_at timestamptz,
 activated_by uuid,
 activated_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(ends_on>=starts_on),
 CHECK(maximum_benefit IS NULL OR maximum_benefit>0),
 CHECK(budget_amount IS NULL OR budget_amount>0),
 CHECK(budget_amount IS NULL OR reserved_benefit<=budget_amount),
 CHECK(scheme_type NOT IN ('BUY_X_GET_Y','FREE_PRODUCT') OR (buy_quantity>0 AND free_quantity>0 AND free_product_id IS NOT NULL)),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,organization_id,code),
 FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
 FOREIGN KEY(tenant_id,product_id) REFERENCES sv_data.product(tenant_id,id),
 FOREIGN KEY(tenant_id,category_id) REFERENCES sv_data.product_category(tenant_id,id),
 FOREIGN KEY(tenant_id,brand_id) REFERENCES sv_data.brand(tenant_id,id),
 FOREIGN KEY(tenant_id,distributor_id) REFERENCES sv_data.customer(tenant_id,id),
 FOREIGN KEY(tenant_id,retailer_id) REFERENCES sv_data.customer(tenant_id,id),
 FOREIGN KEY(tenant_id,free_product_id) REFERENCES sv_data.product(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_scheme_eligible_idx ON sv_data.distribution_scheme(tenant_id,organization_id,branch_id,status,starts_on,ends_on,priority);

CREATE TABLE IF NOT EXISTS sv_data.distribution_scheme_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 scheme_id uuid NOT NULL,
 old_status text,
 new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 actor_user_id uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,scheme_id) REFERENCES sv_data.distribution_scheme(tenant_id,id)
);
DROP TRIGGER IF EXISTS distribution_scheme_history_guard ON sv_data.distribution_scheme_history;
CREATE TRIGGER distribution_scheme_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_scheme_history
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();

CREATE TABLE IF NOT EXISTS sv_data.distribution_applied_scheme (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 order_id uuid NOT NULL,
 scheme_id uuid NOT NULL,
 paid_line_number integer NOT NULL CHECK(paid_line_number>0),
 free_line_number integer,
 monetary_benefit numeric(20,4) NOT NULL CHECK(monetary_benefit>=0),
 free_quantity numeric(20,6) NOT NULL DEFAULT 0 CHECK(free_quantity>=0),
 snapshot_json jsonb NOT NULL,
 applied_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,order_id,scheme_id,paid_line_number),
 FOREIGN KEY(tenant_id,order_id) REFERENCES sv_data.distribution_order(tenant_id,id),
 FOREIGN KEY(tenant_id,scheme_id) REFERENCES sv_data.distribution_scheme(tenant_id,id)
);
DROP TRIGGER IF EXISTS distribution_applied_scheme_guard ON sv_data.distribution_applied_scheme;
CREATE TRIGGER distribution_applied_scheme_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_applied_scheme
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();

DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['distribution_scheme','distribution_scheme_history','distribution_applied_scheme'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
  EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
 END LOOP;
END $$;
REVOKE UPDATE ON sv_data.distribution_scheme_history,sv_data.distribution_applied_scheme FROM sv_tenant_api;
COMMIT;
