-- Smart Vyapar RDMS — M11: Intelligent Onboarding, Smart Import Center, Practice Mode & AI Assistant
-- Additive migration. Never modifies applied checksums 000..051.

BEGIN;

-- 1. Persistent Business Setup Wizard State (per tenant + user)
CREATE TABLE IF NOT EXISTS sv_data.onboarding_wizard_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  business_type text NOT NULL DEFAULT 'DISTRIBUTOR'
    CHECK (business_type IN ('RETAILER', 'WHOLESALER', 'DISTRIBUTOR', 'MANUFACTURER', 'TRADING')),
  current_step_key text NOT NULL DEFAULT 'business_profile',
  completed_steps_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  skipped_steps_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_visited_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

ALTER TABLE sv_data.onboarding_wizard_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.onboarding_wizard_state FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS onboarding_wizard_tenant_isolation ON sv_data.onboarding_wizard_state;
CREATE POLICY onboarding_wizard_tenant_isolation ON sv_data.onboarding_wizard_state
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = onboarding_wizard_state.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = onboarding_wizard_state.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
DROP POLICY IF EXISTS onboarding_wizard_definer_all ON sv_data.onboarding_wizard_state;
CREATE POLICY onboarding_wizard_definer_all ON sv_data.onboarding_wizard_state
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.onboarding_wizard_state TO sv_tenant_api;

-- 2. Smart Import Job & History Persistence
CREATE TABLE IF NOT EXISTS sv_data.import_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  source_format text NOT NULL DEFAULT 'CSV' CHECK (source_format IN ('CSV', 'XLSX')),
  file_name text NOT NULL DEFAULT 'import.csv',
  sheet_name text,
  mode text NOT NULL CHECK (mode IN ('VALIDATE', 'COMMIT')),
  duplicate_policy text NOT NULL DEFAULT 'CREATE_ONLY' CHECK (duplicate_policy IN ('CREATE_ONLY', 'UPDATE_EXISTING', 'SKIP_EXISTING')),
  total_rows int NOT NULL DEFAULT 0,
  valid_count int NOT NULL DEFAULT 0,
  error_count int NOT NULL DEFAULT 0,
  created_count int NOT NULL DEFAULT 0,
  updated_count int NOT NULL DEFAULT 0,
  skipped_count int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('VALIDATED', 'COMPLETED', 'FAILED', 'PARTIAL')),
  idempotency_key text,
  column_mapping_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  rejected_rows_csv text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_import_job_tenant_created
  ON sv_data.import_job (tenant_id, created_at DESC);

ALTER TABLE sv_data.import_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.import_job FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_job_tenant_isolation ON sv_data.import_job;
CREATE POLICY import_job_tenant_isolation ON sv_data.import_job
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());
DROP POLICY IF EXISTS import_job_definer_all ON sv_data.import_job;
CREATE POLICY import_job_definer_all ON sv_data.import_job
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.import_job TO sv_tenant_api;

-- 3. Isolated Demo / Practice Mode State (never mixes with production sv_data ledgers)
CREATE TABLE IF NOT EXISTS sv_data.demo_practice_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  seeded_at timestamptz NOT NULL DEFAULT now(),
  reset_count int NOT NULL DEFAULT 0,
  demo_dataset_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  demo_transactions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  completed_exercises_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

ALTER TABLE sv_data.demo_practice_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.demo_practice_state FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS demo_practice_tenant_isolation ON sv_data.demo_practice_state;
CREATE POLICY demo_practice_tenant_isolation ON sv_data.demo_practice_state
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());
DROP POLICY IF EXISTS demo_practice_definer_all ON sv_data.demo_practice_state;
CREATE POLICY demo_practice_definer_all ON sv_data.demo_practice_state
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.demo_practice_state TO sv_tenant_api;

-- 4. Tenant-scoped AI Interaction Audit (never exposes customer data to platform)
CREATE TABLE IF NOT EXISTS sv_data.ai_interaction_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  route_context text NOT NULL,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'hinglish')),
  provider_mode text NOT NULL DEFAULT 'DETERMINISTIC',
  redacted_prompt text NOT NULL,
  intent_key text,
  outcome text NOT NULL DEFAULT 'SUCCESS',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_interaction_audit_tenant_created
  ON sv_data.ai_interaction_audit (tenant_id, created_at DESC);

ALTER TABLE sv_data.ai_interaction_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_interaction_audit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_interaction_tenant_isolation ON sv_data.ai_interaction_audit;
CREATE POLICY ai_interaction_tenant_isolation ON sv_data.ai_interaction_audit
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());
DROP POLICY IF EXISTS ai_interaction_definer_all ON sv_data.ai_interaction_audit;
CREATE POLICY ai_interaction_definer_all ON sv_data.ai_interaction_audit
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT ON sv_data.ai_interaction_audit TO sv_tenant_api;

-- 5. Platform Admin AI Configuration & Usage Metering (metadata only, no customer PII/records)
CREATE TABLE IF NOT EXISTS sv_control.ai_tenant_config (
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  ai_enabled boolean NOT NULL DEFAULT false,
  provider_mode text NOT NULL DEFAULT 'DETERMINISTIC'
    CHECK (provider_mode IN ('DETERMINISTIC', 'OPENAI_COMPATIBLE', 'GEMINI', 'DISABLED')),
  monthly_request_quota int NOT NULL DEFAULT 500,
  requests_this_month int NOT NULL DEFAULT 0,
  daily_rate_limit int NOT NULL DEFAULT 60,
  retention_days int NOT NULL DEFAULT 30,
  estimated_cost_usd numeric(12, 4) NOT NULL DEFAULT 0,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON sv_control.ai_tenant_config TO sv_platform_api;
GRANT SELECT, UPDATE (requests_this_month, estimated_cost_usd) ON sv_control.ai_tenant_config TO sv_tenant_api;

CREATE TABLE IF NOT EXISTS sv_control.ai_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  feature_code text NOT NULL DEFAULT 'vyapar_ai_assistant',
  provider_mode text NOT NULL,
  tokens_in int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
  happened_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_tenant_time
  ON sv_control.ai_usage_log (tenant_id, happened_at DESC);

REVOKE UPDATE, DELETE, TRUNCATE ON sv_control.ai_usage_log FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT ON sv_control.ai_usage_log TO sv_platform_api;
GRANT INSERT ON sv_control.ai_usage_log TO sv_tenant_api;

DROP TRIGGER IF EXISTS trg_ai_usage_log_immutable ON sv_control.ai_usage_log;
CREATE TRIGGER trg_ai_usage_log_immutable
  BEFORE UPDATE OR DELETE ON sv_control.ai_usage_log
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 6. Feature Catalog, License Modules & Permissions
INSERT INTO sv_control.feature_catalog (code, label, category, implementation_available, depends_on)
VALUES
  ('smart_onboarding', 'Guided Business Setup Wizard', 'ONBOARDING', true, '{}'),
  ('smart_import', 'Smart Data Import Center (CSV & XLSX)', 'ONBOARDING', true, '{}'),
  ('vyapar_ai_assistant', 'Vyapar AI Assistant & In-App Guide', 'AI_GUIDE', true, '{}')
ON CONFLICT (code) DO UPDATE
  SET implementation_available = true,
      label = EXCLUDED.label,
      category = EXCLUDED.category,
      depends_on = EXCLUDED.depends_on;

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['smart_onboarding', 'smart_import', 'vyapar_ai_assistant']
    ) AS m
  )
)
WHERE code IN ('full_business_user', 'admin_user');

-- Forced RLS remains enabled. Authorize only the three M11 feature inserts
-- for the migration owner, and remove the policy in the same transaction.
CREATE POLICY m11_entitlement_seed_read ON sv_control.entitlement
  FOR SELECT TO CURRENT_USER
  USING (feature_code IN ('smart_onboarding', 'smart_import', 'vyapar_ai_assistant'));

CREATE POLICY m11_entitlement_seed ON sv_control.entitlement
  FOR INSERT TO CURRENT_USER
  WITH CHECK (feature_code IN ('smart_onboarding', 'smart_import', 'vyapar_ai_assistant') AND enabled = true);

INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
SELECT t.id, f.code, true
FROM sv_control.tenant t
CROSS JOIN (VALUES ('smart_onboarding'), ('smart_import'), ('vyapar_ai_assistant')) AS f(code)
ON CONFLICT (tenant_id, feature_code) DO NOTHING;

DROP POLICY m11_entitlement_seed ON sv_control.entitlement;
DROP POLICY m11_entitlement_seed_read ON sv_control.entitlement;

INSERT INTO sv_control.permission (code, object_name, action, description)
VALUES
  ('onboarding.wizard.manage', 'onboarding_wizard', 'UPDATE', 'Manage business onboarding wizard progress'),
  ('import.execute', 'smart_import', 'CREATE', 'Validate and commit smart data imports'),
  ('import.history.read', 'smart_import', 'READ', 'View import job history and download rejected rows'),
  ('ai.assistant.use', 'vyapar_ai_assistant', 'READ', 'Use Vyapar AI Assistant and deterministic guidance'),
  ('practice.demo.use', 'demo_practice', 'UPDATE', 'Use isolated Demo & Practice Mode exercises')
ON CONFLICT (code) DO NOTHING;

COMMIT;
