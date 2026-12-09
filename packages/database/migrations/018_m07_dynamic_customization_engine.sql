-- Smart Vyapar RDMS — M07 Dynamic Customization Engine
-- Execute as migration owner (sv_migrator). Additive upgrade preserving 000..017 checksums.

BEGIN;

-- 1. Seed M07 Customization Admin Permission & Update Admin Grant Assignment
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('admin.customization', 'admin', 'ADMIN', 'Configure custom objects, fields, layouts, record types, validation rules, and tabs')
ON CONFLICT (code) DO NOTHING;

UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(grants || ARRAY['admin.customization']) AS g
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
        'admin.customization'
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
        'admin.customization'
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
    'MEMBERSHIP_ROLE_UPDATED',
    'membership',
    p_target_user_id::text,
    pg_catalog.jsonb_build_object('previousRole', v_target_role, 'newRole', p_new_role)
  );

  RETURN QUERY SELECT p_target_user_id, p_new_role;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text)
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.update_tenant_member_role(uuid, uuid, text) TO sv_tenant_api;

-- 2. Extend Subscription Plan Limits for Custom Objects & Custom Fields
ALTER TABLE sv_control.subscription_plan
  ADD COLUMN IF NOT EXISTS max_custom_objects integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS max_custom_fields integer NOT NULL DEFAULT 150;

-- 3. Dynamic Customization Metadata & Record Tables (Strictly Tenant-Owned in sv_data + FORCE RLS)
CREATE TABLE IF NOT EXISTS sv_data.custom_object_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,48}$'),
  singular_label text NOT NULL CHECK (length(trim(singular_label)) BETWEEN 1 AND 120),
  plural_label text NOT NULL CHECK (length(trim(plural_label)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  help_text text NOT NULL DEFAULT '',
  is_standard boolean NOT NULL DEFAULT false,
  record_name_label text NOT NULL DEFAULT 'Name',
  record_name_type text NOT NULL DEFAULT 'TEXT' CHECK (record_name_type IN ('TEXT', 'AUTO_NUMBER')),
  auto_number_format text NOT NULL DEFAULT 'REC-{0000}',
  auto_number_next bigint NOT NULL DEFAULT 1 CHECK (auto_number_next >= 1),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  active boolean NOT NULL DEFAULT true,
  published_version integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, api_name)
);

CREATE TABLE IF NOT EXISTS sv_data.custom_object_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  version_number integer NOT NULL,
  snapshot_json jsonb NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id, version_number),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.custom_object_permission (
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  can_read boolean NOT NULL DEFAULT false,
  can_create boolean NOT NULL DEFAULT false,
  can_update boolean NOT NULL DEFAULT false,
  can_delete boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, object_id, profile_id),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES sv_data.profile(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.custom_field_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][a-z0-9_]{1,48}$'),
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 120),
  field_type text NOT NULL CHECK (
    field_type IN (
      'TEXT', 'LONG_TEXT', 'INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE',
      'CHECKBOX', 'DATE', 'DATETIME', 'EMAIL', 'PHONE', 'URL',
      'PICKLIST', 'MULTI_PICKLIST', 'LOOKUP', 'AUTO_NUMBER'
    )
  ),
  required boolean NOT NULL DEFAULT false,
  unique_enforced boolean NOT NULL DEFAULT false,
  read_only boolean NOT NULL DEFAULT false,
  max_length integer CHECK (max_length IS NULL OR max_length BETWEEN 1 AND 32000),
  precision integer CHECK (precision IS NULL OR precision BETWEEN 1 AND 18),
  scale integer CHECK (scale IS NULL OR scale BETWEEN 0 AND 6),
  default_value_json jsonb,
  picklist_values text[] NOT NULL DEFAULT '{}',
  lookup_object_id uuid,
  auto_number_format text,
  auto_number_next bigint NOT NULL DEFAULT 1 CHECK (auto_number_next >= 1),
  help_text text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, object_id, api_name),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, lookup_object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.page_layout_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  layout_type text NOT NULL DEFAULT 'ALL' CHECK (layout_type IN ('ALL', 'CREATE', 'EDIT', 'DETAIL')),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  is_default boolean NOT NULL DEFAULT false,
  sections_json jsonb NOT NULL DEFAULT '[]',
  related_sections_json jsonb NOT NULL DEFAULT '[]',
  profile_assignments_json jsonb NOT NULL DEFAULT '{}',
  published_version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.page_layout_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  layout_id uuid NOT NULL,
  version_number integer NOT NULL,
  snapshot_json jsonb NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, layout_id, version_number),
  FOREIGN KEY (tenant_id, layout_id) REFERENCES sv_data.page_layout_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.record_type_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  developer_name text NOT NULL CHECK (developer_name ~ '^[A-Z0-9_]{2,64}$'),
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  layout_id uuid,
  picklist_restrictions_json jsonb NOT NULL DEFAULT '{}',
  allowed_profile_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, object_id, developer_name),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, layout_id) REFERENCES sv_data.page_layout_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.list_view_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  visibility text NOT NULL DEFAULT 'PERSONAL' CHECK (visibility IN ('PERSONAL', 'SHARED')),
  owner_user_id uuid NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  columns_json jsonb NOT NULL DEFAULT '[]',
  filters_json jsonb NOT NULL DEFAULT '[]',
  filter_logic text NOT NULL DEFAULT 'AND' CHECK (filter_logic IN ('AND', 'OR')),
  sort_field text NOT NULL DEFAULT 'updated_at',
  sort_dir text NOT NULL DEFAULT 'DESC' CHECK (sort_dir IN ('ASC', 'DESC')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.validation_rule_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  rule_name text NOT NULL CHECK (rule_name ~ '^[A-Za-z0-9_]{2,64}$'),
  active boolean NOT NULL DEFAULT true,
  description text NOT NULL DEFAULT '',
  expression_json jsonb NOT NULL,
  error_field_api_name text,
  error_message text NOT NULL CHECK (length(trim(error_message)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id, rule_name),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.custom_tab_definition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  icon_key text NOT NULL DEFAULT 'layers' CHECK (
    icon_key IN ('layers', 'briefcase', 'clipboard', 'box', 'file', 'wrench', 'users', 'shield', 'tag', 'truck')
  ),
  sort_order integer NOT NULL DEFAULT 100,
  allowed_profile_ids uuid[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.dynamic_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  record_type_id uuid,
  organization_id uuid,
  branch_id uuid,
  warehouse_id uuid,
  owner_user_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  record_number text,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 240),
  data_json jsonb NOT NULL DEFAULT '{}',
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, object_id, id),
  FOREIGN KEY (tenant_id, object_id) REFERENCES sv_data.custom_object_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS dynamic_record_lookup_idx
  ON sv_data.dynamic_record(tenant_id, object_id, archived, updated_at DESC);
CREATE INDEX IF NOT EXISTS dynamic_record_gin_idx
  ON sv_data.dynamic_record USING gin (data_json jsonb_path_ops);

CREATE TABLE IF NOT EXISTS sv_data.dynamic_record_unique_index (
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  field_api_name text NOT NULL,
  normalized_value text NOT NULL,
  record_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, object_id, field_api_name, normalized_value),
  FOREIGN KEY (tenant_id, object_id, record_id)
    REFERENCES sv_data.dynamic_record(tenant_id, object_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.dynamic_record_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  record_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'ARCHIVED', 'RESTORED')),
  actor_user_id uuid NOT NULL,
  changes_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, object_id, record_id)
    REFERENCES sv_data.dynamic_record(tenant_id, object_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS dynamic_record_history_idx
  ON sv_data.dynamic_record_history(tenant_id, object_id, record_id, created_at DESC);

-- Enable & Force RLS across every M07 customization table
DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'custom_object_definition',
    'custom_object_version',
    'custom_object_permission',
    'custom_field_definition',
    'page_layout_definition',
    'page_layout_version',
    'record_type_definition',
    'list_view_definition',
    'validation_rule_definition',
    'custom_tab_definition',
    'dynamic_record',
    'dynamic_record_unique_index',
    'dynamic_record_history'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON sv_data.%I
         FOR ALL TO sv_tenant_api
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
    EXECUTE format('DROP POLICY IF EXISTS definer_all ON sv_data.%I', tbl);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.%I TO sv_tenant_api', tbl);
  END LOOP;
END $$;

-- 4. Promote custom_objects and custom_fields to Authoritative Atomic Quota Enforcement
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
BEGIN
  IF p_metric_code IN ('api_requests', 'file_storage_mb', 'automation_executions') THEN
    RAISE EXCEPTION 'RESERVED_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '0A000';
  END IF;

  IF p_metric_code NOT IN (
    'active_users', 'organizations', 'branches', 'warehouses', 'custom_objects', 'custom_fields'
  ) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '22023';
  END IF;

  IF p_delta NOT IN (-1, 1) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_DELTA:%', p_delta USING ERRCODE = '22023';
  END IF;

  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();

  IF p_tenant_id IS NULL OR v_req_tenant IS NULL OR v_req_user IS NULL OR v_req_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_auth.is_user_active(v_req_user) THEN
    RAISE EXCEPTION 'ACTIVE_USER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF NOT sv_control.is_active_tenant_admin(p_tenant_id, v_req_user) THEN
    RAISE EXCEPTION 'TENANT_ADMIN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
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
    END,
    COALESCE((
      SELECT CASE p_metric_code
        WHEN 'active_users' THEN COALESCE(l.seats, sp.max_seats)
        WHEN 'organizations' THEN sp.max_organizations
        WHEN 'branches' THEN sp.max_branches
        WHEN 'warehouses' THEN sp.max_warehouses
        WHEN 'custom_objects' THEN sp.max_custom_objects
        WHEN 'custom_fields' THEN sp.max_custom_fields
      END
      FROM sv_control.subscription s
      JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
      LEFT JOIN sv_control.license l ON l.tenant_id = s.tenant_id
      WHERE s.tenant_id = p_tenant_id
      ORDER BY s.created_at DESC LIMIT 1
    ), 0)
  ON CONFLICT (tenant_id, metric_code) DO NOTHING;

  SELECT q.used_count, q.limit_value
    INTO v_used, v_limit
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
  END;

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
  FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) TO sv_tenant_api;

COMMIT;
