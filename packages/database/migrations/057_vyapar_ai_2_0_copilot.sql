-- Smart Vyapar RDMS — Vyapar AI 2.0 Intelligent Enterprise Copilot
-- Additive migration preserving applied checksums 000..056.

BEGIN;

-- 1. Extend Platform AI tenant configuration with Vyapar AI 2.0 module controls
ALTER TABLE sv_control.ai_tenant_config
  ADD COLUMN IF NOT EXISTS knowledge_base_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS diagnostics_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS recommendations_enabled boolean NOT NULL DEFAULT true;

UPDATE sv_control.feature_catalog
SET label = 'Vyapar AI 2.0 Enterprise Business Copilot & Knowledge Base'
WHERE code = 'vyapar_ai_assistant';

-- 2. Register granular Vyapar AI 2.0 canonical permissions
INSERT INTO sv_control.permission (code, object_name, action, description)
VALUES
  ('ai.knowledge.read', 'ai_knowledge_base', 'READ', 'Search and read tenant-isolated AI Knowledge Base documents'),
  ('ai.knowledge.manage', 'ai_knowledge_base', 'UPDATE', 'Upload, version, archive, and delete tenant AI Knowledge Base documents'),
  ('ai.diagnostics.read', 'ai_diagnostics', 'READ', 'Run authorized system error diagnostics via Vyapar AI'),
  ('ai.recommendations.read', 'ai_recommendations', 'READ', 'View evidence-based business recommendations via Vyapar AI')
ON CONFLICT (code) DO NOTHING;

-- 3. Tenant-Isolated AI Knowledge Base Documents (Strictly Untrusted Reference Data)
CREATE TABLE IF NOT EXISTS sv_data.ai_knowledge_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  category text NOT NULL CHECK (category IN (
    'POLICY', 'SOP', 'PROCESS', 'PRODUCT_DOC', 'TRAINING', 'FAQ', 'GLOSSARY', 'CUSTOM_OBJECT_GUIDE'
  )),
  source_format text NOT NULL CHECK (source_format IN ('TEXT', 'MARKDOWN', 'CSV', 'XLSX', 'DOCX', 'PDF')),
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  content_sha256 text NOT NULL,
  chunk_count int NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  summary text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_kb_doc_tenant_active
  ON sv_data.ai_knowledge_document (tenant_id, active, archived, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_kb_doc_active_title
  ON sv_data.ai_knowledge_document (tenant_id, lower(trim(title)))
  WHERE archived = false;

ALTER TABLE sv_data.ai_knowledge_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_knowledge_document FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_knowledge_document_tenant_isolation ON sv_data.ai_knowledge_document;
CREATE POLICY ai_knowledge_document_tenant_isolation ON sv_data.ai_knowledge_document
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

DROP POLICY IF EXISTS ai_knowledge_document_definer_all ON sv_data.ai_knowledge_document;
CREATE POLICY ai_knowledge_document_definer_all ON sv_data.ai_knowledge_document
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.ai_knowledge_document TO sv_tenant_api;

CREATE TABLE IF NOT EXISTS sv_data.ai_knowledge_chunk (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  chunk_index int NOT NULL CHECK (chunk_index >= 0),
  heading text,
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 12000),
  token_estimate int NOT NULL DEFAULT 0 CHECK (token_estimate >= 0),
  search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(heading, '') || ' ' || content)
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, document_id)
    REFERENCES sv_data.ai_knowledge_document(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_ai_kb_chunk_fts
  ON sv_data.ai_knowledge_chunk USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_ai_kb_chunk_doc
  ON sv_data.ai_knowledge_chunk (tenant_id, document_id, chunk_index ASC);

ALTER TABLE sv_data.ai_knowledge_chunk ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_knowledge_chunk FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_knowledge_chunk_tenant_isolation ON sv_data.ai_knowledge_chunk;
CREATE POLICY ai_knowledge_chunk_tenant_isolation ON sv_data.ai_knowledge_chunk
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

DROP POLICY IF EXISTS ai_knowledge_chunk_definer_all ON sv_data.ai_knowledge_chunk;
CREATE POLICY ai_knowledge_chunk_definer_all ON sv_data.ai_knowledge_chunk
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.ai_knowledge_chunk TO sv_tenant_api;

-- 4. User-Scoped AI Response Feedback Telemetry (Strictly No Financial Mutation)
CREATE TABLE IF NOT EXISTS sv_data.ai_interaction_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  rating text NOT NULL CHECK (rating IN ('HELPFUL', 'NOT_HELPFUL')),
  category text CHECK (category IS NULL OR category IN ('ACCURACY', 'SAFETY', 'CLARITY', 'ACTION', 'GUIDANCE', 'OTHER')),
  comment text CHECK (comment IS NULL OR length(comment) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, conversation_id)
    REFERENCES sv_data.ai_conversation(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, user_id, message_id)
);

ALTER TABLE sv_data.ai_interaction_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_interaction_feedback FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_interaction_feedback_user_isolation ON sv_data.ai_interaction_feedback;
CREATE POLICY ai_interaction_feedback_user_isolation ON sv_data.ai_interaction_feedback
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user())
  WITH CHECK (tenant_id = sv_control.request_tenant() AND user_id = sv_control.request_user());

DROP POLICY IF EXISTS ai_interaction_feedback_definer_all ON sv_data.ai_interaction_feedback;
CREATE POLICY ai_interaction_feedback_definer_all ON sv_data.ai_interaction_feedback
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_interaction_feedback TO sv_tenant_api;

-- 5. Client-Only Future MCP Server Allowlist Registry (Disabled/Registry-Only; Protocol Not Claimed Active)
CREATE TABLE IF NOT EXISTS sv_data.ai_mcp_connection_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id) ON DELETE RESTRICT,
  server_key text NOT NULL CHECK (server_key ~ '^[a-z0-9_-]{2,64}$'),
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 120),
  allowed_tool_names text[] NOT NULL DEFAULT '{}'::text[],
  protocol_status text NOT NULL DEFAULT 'REGISTRY_ONLY' CHECK (protocol_status IN ('REGISTRY_ONLY')),
  active boolean NOT NULL DEFAULT false CHECK (active = false),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, server_key)
);

ALTER TABLE sv_data.ai_mcp_connection_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.ai_mcp_connection_registry FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_mcp_registry_tenant_isolation ON sv_data.ai_mcp_connection_registry;
CREATE POLICY ai_mcp_registry_tenant_isolation ON sv_data.ai_mcp_connection_registry
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

DROP POLICY IF EXISTS ai_mcp_registry_definer_all ON sv_data.ai_mcp_connection_registry;
CREATE POLICY ai_mcp_registry_definer_all ON sv_data.ai_mcp_connection_registry
  FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON sv_data.ai_mcp_connection_registry TO sv_tenant_api;

COMMIT;
