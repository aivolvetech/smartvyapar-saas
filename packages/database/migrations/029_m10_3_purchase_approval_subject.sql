BEGIN;

ALTER TABLE sv_data.approval_request
  ADD COLUMN purchase_order_id uuid,
  ADD COLUMN dynamic_record_id uuid GENERATED ALWAYS AS
    (CASE WHEN purchase_order_id IS NULL THEN record_id END) STORED;
ALTER TABLE sv_data.approval_request
  DROP CONSTRAINT approval_request_tenant_id_object_id_record_id_fkey,
  ADD CONSTRAINT approval_request_dynamic_record
    FOREIGN KEY (tenant_id, object_id, dynamic_record_id)
    REFERENCES sv_data.dynamic_record(tenant_id, object_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT approval_request_purchase_order
    FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES sv_data.purchase_document (tenant_id, id),
  ADD CONSTRAINT approval_request_one_subject
    CHECK (purchase_order_id IS NULL OR purchase_order_id = record_id);

CREATE UNIQUE INDEX approval_request_pending_purchase
  ON sv_data.approval_request(tenant_id, purchase_order_id)
  WHERE purchase_order_id IS NOT NULL AND status = 'PENDING';

COMMIT;
