-- Migration 019: M08 Workflow, Automation & Approval Engine
-- Execute as migration owner (sv_migrator). Additive upgrade preserving 000..018 checksums.

BEGIN;

-- 1. Seed M08 Automation Admin Permission & Backfill Admin Grants
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('admin.automation', 'admin', 'ADMIN', 'Configure workflows, visual flows, approval processes & automation quotas')
ON CONFLICT (code) DO NOTHING;

UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(grants || ARRAY['admin.automation']) AS g
  )
)
WHERE active = true
  AND role IN ('OWNER', 'ADMIN');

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
  v_auth_email text;
  v_inv_id uuid;
  v_tenant_id uuid;
  v_email text;
  v_role text;
  v_inv_status text;
  v_inv_expires_at timestamptz;
  v_quota_consumed_at timestamptz;
  v_tenant_status text;
  v_license_type_id uuid;
  v_license_expires_at timestamptz;
  v_default_validity_days int;
  v_allocated int;
  v_assigned int;
  v_grants text[];
BEGIN
  v_req_user := sv_control.request_user();
  IF v_req_user IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT lower(email) INTO v_auth_email
  FROM sv_auth.ba_user WHERE id = v_req_user::text AND COALESCE(banned, false) = false;
  IF v_auth_email IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATED_USER_NOT_FOUND' USING ERRCODE = '42501';
  END IF;

  SELECT ui.id, ui.tenant_id, ui.email, ui.role, ui.status, ui.expires_at, ui.quota_consumed_at
    INTO v_inv_id, v_tenant_id, v_email, v_role, v_inv_status, v_inv_expires_at, v_quota_consumed_at
  FROM sv_auth.user_invitation ui
  WHERE ui.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF lower(v_email) <> v_auth_email THEN
    RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH' USING ERRCODE = '42501';
  END IF;
  IF v_inv_status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_CONSUMED:%', v_inv_status USING ERRCODE = 'P0001';
  END IF;
  IF v_inv_expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT status INTO v_tenant_status FROM sv_control.tenant t WHERE t.id = v_tenant_id;
  IF v_tenant_status IS NULL OR v_tenant_status NOT IN ('ACTIVE', 'TRIAL') THEN
    RAISE EXCEPTION 'TENANT_NOT_ACTIVE' USING ERRCODE = '42501';
  END IF;

  SELECT l.license_type_id, l.expires_at, lt.default_validity_days
    INTO v_license_type_id, v_license_expires_at, v_default_validity_days
  FROM sv_control.license l
  LEFT JOIN sv_control.license_type lt ON lt.id = l.license_type_id
  WHERE l.tenant_id = v_tenant_id;

  IF v_license_type_id IS NOT NULL THEN
    SELECT tla.allocated_seats INTO v_allocated
    FROM sv_control.tenant_license_allocation tla
    WHERE tla.tenant_id = v_tenant_id AND tla.license_type_id = v_license_type_id AND tla.active = true
    FOR UPDATE;

    SELECT count(*)::int INTO v_assigned
    FROM sv_control.license_assignment la
    WHERE la.tenant_id = v_tenant_id
      AND la.license_type_id = v_license_type_id
      AND la.status = 'ACTIVE'
      AND (la.expires_at IS NULL OR la.expires_at > now());

    IF v_allocated IS NOT NULL AND v_assigned >= v_allocated THEN
      RAISE EXCEPTION 'LICENSE_TYPE_CAPACITY_EXCEEDED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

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
        'admin.automation'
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

  IF v_license_type_id IS NOT NULL THEN
    INSERT INTO sv_control.license_assignment (
      tenant_id, user_id, status, license_type_id, assigned_by, expires_at
    ) VALUES (
      v_tenant_id,
      v_req_user,
      'ACTIVE',
      v_license_type_id,
      v_req_user,
      COALESCE(v_license_expires_at, now() + pg_catalog.make_interval(days => COALESCE(v_default_validity_days, 365)))
    )
    ON CONFLICT DO NOTHING;
  END IF;

  UPDATE sv_auth.user_invitation
  SET status = 'ACCEPTED', accepted_at = now(), quota_consumed_at = COALESCE(quota_consumed_at, now())
  WHERE id = v_inv_id;

  INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
  VALUES (v_tenant_id, v_req_user, 'INVITATION_ACCEPTED', 'invitation', v_inv_id, pg_catalog.jsonb_build_object('role', v_role));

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
  v_current_role text;
  v_owner_count bigint;
  v_new_grants text[];
BEGIN
  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();

  IF p_tenant_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_actor_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = v_req_user
    AND m.active = true;

  IF NOT FOUND OR v_actor_role IS NULL OR v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_new_role IS NULL OR p_new_role NOT IN ('OWNER', 'ADMIN', 'OPERATOR') THEN
    RAISE EXCEPTION 'INVALID_MEMBERSHIP_ROLE' USING ERRCODE = '22023';
  END IF;

  IF p_new_role = 'OWNER' AND v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_ROLE_REQUIRED_FOR_OWNER_PROMOTION' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_current_role
  FROM sv_control.membership m
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_target_user_id
    AND m.active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_MEMBER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_current_role = 'OWNER' AND p_new_role <> 'OWNER' THEN
    SELECT count(*)::bigint INTO v_owner_count
    FROM sv_control.membership m
    WHERE m.tenant_id = p_tenant_id
      AND m.role = 'OWNER'
      AND m.active = true;
    IF v_owner_count <= 1 THEN
      RAISE EXCEPTION 'LAST_OWNER_PROTECTED' USING ERRCODE = 'P0001';
    END IF;
    IF v_actor_role <> 'OWNER' THEN
      RAISE EXCEPTION 'OWNER_ROLE_REQUIRED_TO_DEMOTE_OWNER' USING ERRCODE = '42501';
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
        'admin.automation'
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
    pg_catalog.jsonb_build_object('previousRole', v_current_role, 'newRole', p_new_role)
  );

  RETURN QUERY SELECT p_target_user_id, p_new_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text) TO sv_tenant_api;

-- 2. Extend Subscription Plan & Existing Data Structures for Approvals & Manager Hierarchy
ALTER TABLE sv_control.subscription_plan
  ADD COLUMN IF NOT EXISTS max_automation_executions integer NOT NULL DEFAULT 1000;

UPDATE sv_control.subscription_plan
SET max_automation_executions = CASE code
  WHEN 'starter' THEN 250
  WHEN 'professional' THEN 5000
  WHEN 'enterprise' THEN 50000
  ELSE max_automation_executions
END
WHERE code IN ('starter', 'professional', 'enterprise');

ALTER TABLE sv_data.dynamic_record
  ADD COLUMN IF NOT EXISTS approval_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'NONE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'dynamic_record_approval_status_check'
  ) THEN
    ALTER TABLE sv_data.dynamic_record
      ADD CONSTRAINT dynamic_record_approval_status_check
      CHECK (approval_status IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED'));
  END IF;
END $$;

ALTER TABLE sv_data.user_access_assignment
  ADD COLUMN IF NOT EXISTS manager_user_id uuid NULL;

-- 3. M08 Workflow, Outbox, Execution, Approval, Task & Notification Tables (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.workflow_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  trigger_type text NOT NULL CHECK (
    trigger_type IN (
      'RECORD_CREATED', 'RECORD_UPDATED', 'RECORD_ARCHIVED',
      'FIELD_CHANGED', 'MANUAL', 'SCHEDULED', 'DATE_BASED'
    )
  ),
  object_id uuid NULL,
  trigger_field_api_name text NULL,
  entry_condition_json jsonb NULL,
  graph_json jsonb NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb,
  priority integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  published_version integer NOT NULL DEFAULT 0,
  schedule_cron text NULL,
  next_run_at timestamptz NULL,
  date_field_api_name text NULL,
  date_offset_days integer NOT NULL DEFAULT 0,
  max_depth integer NOT NULL DEFAULT 3 CHECK (max_depth >= 1 AND max_depth <= 5),
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, api_name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, object_id)
    REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.workflow_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  version_number integer NOT NULL,
  graph_json jsonb NOT NULL,
  trigger_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workflow_id, version_number),
  FOREIGN KEY (tenant_id, workflow_id)
    REFERENCES sv_data.workflow_definition(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.automation_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  idempotency_key text NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN ('RECORD_CREATED', 'RECORD_UPDATED', 'RECORD_ARCHIVED', 'MANUAL', 'SCHEDULED', 'DATE_BASED')
  ),
  object_id uuid NULL,
  record_id uuid NULL,
  actor_user_id uuid NOT NULL,
  depth integer NOT NULL DEFAULT 0,
  correlation_id text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  before_data_json jsonb NULL,
  after_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'DEAD_LETTER', 'CANCELLED')),
  retry_count integer NOT NULL DEFAULT 0,
  max_retries integer NOT NULL DEFAULT 3,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_by text NULL,
  locked_at timestamptz NULL,
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NULL,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS automation_outbox_pending_idx
  ON sv_data.automation_outbox(status, available_at)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS sv_data.workflow_execution (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  workflow_id uuid NOT NULL,
  version_number integer NOT NULL,
  outbox_id uuid NULL,
  idempotency_key text NOT NULL,
  trigger_type text NOT NULL,
  object_id uuid NULL,
  record_id uuid NULL,
  execution_user_id uuid NOT NULL,
  depth integer NOT NULL DEFAULT 0,
  correlation_id text NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN (
      'QUEUED', 'RUNNING', 'WAITING', 'PAUSED_APPROVAL',
      'COMPLETED', 'FAILED', 'DEAD_LETTER', 'CANCELLED', 'TIMED_OUT'
    )
  ),
  current_node_id text NULL,
  resume_at timestamptz NULL,
  locked_by text NULL,
  locked_at timestamptz NULL,
  variables_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  retry_count integer NOT NULL DEFAULT 0,
  max_retries integer NOT NULL DEFAULT 3,
  timeout_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  error_message text NULL,
  started_at timestamptz NULL,
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_id)
    REFERENCES sv_data.workflow_definition(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS workflow_execution_due_idx
  ON sv_data.workflow_execution(status, resume_at)
  WHERE status IN ('QUEUED', 'WAITING');
CREATE INDEX IF NOT EXISTS workflow_execution_tenant_period_idx
  ON sv_data.workflow_execution(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sv_data.workflow_execution_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  execution_id uuid NOT NULL,
  node_id text NOT NULL,
  node_type text NOT NULL,
  node_label text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('STARTED', 'COMPLETED', 'WAITING', 'FAILED', 'SKIPPED')),
  input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text NULL,
  executed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, execution_id)
    REFERENCES sv_data.workflow_execution(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.approval_process_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  object_id uuid NOT NULL,
  entry_condition_json jsonb NULL,
  record_lock_on_submit boolean NOT NULL DEFAULT true,
  allow_recall boolean NOT NULL DEFAULT true,
  allow_self_approval boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  steps_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  on_approve_actions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  on_reject_actions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, api_name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, object_id)
    REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.approval_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  process_id uuid NOT NULL,
  execution_id uuid NULL,
  object_id uuid NOT NULL,
  record_id uuid NOT NULL,
  submitted_by uuid NOT NULL,
  current_step_order integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'RECALLED')),
  summary text NOT NULL DEFAULT '',
  lock_released_at timestamptz NULL,
  resolved_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, process_id)
    REFERENCES sv_data.approval_process_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, object_id, record_id)
    REFERENCES sv_data.dynamic_record(tenant_id, object_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.approval_step_instance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  approval_request_id uuid NOT NULL,
  step_order integer NOT NULL,
  step_name text NOT NULL,
  approver_type text NOT NULL CHECK (approver_type IN ('USER', 'ROLE', 'MANAGER')),
  target_user_id uuid NULL,
  target_role_id uuid NULL,
  assigned_user_id uuid NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'REASSIGNED', 'SKIPPED', 'RECALLED')
  ),
  decision_by uuid NULL,
  comment text NOT NULL DEFAULT '',
  decided_at timestamptz NULL,
  reassigned_from_user_id uuid NULL,
  reassigned_by uuid NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, approval_request_id)
    REFERENCES sv_data.approval_request(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS approval_step_assigned_idx
  ON sv_data.approval_step_instance(tenant_id, assigned_user_id, status);

CREATE TABLE IF NOT EXISTS sv_data.workflow_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  execution_id uuid NULL,
  object_id uuid NULL,
  record_id uuid NULL,
  assigned_to_user_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  due_date date NULL,
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.in_app_notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  user_id uuid NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'AUTOMATION',
  link_object_api_name text NULL,
  link_record_id uuid NULL,
  read_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS in_app_notification_user_idx
  ON sv_data.in_app_notification(tenant_id, user_id, created_at DESC);

-- 4. Enable + Force RLS and Least-Privilege Table Grants
DO $$
DECLARE
  tbl text;
  m08_tables text[] := ARRAY[
    'workflow_definition',
    'workflow_version',
    'automation_outbox',
    'workflow_execution',
    'workflow_execution_step',
    'approval_process_definition',
    'approval_request',
    'approval_step_instance',
    'workflow_task',
    'in_app_notification'
  ];
BEGIN
  FOREACH tbl IN ARRAY m08_tables LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON sv_data.%I
       FOR ALL TO sv_tenant_api, sv_worker_api
       USING (
         tenant_id = sv_control.request_tenant()
         AND sv_control.request_user() IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM sv_control.membership m
           WHERE m.tenant_id = %I.tenant_id
             AND m.user_id = sv_control.request_user()
             AND m.active
         )
       )
       WITH CHECK (
         tenant_id = sv_control.request_tenant()
         AND sv_control.request_user() IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM sv_control.membership m
           WHERE m.tenant_id = %I.tenant_id
             AND m.user_id = sv_control.request_user()
             AND m.active
         )
       )',
      tbl, tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS definer_all ON sv_data.%I', tbl);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api', tbl);
  END LOOP;
END $$;

-- Allow sv_worker_api tenant-scoped FORCE RLS access on M03/M06/M07 operational/authz tables
DO $$
DECLARE
  tbl text;
  worker_ro_tables text[] := ARRAY[
    'organization', 'branch', 'warehouse', 'system_settings',
    'profile', 'profile_permission', 'field_permission',
    'permission_set', 'permission_set_permission', 'permission_set_assignment',
    'role', 'user_access_assignment', 'user_branch_assignment', 'user_warehouse_assignment',
    'custom_object_permission', 'custom_field_definition', 'page_layout_definition',
    'record_type_definition', 'list_view_definition', 'validation_rule_definition'
  ];
  worker_rw_tables text[] := ARRAY[
    'custom_object_definition', 'dynamic_record', 'dynamic_record_unique_index', 'dynamic_record_history'
  ];
BEGIN
  FOREACH tbl IN ARRAY worker_ro_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS worker_tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY worker_tenant_isolation ON sv_data.%I
       FOR SELECT TO sv_worker_api
       USING (
         tenant_id = sv_control.request_tenant()
         AND EXISTS (
           SELECT 1 FROM sv_control.membership m
           WHERE m.tenant_id = %I.tenant_id
             AND m.user_id = sv_control.request_user()
             AND m.active
         )
       )',
      tbl, tbl
    );
  END LOOP;
  FOREACH tbl IN ARRAY worker_rw_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS worker_tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY worker_tenant_isolation ON sv_data.%I
       FOR ALL TO sv_worker_api
       USING (
         tenant_id = sv_control.request_tenant()
         AND EXISTS (
           SELECT 1 FROM sv_control.membership m
           WHERE m.tenant_id = %I.tenant_id
             AND m.user_id = sv_control.request_user()
             AND m.active
         )
       )
       WITH CHECK (
         tenant_id = sv_control.request_tenant()
         AND EXISTS (
           SELECT 1 FROM sv_control.membership m
           WHERE m.tenant_id = %I.tenant_id
             AND m.user_id = sv_control.request_user()
             AND m.active
         )
       )',
      tbl, tbl, tbl
    );
  END LOOP;
END $$;

-- Grant sv_tenant_api CRUD cleanly (immutable append-only versions & step logs omit UPDATE/DELETE)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  sv_data.workflow_definition,
  sv_data.automation_outbox,
  sv_data.workflow_execution,
  sv_data.approval_process_definition,
  sv_data.approval_request,
  sv_data.approval_step_instance,
  sv_data.workflow_task,
  sv_data.in_app_notification
TO sv_tenant_api;

GRANT SELECT, INSERT ON
  sv_data.workflow_version,
  sv_data.workflow_execution_step
TO sv_tenant_api;

-- Grant sv_worker_api strictly what VerifyTenantContext, DynamicRecordsService, and AutomationWorker need under FORCE RLS
GRANT USAGE ON SCHEMA sv_control, sv_data, sv_auth TO sv_worker_api;
GRANT SELECT ON
  sv_control.tenant,
  sv_control.subscription,
  sv_control.subscription_plan,
  sv_control.entitlement,
  sv_control.plan_feature,
  sv_control.feature_catalog,
  sv_control.license,
  sv_control.license_type,
  sv_control.license_assignment,
  sv_control.tenant_license_allocation,
  sv_control.membership,
  sv_control.tenant_session_revocation,
  sv_control.tenant_quota_usage,
  sv_auth.user,
  sv_auth.ba_session
TO sv_worker_api;

GRANT INSERT ON sv_control.audit TO sv_worker_api;
GRANT SELECT ON
  sv_data.organization,
  sv_data.branch,
  sv_data.warehouse,
  sv_data.system_settings,
  sv_data.profile,
  sv_data.profile_permission,
  sv_data.field_permission,
  sv_data.permission_set,
  sv_data.permission_set_permission,
  sv_data.permission_set_assignment,
  sv_data.role,
  sv_data.user_access_assignment,
  sv_data.user_branch_assignment,
  sv_data.user_warehouse_assignment,
  sv_data.custom_object_permission,
  sv_data.custom_field_definition,
  sv_data.page_layout_definition,
  sv_data.record_type_definition,
  sv_data.list_view_definition,
  sv_data.validation_rule_definition,
  sv_data.workflow_definition,
  sv_data.workflow_version,
  sv_data.approval_process_definition
TO sv_worker_api;

GRANT SELECT, UPDATE ON sv_data.custom_object_definition TO sv_worker_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  sv_data.dynamic_record,
  sv_data.dynamic_record_unique_index
TO sv_worker_api;
GRANT SELECT, INSERT ON sv_data.dynamic_record_history, sv_data.workflow_execution_step TO sv_worker_api;
GRANT SELECT, INSERT, UPDATE ON
  sv_data.automation_outbox,
  sv_data.workflow_execution,
  sv_data.approval_request,
  sv_data.approval_step_instance,
  sv_data.workflow_task,
  sv_data.in_app_notification
TO sv_worker_api;

-- 5. Restricted SECURITY DEFINER Queue Leasing Functions (sv_worker_api ONLY)
-- Allows persistent cross-tenant polling WITHOUT BYPASSRLS; worker executes every claimed item inside a
-- tenant-scoped transaction with SET LOCAL sv.tenant_id & SET LOCAL sv.user_id under FORCE RLS.
CREATE OR REPLACE FUNCTION sv_control.claim_due_automation_jobs(
  p_worker_id text,
  p_limit integer DEFAULT 20
) RETURNS TABLE(
  job_kind text,
  job_id uuid,
  tenant_id uuid,
  execution_user_id uuid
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
  WITH claimed_outbox AS (
    SELECT o.id
    FROM sv_data.automation_outbox o
    WHERE o.status = 'PENDING'
      AND o.available_at <= now()
    ORDER BY o.available_at ASC, o.created_at ASC
    LIMIT v_safe_limit
    FOR UPDATE SKIP LOCKED
  ),
  upd_outbox AS (
    UPDATE sv_data.automation_outbox o
    SET status = 'PROCESSING',
        locked_by = p_worker_id,
        locked_at = now()
    FROM claimed_outbox co
    WHERE o.id = co.id
    RETURNING 'OUTBOX'::text AS job_kind, o.id AS job_id, o.tenant_id, o.actor_user_id AS execution_user_id
  ),
  claimed_exec AS (
    SELECT e.id
    FROM sv_data.workflow_execution e
    WHERE (
      (e.status = 'WAITING' AND e.resume_at <= now())
      OR (e.status = 'QUEUED' AND (e.locked_at IS NULL OR e.locked_at < now() - interval '60 seconds'))
    )
    ORDER BY COALESCE(e.resume_at, e.created_at) ASC
    LIMIT v_safe_limit
    FOR UPDATE SKIP LOCKED
  ),
  upd_exec AS (
    UPDATE sv_data.workflow_execution e
    SET status = 'RUNNING',
        locked_by = p_worker_id,
        locked_at = now(),
        updated_at = now()
    FROM claimed_exec ce
    WHERE e.id = ce.id
    RETURNING 'EXECUTION'::text AS job_kind, e.id AS job_id, e.tenant_id, e.execution_user_id
  )
  SELECT * FROM upd_outbox
  UNION ALL
  SELECT * FROM upd_exec;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.claim_due_automation_jobs(text, integer)
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.claim_due_automation_jobs(text, integer) TO sv_worker_api;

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
  date_offset_days integer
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
  v_safe_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);

  RETURN QUERY
  WITH due_wf AS (
    SELECT wf.id
    FROM sv_data.workflow_definition wf
    WHERE wf.active = true
      AND wf.status = 'PUBLISHED'
      AND wf.trigger_type IN ('SCHEDULED', 'DATE_BASED')
      AND wf.next_run_at IS NOT NULL
      AND wf.next_run_at <= now()
    ORDER BY wf.next_run_at ASC
    LIMIT v_safe_limit
    FOR UPDATE SKIP LOCKED
  ),
  upd_wf AS (
    UPDATE sv_data.workflow_definition wf
    SET next_run_at = CASE
          WHEN wf.schedule_cron = '@hourly' THEN now() + interval '1 hour'
          ELSE now() + interval '1 day'
        END,
        updated_at = now()
    FROM due_wf dw
    WHERE wf.id = dw.id
    RETURNING wf.id AS workflow_id, wf.tenant_id, wf.updated_by AS execution_user_id,
              wf.trigger_type, wf.object_id, wf.date_field_api_name, wf.date_offset_days
  )
  SELECT * FROM upd_wf;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.claim_due_scheduled_workflows(text, integer)
  FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.claim_due_scheduled_workflows(text, integer) TO sv_worker_api;

-- 6. Promote automation_executions to Authoritative Monthly Atomic Quota Enforcement
CREATE OR REPLACE FUNCTION sv_control.consume_tenant_quota(
  p_tenant_id uuid,
  p_metric_code text,
  p_delta bigint DEFAULT 1
) RETURNS TABLE(used_count bigint, limit_value bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_used bigint;
  v_limit bigint;
  v_actual bigint;
  v_req_tenant uuid;
  v_req_user uuid;
  v_period_start timestamptz := pg_catalog.date_trunc('month', now());
  v_updated_at timestamptz;
BEGIN
  IF p_metric_code IN ('api_requests', 'file_storage_mb') THEN
    RAISE EXCEPTION 'RESERVED_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '0A000';
  END IF;

  IF p_metric_code NOT IN (
    'active_users', 'organizations', 'branches', 'warehouses',
    'custom_objects', 'custom_fields', 'automation_executions'
  ) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '22023';
  END IF;

  IF p_delta NOT IN (-1, 1) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_DELTA:%', p_delta USING ERRCODE = '22023';
  END IF;

  IF p_metric_code = 'automation_executions' AND p_delta <> 1 THEN
    RAISE EXCEPTION 'UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT:automation_executions' USING ERRCODE = '42501';
  END IF;

  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();

  IF p_tenant_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_metric_code = 'automation_executions' THEN
    IF NOT EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id AND m.user_id = v_req_user AND m.active = true
    ) THEN
      RAISE EXCEPTION 'TENANT_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT sv_control.is_active_tenant_admin(p_tenant_id, v_req_user) THEN
      RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM sv_control.tenant t
    JOIN LATERAL (
      SELECT s.status, s.ends_at, s.grace_ends_at
      FROM sv_control.subscription s
      WHERE s.tenant_id = t.id
      ORDER BY s.created_at DESC
      LIMIT 1
    ) sub ON true
    WHERE t.id = p_tenant_id
      AND t.status IN ('ACTIVE', 'TRIAL')
      AND (
        (sub.status IN ('ACTIVE', 'TRIAL') AND sub.ends_at > now())
        OR (sub.status = 'GRACE_PERIOD' AND sub.grace_ends_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'ACTIVE_TENANT_SUBSCRIPTION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    p_tenant_id,
    p_metric_code,
    CASE p_metric_code
      WHEN 'active_users' THEN (SELECT count(*) FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now()))
      WHEN 'organizations' THEN (SELECT count(*) FROM sv_data.organization o WHERE o.tenant_id = p_tenant_id AND o.active)
      WHEN 'branches' THEN (SELECT count(*) FROM sv_data.branch b WHERE b.tenant_id = p_tenant_id AND b.active)
      WHEN 'warehouses' THEN (SELECT count(*) FROM sv_data.warehouse w WHERE w.tenant_id = p_tenant_id AND w.active)
      WHEN 'custom_objects' THEN (SELECT count(*) FROM sv_data.custom_object_definition co WHERE co.tenant_id = p_tenant_id AND co.status <> 'ARCHIVED' AND co.is_standard = false)
      WHEN 'custom_fields' THEN (SELECT count(*) FROM sv_data.custom_field_definition cf WHERE cf.tenant_id = p_tenant_id AND cf.status <> 'ARCHIVED')
      WHEN 'automation_executions' THEN (SELECT count(*) FROM sv_data.workflow_execution we WHERE we.tenant_id = p_tenant_id AND we.created_at >= v_period_start)
    END,
    COALESCE((
      SELECT CASE p_metric_code
        WHEN 'active_users' THEN COALESCE(l.seats, sp.max_seats)
        WHEN 'organizations' THEN sp.max_organizations
        WHEN 'branches' THEN sp.max_branches
        WHEN 'warehouses' THEN sp.max_warehouses
        WHEN 'custom_objects' THEN sp.max_custom_objects
        WHEN 'custom_fields' THEN sp.max_custom_fields
        WHEN 'automation_executions' THEN sp.max_automation_executions
      END
      FROM sv_control.subscription s
      JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
      LEFT JOIN sv_control.license l ON l.tenant_id = s.tenant_id
      WHERE s.tenant_id = p_tenant_id
      ORDER BY s.created_at DESC LIMIT 1
    ), 0)
  ON CONFLICT (tenant_id, metric_code) DO NOTHING;

  SELECT q.used_count, q.limit_value, q.updated_at
    INTO v_used, v_limit, v_updated_at
  FROM sv_control.tenant_quota_usage q
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
  FOR UPDATE;

  v_actual := CASE p_metric_code
    WHEN 'active_users' THEN (SELECT count(*)::bigint FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now()))
    WHEN 'organizations' THEN (SELECT count(*)::bigint FROM sv_data.organization o WHERE o.tenant_id = p_tenant_id AND o.active)
    WHEN 'branches' THEN (SELECT count(*)::bigint FROM sv_data.branch b WHERE b.tenant_id = p_tenant_id AND b.active)
    WHEN 'warehouses' THEN (SELECT count(*)::bigint FROM sv_data.warehouse w WHERE w.tenant_id = p_tenant_id AND w.active)
    WHEN 'custom_objects' THEN (SELECT count(*)::bigint FROM sv_data.custom_object_definition co WHERE co.tenant_id = p_tenant_id AND co.status <> 'ARCHIVED' AND co.is_standard = false)
    WHEN 'custom_fields' THEN (SELECT count(*)::bigint FROM sv_data.custom_field_definition cf WHERE cf.tenant_id = p_tenant_id AND cf.status <> 'ARCHIVED')
    WHEN 'automation_executions' THEN (SELECT count(*)::bigint FROM sv_data.workflow_execution we WHERE we.tenant_id = p_tenant_id AND we.created_at >= v_period_start)
  END;

  IF p_metric_code = 'automation_executions' AND v_updated_at < v_period_start THEN
    v_used := v_actual;
  END IF;

  IF p_delta = 1 THEN
    IF GREATEST(v_used, v_actual) + 1 > v_limit THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED:%:%:%', p_metric_code, GREATEST(v_used, v_actual), v_limit USING ERRCODE = 'P0001';
    END IF;
    UPDATE sv_control.tenant_quota_usage q
    SET used_count = GREATEST(v_used, v_actual) + 1,
        updated_at = now()
    WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
    RETURNING q.used_count, q.limit_value INTO v_used, v_limit;
  ELSE
    IF (v_used - 1) < v_actual THEN
      RAISE EXCEPTION 'UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT:%:%:%', p_metric_code, v_used, v_actual USING ERRCODE = '42501';
    END IF;
    UPDATE sv_control.tenant_quota_usage q
    SET used_count = GREATEST(v_actual, v_used - 1),
        updated_at = now()
    WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
    RETURNING q.used_count, q.limit_value INTO v_used, v_limit;
  END IF;

  RETURN QUERY SELECT v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint)
  FROM PUBLIC, sv_platform_api, sv_auth_api;
GRANT EXECUTE ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) TO sv_tenant_api, sv_worker_api;

COMMIT;
