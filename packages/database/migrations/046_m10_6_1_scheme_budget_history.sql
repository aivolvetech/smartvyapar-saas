-- M10.6.1: auditable scheme budget reservation and cancellation release.
BEGIN;
CREATE TABLE IF NOT EXISTS sv_data.distribution_scheme_budget_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 scheme_id uuid NOT NULL,
 order_id uuid NOT NULL,
 delta_amount numeric(20,4) NOT NULL CHECK(delta_amount<>0),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 actor_user_id uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,scheme_id) REFERENCES sv_data.distribution_scheme(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES sv_data.distribution_order(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_scheme_budget_order_idx ON sv_data.distribution_scheme_budget_event(tenant_id,order_id,scheme_id);
DROP TRIGGER IF EXISTS distribution_scheme_budget_event_guard ON sv_data.distribution_scheme_budget_event;
CREATE TRIGGER distribution_scheme_budget_event_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_scheme_budget_event
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();
ALTER TABLE sv_data.distribution_scheme_budget_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.distribution_scheme_budget_event FORCE ROW LEVEL SECURITY;
CREATE POLICY distribution_scope_distribution_scheme_budget_event ON sv_data.distribution_scheme_budget_event TO sv_tenant_api
  USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active))
  WITH CHECK (tenant_id=sv_control.request_tenant());
REVOKE ALL ON sv_data.distribution_scheme_budget_event FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api;
GRANT SELECT,INSERT ON sv_data.distribution_scheme_budget_event TO sv_tenant_api;
COMMIT;
