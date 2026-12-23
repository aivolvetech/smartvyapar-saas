-- Add optional primary supplier lookup and verbatim scheme reference.
ALTER TABLE sv_data.product
  ADD COLUMN IF NOT EXISTS primary_supplier_id uuid,
  ADD COLUMN IF NOT EXISTS product_scheme_value text NOT NULL DEFAULT '';
ALTER TABLE sv_data.product
  ADD CONSTRAINT product_primary_supplier_fk FOREIGN KEY (tenant_id, primary_supplier_id)
  REFERENCES sv_data.supplier(tenant_id, id),
  ADD CONSTRAINT product_scheme_value_length CHECK (length(product_scheme_value) <= 120);
CREATE INDEX IF NOT EXISTS product_primary_supplier_idx
  ON sv_data.product(tenant_id, primary_supplier_id) WHERE primary_supplier_id IS NOT NULL;
