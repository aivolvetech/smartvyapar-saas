BEGIN;

ALTER TABLE sv_data.organization_settings ADD COLUMN purchase_invoice_matching text NOT NULL DEFAULT 'THREE_WAY'
  CHECK (purchase_invoice_matching IN ('TWO_WAY', 'THREE_WAY'));

INSERT INTO sv_control.permission (code, object_name, action, description)
VALUES ('purchase.settings.manage', 'purchase_document', 'UPDATE', 'Configure purchase invoice matching per organization')
ON CONFLICT (code) DO NOTHING;

CREATE FUNCTION sv_data.check_purchase_match_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  matching_status text;
BEGIN
  SELECT d.status INTO matching_status
  FROM sv_data.purchase_document_line l
  JOIN sv_data.purchase_document d ON (d.tenant_id, d.id) = (l.tenant_id, l.document_id)
  WHERE (l.tenant_id, l.id) = (NEW.tenant_id, NEW.line_id)
  FOR UPDATE OF d;
  IF matching_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'ONLY_DRAFT_PURCHASE_MATCHES_EDITABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_match_requires_draft BEFORE INSERT ON sv_data.purchase_document_match
  FOR EACH ROW EXECUTE FUNCTION sv_data.check_purchase_match_insert();

COMMIT;
