-- M11.3: Vyapar AI Business Action Agent & Multi-step Workflow Execution
-- Additive migration preserving 000..053.
-- Note on final reconciliation: Once PR #30 (052 M11), PR #32 (053 MFA Policy), PR #34 (054 P0 Auth Isolation),
-- and PR #33 (055 M11.2 BI) merge into feature/enterprise-saas-foundation, this migration maps to 056_m11_3_vyapar_ai_action_agent.sql.

BEGIN;

-- 1. Extend Platform AI Configuration with M11.3 Action & Workflow Controls (mutations disabled by default)
ALTER TABLE sv_control.ai_tenant_config
  ADD COLUMN IF NOT EXISTS bi_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS action_agent_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS multi_step_workflow_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowed_action_categories text[] NOT NULL DEFAULT ARRAY[
    'MASTER_DATA', 'ORGANIZATION', 'SALES', 'PURCHASE', 'INVENTORY', 'ACCOUNTING', 'DISTRIBUTION', 'IMPORT_REPORTS'
  ]::text[],
  ADD COLUMN IF NOT EXISTS restricted_action_categories text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS max_workflow_steps int NOT NULL DEFAULT 6 CHECK (max_workflow_steps BETWEEN 1 AND 25),
  ADD COLUMN IF NOT EXISTS max_bulk_action_size int NOT NULL DEFAULT 25 CHECK (max_bulk_action_size BETWEEN 1 AND 500),
  ADD COLUMN IF NOT EXISTS daily_action_limit int NOT NULL DEFAULT 100 CHECK (daily_action_limit BETWEEN 0 AND 10000);

-- 2. Action Plans, Previews & Execution Lifecycle (Tenant-Isolated, User-Scoped)
CREATE TABLE IF NOT EXISTS sv_data.ai_action_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  conversation_id uuid,
  action_id text NOT NULL,
  action_version text NOT NULL DEFAULT '1.0.0',
  category text NOT NULL CHECK (category IN (
    'MASTER_DATA', 'ORGANIZATION', 'SALES', 'PURCHASE', 'INVENTORY', 'ACCOUNTING', 'DISTRIBUTION', 'IMPORT_REPORTS'
  )),
  risk_level text NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status text NOT NULL CHECK (status IN (
    'INTENT_RECEIVED',
    'CLARIFICATION_REQUIRED',
    'VALIDATED',
    'PREVIEW_READY',
    'CONFIRMATION_REQUIRED',
    'CONFIRMED',
    'EXECUTING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED'
  )),
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'hinglish')),
  organization_id uuid,
  branch_id uuid,
  warehouse_id uuid,
  raw_intent text NOT NULL,
  validated_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_hash text NOT NULL,
  preview_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  clarification_json jsonb,
  result_json jsonb,
  error_message text,
  idempotency_key text,
  requires_mfa boolean NOT NULL DEFAULT false,
  requires_approval boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  confirmed_at timestamptz,
  executed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_action_plan_owner
  ON sv_data.ai_action_plan (tenant_id, user_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_action_plan_idempotency
  ON sv_data.ai_action_plan (tenant_id, user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE sv_data.ai_action_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_action_plan FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_action_plan_user_isolation ON sv_data.ai_action_plan;
CREATE POLICY ai_action_plan_user_isolation ON sv_data.ai_action_plan
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_action_plan_definer_all ON sv_data.ai_action_plan;
CREATE POLICY ai_action_plan_definer_all ON sv_data.ai_action_plan
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_action_plan TO sv_tenant_api;

-- 3. Multi-Step Workflow Plans & Durable Steps
CREATE TABLE IF NOT EXISTS sv_data.ai_workflow_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  conversation_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  status text NOT NULL CHECK (status IN (
    'INTENT_RECEIVED',
    'CLARIFICATION_REQUIRED',
    'VALIDATED',
    'PREVIEW_READY',
    'CONFIRMATION_REQUIRED',
    'CONFIRMED',
    'EXECUTING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED'
  )),
  step_count int NOT NULL CHECK (step_count BETWEEN 1 AND 25),
  current_step_index int NOT NULL DEFAULT 0,
  dependency_graph_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_hash text NOT NULL,
  idempotency_key text,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  confirmed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_workflow_plan_owner
  ON sv_data.ai_workflow_plan (tenant_id, user_id, created_at DESC);

ALTER TABLE sv_data.ai_workflow_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_workflow_plan FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_workflow_plan_user_isolation ON sv_data.ai_workflow_plan;
CREATE POLICY ai_workflow_plan_user_isolation ON sv_data.ai_workflow_plan
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_workflow_plan_definer_all ON sv_data.ai_workflow_plan;
CREATE POLICY ai_workflow_plan_definer_all ON sv_data.ai_workflow_plan
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_workflow_plan TO sv_tenant_api;

CREATE TABLE IF NOT EXISTS sv_data.ai_workflow_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  workflow_plan_id uuid NOT NULL,
  user_id uuid NOT NULL,
  step_index int NOT NULL CHECK (step_index >= 0),
  step_key text NOT NULL,
  depends_on_steps text[] NOT NULL DEFAULT '{}'::text[],
  action_id text NOT NULL,
  action_version text NOT NULL DEFAULT '1.0.0',
  status text NOT NULL CHECK (status IN (
    'PENDING', 'VALIDATED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'COMPENSATED'
  )),
  input_template_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolved_input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  preview_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_json jsonb,
  error_message text,
  compensation_action_id text,
  compensation_status text,
  retry_count int NOT NULL DEFAULT 0,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workflow_plan_id, step_index),
  FOREIGN KEY (tenant_id, workflow_plan_id)
    REFERENCES sv_data.ai_workflow_plan(tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE sv_data.ai_workflow_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_workflow_step FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_workflow_step_user_isolation ON sv_data.ai_workflow_step;
CREATE POLICY ai_workflow_step_user_isolation ON sv_data.ai_workflow_step
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_workflow_step_definer_all ON sv_data.ai_workflow_step;
CREATE POLICY ai_workflow_step_definer_all ON sv_data.ai_workflow_step
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_workflow_step TO sv_tenant_api;

-- 4. Single-Use Bound Action Confirmation Records
CREATE TABLE IF NOT EXISTS sv_data.ai_action_confirmation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  action_plan_id uuid,
  workflow_plan_id uuid,
  token_hash text,
  payload_hash text NOT NULL,
  confirmed_aal text NOT NULL CHECK (confirmed_aal IN ('aal1', 'aal2')),
  confirmation_source text NOT NULL DEFAULT 'USER_API' CHECK (confirmation_source IN ('USER_UI', 'USER_API')),
  consumed_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((action_plan_id IS NOT NULL) <> (workflow_plan_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_ai_action_conf_lookup
  ON sv_data.ai_action_confirmation (tenant_id, user_id, created_at DESC);

ALTER TABLE sv_data.ai_action_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_action_confirmation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_action_conf_user_isolation ON sv_data.ai_action_confirmation;
CREATE POLICY ai_action_conf_user_isolation ON sv_data.ai_action_confirmation
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_action_conf_definer_all ON sv_data.ai_action_confirmation;
CREATE POLICY ai_action_conf_definer_all ON sv_data.ai_action_confirmation
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_action_confirmation TO sv_tenant_api;

-- 5. Append-Only Immutable Action Audit Events
CREATE TABLE IF NOT EXISTS sv_data.ai_action_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  conversation_id uuid,
  action_plan_id uuid,
  workflow_plan_id uuid,
  action_id text NOT NULL,
  event_type text NOT NULL,
  actor_aal text NOT NULL CHECK (actor_aal IN ('aal1', 'aal2')),
  organization_id uuid,
  branch_id uuid,
  warehouse_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS', 'DENIED', 'FAILED', 'CANCELLED', 'EXPIRED')),
  record_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_action_audit_tenant_created
  ON sv_data.ai_action_audit (tenant_id, created_at DESC);

ALTER TABLE sv_data.ai_action_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_action_audit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_action_audit_tenant_isolation ON sv_data.ai_action_audit;
CREATE POLICY ai_action_audit_tenant_isolation ON sv_data.ai_action_audit
  FOR SELECT TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant());

DROP POLICY IF EXISTS ai_action_audit_tenant_insert ON sv_data.ai_action_audit;
CREATE POLICY ai_action_audit_tenant_insert ON sv_data.ai_action_audit
  FOR INSERT TO sv_tenant_api
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_action_audit_definer_all ON sv_data.ai_action_audit;
CREATE POLICY ai_action_audit_definer_all ON sv_data.ai_action_audit
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

REVOKE ALL ON sv_data.ai_action_audit FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT ON sv_data.ai_action_audit TO sv_tenant_api;

DROP TRIGGER IF EXISTS trg_ai_action_audit_immutable ON sv_data.ai_action_audit;
CREATE TRIGGER trg_ai_action_audit_immutable
  BEFORE UPDATE OR DELETE ON sv_data.ai_action_audit
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 6. Register M11.3 Action & Workflow Permissions
INSERT INTO sv_control.permission (code, object_name, action, description)
VALUES
  ('ai.action.use', 'vyapar_ai_action', 'EXECUTE', 'Plan, preview, confirm, and execute authorized business actions via Vyapar AI Agent'),
  ('ai.workflow.execute', 'vyapar_ai_workflow', 'EXECUTE', 'Execute confirmed multi-step business workflows via Vyapar AI Agent')
ON CONFLICT (code) DO NOTHING;

COMMIT;
