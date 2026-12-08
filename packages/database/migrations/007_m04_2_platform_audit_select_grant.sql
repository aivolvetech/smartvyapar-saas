-- Smart Vyapar RDMS — M04.2 Grant SELECT on sv_control.audit to sv_platform_api
-- Required for Platform Control Center Dashboard & Audit Logs view.
-- UPDATE, DELETE, TRUNCATE remain revoked.

BEGIN;

GRANT SELECT ON sv_control.audit TO sv_platform_api;

COMMIT;
