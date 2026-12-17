-- M10.9: idempotent onboarding, import and business-readiness operations.
BEGIN;

CREATE TABLE IF NOT EXISTS sv_data.onboarding_operation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  operation_type text NOT NULL CHECK (operation_type IN (
    'BOOTSTRAP', 'IMPORT_PRODUCTS', 'IMPORT_CUSTOMERS', 'IMPORT_SUPPLIERS',
    'OPENING_STOCK_IMPORT'
  )),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SUCCEEDED','FAILED')),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  valid_rows integer NOT NULL DEFAULT 0 CHECK (valid_rows >= 0),
  invalid_rows integer NOT NULL DEFAULT 0 CHECK (invalid_rows >= 0),
  result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id, operation_type, idempotency_key),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS onboarding_operation_status_idx
  ON sv_data.onboarding_operation(tenant_id, status, created_at DESC);

ALTER TABLE sv_data.onboarding_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.onboarding_operation FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sv_data.onboarding_operation;
CREATE POLICY tenant_isolation ON sv_data.onboarding_operation
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = onboarding_operation.tenant_id
      AND m.user_id = sv_control.request_user() AND m.active
  ))
  WITH CHECK (tenant_id = sv_control.request_tenant() AND EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = onboarding_operation.tenant_id
      AND m.user_id = sv_control.request_user() AND m.active
  ));
DROP POLICY IF EXISTS definer_all ON sv_data.onboarding_operation;
CREATE POLICY definer_all ON sv_data.onboarding_operation
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON sv_data.onboarding_operation FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE ON sv_data.onboarding_operation TO sv_tenant_api;

COMMIT;
