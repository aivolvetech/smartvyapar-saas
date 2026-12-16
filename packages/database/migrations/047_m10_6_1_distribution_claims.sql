-- M10.6.1: claim approvals and accounting-backed settlement history.
BEGIN;
INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('distribution.claim.read','distribution_claim','READ','View authorized distribution claims'),
 ('distribution.claim.create','distribution_claim','CREATE','Create and submit distribution claims'),
 ('distribution.claim.review','distribution_claim','APPROVE','Approve or reject distribution claims'),
 ('distribution.claim.settle','distribution_claim_settlement','POST','Create and post accounting-backed claim settlements'),
 ('distribution.claim.reverse','distribution_claim_settlement','POST','Reverse accounting-backed claim settlements')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE IF NOT EXISTS sv_data.distribution_claim (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 organization_id uuid NOT NULL,
 branch_id uuid NOT NULL,
 claimant_customer_id uuid NOT NULL,
 source_order_id uuid,
 claim_type text NOT NULL CHECK(claim_type IN ('DAMAGE','EXPIRY','SHORTAGE','SCHEME','PROMOTIONAL_REIMBURSEMENT','DISTRIBUTOR_ADJUSTMENT')),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','PARTIALLY_SETTLED','SETTLED','CANCELLED')),
 claim_date date NOT NULL,
 claimed_amount numeric(20,4) NOT NULL CHECK(claimed_amount>0),
 approved_amount numeric(20,4) CHECK(approved_amount>=0 AND approved_amount<=claimed_amount),
 description text NOT NULL CHECK(length(trim(description)) BETWEEN 3 AND 1000),
 supporting_references jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(supporting_references)='array'),
 created_by uuid NOT NULL,
 reviewed_by uuid,
 reviewed_at timestamptz,
 review_reason text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
 FOREIGN KEY(tenant_id,claimant_customer_id) REFERENCES sv_data.customer(tenant_id,id),
 FOREIGN KEY(tenant_id,source_order_id) REFERENCES sv_data.distribution_order(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_claim_scope_idx ON sv_data.distribution_claim(tenant_id,organization_id,branch_id,status,claim_date DESC);

CREATE TABLE IF NOT EXISTS sv_data.distribution_claim_settlement (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 claim_id uuid NOT NULL,
 idempotency_key text NOT NULL CHECK(length(trim(idempotency_key)) BETWEEN 8 AND 96),
 amount numeric(20,4) NOT NULL CHECK(amount>0),
 voucher_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','APPROVED','POSTED','REVERSED')),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 reversed_by uuid,
 reversed_at timestamptz,
 reversal_reason text,
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,claim_id,idempotency_key),
 UNIQUE(tenant_id,voucher_id),
 FOREIGN KEY(tenant_id,claim_id) REFERENCES sv_data.distribution_claim(tenant_id,id),
 FOREIGN KEY(tenant_id,voucher_id) REFERENCES sv_data.accounting_voucher(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_claim_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 claim_id uuid NOT NULL,
 settlement_id uuid,
 old_status text,
 new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 actor_user_id uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,claim_id) REFERENCES sv_data.distribution_claim(tenant_id,id),
 FOREIGN KEY(tenant_id,settlement_id) REFERENCES sv_data.distribution_claim_settlement(tenant_id,id)
);
DROP TRIGGER IF EXISTS distribution_claim_history_guard ON sv_data.distribution_claim_history;
CREATE TRIGGER distribution_claim_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_claim_history
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();

DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['distribution_claim','distribution_claim_settlement','distribution_claim_history'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
  EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
 END LOOP;
END $$;
REVOKE UPDATE ON sv_data.distribution_claim_history FROM sv_tenant_api;
COMMIT;
