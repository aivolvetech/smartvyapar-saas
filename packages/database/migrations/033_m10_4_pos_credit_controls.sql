BEGIN;
CREATE TABLE sv_data.pos_register (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 name text NOT NULL, warehouse_id uuid NOT NULL, cashier_user_id uuid NOT NULL, active boolean NOT NULL DEFAULT true,
 version integer NOT NULL DEFAULT 1, UNIQUE(tenant_id,id), UNIQUE(tenant_id,warehouse_id,name),
 FOREIGN KEY(tenant_id,warehouse_id) REFERENCES sv_data.warehouse(tenant_id,id),
 FOREIGN KEY(tenant_id,cashier_user_id) REFERENCES sv_control.membership(tenant_id,user_id)
);
CREATE TABLE sv_data.pos_session (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, register_id uuid NOT NULL,
 cashier_user_id uuid NOT NULL, status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
 opening_cash numeric(20,4) NOT NULL CHECK(opening_cash>=0), declared_cash numeric(20,4), expected_cash numeric(20,4),
 variance numeric(20,4), version integer NOT NULL DEFAULT 1, opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
 UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,register_id) REFERENCES sv_data.pos_register(tenant_id,id),
 FOREIGN KEY(tenant_id,cashier_user_id) REFERENCES sv_control.membership(tenant_id,user_id)
);
CREATE UNIQUE INDEX pos_one_open_session ON sv_data.pos_session(tenant_id,register_id) WHERE status='OPEN';
CREATE TABLE sv_data.pos_cash_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, session_id uuid NOT NULL,
 amount numeric(20,4) NOT NULL CHECK(amount<>0), reason text NOT NULL, actor_user_id uuid NOT NULL,
 idempotency_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,idempotency_key),
 FOREIGN KEY(tenant_id,session_id) REFERENCES sv_data.pos_session(tenant_id,id)
);
ALTER TABLE sv_data.sales_document ADD COLUMN pos_session_id uuid,
 ADD FOREIGN KEY(tenant_id,pos_session_id) REFERENCES sv_data.pos_session(tenant_id,id);
CREATE TABLE sv_data.sales_payment_reference (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, document_id uuid NOT NULL,
 method text NOT NULL CHECK(method IN ('CASH','UPI','CARD')),
 amount numeric(20,4) NOT NULL CHECK(amount>0), tendered numeric(20,4) NOT NULL CHECK(tendered>=amount),
 reference text, verification_status text NOT NULL CHECK(verification_status IN ('CASH_DECLARED','UNVERIFIED_REFERENCE')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,document_id) REFERENCES sv_data.sales_document(tenant_id,id),
 CHECK(method='CASH' OR (reference IS NOT NULL AND tendered=amount))
);
CREATE TABLE sv_data.sales_credit_allocation (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, credit_id uuid NOT NULL, invoice_id uuid NOT NULL,
 amount numeric(20,4) NOT NULL CHECK(amount>0), reversal_of uuid, actor_user_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id), UNIQUE(tenant_id,reversal_of),
 FOREIGN KEY(tenant_id,credit_id) REFERENCES sv_data.sales_document(tenant_id,id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES sv_data.sales_document(tenant_id,id),
 FOREIGN KEY(tenant_id,reversal_of) REFERENCES sv_data.sales_credit_allocation(tenant_id,id), CHECK(credit_id<>invoice_id)
);
CREATE TABLE sv_data.sales_reservation (
 tenant_id uuid NOT NULL, line_id uuid NOT NULL, reservation_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,reservation_id),
 FOREIGN KEY(tenant_id,line_id) REFERENCES sv_data.sales_document_line(tenant_id,id),
 FOREIGN KEY(tenant_id,reservation_id) REFERENCES sv_data.stock_reservation(tenant_id,id)
);
CREATE TABLE sv_data.sales_credit_policy (
 tenant_id uuid NOT NULL, organization_id uuid NOT NULL, allow_credit boolean NOT NULL DEFAULT false,
 block_overdue boolean NOT NULL DEFAULT true, exposure_basis text NOT NULL DEFAULT 'SALES_DOMAIN_ONLY'
 CHECK(exposure_basis='SALES_DOMAIN_ONLY'), version integer NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,organization_id), FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['pos_register','pos_session','pos_cash_event','sales_payment_reference','sales_credit_allocation','sales_reservation','sales_credit_policy'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY sales_tenant_scope ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS(SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active))',t);
  EXECUTE format('CREATE POLICY sales_migrator ON sv_data.%I TO CURRENT_USER USING(true)',t);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',t);
  EXECUTE format('GRANT SELECT,INSERT ON sv_data.%I TO sv_tenant_api',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['pos_cash_event','sales_payment_reference','sales_credit_allocation','sales_reservation'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_sales_event BEFORE UPDATE OR DELETE ON sv_data.%I FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation()',t);
 END LOOP;
END $$;
GRANT UPDATE ON sv_data.pos_register,sv_data.pos_session,sv_data.sales_credit_policy TO sv_tenant_api;
CREATE FUNCTION sv_data.guard_closed_pos_session() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN IF OLD.status='CLOSED' THEN RAISE EXCEPTION 'CLOSED_POS_SESSION_IMMUTABLE' USING ERRCODE='42501'; END IF; RETURN NEW; END $$;
CREATE TRIGGER closed_pos_session BEFORE UPDATE ON sv_data.pos_session FOR EACH ROW EXECUTE FUNCTION sv_data.guard_closed_pos_session();

ALTER TABLE sv_data.approval_request DROP CONSTRAINT approval_request_dynamic_record, DROP COLUMN dynamic_record_id;
ALTER TABLE sv_data.approval_request ADD COLUMN sales_document_id uuid,
 ADD COLUMN dynamic_record_id uuid GENERATED ALWAYS AS(CASE WHEN purchase_order_id IS NULL AND sales_document_id IS NULL THEN record_id END) STORED,
 ADD FOREIGN KEY(tenant_id,object_id,dynamic_record_id) REFERENCES sv_data.dynamic_record(tenant_id,object_id,id) ON DELETE CASCADE,
 ADD FOREIGN KEY(tenant_id,sales_document_id) REFERENCES sv_data.sales_document(tenant_id,id),
 ADD CHECK(sales_document_id IS NULL OR (sales_document_id=record_id AND purchase_order_id IS NULL));
CREATE UNIQUE INDEX approval_pending_sales ON sv_data.approval_request(tenant_id,sales_document_id) WHERE sales_document_id IS NOT NULL AND status='PENDING';
COMMIT;
