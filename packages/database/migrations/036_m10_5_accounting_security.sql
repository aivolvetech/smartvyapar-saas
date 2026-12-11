BEGIN;

-- Accounting is included in the full business license, but the runtime grant
-- catalog is deliberately additive so existing tenant owners can use the new
-- endpoints without fabricating permissions in application code.
CREATE OR REPLACE FUNCTION sv_control.accounting_owner_grant_codes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY[
    'accounting.read','accounting.accounts.manage','accounting.journal.create',
    'accounting.journal.approve','accounting.journal.post','accounting.journal.reverse',
    'accounting.receipt.create','accounting.payment.create','accounting.bank.manage',
    'accounting.bank.import','accounting.bank.reconcile','accounting.expense.post',
    'accounting.reports.read','accounting.opening.manage','accounting.mapping.manage',
    'accounting.period.close'
  ]::text[]
$$;

UPDATE sv_control.membership
SET grants = ARRAY(SELECT DISTINCT unnest(grants || sv_control.accounting_owner_grant_codes()))
WHERE role = 'OWNER' AND active AND 'admin.access' = ANY(grants);

CREATE OR REPLACE FUNCTION sv_control.seed_accounting_owner_grants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.role = 'OWNER' AND NEW.active AND 'admin.access' = ANY(NEW.grants) THEN
    NEW.grants := ARRAY(SELECT DISTINCT unnest(NEW.grants || sv_control.accounting_owner_grant_codes()));
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS accounting_first_owner_grants ON sv_control.membership;
CREATE TRIGGER accounting_first_owner_grants
BEFORE INSERT OR UPDATE OF role, active, grants ON sv_control.membership
FOR EACH ROW EXECUTE FUNCTION sv_control.seed_accounting_owner_grants();

COMMIT;
