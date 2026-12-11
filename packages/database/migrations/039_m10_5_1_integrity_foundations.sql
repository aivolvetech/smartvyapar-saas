BEGIN;

ALTER TABLE sv_data.account
  DROP CONSTRAINT IF EXISTS account_control_type_check;
ALTER TABLE sv_data.account
  ADD CONSTRAINT account_control_type_check CHECK (
    control_type IS NULL OR control_type IN (
      'AR','AP','INVENTORY','TAX_INPUT','TAX_OUTPUT','CASH','BANK','CLEARING','GRNI','EQUITY'
    )
  );

CREATE TABLE sv_data.accounting_voucher_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  voucher_id uuid NOT NULL, line_number integer NOT NULL CHECK (line_number > 0),
  account_id uuid NOT NULL, party_type text, party_id uuid, description text NOT NULL DEFAULT '',
  debit numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,voucher_id,line_number),
  CHECK ((debit = 0 AND credit > 0) OR (credit = 0 AND debit > 0)),
  FOREIGN KEY (tenant_id,voucher_id) REFERENCES sv_data.accounting_voucher(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES sv_data.account(tenant_id,id)
);

CREATE INDEX accounting_open_item_party_idx
  ON sv_data.accounting_open_item(tenant_id,party_type,party_id,status);
CREATE INDEX accounting_journal_party_idx
  ON sv_data.journal_entry_line(tenant_id,party_type,party_id);

CREATE OR REPLACE FUNCTION sv_data.prevent_posted_journal_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status IN ('POSTED','REVERSED') THEN
    IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
       AND NEW.version = OLD.version + 1
       AND to_jsonb(NEW) - ARRAY['status','version','posted_at','posted_by']
           = to_jsonb(OLD) - ARRAY['status','version','posted_at','posted_by'] THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Posted accounting records are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;

CREATE OR REPLACE FUNCTION sv_data.prevent_posted_journal_line_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM sv_data.journal_entry j
    WHERE j.tenant_id=OLD.tenant_id AND j.id=OLD.journal_id
      AND j.status IN ('POSTED','REVERSED')
  ) THEN
    RAISE EXCEPTION 'Posted accounting lines are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_voucher_line'] LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON sv_data.%I TO sv_tenant_api,sv_worker_api',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON sv_data.%I FOR ALL TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=%I.tenant_id AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=%I.tenant_id AND m.user_id=sv_control.request_user() AND m.active))',t,t,t);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)',t);
  END LOOP;
END $$;

INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('accounting.ledger.read','accounting_open_item','READ','Read customer and supplier ledgers'),
 ('accounting.allocation.create','accounting_allocation','CREATE','Allocate receipts, payments and credits'),
 ('accounting.voucher.create','accounting_voucher','CREATE','Create accounting voucher'),
 ('accounting.voucher.post','accounting_voucher','POST','Post accounting voucher'),
 ('accounting.period.manage','accounting_period','UPDATE','Manage accounting periods'),
 ('accounting.bank.read','bank_account','READ','Read bank books and statements')
ON CONFLICT(code) DO NOTHING;

COMMIT;
