-- M11.2: Vyapar AI Business Intelligence Assistant
-- Additive migration preserving 000..052.
-- Note on final reconciliation: Once PR #30 (052 M11) and PR #32 (MFA Policy) merge into
-- feature/enterprise-saas-foundation, final ordering is 052 (M11), 053 (MFA Policy), 054 (M11.2 BI).

BEGIN;

-- 1. Extend tenant AI configuration with non-secret provider metadata & data-sharing guardrails
ALTER TABLE sv_control.ai_tenant_config
  ADD COLUMN IF NOT EXISTS provider_model text,
  ADD COLUMN IF NOT EXISTS allow_external_data_sharing boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS concurrent_limit int NOT NULL DEFAULT 3 CHECK (concurrent_limit BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS input_cost_per_1k_usd numeric(12, 6) NOT NULL DEFAULT 0.000150,
  ADD COLUMN IF NOT EXISTS output_cost_per_1k_usd numeric(12, 6) NOT NULL DEFAULT 0.000600;

UPDATE sv_control.feature_catalog
SET description = COALESCE(description, 'Vyapar AI Conversational Business Intelligence & Guided Onboarding')
WHERE code = 'vyapar_ai_assistant' AND EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'sv_control' AND table_name = 'feature_catalog' AND column_name = 'description'
);

-- 2. Extend AI interaction audit with optional conversation & BI metrics (still tenant-scoped in sv_data)
ALTER TABLE sv_data.ai_interaction_audit
  ADD COLUMN IF NOT EXISTS conversation_id uuid,
  ADD COLUMN IF NOT EXISTS tool_names text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS response_type text;

-- 3. User-owned, tenant-isolated Conversational History & Scope Context
CREATE TABLE IF NOT EXISTS sv_data.ai_conversation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 180),
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'hinglish')),
  organization_id uuid,
  branch_id uuid,
  warehouse_id uuid,
  context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_conversation_owner_recent
  ON sv_data.ai_conversation (tenant_id, user_id, last_message_at DESC)
  WHERE deleted_at IS NULL;

ALTER TABLE sv_data.ai_conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_conversation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_conversation_user_isolation ON sv_data.ai_conversation;
CREATE POLICY ai_conversation_user_isolation ON sv_data.ai_conversation
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_conversation_definer_all ON sv_data.ai_conversation;
CREATE POLICY ai_conversation_definer_all ON sv_data.ai_conversation
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.ai_conversation TO sv_tenant_api;

CREATE TABLE IF NOT EXISTS sv_data.ai_conversation_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('USER', 'ASSISTANT')),
  content text NOT NULL,
  response_type text,
  structured_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  tool_calls_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_mode text NOT NULL DEFAULT 'DETERMINISTIC',
  tokens_in int NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out int NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, conversation_id)
    REFERENCES sv_data.ai_conversation(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_conv_message_lookup
  ON sv_data.ai_conversation_message (tenant_id, conversation_id, created_at ASC);

ALTER TABLE sv_data.ai_conversation_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_conversation_message FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_conv_message_user_isolation ON sv_data.ai_conversation_message;
CREATE POLICY ai_conv_message_user_isolation ON sv_data.ai_conversation_message
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_conv_message_definer_all ON sv_data.ai_conversation_message;
CREATE POLICY ai_conv_message_definer_all ON sv_data.ai_conversation_message
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, DELETE ON sv_data.ai_conversation_message TO sv_tenant_api;

-- 4. Track in-flight concurrency safely inside transaction/query timeout bounds
CREATE TABLE IF NOT EXISTS sv_data.ai_active_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '60 seconds')
);

CREATE INDEX IF NOT EXISTS idx_ai_active_request_tenant
  ON sv_data.ai_active_request (tenant_id, expires_at);

ALTER TABLE sv_data.ai_active_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_active_request FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_active_request_tenant_isolation ON sv_data.ai_active_request;
CREATE POLICY ai_active_request_tenant_isolation ON sv_data.ai_active_request
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

DROP POLICY IF EXISTS ai_active_request_definer_all ON sv_data.ai_active_request;
CREATE POLICY ai_active_request_definer_all ON sv_data.ai_active_request
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, DELETE ON sv_data.ai_active_request TO sv_tenant_api;

COMMIT;
