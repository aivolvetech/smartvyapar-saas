-- M10.6.1: primary-channel Sales document scheme snapshots and budget reservation events.
BEGIN;
ALTER TABLE sv_data.distribution_applied_scheme
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS sales_document_id uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_applied_scheme_sales_doc_fk') THEN
    ALTER TABLE sv_data.distribution_applied_scheme
      ADD CONSTRAINT distribution_applied_scheme_sales_doc_fk
      FOREIGN KEY (tenant_id, sales_document_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_applied_scheme_target_chk') THEN
    ALTER TABLE sv_data.distribution_applied_scheme
      ADD CONSTRAINT distribution_applied_scheme_target_chk
      CHECK ((order_id IS NOT NULL AND sales_document_id IS NULL) OR (order_id IS NULL AND sales_document_id IS NOT NULL));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS distribution_applied_scheme_sales_uniq
  ON sv_data.distribution_applied_scheme(tenant_id, sales_document_id, scheme_id, paid_line_number)
  WHERE sales_document_id IS NOT NULL;

ALTER TABLE sv_data.distribution_scheme_budget_event
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS sales_document_id uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_scheme_budget_event_sales_doc_fk') THEN
    ALTER TABLE sv_data.distribution_scheme_budget_event
      ADD CONSTRAINT distribution_scheme_budget_event_sales_doc_fk
      FOREIGN KEY (tenant_id, sales_document_id) REFERENCES sv_data.sales_document(tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'distribution_scheme_budget_event_target_chk') THEN
    ALTER TABLE sv_data.distribution_scheme_budget_event
      ADD CONSTRAINT distribution_scheme_budget_event_target_chk
      CHECK ((order_id IS NOT NULL AND sales_document_id IS NULL) OR (order_id IS NULL AND sales_document_id IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS distribution_scheme_budget_sales_idx
  ON sv_data.distribution_scheme_budget_event(tenant_id, sales_document_id, scheme_id)
  WHERE sales_document_id IS NOT NULL;
COMMIT;
