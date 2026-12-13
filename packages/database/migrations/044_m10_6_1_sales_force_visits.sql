-- M10.6.1: dated sales force assignments and auditable outlet visits.
BEGIN;

INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
 ('distribution.salesforce.manage','distribution_sales_force','UPDATE','Manage dated territory sales force assignments'),
 ('distribution.visit.read','distribution_outlet_visit','READ','View assigned beat plans and outlet visits'),
 ('distribution.visit.manage','distribution_outlet_visit','UPDATE','Plan and perform assigned outlet visits'),
 ('distribution.visit.review','distribution_outlet_visit','APPROVE','Review representative outlet visits')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE IF NOT EXISTS sv_data.distribution_sales_force_assignment (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 territory_id uuid NOT NULL,
 user_id uuid NOT NULL,
 assignment_role text NOT NULL CHECK(assignment_role IN ('REPRESENTATIVE','SUPERVISOR')),
 effective_from date NOT NULL,
 effective_to date,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(effective_to IS NULL OR effective_to>=effective_from),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,territory_id,user_id,assignment_role,effective_from),
 FOREIGN KEY(tenant_id,territory_id) REFERENCES sv_data.distribution_territory(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_sales_force_current_idx ON sv_data.distribution_sales_force_assignment(tenant_id,user_id,territory_id,effective_from DESC);

CREATE TABLE IF NOT EXISTS sv_data.distribution_beat_plan (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 route_id uuid NOT NULL,
 representative_user_id uuid NOT NULL,
 visit_date date NOT NULL,
 status text NOT NULL DEFAULT 'PLANNED' CHECK(status IN ('PLANNED','CANCELLED')),
 notes text NOT NULL DEFAULT '',
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,route_id,visit_date),
 FOREIGN KEY(tenant_id,route_id) REFERENCES sv_data.distribution_route(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_outlet_visit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 plan_id uuid NOT NULL,
 stop_id uuid NOT NULL,
 visit_sequence integer NOT NULL CHECK(visit_sequence>0),
 status text NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED','CHECKED_IN','PRODUCTIVE','NONPRODUCTIVE','MISSED','RESCHEDULED')),
 checked_in_at timestamptz,
 checked_out_at timestamptz,
 order_id uuid,
 collection_id uuid,
 remarks text NOT NULL DEFAULT '',
 rescheduled_date date,
 reviewed_by uuid,
 reviewed_at timestamptz,
 review_notes text,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 UNIQUE(tenant_id,plan_id,stop_id),
 UNIQUE(tenant_id,plan_id,visit_sequence),
 FOREIGN KEY(tenant_id,plan_id) REFERENCES sv_data.distribution_beat_plan(tenant_id,id),
 FOREIGN KEY(tenant_id,stop_id) REFERENCES sv_data.distribution_route_stop(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES sv_data.distribution_order(tenant_id,id),
 FOREIGN KEY(tenant_id,collection_id) REFERENCES sv_data.distribution_collection(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_outlet_visit_status_idx ON sv_data.distribution_outlet_visit(tenant_id,plan_id,status);

CREATE TABLE IF NOT EXISTS sv_data.distribution_visit_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
 visit_id uuid NOT NULL,
 old_status text,
 new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 actor_user_id uuid NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,visit_id) REFERENCES sv_data.distribution_outlet_visit(tenant_id,id)
);
DROP TRIGGER IF EXISTS distribution_visit_history_guard ON sv_data.distribution_visit_history;
CREATE TRIGGER distribution_visit_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_visit_history
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();
DROP TRIGGER IF EXISTS distribution_sales_force_history_guard ON sv_data.distribution_sales_force_assignment;
CREATE TRIGGER distribution_sales_force_history_guard BEFORE UPDATE OR DELETE ON sv_data.distribution_sales_force_assignment
FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();

DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['distribution_sales_force_assignment','distribution_beat_plan','distribution_outlet_visit','distribution_visit_history'] LOOP
  EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
  EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
  EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
 END LOOP;
END $$;
REVOKE UPDATE ON sv_data.distribution_sales_force_assignment,sv_data.distribution_visit_history FROM sv_tenant_api;
COMMIT;
