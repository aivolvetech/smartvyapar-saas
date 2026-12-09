-- Smart Vyapar RDMS — M08.1 Worker RLS & Function Execute Closure
-- Additive migration preserving 000..019 checksums cleanly.
-- Grants sv_worker_api strict tenant-scoped RLS visibility (WITHOUT BYPASSRLS)
-- on control-plane & identity tables/functions read by verifyTenantContext().

BEGIN;

GRANT EXECUTE ON FUNCTION sv_control.request_user() TO sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.request_tenant() TO sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_control.is_active_tenant_admin(uuid, uuid) TO sv_worker_api;
GRANT EXECUTE ON FUNCTION sv_auth.is_user_active(uuid) TO sv_worker_api;
GRANT USAGE ON SEQUENCE sv_control.audit_id_seq TO sv_worker_api;

DROP POLICY IF EXISTS worker_membership_read ON sv_control.membership;
CREATE POLICY worker_membership_read ON sv_control.membership
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND (
      user_id = sv_control.request_user()
      OR sv_control.is_active_tenant_admin(membership.tenant_id, sv_control.request_user())
    )
  );

DROP POLICY IF EXISTS worker_tenant_read ON sv_control.tenant;
CREATE POLICY worker_tenant_read ON sv_control.tenant
  FOR SELECT TO sv_worker_api
  USING (
    id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = tenant.id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_license_read ON sv_control.license;
CREATE POLICY worker_license_read ON sv_control.license
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = license.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_entitlement_read ON sv_control.entitlement;
CREATE POLICY worker_entitlement_read ON sv_control.entitlement
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = entitlement.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_subscription_read ON sv_control.subscription;
CREATE POLICY worker_subscription_read ON sv_control.subscription
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = subscription.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_license_assignment_read ON sv_control.license_assignment;
CREATE POLICY worker_license_assignment_read ON sv_control.license_assignment
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = license_assignment.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_tenant_license_allocation_read ON sv_control.tenant_license_allocation;
CREATE POLICY worker_tenant_license_allocation_read ON sv_control.tenant_license_allocation
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = tenant_license_allocation.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_quota_read ON sv_control.tenant_quota_usage;
CREATE POLICY worker_quota_read ON sv_control.tenant_quota_usage
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = tenant_quota_usage.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );

DROP POLICY IF EXISTS worker_sess_rev_select ON sv_control.tenant_session_revocation;
CREATE POLICY worker_sess_rev_select ON sv_control.tenant_session_revocation
  FOR SELECT TO sv_worker_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND (
      user_id = sv_control.request_user()
      OR sv_control.is_active_tenant_admin(tenant_id, sv_control.request_user())
    )
  );

DROP POLICY IF EXISTS worker_audit_insert ON sv_control.audit;
CREATE POLICY worker_audit_insert ON sv_control.audit
  FOR INSERT TO sv_worker_api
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

DROP POLICY IF EXISTS worker_auth_user_read ON sv_auth.user;
CREATE POLICY worker_auth_user_read ON sv_auth.user
  FOR SELECT TO sv_worker_api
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

COMMIT;
