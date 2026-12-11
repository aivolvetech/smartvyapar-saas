BEGIN;
UPDATE sv_control.feature_catalog SET implementation_available = true WHERE code = 'accounting';
COMMIT;
