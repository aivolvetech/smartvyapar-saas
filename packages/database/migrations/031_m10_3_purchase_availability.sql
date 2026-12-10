BEGIN;

-- Availability leaves tenant entitlements and assignments under existing commercial governance.
UPDATE sv_control.feature_catalog SET implementation_available = true
WHERE code IN ('purchase_orders', 'purchase_invoices', 'purchase_returns');

UPDATE sv_control.license_type
SET allowed_modules = array_append(allowed_modules, 'purchase_returns')
WHERE code = 'full_business_user' AND 'purchase_invoices' = ANY(allowed_modules)
  AND NOT ('purchase_returns' = ANY(allowed_modules));

-- Supply a persisted first-owner baseline. Existing non-owner, custom and read-only
-- assignments still obtain individual codes through the normal delegation workflow.
CREATE FUNCTION sv_control.purchase_owner_grant_codes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY[
    'purchase.read','purchase.order.create','purchase.order.edit','purchase.order.approve',
    'purchase.receipt.post','purchase.invoice.post','purchase.return.post','purchase.debit_note.create',
    'purchase.cancel','purchase.reverse','purchase.cost.read','purchase.settings.manage'
  ]::text[]
$$;

UPDATE sv_control.membership
SET grants = ARRAY(SELECT DISTINCT unnest(grants || sv_control.purchase_owner_grant_codes()))
WHERE role = 'OWNER' AND active AND 'admin.access' = ANY(grants);

CREATE FUNCTION sv_control.seed_purchase_owner_grants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.role = 'OWNER' AND NEW.active AND 'admin.access' = ANY(NEW.grants) THEN
    NEW.grants := ARRAY(SELECT DISTINCT unnest(NEW.grants || sv_control.purchase_owner_grant_codes()));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_first_owner_grants
  BEFORE INSERT ON sv_control.membership
  FOR EACH ROW EXECUTE FUNCTION sv_control.seed_purchase_owner_grants();

COMMIT;
