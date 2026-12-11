BEGIN;

CREATE TABLE sv_data.accounting_book (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  organization_id uuid NOT NULL, code text NOT NULL, name text NOT NULL,
  base_currency char(3) NOT NULL DEFAULT 'INR', active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, organization_id, code),
  FOREIGN KEY (tenant_id) REFERENCES sv_control.tenant(id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id,id)
);

CREATE TABLE sv_data.account_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, parent_id uuid, code text NOT NULL, name text NOT NULL,
  classification text NOT NULL CHECK (classification IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  normal_balance text NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,code),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,parent_id) REFERENCES sv_data.account_group(tenant_id,id)
);

CREATE TABLE sv_data.account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, group_id uuid NOT NULL, code text NOT NULL, name text NOT NULL,
  classification text NOT NULL CHECK (classification IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  normal_balance text NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
  posting_allowed boolean NOT NULL DEFAULT true, control_type text,
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,code),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,group_id) REFERENCES sv_data.account_group(tenant_id,id),
  CHECK (control_type IS NULL OR control_type IN ('AR','AP','INVENTORY','TAX_INPUT','TAX_OUTPUT','CASH','BANK','CLEARING','EQUITY'))
);

CREATE TABLE sv_data.accounting_period (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, financial_year_id uuid NOT NULL, starts_on date NOT NULL,
  ends_on date NOT NULL, status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SOFT_CLOSED','HARD_CLOSED')),
  closed_at timestamptz, closed_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,starts_on), CHECK (ends_on >= starts_on),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,financial_year_id) REFERENCES sv_data.financial_year(tenant_id,id)
);

CREATE TABLE sv_data.journal_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, organization_id uuid NOT NULL, branch_id uuid,
  period_id uuid NOT NULL, journal_number text NOT NULL, entry_date date NOT NULL,
  currency char(3) NOT NULL DEFAULT 'INR', status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','POSTED','REVERSED','REJECTED','CANCELLED')),
  source_type text, source_id uuid, source_event_id uuid, narration text NOT NULL DEFAULT '',
  reversal_of_id uuid, version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  posted_at timestamptz, posted_by uuid, owner_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,journal_number),
  UNIQUE (tenant_id,source_type,source_id), UNIQUE (tenant_id,source_event_id),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
  FOREIGN KEY (tenant_id,period_id) REFERENCES sv_data.accounting_period(tenant_id,id),
  FOREIGN KEY (tenant_id,reversal_of_id) REFERENCES sv_data.journal_entry(tenant_id,id)
);

CREATE TABLE sv_data.journal_entry_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  journal_id uuid NOT NULL, line_number integer NOT NULL CHECK (line_number > 0),
  account_id uuid NOT NULL, party_type text, party_id uuid, description text NOT NULL DEFAULT '',
  debit numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit >= 0), credit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  cost_center text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,journal_id,line_number),
  CHECK ((debit = 0 AND credit > 0) OR (credit = 0 AND debit > 0)),
  FOREIGN KEY (tenant_id,journal_id) REFERENCES sv_data.journal_entry(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES sv_data.account(tenant_id,id)
);

CREATE TABLE sv_data.accounting_voucher (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, organization_id uuid NOT NULL, branch_id uuid,
  voucher_type text NOT NULL CHECK (voucher_type IN ('PAYMENT','RECEIPT','CONTRA','JOURNAL','EXPENSE','OPENING_BALANCE')),
  voucher_number text NOT NULL, voucher_date date NOT NULL, party_type text, party_id uuid,
  payment_method text, reference_number text, narration text NOT NULL DEFAULT '', journal_id uuid,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','POSTED','REVERSED','CANCELLED')),
  owner_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,voucher_number),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
  FOREIGN KEY (tenant_id,journal_id) REFERENCES sv_data.journal_entry(tenant_id,id)
);

CREATE TABLE sv_data.accounting_open_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, organization_id uuid NOT NULL, party_type text NOT NULL CHECK (party_type IN ('CUSTOMER','SUPPLIER')),
  party_id uuid NOT NULL, journal_line_id uuid NOT NULL, document_type text NOT NULL, document_id uuid,
  original_amount numeric(20,4) NOT NULL CHECK (original_amount >= 0), allocated_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  due_date date, currency char(3) NOT NULL DEFAULT 'INR', status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PARTIALLY_ALLOCATED','SETTLED','REVERSED')),
  UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,journal_line_id) REFERENCES sv_data.journal_entry_line(tenant_id,id),
  CHECK (allocated_amount <= original_amount)
);

CREATE TABLE sv_data.accounting_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, source_open_item_id uuid NOT NULL, target_open_item_id uuid NOT NULL,
  amount numeric(20,4) NOT NULL CHECK (amount > 0), currency char(3) NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')), reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), reversed_at timestamptz,
  UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,source_open_item_id) REFERENCES sv_data.accounting_open_item(tenant_id,id),
  FOREIGN KEY (tenant_id,target_open_item_id) REFERENCES sv_data.accounting_open_item(tenant_id,id),
  CHECK (source_open_item_id <> target_open_item_id)
);

CREATE TABLE sv_data.bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  book_id uuid NOT NULL, organization_id uuid NOT NULL, account_id uuid NOT NULL,
  bank_name text NOT NULL, account_name text NOT NULL, account_number_ciphertext text NOT NULL,
  account_number_last4 text NOT NULL CHECK (length(account_number_last4) BETWEEN 2 AND 4), ifsc_masked text,
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES sv_data.account(tenant_id,id)
);

CREATE TABLE sv_data.bank_statement_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  bank_account_id uuid NOT NULL, file_hash text NOT NULL, period_start date, period_end date,
  opening_balance numeric(20,4), closing_balance numeric(20,4), row_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'IMPORTED' CHECK (status IN ('IMPORTED','RECONCILED','REVERSED')),
  imported_by uuid NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,bank_account_id,file_hash), FOREIGN KEY (tenant_id,bank_account_id) REFERENCES sv_data.bank_account(tenant_id,id)
);

CREATE TABLE sv_data.bank_statement_transaction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  import_id uuid NOT NULL, bank_account_id uuid NOT NULL, transaction_date date NOT NULL, value_date date,
  debit numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit >= 0), credit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  reference text NOT NULL DEFAULT '', description text NOT NULL DEFAULT '', balance numeric(20,4),
  status text NOT NULL DEFAULT 'UNRECONCILED' CHECK (status IN ('UNRECONCILED','SUGGESTED','RECONCILED','REVERSED')),
  UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,import_id) REFERENCES sv_data.bank_statement_import(tenant_id,id),
  FOREIGN KEY (tenant_id,bank_account_id) REFERENCES sv_data.bank_account(tenant_id,id),
  CHECK ((debit = 0 AND credit >= 0) OR (credit = 0 AND debit >= 0))
);

CREATE TABLE sv_data.bank_reconciliation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  bank_transaction_id uuid NOT NULL, journal_id uuid NOT NULL, amount numeric(20,4) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','REVERSED')), matched_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,bank_transaction_id) REFERENCES sv_data.bank_statement_transaction(tenant_id,id),
  FOREIGN KEY (tenant_id,journal_id) REFERENCES sv_data.journal_entry(tenant_id,id)
);

CREATE TABLE sv_data.accounting_event_processing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, event_source text NOT NULL,
  source_event_id uuid NOT NULL, organization_id uuid NOT NULL, status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSED','FAILED','SKIPPED')), journal_id uuid, failure_reason text,
  attempts integer NOT NULL DEFAULT 0, last_attempt_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,event_source,source_event_id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,journal_id) REFERENCES sv_data.journal_entry(tenant_id,id)
);

CREATE TABLE sv_data.accounting_mapping (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, book_id uuid NOT NULL,
  mapping_key text NOT NULL, account_id uuid NOT NULL, active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,book_id,mapping_key),
  FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES sv_data.account(tenant_id,id)
);

CREATE TABLE sv_data.opening_balance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, book_id uuid NOT NULL,
  organization_id uuid NOT NULL, account_id uuid NOT NULL, as_of_date date NOT NULL,
  debit numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit >= 0), credit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  source_journal_id uuid, UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,book_id) REFERENCES sv_data.accounting_book(tenant_id,id),
  FOREIGN KEY (tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY (tenant_id,account_id) REFERENCES sv_data.account(tenant_id,id),
  FOREIGN KEY (tenant_id,source_journal_id) REFERENCES sv_data.journal_entry(tenant_id,id), CHECK ((debit=0) <> (credit=0))
);

CREATE TABLE sv_data.accounting_period_close (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, period_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('SOFT_CLOSE','HARD_CLOSE','REOPEN')), reason text NOT NULL,
  actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,period_id) REFERENCES sv_data.accounting_period(tenant_id,id)
);

CREATE TABLE sv_data.accounting_audit_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, entity_type text NOT NULL,
  entity_id uuid NOT NULL, action text NOT NULL, before_json jsonb, after_json jsonb,
  actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id,id)
);

CREATE OR REPLACE FUNCTION sv_data.prevent_posted_journal_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status IN ('POSTED','REVERSED') THEN
    RAISE EXCEPTION 'Posted accounting records are immutable';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER journal_immutable BEFORE UPDATE OR DELETE ON sv_data.journal_entry FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_posted_journal_mutation();
CREATE OR REPLACE FUNCTION sv_data.prevent_posted_journal_line_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM sv_data.journal_entry j WHERE j.tenant_id=OLD.tenant_id AND j.id=OLD.journal_id AND j.status IN ('POSTED','REVERSED')) THEN
    RAISE EXCEPTION 'Posted accounting lines are immutable';
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER journal_line_immutable BEFORE UPDATE OR DELETE ON sv_data.journal_entry_line FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_posted_journal_line_mutation();

CREATE OR REPLACE FUNCTION sv_data.assert_posted_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n integer;
BEGIN
  IF NEW.status IN ('POSTED','REVERSED') THEN
    SELECT count(*),coalesce(sum(debit),0),coalesce(sum(credit),0) INTO n,d,c FROM sv_data.journal_entry_line WHERE tenant_id=NEW.tenant_id AND journal_id=NEW.id;
    IF n < 2 OR d <> c THEN RAISE EXCEPTION 'Posted journal must have at least two balanced lines'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER journal_balance AFTER INSERT OR UPDATE OF status ON sv_data.journal_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sv_data.assert_posted_journal_balanced();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_book','account_group','account','accounting_period','journal_entry','journal_entry_line','accounting_voucher','accounting_open_item','accounting_allocation','bank_account','bank_statement_import','bank_statement_transaction','bank_reconciliation','accounting_event_processing','accounting_mapping','opening_balance','accounting_period_close','accounting_audit_history'] LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON sv_data.%I TO sv_tenant_api,sv_worker_api',t);
  END LOOP;
END $$;

INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
('accounting.read','accounting','READ','Accounting read'),('accounting.accounts.manage','account','UPDATE','Manage chart of accounts'),
('accounting.journal.create','journal_entry','CREATE','Create journal'),('accounting.journal.approve','journal_entry','UPDATE','Approve journal'),
('accounting.journal.post','journal_entry','UPDATE','Post journal'),('accounting.journal.reverse','journal_entry','UPDATE','Reverse journal'),
('accounting.receipt.create','accounting_voucher','CREATE','Create customer receipt'),('accounting.payment.create','accounting_voucher','CREATE','Create supplier payment'),
('accounting.bank.manage','bank_account','UPDATE','Manage bank accounts'),('accounting.bank.import','bank_statement','CREATE','Import bank statements'),
('accounting.bank.reconcile','bank_reconciliation','UPDATE','Reconcile bank'),('accounting.expense.post','accounting_voucher','UPDATE','Post expenses'),
('accounting.reports.read','financial_report','READ','Read financial reports'),('accounting.opening.manage','opening_balance','UPDATE','Manage opening balances'),
('accounting.mapping.manage','accounting_mapping','UPDATE','Manage accounting mappings'),('accounting.period.close','accounting_period','UPDATE','Close or reopen accounting periods')
ON CONFLICT(code) DO NOTHING;
UPDATE sv_control.feature_catalog SET implementation_available=true WHERE code='accounting_management';

COMMIT;
