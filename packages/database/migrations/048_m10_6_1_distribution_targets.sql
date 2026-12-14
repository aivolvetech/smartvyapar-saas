-- Approved distribution targets; achievement is calculated from posted source records.
BEGIN;
INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('distribution.target.read','distribution_target','READ','View scoped targets and actual achievement'),
 ('distribution.target.manage','distribution_target','CREATE','Create distribution targets'),
 ('distribution.target.approve','distribution_target','APPROVE','Approve distribution targets')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE sv_data.distribution_target (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 organization_id uuid NOT NULL,
 branch_id uuid NOT NULL,
 code text NOT NULL CHECK(length(trim(code)) BETWEEN 1 AND 40),
 metric text NOT NULL CHECK(metric IN ('QUANTITY','REVENUE','COLLECTION','OUTLET_COVERAGE','PRODUCTIVE_VISIT')),
 subject_type text NOT NULL CHECK(subject_type IN ('REPRESENTATIVE','DISTRIBUTOR','RETAILER','TERRITORY','PRODUCT','CATEGORY','BRAND')),
 subject_id uuid NOT NULL,
 period_type text NOT NULL CHECK(period_type IN ('DAILY','WEEKLY','MONTHLY','QUARTERLY','ANNUAL')),
 starts_on date NOT NULL,
 ends_on date NOT NULL,
 target_amount numeric(20,6) NOT NULL CHECK(target_amount>0),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED')),
 created_by uuid NOT NULL,
 approved_by uuid,
 approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(ends_on>=starts_on),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,organization_id,branch_id,code),
 FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id)
);
CREATE INDEX distribution_target_scope_idx ON sv_data.distribution_target(tenant_id,organization_id,branch_id,starts_on,ends_on);
CREATE TABLE sv_data.distribution_target_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 target_id uuid NOT NULL, old_status text, new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500), actor_user_id uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,target_id) REFERENCES sv_data.distribution_target(tenant_id,id)
);
CREATE TRIGGER distribution_target_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_target_history
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();
DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['distribution_target','distribution_target_history'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
  EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
 END LOOP;
END $$;
REVOKE UPDATE ON sv_data.distribution_target_history FROM sv_tenant_api;
COMMIT;
