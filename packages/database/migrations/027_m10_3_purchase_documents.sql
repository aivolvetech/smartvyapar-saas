BEGIN;

INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('purchase.order.create', 'purchase_order', 'CREATE', 'Create purchase orders'),
  ('purchase.order.edit', 'purchase_order', 'UPDATE', 'Edit and submit purchase orders'),
  ('purchase.order.approve', 'purchase_order', 'APPROVE', 'Approve purchase orders'),
  ('purchase.receipt.post', 'goods_receipt', 'POST', 'Post goods receipts'),
  ('purchase.invoice.post', 'purchase_invoice', 'POST', 'Post supplier invoices'),
  ('purchase.return.post', 'purchase_return', 'POST', 'Post purchase returns'),
  ('purchase.debit_note.create', 'supplier_debit_note', 'CREATE', 'Issue buyer debit notes'),
  ('purchase.cancel', 'purchase_order', 'UPDATE', 'Cancel eligible orders'),
  ('purchase.reverse', 'purchase_document', 'POST', 'Reverse posted purchase documents'),
  ('purchase.cost.read', 'purchase_document', 'READ', 'Read purchase prices, taxes, and totals')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE sv_data.purchase_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  kind text NOT NULL CHECK (kind IN ('ORDER', 'RECEIPT', 'INVOICE', 'RETURN', 'DEBIT_NOTE')),
  number text NOT NULL,
  status text NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  financial_year_id uuid NOT NULL,
  document_date date NOT NULL,
  expected_delivery_date date CHECK (expected_delivery_date >= document_date),
  payment_terms text NOT NULL DEFAULT '',
  reference text,
  order_id uuid,
  source_document_id uuid,
  inventory_transaction_id uuid,
  currency char(3) NOT NULL,
  freight numeric(20,4) NOT NULL DEFAULT 0 CHECK (freight >= 0),
  additional_charges numeric(20,4) NOT NULL DEFAULT 0 CHECK (additional_charges >= 0),
  rounding numeric(20,4) NOT NULL DEFAULT 0,
  total numeric(20,4) NOT NULL CHECK (total >= 0),
  remarks text NOT NULL DEFAULT '',
  owner_user_id uuid NOT NULL,
  record_type_id uuid,
  custom_data_json jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, organization_id, branch_id, number),
  UNIQUE (tenant_id, inventory_transaction_id),
  CHECK (
    (kind = 'ORDER' AND status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'CONFIRMED',
      'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED', 'CANCELLED'))
    OR (kind <> 'ORDER' AND status IN ('DRAFT', 'POSTED', 'REVERSED', 'CANCELLED'))
  ),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES sv_data.supplier(tenant_id, id),
  FOREIGN KEY (tenant_id, financial_year_id) REFERENCES sv_data.financial_year(tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES sv_data.purchase_document(tenant_id, id),
  FOREIGN KEY (tenant_id, source_document_id) REFERENCES sv_data.purchase_document(tenant_id, id),
  FOREIGN KEY (tenant_id, inventory_transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);

CREATE UNIQUE INDEX purchase_supplier_invoice_reference
  ON sv_data.purchase_document (tenant_id, supplier_id, financial_year_id, lower(btrim(reference)))
  WHERE kind = 'INVOICE' AND reference IS NOT NULL AND status <> 'CANCELLED';

CREATE INDEX purchase_document_list
  ON sv_data.purchase_document (tenant_id, kind, warehouse_id, document_date DESC, id);
CREATE INDEX purchase_order_documents ON sv_data.purchase_document (tenant_id, order_id);
CREATE INDEX purchase_source_documents ON sv_data.purchase_document (tenant_id, source_document_id);

CREATE TABLE sv_data.purchase_document_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  rejected_base_quantity numeric(18,6) NOT NULL DEFAULT 0 CHECK (rejected_base_quantity >= 0),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  unit_discount numeric(14,4) NOT NULL CHECK (unit_discount BETWEEN 0 AND unit_price),
  gross_amount numeric(20,4) NOT NULL CHECK (gross_amount >= 0),
  tax_snapshot jsonb NOT NULL,
  location_id uuid,
  batch_id uuid,
  serial_numbers text[] NOT NULL DEFAULT '{}',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, line_number),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sv_data.purchase_document(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id)
);

CREATE TABLE sv_data.purchase_document_match (
  tenant_id uuid NOT NULL,
  line_id uuid NOT NULL,
  matched_line_id uuid NOT NULL,
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  PRIMARY KEY (tenant_id, line_id, matched_line_id),
  CHECK (line_id <> matched_line_id),
  FOREIGN KEY (tenant_id, line_id) REFERENCES sv_data.purchase_document_line(tenant_id, id),
  FOREIGN KEY (tenant_id, matched_line_id) REFERENCES sv_data.purchase_document_line(tenant_id, id)
);
CREATE INDEX purchase_reverse_match ON sv_data.purchase_document_match (tenant_id, matched_line_id);

CREATE TABLE sv_data.purchase_document_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  action text NOT NULL,
  status text NOT NULL,
  reason text,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_id, version),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sv_data.purchase_document(tenant_id, id)
);

CREATE TABLE sv_data.supplier_payable_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('INVOICE_POSTED', 'RETURN_POSTED', 'DOCUMENT_REVERSED')),
  currency char(3) NOT NULL,
  payable_delta numeric(20,4) NOT NULL,
  input_tax_delta numeric(20,4) NOT NULL,
  freight_delta numeric(20,4) NOT NULL,
  additional_charges_delta numeric(20,4) NOT NULL,
  inventory_value_delta numeric(20,4) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_id, event_type),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sv_data.purchase_document(tenant_id, id)
);

CREATE FUNCTION sv_data.guard_posted_purchase_document() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status IN ('POSTED', 'REVERSED', 'CLOSED', 'CANCELLED') THEN
    IF OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
       AND NEW.version = OLD.version + 1
       AND to_jsonb(NEW) - ARRAY['status', 'version'] = to_jsonb(OLD) - ARRAY['status', 'version'] THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FINAL_PURCHASE_DOCUMENT_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_document_guard
  BEFORE UPDATE ON sv_data.purchase_document
  FOR EACH ROW EXECUTE FUNCTION sv_data.guard_posted_purchase_document();

CREATE FUNCTION sv_data.guard_purchase_line_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  parent_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.document_id) IS DISTINCT FROM (OLD.tenant_id, OLD.document_id) THEN
    RAISE EXCEPTION 'PURCHASE_LINE_PARENT_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO parent_status FROM sv_data.purchase_document
      WHERE (tenant_id, id) = (OLD.tenant_id, OLD.document_id) FOR UPDATE;
  ELSE
    SELECT status INTO parent_status FROM sv_data.purchase_document
      WHERE (tenant_id, id) = (NEW.tenant_id, NEW.document_id) FOR UPDATE;
  END IF;
  IF parent_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'ONLY_DRAFT_PURCHASE_LINES_EDITABLE' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_line_guard BEFORE INSERT OR UPDATE OR DELETE
  ON sv_data.purchase_document_line FOR EACH ROW EXECUTE FUNCTION sv_data.guard_purchase_line_mutation();

CREATE TRIGGER purchase_match_immutable BEFORE UPDATE OR DELETE ON sv_data.purchase_document_match
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();
CREATE TRIGGER purchase_history_immutable BEFORE UPDATE OR DELETE ON sv_data.purchase_document_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();
CREATE TRIGGER supplier_payable_event_immutable BEFORE UPDATE OR DELETE ON sv_data.supplier_payable_event
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'purchase_document', 'purchase_document_line', 'purchase_document_match',
    'purchase_document_history', 'supplier_payable_event'
  ] LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_purchase_scope ON sv_data.%I TO sv_tenant_api
       USING (tenant_id = sv_control.request_tenant() AND EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = sv_control.request_tenant()
           AND m.user_id = sv_control.request_user() AND m.active
       ))', table_name
    );
    EXECUTE format('CREATE POLICY purchase_migrator ON sv_data.%I TO CURRENT_USER USING (true)', table_name);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api', table_name);
    EXECUTE format('GRANT SELECT, INSERT ON sv_data.%I TO sv_tenant_api', table_name);
  END LOOP;
END;
$$;

GRANT UPDATE ON sv_data.purchase_document TO sv_tenant_api;
GRANT UPDATE, DELETE ON sv_data.purchase_document_line TO sv_tenant_api;

COMMIT;
