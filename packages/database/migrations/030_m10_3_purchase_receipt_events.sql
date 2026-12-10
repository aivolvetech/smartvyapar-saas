BEGIN;

ALTER TABLE sv_data.supplier_payable_event
  DROP CONSTRAINT supplier_payable_event_event_type_check,
  ADD CONSTRAINT purchase_event_type_check CHECK (
    event_type IN ('RECEIPT_POSTED', 'INVOICE_POSTED', 'RETURN_POSTED', 'DOCUMENT_REVERSED')
  );

CREATE UNIQUE INDEX purchase_receipt_delivery_reference
  ON sv_data.purchase_document (tenant_id, order_id, lower(btrim(reference)))
  WHERE kind = 'RECEIPT' AND order_id IS NOT NULL AND reference IS NOT NULL AND status <> 'CANCELLED';

COMMIT;
