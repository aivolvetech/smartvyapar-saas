-- Smart Vyapar RDMS — M09 Application & Workspace Customization + Phase 0 M08 Closure
-- Additive migration preserving 000..023 checksums cleanly.

BEGIN;

-- 1. Seed explicit core permission for Business Applications & Workspace Administration
INSERT INTO sv_control.permission (code, object_name, action, description)
VALUES ('admin.apps', 'admin', 'ADMIN', 'Configure Business Applications, Branding & Shared Dashboards')
ON CONFLICT (code) DO NOTHING;

UPDATE sv_control.membership
SET grants = array_append(grants, 'admin.apps')
WHERE active = true
  AND role IN ('OWNER', 'ADMIN')
  AND NOT ('admin.apps' = ANY(grants));

-- Keep 022/023 exception contracts intact while adding admin.apps to OWNER/ADMIN default grants
CREATE OR REPLACE FUNCTION sv_control.accept_tenant_invitation(
  p_token_hash text,
  p_display_name text
) RETURNS TABLE(tenant_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_req_user uuid;
  v_inv_id uuid;
  v_tenant_id uuid;
  v_email text;
  v_role text;
  v_status text;
  v_expires_at timestamptz;
  v_consumed_at timestamptz;
  v_license_expires_at timestamptz;
  v_license_type_id uuid;
  v_default_validity_days int;
  v_allocated_seats int;
  v_type_used bigint;
  v_resolved_expiry timestamptz;
  v_grants text[];
BEGIN
  v_req_user := sv_control.request_user();
  IF v_req_user IS NULL OR p_token_hash IS NULL OR length(trim(p_token_hash)) = 0 THEN
    RAISE EXCEPTION 'INVITATION_ACCEPT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT ui.id, ui.tenant_id, ui.email, ui.role, ui.status, ui.expires_at, ui.quota_consumed_at
    INTO v_inv_id, v_tenant_id, v_email, v_role, v_status, v_expires_at, v_consumed_at
  FROM sv_auth.user_invitation ui
  WHERE ui.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND OR v_status <> 'PENDING' OR v_expires_at <= now() THEN
    RAISE EXCEPTION 'VALID_PENDING_INVITATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_QUOTA_ALREADY_CONSUMED' USING ERRCODE = '42501';
  END IF;

  PERFORM * FROM sv_control.consume_invitation_seat_quota(v_tenant_id, v_inv_id);

  SELECT l.expires_at, l.license_type_id, lt.default_validity_days
    INTO v_license_expires_at, v_license_type_id, v_default_validity_days
  FROM sv_control.license l
  JOIN sv_control.license_type lt ON lt.id = l.license_type_id AND lt.active = true
  WHERE l.tenant_id = v_tenant_id
    AND l.status = 'ACTIVE'
    AND l.expires_at > now();

  IF v_license_type_id IS NULL THEN
    RAISE EXCEPTION 'ACTIVE_LICENSE_TYPE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT tla.allocated_seats INTO v_allocated_seats
  FROM sv_control.tenant_license_allocation tla
  WHERE tla.tenant_id = v_tenant_id
    AND tla.license_type_id = v_license_type_id
    AND tla.active = true;

  IF v_allocated_seats IS NOT NULL THEN
    v_type_used := (
      SELECT count(*)::bigint
      FROM sv_control.license_assignment la
      WHERE la.tenant_id = v_tenant_id
        AND la.license_type_id = v_license_type_id
        AND la.status = 'ACTIVE'
        AND (la.expires_at IS NULL OR la.expires_at > now())
    );
    IF v_type_used + 1 > v_allocated_seats THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED:license_type:%:%', v_type_used, v_allocated_seats USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_resolved_expiry := LEAST(
    v_license_expires_at,
    now() + pg_catalog.make_interval(days => COALESCE(v_default_validity_days, 365))
  );

  v_grants := CASE
    WHEN v_role IN ('OWNER', 'ADMIN') THEN
      ARRAY[
        'core.context.read',
        'core.preference.write',
        'admin.users',
        'admin.organization',
        'admin.access',
        'admin.licensing',
        'admin.subscription',
        'admin.security',
        'admin.company',
        'admin.customization',
        'admin.automation',
        'admin.apps'
      ]
    ELSE
      ARRAY['core.context.read', 'core.preference.write']
  END;

  INSERT INTO sv_auth.user (id, email, display_name, status)
  VALUES (v_req_user, lower(v_email), trim(COALESCE(NULLIF(p_display_name, ''), split_part(v_email, '@', 1))), 'ACTIVE')
  ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name;

  INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
  VALUES (v_tenant_id, v_req_user, true, v_role, v_grants)
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET active = true, role = excluded.role, grants = excluded.grants;

  INSERT INTO sv_control.license_assignment (
    tenant_id, user_id, status, license_type_id, expires_at, assigned_by
  )
  VALUES (
    v_tenant_id, v_req_user, 'ACTIVE', v_license_type_id, v_resolved_expiry, v_req_user
  );

  INSERT INTO sv_control.license_history (
    tenant_id, user_id, license_type_id, action, actor, reason
  )
  VALUES (
    v_tenant_id, v_req_user, v_license_type_id, 'ASSIGNED', v_req_user, 'Invitation accepted onboarding'
  );

  UPDATE sv_auth.user_invitation
  SET status = 'ACCEPTED'
  WHERE id = v_inv_id;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    v_tenant_id,
    v_req_user,
    'INVITATION_ACCEPTED',
    'user_invitation',
    v_inv_id::text,
    pg_catalog.jsonb_build_object('role', v_role)
  );

  RETURN QUERY SELECT v_tenant_id, v_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.accept_tenant_invitation(text, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.accept_tenant_invitation(text, text) TO sv_tenant_api;

CREATE OR REPLACE FUNCTION sv_control.update_tenant_member_role(
  p_tenant_id uuid,
  p_target_user_id uuid,
  p_new_role text
) RETURNS TABLE(user_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_req_tenant uuid;
  v_req_user uuid;
  v_actor_role text;
  v_target_role text;
  v_owner_count integer;
  v_new_grants text[];
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF p_tenant_id IS NULL OR p_target_user_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_new_role IS NULL OR p_new_role NOT IN ('OWNER', 'ADMIN', 'OPERATOR') THEN
    RAISE EXCEPTION 'INVALID_TENANT_ROLE' USING ERRCODE = '22023';
  END IF;
  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_target_user_id = v_req_user THEN
    RAISE EXCEPTION 'SELF_ROLE_CHANGE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_actor_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = v_req_user
    AND m.active = true;

  IF NOT FOUND OR v_actor_role IS NULL OR v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_target_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_target_role IS NULL THEN
    RAISE EXCEPTION 'TARGET_NOT_TENANT_MEMBER' USING ERRCODE = '42501';
  END IF;

  IF (p_new_role = 'OWNER' OR v_target_role = 'OWNER') AND v_actor_role IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_PRIVILEGE_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'OWNER' AND p_new_role <> 'OWNER' THEN
    SELECT count(*)::int INTO v_owner_count
    FROM (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id
        AND m.role = 'OWNER'
        AND m.active = true
        AND m.user_id <> p_target_user_id
      FOR UPDATE
    ) locked_owners;
    IF v_owner_count = 0 THEN
      RAISE EXCEPTION 'LAST_OWNER_PROTECTED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_grants := CASE
    WHEN p_new_role IN ('OWNER', 'ADMIN') THEN
      ARRAY[
        'core.context.read',
        'core.preference.write',
        'admin.users',
        'admin.organization',
        'admin.access',
        'admin.licensing',
        'admin.subscription',
        'admin.security',
        'admin.company',
        'admin.customization',
        'admin.automation',
        'admin.apps'
      ]
    ELSE
      ARRAY['core.context.read', 'core.preference.write']
  END;

  UPDATE sv_control.membership m
  SET role = p_new_role,
      grants = v_new_grants
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_target_user_id;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (
    p_tenant_id,
    v_req_user,
    'MEMBER_ROLE_UPDATED',
    'membership',
    p_target_user_id,
    pg_catalog.jsonb_build_object('previousRole', v_target_role, 'newRole', p_new_role)
  );

  RETURN QUERY SELECT p_target_user_id, p_new_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text) TO sv_tenant_api;

-- 2. Phase 0 M08 Fixes: Recoverable Transactional Scheduling + Workflow Identity & Version Pinning
ALTER TABLE sv_data.workflow_definition
  ADD COLUMN IF NOT EXISTS schedule_lock_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS schedule_locked_by text NULL;

ALTER TABLE sv_data.automation_outbox
  ADD COLUMN IF NOT EXISTS target_workflow_id uuid NULL,
  ADD COLUMN IF NOT EXISTS target_version_number integer NULL;

CREATE INDEX IF NOT EXISTS workflow_definition_schedule_due_idx
  ON sv_data.workflow_definition(next_run_at, schedule_lock_until)
  WHERE active = true AND status = 'PUBLISHED' AND trigger_type IN ('SCHEDULED', 'DATE_BASED');

CREATE INDEX IF NOT EXISTS dynamic_record_search_idx
  ON sv_data.dynamic_record(tenant_id, object_id, archived, updated_at DESC);

DROP FUNCTION IF EXISTS sv_control.claim_due_scheduled_workflows(text, integer);

-- Claim due scheduled workflows using a short recoverable lease WITHOUT advancing next_run_at prematurely!
CREATE OR REPLACE FUNCTION sv_control.claim_due_scheduled_workflows(
  p_worker_id text,
  p_limit integer DEFAULT 20
) RETURNS TABLE(
  workflow_id uuid,
  tenant_id uuid,
  execution_user_id uuid,
  trigger_type text,
  object_id uuid,
  date_field_api_name text,
  date_offset_days integer,
  published_version integer,
  scheduled_for_at timestamptz,
  schedule_cron text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_safe_limit integer;
BEGIN
  IF session_user <> 'sv_worker_api' THEN
    RAISE EXCEPTION 'WORKER_ROLE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'WORKER_ID_REQUIRED' USING ERRCODE = '22023';
  END IF;

  v_safe_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);

  RETURN QUERY
  WITH due_wf AS (
    SELECT wf.id
    FROM sv_data.workflow_definition wf
    WHERE wf.active = true
      AND wf.status = 'PUBLISHED'
      AND wf.published_version >= 1
      AND wf.trigger_type IN ('SCHEDULED', 'DATE_BASED')
      AND wf.next_run_at IS NOT NULL
      AND wf.next_run_at <= now()
      AND (wf.schedule_lock_until IS NULL OR wf.schedule_lock_until < now())
    ORDER BY wf.next_run_at ASC
    LIMIT v_safe_limit
    FOR UPDATE SKIP LOCKED
  ),
  leased_wf AS (
    UPDATE sv_data.workflow_definition wf
    SET schedule_lock_until = now() + interval '60 seconds',
        schedule_locked_by = p_worker_id,
        updated_at = now()
    FROM due_wf dw
    WHERE wf.id = dw.id
    RETURNING wf.id AS workflow_id, wf.tenant_id, wf.updated_by AS execution_user_id,
              wf.trigger_type, wf.object_id, wf.date_field_api_name, wf.date_offset_days,
              wf.published_version, wf.next_run_at AS scheduled_for_at, wf.schedule_cron
  )
  SELECT * FROM leased_wf;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.claim_due_scheduled_workflows(text, integer)
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.claim_due_scheduled_workflows(text, integer) TO sv_worker_api;

CREATE OR REPLACE FUNCTION sv_control.complete_scheduled_workflow_enqueue(
  p_tenant_id uuid,
  p_workflow_id uuid,
  p_worker_id text,
  p_expected_next_run_at timestamptz,
  p_advance boolean DEFAULT true
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF session_user <> 'sv_worker_api' THEN
    RAISE EXCEPTION 'WORKER_ROLE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_tenant_id IS NULL OR p_workflow_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_advance THEN
    UPDATE sv_data.workflow_definition wf
    SET next_run_at = GREATEST(
          COALESCE(p_expected_next_run_at, now()),
          now()
        ) + CASE WHEN wf.schedule_cron = '@hourly' THEN interval '1 hour' ELSE interval '1 day' END,
        schedule_lock_until = NULL,
        schedule_locked_by = NULL,
        updated_at = now()
    WHERE wf.tenant_id = p_tenant_id
      AND wf.id = p_workflow_id
      AND wf.schedule_locked_by = p_worker_id
      AND (p_expected_next_run_at IS NULL OR wf.next_run_at = p_expected_next_run_at);
  ELSE
    UPDATE sv_data.workflow_definition wf
    SET schedule_lock_until = NULL,
        schedule_locked_by = NULL
    WHERE wf.tenant_id = p_tenant_id
      AND wf.id = p_workflow_id
      AND wf.schedule_locked_by = p_worker_id;
  END IF;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.complete_scheduled_workflow_enqueue(uuid, uuid, text, timestamptz, boolean)
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.complete_scheduled_workflow_enqueue(uuid, uuid, text, timestamptz, boolean) TO sv_worker_api;

-- Allow sv_worker_api strict tenant-scoped SELECT on company_profile (for timezone evaluation under FORCE RLS)
DROP POLICY IF EXISTS worker_company_profile_read ON sv_data.company_profile;
CREATE POLICY worker_company_profile_read ON sv_data.company_profile
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = company_profile.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
GRANT SELECT ON sv_data.company_profile TO sv_worker_api;

-- 3. M09 Extensions on Existing Tables (Page Layouts & Customer Branding)
ALTER TABLE sv_data.page_layout_definition
  ADD COLUMN IF NOT EXISTS highlights_fields_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS quick_actions_json jsonb NOT NULL DEFAULT '["EDIT","SUBMIT_APPROVAL","ARCHIVE"]'::jsonb;

ALTER TABLE sv_data.company_profile
  ADD COLUMN IF NOT EXISTS app_display_name text NULL,
  ADD COLUMN IF NOT EXISTS primary_color text NOT NULL DEFAULT '#0f766e',
  ADD COLUMN IF NOT EXISTS default_theme text NOT NULL DEFAULT 'light',
  ADD COLUMN IF NOT EXISTS default_density text NOT NULL DEFAULT 'comfortable',
  ADD COLUMN IF NOT EXISTS default_dashboard_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'company_profile_primary_color_chk'
  ) THEN
    ALTER TABLE sv_data.company_profile
      ADD CONSTRAINT company_profile_primary_color_chk
      CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'company_profile_default_theme_chk'
  ) THEN
    ALTER TABLE sv_data.company_profile
      ADD CONSTRAINT company_profile_default_theme_chk
      CHECK (default_theme IN ('light', 'dark'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'company_profile_default_density_chk'
  ) THEN
    ALTER TABLE sv_data.company_profile
      ADD CONSTRAINT company_profile_default_density_chk
      CHECK (default_density IN ('comfortable', 'compact'));
  END IF;
END $$;

-- 4. M09 Business Application Manager Table (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.business_application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon_key text NOT NULL DEFAULT 'briefcase',
  default_route text NOT NULL DEFAULT 'dashboard',
  sort_order integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  published_version integer NOT NULL DEFAULT 0,
  nav_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  allowed_profile_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  published_config_json jsonb NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, api_name),
  UNIQUE (tenant_id, id)
);

-- 5. M09 Configurable Dashboard Builder Table (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.dashboard_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  visibility text NOT NULL DEFAULT 'PERSONAL' CHECK (visibility IN ('PERSONAL', 'SHARED')),
  owner_user_id uuid NOT NULL,
  allowed_profile_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  published_version integer NOT NULL DEFAULT 0,
  widgets_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  published_widgets_json jsonb NULL,
  default_filters_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, api_name),
  UNIQUE (tenant_id, id)
);

-- 6. M09 Per-User Per-Tenant Workspace Personalization Table (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.workspace_preference (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  default_app_id uuid NULL,
  default_dashboard_id uuid NULL,
  favourite_app_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  favourite_routes jsonb NOT NULL DEFAULT '[]'::jsonb,
  recent_routes jsonb NOT NULL DEFAULT '[]'::jsonb,
  recent_records jsonb NOT NULL DEFAULT '[]'::jsonb,
  recent_searches jsonb NOT NULL DEFAULT '[]'::jsonb,
  saved_nav_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  open_tabs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  table_columns_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  density text NOT NULL DEFAULT 'comfortable' CHECK (density IN ('comfortable', 'compact')),
  ui_mode text NOT NULL DEFAULT 'MODERN' CHECK (ui_mode IN ('CLASSIC', 'MODERN')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES sv_control.membership(tenant_id, user_id) ON DELETE CASCADE
);

-- 7. Enforce ENABLE + FORCE ROW LEVEL SECURITY & Strict Role Grants
ALTER TABLE sv_data.business_application ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.business_application FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sv_data.business_application;
CREATE POLICY tenant_isolation ON sv_data.business_application
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = business_application.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = business_application.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
DROP POLICY IF EXISTS definer_all ON sv_data.business_application;
CREATE POLICY definer_all ON sv_data.business_application FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON sv_data.business_application FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.business_application TO sv_tenant_api;

ALTER TABLE sv_data.dashboard_definition ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.dashboard_definition FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sv_data.dashboard_definition;
CREATE POLICY tenant_isolation ON sv_data.dashboard_definition
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = dashboard_definition.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
    AND (
      visibility = 'SHARED'
      OR owner_user_id = sv_control.request_user()
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = dashboard_definition.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
    AND (
      (visibility = 'PERSONAL' AND owner_user_id = sv_control.request_user())
      OR (visibility = 'SHARED' AND sv_control.is_active_tenant_admin(dashboard_definition.tenant_id, sv_control.request_user()))
    )
  );
DROP POLICY IF EXISTS definer_all ON sv_data.dashboard_definition;
CREATE POLICY definer_all ON sv_data.dashboard_definition FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON sv_data.dashboard_definition FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.dashboard_definition TO sv_tenant_api;

ALTER TABLE sv_data.workspace_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.workspace_preference FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_user_isolation ON sv_data.workspace_preference;
CREATE POLICY tenant_user_isolation ON sv_data.workspace_preference
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND user_id = sv_control.request_user()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = workspace_preference.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND user_id = sv_control.request_user()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = workspace_preference.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
DROP POLICY IF EXISTS definer_all ON sv_data.workspace_preference;
CREATE POLICY definer_all ON sv_data.workspace_preference FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON sv_data.workspace_preference FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.workspace_preference TO sv_tenant_api;

COMMIT;
