-- Smart Vyapar RDMS — M05.1 Security Audit & Hardening
-- Execute as migration owner (sv_migrator). Additive, non-destructive upgrade on 001..008.
-- NEVER modifies checksums of previously applied migrations.

BEGIN;

-- 1. Extend configurable license_type with explicit read-only flag
ALTER TABLE sv_control.license_type
  ADD COLUMN IF NOT EXISTS is_read_only boolean NOT NULL DEFAULT false;

UPDATE sv_control.license_type
SET is_read_only = true
WHERE code = 'read_only_user';

-- 2. Tenant License Type Allocation Pool (prevents tenant admins from assigning unpurchased license types)
CREATE TABLE IF NOT EXISTS sv_control.tenant_license_allocation (
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  license_type_id uuid NOT NULL REFERENCES sv_control.license_type(id),
  allocated_seats integer NOT NULL CHECK (allocated_seats >= 0),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, license_type_id)
);

ALTER TABLE sv_control.tenant_license_allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_control.tenant_license_allocation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS platform_tenant_license_allocation ON sv_control.tenant_license_allocation;
CREATE POLICY platform_tenant_license_allocation ON sv_control.tenant_license_allocation
  FOR ALL TO sv_platform_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS tenant_license_allocation_read ON sv_control.tenant_license_allocation;
CREATE POLICY tenant_license_allocation_read ON sv_control.tenant_license_allocation
  FOR SELECT TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = tenant_license_allocation.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

GRANT SELECT, INSERT, UPDATE ON sv_control.tenant_license_allocation TO sv_platform_api;
GRANT SELECT ON sv_control.tenant_license_allocation TO sv_tenant_api;

-- 3. Extend license_assignment status & license_history action safely
ALTER TABLE sv_control.license_assignment
  DROP CONSTRAINT IF EXISTS license_assignment_status_check;

ALTER TABLE sv_control.license_assignment
  ADD CONSTRAINT license_assignment_status_check
  CHECK (status IN ('ACTIVE','REVOKED','EXPIRED'));

ALTER TABLE sv_control.license_history
  DROP CONSTRAINT IF EXISTS license_history_action_check;

ALTER TABLE sv_control.license_history
  ADD CONSTRAINT license_history_action_check
  CHECK (action IN ('ASSIGNED','REVOKED','TRANSFERRED','CAPACITY_ADJUSTED','EXPIRED','RECONCILED'));

-- 4. Immutable Append-Only Audit & Commercial History Enforcement
REVOKE UPDATE, DELETE, TRUNCATE ON
  sv_control.audit,
  sv_control.license_history,
  sv_control.subscription_history,
  sv_control.tenant_status_history
FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api, sv_worker_api;

CREATE OR REPLACE FUNCTION sv_control.prevent_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Append-only audit/history table % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_immutable ON sv_control.audit;
CREATE TRIGGER trg_audit_immutable
  BEFORE UPDATE OR DELETE ON sv_control.audit
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

DROP TRIGGER IF EXISTS trg_license_history_immutable ON sv_control.license_history;
CREATE TRIGGER trg_license_history_immutable
  BEFORE UPDATE OR DELETE ON sv_control.license_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

DROP TRIGGER IF EXISTS trg_subscription_history_immutable ON sv_control.subscription_history;
CREATE TRIGGER trg_subscription_history_immutable
  BEFORE UPDATE OR DELETE ON sv_control.subscription_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

DROP TRIGGER IF EXISTS trg_tenant_status_history_immutable ON sv_control.tenant_status_history;
CREATE TRIGGER trg_tenant_status_history_immutable
  BEFORE UPDATE OR DELETE ON sv_control.tenant_status_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- Prevent forged actor or commercial capacity history from tenant role
DROP POLICY IF EXISTS tenant_license_history_insert ON sv_control.license_history;
CREATE POLICY tenant_license_history_insert ON sv_control.license_history
  FOR INSERT TO sv_tenant_api
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND actor = sv_control.request_user()
    AND action IN ('ASSIGNED', 'REVOKED', 'TRANSFERRED')
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = license_history.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
        AND m.role IN ('OWNER', 'ADMIN')
    )
  );

-- Allow tenant role to append verified own-actor audit events (immutable; no UPDATE/DELETE/SELECT cross-tenant)
GRANT INSERT ON sv_control.audit TO sv_tenant_api;
GRANT USAGE ON SEQUENCE sv_control.audit_id_seq TO sv_tenant_api;
DROP POLICY IF EXISTS tenant_audit_insert ON sv_control.audit;
CREATE POLICY tenant_audit_insert ON sv_control.audit
  FOR INSERT TO sv_tenant_api
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND actor = sv_control.request_user()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = audit.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

-- 5. Fail-Closed User Active & Membership / Invitation RLS for Tenant Operations
CREATE OR REPLACE FUNCTION sv_auth.is_user_active(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT (
    EXISTS (SELECT 1 FROM sv_auth.user u WHERE u.id = p_user_id AND u.status = 'ACTIVE')
    OR EXISTS (
      SELECT 1 FROM sv_auth.ba_user b
      WHERE b.id = p_user_id
        AND b."emailVerified" = true
        AND (b.banned = false OR (b."banExpires" IS NOT NULL AND b."banExpires" <= now()))
    )
  )
  AND NOT EXISTS (SELECT 1 FROM sv_auth.user u WHERE u.id = p_user_id AND u.status <> 'ACTIVE')
  AND NOT EXISTS (
    SELECT 1 FROM sv_auth.ba_user b
    WHERE b.id = p_user_id
      AND (b."emailVerified" = false OR (b.banned = true AND (b."banExpires" IS NULL OR b."banExpires" > now())))
  );
$$;

REVOKE ALL ON FUNCTION sv_auth.is_user_active(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_auth.is_user_active(uuid) TO sv_tenant_api, sv_platform_api, sv_auth_api;

-- Allow the migration/function owner (CURRENT_USER, e.g. sv_migrator) to satisfy FORCE RLS inside SECURITY DEFINER helpers
DROP POLICY IF EXISTS auth_user_definer_select ON sv_auth.user;
CREATE POLICY auth_user_definer_select ON sv_auth.user FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS ba_user_definer_select ON sv_auth.ba_user;
CREATE POLICY ba_user_definer_select ON sv_auth.ba_user FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS membership_definer_select ON sv_control.membership;
CREATE POLICY membership_definer_select ON sv_control.membership FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS tenant_definer_select ON sv_control.tenant;
CREATE POLICY tenant_definer_select ON sv_control.tenant FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS tenant_license_allocation_definer_all ON sv_control.tenant_license_allocation;
CREATE POLICY tenant_license_allocation_definer_all ON sv_control.tenant_license_allocation FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS quota_definer_all ON sv_control.tenant_quota_usage;
CREATE POLICY quota_definer_all ON sv_control.tenant_quota_usage FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS license_definer_select ON sv_control.license;
CREATE POLICY license_definer_select ON sv_control.license FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS license_assignment_definer_select ON sv_control.license_assignment;
CREATE POLICY license_assignment_definer_select ON sv_control.license_assignment FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS subscription_definer_select ON sv_control.subscription;
CREATE POLICY subscription_definer_select ON sv_control.subscription FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS org_definer_select ON sv_data.organization;
CREATE POLICY org_definer_select ON sv_data.organization FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS branch_definer_select ON sv_data.branch;
CREATE POLICY branch_definer_select ON sv_data.branch FOR SELECT TO CURRENT_USER USING (true);

DROP POLICY IF EXISTS warehouse_definer_select ON sv_data.warehouse;
CREATE POLICY warehouse_definer_select ON sv_data.warehouse FOR SELECT TO CURRENT_USER USING (true);

-- Allow tenant API to verify tenant users and invitations safely within RLS boundaries
GRANT USAGE ON SCHEMA sv_auth TO sv_tenant_api;
GRANT SELECT ON sv_auth.user TO sv_tenant_api;
DROP POLICY IF EXISTS tenant_user_read ON sv_auth.user;
CREATE POLICY tenant_user_read ON sv_auth.user
  FOR SELECT TO sv_tenant_api
  USING (
    id = sv_control.request_user()
    OR EXISTS (
      SELECT 1
      FROM sv_control.membership m_self
      JOIN sv_control.membership m_target ON m_target.tenant_id = m_self.tenant_id
      WHERE m_self.tenant_id = sv_control.request_tenant()
        AND m_self.user_id = sv_control.request_user()
        AND m_self.active
        AND m_target.user_id = sv_auth.user.id
    )
  );

GRANT SELECT, INSERT, UPDATE ON sv_auth.user_invitation TO sv_tenant_api;
DROP POLICY IF EXISTS tenant_invitation_admin ON sv_auth.user_invitation;
CREATE POLICY tenant_invitation_admin ON sv_auth.user_invitation
  FOR ALL TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = user_invitation.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
        AND m.role IN ('OWNER', 'ADMIN')
    )
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = user_invitation.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
        AND m.role IN ('OWNER', 'ADMIN')
    )
  );

-- Non-recursive helper to check active tenant OWNER/ADMIN inside membership RLS policies
CREATE OR REPLACE FUNCTION sv_control.is_active_tenant_admin(
  p_tenant_id uuid,
  p_user_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM sv_control.membership m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = p_user_id
      AND m.active = true
      AND m.role IN ('OWNER', 'ADMIN')
  );
$$;

REVOKE ALL ON FUNCTION sv_control.is_active_tenant_admin(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_control.is_active_tenant_admin(uuid, uuid) TO sv_tenant_api, sv_platform_api;

-- Allow tenant OWNER/ADMIN to read all memberships in their active tenant & deactivate non-self memberships
DROP POLICY IF EXISTS membership_admin_read ON sv_control.membership;
CREATE POLICY membership_admin_read ON sv_control.membership
  FOR SELECT TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.is_active_tenant_admin(membership.tenant_id, sv_control.request_user())
  );

GRANT UPDATE (active) ON sv_control.membership TO sv_tenant_api;
DROP POLICY IF EXISTS membership_admin_status_update ON sv_control.membership;
CREATE POLICY membership_admin_status_update ON sv_control.membership
  FOR UPDATE TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND user_id <> sv_control.request_user()
    AND sv_control.is_active_tenant_admin(membership.tenant_id, sv_control.request_user())
  )
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND user_id <> sv_control.request_user()
    AND sv_control.is_active_tenant_admin(membership.tenant_id, sv_control.request_user())
  );

-- 6. Atomic Transaction-Safe Quota Enforcement Functions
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
  v_req_tenant uuid;
  v_req_user uuid;
BEGIN
  IF p_metric_code NOT IN (
    'active_users','organizations','branches','warehouses',
    'custom_objects','custom_fields','api_requests','file_storage_mb','automation_executions'
  ) THEN
    RAISE EXCEPTION 'INVALID_QUOTA_METRIC:%', p_metric_code USING ERRCODE = '22023';
  END IF;

  v_req_tenant := sv_control.request_tenant();
  v_req_user := sv_control.request_user();
  IF current_user = 'sv_tenant_api' THEN
    IF v_req_tenant IS NULL OR v_req_tenant <> p_tenant_id OR v_req_user IS NULL THEN
      RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = p_tenant_id AND m.user_id = v_req_user AND m.active
    ) THEN
      RAISE EXCEPTION 'ACTIVE_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    p_tenant_id,
    p_metric_code,
    CASE p_metric_code
      WHEN 'active_users' THEN (SELECT count(*) FROM sv_control.license_assignment la WHERE la.tenant_id = p_tenant_id AND la.status = 'ACTIVE')
      WHEN 'organizations' THEN (SELECT count(*) FROM sv_data.organization o WHERE o.tenant_id = p_tenant_id AND o.active)
      WHEN 'branches' THEN (SELECT count(*) FROM sv_data.branch b WHERE b.tenant_id = p_tenant_id AND b.active)
      WHEN 'warehouses' THEN (SELECT count(*) FROM sv_data.warehouse w WHERE w.tenant_id = p_tenant_id AND w.active)
      ELSE 0
    END,
    COALESCE((
      SELECT CASE p_metric_code
        WHEN 'active_users' THEN COALESCE(l.seats, sp.max_seats)
        WHEN 'organizations' THEN sp.max_organizations
        WHEN 'branches' THEN sp.max_branches
        WHEN 'warehouses' THEN sp.max_warehouses
        WHEN 'file_storage_mb' THEN sp.storage_limit_mb
        ELSE 0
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

  IF p_delta > 0 AND (v_used + p_delta) > v_limit THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED:%:%:%', p_metric_code, v_used, v_limit USING ERRCODE = 'P0001';
  END IF;

  UPDATE sv_control.tenant_quota_usage q
  SET used_count = GREATEST(0, v_used + p_delta),
      updated_at = now()
  WHERE q.tenant_id = p_tenant_id AND q.metric_code = p_metric_code
  RETURNING q.used_count, q.limit_value INTO v_used, v_limit;

  RETURN QUERY SELECT v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sv_control.consume_tenant_quota(uuid, text, bigint) TO sv_tenant_api, sv_platform_api;

-- 7. Safe Migration Backfill for Existing NULL license_type_id, expires_at, Subscriptions & Quotas
DO $$
DECLARE
  v_default_lt_id uuid;
  v_default_days integer;
  v_default_plan_id uuid;
BEGIN
  SELECT id, default_validity_days
    INTO v_default_lt_id, v_default_days
  FROM sv_control.license_type
  WHERE code = 'full_business_user'
  LIMIT 1;

  IF v_default_lt_id IS NOT NULL THEN
    UPDATE sv_control.license
    SET license_type_id = v_default_lt_id
    WHERE license_type_id IS NULL;

    UPDATE sv_control.license_assignment la
    SET license_type_id = COALESCE(l.license_type_id, v_default_lt_id)
    FROM sv_control.license l
    WHERE l.tenant_id = la.tenant_id
      AND la.license_type_id IS NULL;

    UPDATE sv_control.license_assignment la
    SET expires_at = COALESCE(
      l.expires_at,
      la.assigned_at + make_interval(days => COALESCE(
        (SELECT lt.default_validity_days FROM sv_control.license_type lt WHERE lt.id = la.license_type_id),
        v_default_days,
        365
      ))
    )
    FROM sv_control.license l
    WHERE l.tenant_id = la.tenant_id
      AND la.expires_at IS NULL;

    -- Provision default license type allocation pool for every existing licensed tenant
    INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
    SELECT l.tenant_id, COALESCE(l.license_type_id, v_default_lt_id), l.seats, (l.status <> 'SUSPENDED')
    FROM sv_control.license l
    ON CONFLICT (tenant_id, license_type_id) DO NOTHING;

    -- Also allow distinct already-assigned license types for existing tenants so historical assignments stay valid
    INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
    SELECT la.tenant_id, la.license_type_id, GREATEST(count(*)::int, l.seats), true
    FROM sv_control.license_assignment la
    JOIN sv_control.license l ON l.tenant_id = la.tenant_id
    WHERE la.license_type_id IS NOT NULL AND la.status = 'ACTIVE'
    GROUP BY la.tenant_id, la.license_type_id, l.seats
    ON CONFLICT (tenant_id, license_type_id) DO NOTHING;
  END IF;

  -- Backfill missing subscriptions for pre-M05 licensed tenants using lowest-tier active plan
  SELECT id INTO v_default_plan_id
  FROM sv_control.subscription_plan
  WHERE active = true
  ORDER BY monthly_price_minor ASC
  LIMIT 1;

  IF v_default_plan_id IS NOT NULL THEN
    INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
    SELECT
      t.id,
      COALESCE(
        (SELECT sp.id FROM sv_control.subscription_plan sp WHERE sp.active = true AND sp.max_seats >= l.seats ORDER BY sp.max_seats ASC LIMIT 1),
        v_default_plan_id
      ),
      CASE WHEN t.status = 'TRIAL' THEN 'TRIAL' WHEN l.status = 'SUSPENDED' THEN 'SUSPENDED' ELSE 'ACTIVE' END,
      'ANNUAL',
      t.created_at,
      GREATEST(l.expires_at, t.created_at + interval '1 day')
    FROM sv_control.tenant t
    JOIN sv_control.license l ON l.tenant_id = t.id
    WHERE NOT EXISTS (SELECT 1 FROM sv_control.subscription s WHERE s.tenant_id = t.id);
  END IF;

  -- Synchronize real quota usage & plan limits for all tenants with subscriptions
  INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
  SELECT
    t.id,
    m.metric_code,
    CASE m.metric_code
      WHEN 'active_users' THEN (SELECT count(*) FROM sv_control.license_assignment la WHERE la.tenant_id = t.id AND la.status = 'ACTIVE')
      WHEN 'organizations' THEN (SELECT count(*) FROM sv_data.organization o WHERE o.tenant_id = t.id AND o.active)
      WHEN 'branches' THEN (SELECT count(*) FROM sv_data.branch b WHERE b.tenant_id = t.id AND b.active)
      WHEN 'warehouses' THEN (SELECT count(*) FROM sv_data.warehouse w WHERE w.tenant_id = t.id AND w.active)
      ELSE 0
    END,
    CASE m.metric_code
      WHEN 'active_users' THEN COALESCE(l.seats, sp.max_seats)
      WHEN 'organizations' THEN sp.max_organizations
      WHEN 'branches' THEN sp.max_branches
      WHEN 'warehouses' THEN sp.max_warehouses
      WHEN 'file_storage_mb' THEN sp.storage_limit_mb
      ELSE 0
    END
  FROM sv_control.tenant t
  JOIN LATERAL (
    SELECT s.plan_id FROM sv_control.subscription s WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1
  ) sub ON true
  JOIN sv_control.subscription_plan sp ON sp.id = sub.plan_id
  LEFT JOIN sv_control.license l ON l.tenant_id = t.id
  CROSS JOIN (VALUES ('active_users'),('organizations'),('branches'),('warehouses'),('file_storage_mb')) AS m(metric_code)
  ON CONFLICT (tenant_id, metric_code) DO UPDATE
  SET used_count = excluded.used_count,
      limit_value = excluded.limit_value,
      updated_at = now();
END
$$;

COMMIT;
