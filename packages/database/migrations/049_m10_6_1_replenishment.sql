-- Warehouse stock thresholds and approved, nonposting purchase suggestions.
BEGIN;
INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('distribution.replenishment.read','distribution_replenishment','READ','Read scoped stock planning'),
 ('distribution.replenishment.manage','distribution_replenishment','CREATE','Set thresholds and generate suggestions'),
 ('distribution.replenishment.approve','distribution_replenishment','APPROVE','Approve stock suggestions'),
 ('distribution.replenishment.convert','distribution_replenishment','UPDATE','Convert approved suggestion to purchase order')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE sv_data.distribution_stock_policy (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 organization_id uuid NOT NULL, branch_id uuid NOT NULL, warehouse_id uuid NOT NULL, product_id uuid NOT NULL,
 supplier_id uuid NOT NULL,
 min_stock numeric(18,6) NOT NULL DEFAULT 0 CHECK(min_stock>=0),
 max_stock numeric(18,6) NOT NULL CHECK(max_stock>0),
 safety_stock numeric(18,6) NOT NULL DEFAULT 0 CHECK(safety_stock>=0),
 reorder_level numeric(18,6) NOT NULL CHECK(reorder_level>=0),
 reorder_quantity numeric(18,6) NOT NULL DEFAULT 0 CHECK(reorder_quantity>=0),
 supplier_lead_days integer NOT NULL DEFAULT 0 CHECK(supplier_lead_days BETWEEN 0 AND 365),
 active boolean NOT NULL DEFAULT true, created_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(max_stock>=min_stock AND max_stock>=safety_stock AND max_stock>=reorder_level),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,warehouse_id,product_id),
 FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
 FOREIGN KEY(tenant_id,warehouse_id) REFERENCES sv_data.warehouse(tenant_id,id),
 FOREIGN KEY(tenant_id,product_id) REFERENCES sv_data.product(tenant_id,id),
 FOREIGN KEY(tenant_id,supplier_id) REFERENCES sv_data.supplier(tenant_id,id)
);

CREATE TABLE sv_data.distribution_replenishment (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 policy_id uuid NOT NULL, quantity numeric(18,6) NOT NULL CHECK(quantity>0),
 observed_available numeric(18,6) NOT NULL CHECK(observed_available>=0),
 status text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','APPROVED','CONVERTED','REJECTED','CANCELLED')),
 purchase_order_id uuid, created_by uuid NOT NULL, approved_by uuid, approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,policy_id) REFERENCES sv_data.distribution_stock_policy(tenant_id,id),
 FOREIGN KEY(tenant_id,purchase_order_id) REFERENCES sv_data.purchase_document(tenant_id,id)
);
CREATE UNIQUE INDEX distribution_replenishment_open_idx ON sv_data.distribution_replenishment(tenant_id,policy_id)
 WHERE status IN ('PENDING_APPROVAL','APPROVED');
CREATE TABLE sv_data.distribution_replenishment_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 suggestion_id uuid NOT NULL,old_status text,new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),actor_user_id uuid NOT NULL,happened_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,suggestion_id) REFERENCES sv_data.distribution_replenishment(tenant_id,id)
);
CREATE TRIGGER distribution_replenishment_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_replenishment_history
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();
DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['distribution_stock_policy','distribution_replenishment','distribution_replenishment_history'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
  EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
 END LOOP;
END $$;
REVOKE UPDATE ON sv_data.distribution_replenishment_history FROM sv_tenant_api;
COMMIT;
