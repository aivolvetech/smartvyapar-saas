-- M10.6 additive closure: distribution records are linked to authoritative
-- sales, inventory and accounting transactions. Existing migrations are not
-- modified.
BEGIN;

ALTER TABLE sv_data.distribution_order
  ADD COLUMN IF NOT EXISTS delivery_document_id uuid,
  ADD COLUMN IF NOT EXISTS invoice_document_id uuid,
  ADD COLUMN IF NOT EXISTS return_document_id uuid,
  ADD COLUMN IF NOT EXISTS credit_note_id uuid;

ALTER TABLE sv_data.distribution_collection
  ADD COLUMN IF NOT EXISTS sales_invoice_id uuid,
  ADD COLUMN IF NOT EXISTS accounting_voucher_id uuid,
  ADD COLUMN IF NOT EXISTS accounting_allocation_id uuid,
  ADD COLUMN IF NOT EXISTS reversal_journal_id uuid;

ALTER TABLE sv_data.distribution_collection
  DROP CONSTRAINT IF EXISTS distribution_collection_status_check;
ALTER TABLE sv_data.distribution_collection
  ADD CONSTRAINT distribution_collection_status_check
  CHECK (status IN ('PENDING_ACCOUNTING','POSTED','REVERSED'));
ALTER TABLE sv_data.distribution_collection
  ALTER COLUMN status SET DEFAULT 'PENDING_ACCOUNTING';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_order_delivery_fk') THEN
    ALTER TABLE sv_data.distribution_order
      ADD CONSTRAINT distribution_order_delivery_fk
      FOREIGN KEY (tenant_id, delivery_document_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_order_invoice_fk') THEN
    ALTER TABLE sv_data.distribution_order
      ADD CONSTRAINT distribution_order_invoice_fk
      FOREIGN KEY (tenant_id, invoice_document_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_order_return_fk') THEN
    ALTER TABLE sv_data.distribution_order
      ADD CONSTRAINT distribution_order_return_fk
      FOREIGN KEY (tenant_id, return_document_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_order_credit_note_fk') THEN
    ALTER TABLE sv_data.distribution_order
      ADD CONSTRAINT distribution_order_credit_note_fk
      FOREIGN KEY (tenant_id, credit_note_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_collection_invoice_fk') THEN
    ALTER TABLE sv_data.distribution_collection
      ADD CONSTRAINT distribution_collection_invoice_fk
      FOREIGN KEY (tenant_id, sales_invoice_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_collection_voucher_fk') THEN
    ALTER TABLE sv_data.distribution_collection
      ADD CONSTRAINT distribution_collection_voucher_fk
      FOREIGN KEY (tenant_id, accounting_voucher_id) REFERENCES sv_data.accounting_voucher(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_collection_allocation_fk') THEN
    ALTER TABLE sv_data.distribution_collection
      ADD CONSTRAINT distribution_collection_allocation_fk
      FOREIGN KEY (tenant_id, accounting_allocation_id) REFERENCES sv_data.accounting_allocation(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_collection_reversal_journal_fk') THEN
    ALTER TABLE sv_data.distribution_collection
      ADD CONSTRAINT distribution_collection_reversal_journal_fk
      FOREIGN KEY (tenant_id, reversal_journal_id) REFERENCES sv_data.journal_entry(tenant_id, id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS distribution_order_sales_links_idx
  ON sv_data.distribution_order(tenant_id, sales_document_id, delivery_document_id, invoice_document_id);
CREATE INDEX IF NOT EXISTS distribution_collection_accounting_links_idx
  ON sv_data.distribution_collection(tenant_id, accounting_voucher_id, sales_invoice_id);

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_order() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status IN ('APPROVED','DISPATCH_READY','FULFILLED','CANCELLED') THEN
    IF to_jsonb(NEW) - ARRAY['status','updated_by','updated_at','delivery_document_id','invoice_document_id','return_document_id','credit_note_id']
       <> to_jsonb(OLD) - ARRAY['status','updated_by','updated_at','delivery_document_id','invoice_document_id','return_document_id','credit_note_id'] THEN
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
  IF NEW.status = 'FULFILLED' AND (NEW.delivery_document_id IS NULL OR NEW.invoice_document_id IS NULL) THEN
    RAISE EXCEPTION 'DISTRIBUTION_ORDER_REQUIRES_POSTED_SALES_DOCUMENTS' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_collection() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE voucher_status text;
BEGIN
  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'POSTED' THEN
    IF NEW.accounting_voucher_id IS NULL THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_REQUIRES_ACCOUNTING_VOUCHER' USING ERRCODE = '23514';
    END IF;
    SELECT status INTO voucher_status FROM sv_data.accounting_voucher
      WHERE tenant_id = NEW.tenant_id AND id = NEW.accounting_voucher_id;
    IF voucher_status IS DISTINCT FROM 'POSTED' THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_REQUIRES_POSTED_VOUCHER' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status = 'REVERSED' THEN
    IF NEW.reversal_reason IS NULL OR length(trim(NEW.reversal_reason)) < 3
       OR NEW.reversed_by IS NULL OR NEW.reversed_at IS NULL
       OR NEW.reversal_journal_id IS NULL THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_REVERSAL_REASON_REQUIRED' USING ERRCODE = '22023';
    END IF;
    IF to_jsonb(NEW) - ARRAY['status','reversal_reason','reversed_by','reversed_at','reversal_journal_id']
       <> to_jsonb(OLD) - ARRAY['status','reversal_reason','reversed_by','reversed_at','reversal_journal_id'] THEN
      RAISE EXCEPTION 'DISTRIBUTION_COLLECTION_FINANCIAL_FIELDS_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS distribution_order_guard ON sv_data.distribution_order;
CREATE TRIGGER distribution_order_guard BEFORE UPDATE ON sv_data.distribution_order
FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_order();
DROP TRIGGER IF EXISTS distribution_collection_guard ON sv_data.distribution_collection;
CREATE TRIGGER distribution_collection_guard BEFORE UPDATE ON sv_data.distribution_collection
FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_collection();

COMMIT;
