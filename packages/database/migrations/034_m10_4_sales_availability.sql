BEGIN;
INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
('sales.read','sales_document','READ','Sales read'),
('sales.order.create','sales_document','UPDATE','Sales order.create'),
('sales.order.edit','sales_document','UPDATE','Sales order.edit'),
('sales.approve','sales_document','UPDATE','Sales approve'),
('sales.reserve','sales_document','UPDATE','Sales reserve'),
('sales.delivery.post','sales_document','UPDATE','Sales delivery.post'),
('sales.invoice.post','sales_document','UPDATE','Sales invoice.post'),
('sales.pos','sales_document','UPDATE','Sales pos'),
('sales.pos.manage','sales_document','UPDATE','Sales pos.manage'),
('sales.discount.override','sales_document','UPDATE','Sales discount.override'),
('sales.price.override','sales_document','UPDATE','Sales price.override'),
('sales.credit.override','sales_document','UPDATE','Sales credit.override'),
('sales.credit.manage','sales_document','UPDATE','Sales credit.manage'),
('sales.return','sales_document','UPDATE','Sales return'),
('sales.credit.issue','sales_document','UPDATE','Sales credit.issue'),
('sales.credit.allocate','sales_document','UPDATE','Sales credit.allocate'),
('sales.cancel','sales_document','UPDATE','Sales cancel'),
('sales.reverse','sales_document','UPDATE','Sales reverse'),
('sales.cost.read','sales_document','READ','Sales cost.read')
ON CONFLICT(code) DO NOTHING;
UPDATE sv_control.feature_catalog SET implementation_available=true WHERE code IN('sales_orders','sales_invoices','sales_returns','pos');
UPDATE sv_control.license_type SET allowed_modules=ARRAY(SELECT DISTINCT unnest(allowed_modules||ARRAY['sales_returns','pos'])) WHERE code='full_business_user';
CREATE FUNCTION sv_control.sales_owner_grant_codes() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT ARRAY['sales.read','sales.order.create','sales.order.edit','sales.approve','sales.reserve','sales.delivery.post','sales.invoice.post','sales.pos','sales.pos.manage','sales.discount.override','sales.price.override','sales.credit.override','sales.credit.manage','sales.return','sales.credit.issue','sales.credit.allocate','sales.cancel','sales.reverse','sales.cost.read']::text[] $$;
UPDATE sv_control.membership SET grants=ARRAY(SELECT DISTINCT unnest(grants||sv_control.sales_owner_grant_codes())) WHERE role='OWNER' AND active AND 'admin.access'=ANY(grants);
CREATE FUNCTION sv_control.seed_sales_owner_grants() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN IF NEW.role='OWNER' AND NEW.active AND 'admin.access'=ANY(NEW.grants) THEN NEW.grants:=ARRAY(SELECT DISTINCT unnest(NEW.grants||sv_control.sales_owner_grant_codes())); END IF; RETURN NEW; END $$;
CREATE TRIGGER sales_first_owner_grants BEFORE INSERT ON sv_control.membership FOR EACH ROW EXECUTE FUNCTION sv_control.seed_sales_owner_grants();
COMMIT;
