-- M10.6.1: additive, tenant-scoped hierarchy and historical assignments.
BEGIN;

INSERT INTO sv_control.permission(code,object_name,action,description) VALUES
  ('distribution.hierarchy.read','distribution_hierarchy','READ','View authorized distribution hierarchy'),
  ('distribution.hierarchy.manage','distribution_hierarchy','UPDATE','Configure distribution levels and assignments')
ON CONFLICT(code) DO UPDATE SET description=excluded.description;

CREATE TABLE IF NOT EXISTS sv_data.distribution_hierarchy_level (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  code text NOT NULL CHECK (code IN ('COMPANY','CF_AGENT','SUPER_STOCKIST','DISTRIBUTOR','SUB_DISTRIBUTOR','WHOLESALER','RETAILER','OUTLET')),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 8),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,organization_id,code),
  UNIQUE(tenant_id,organization_id,position),
  FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS sv_data.distribution_hierarchy_node (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  level_id uuid NOT NULL,
  customer_id uuid,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
  effective_from date NOT NULL,
  effective_to date,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,organization_id,code),
  UNIQUE(tenant_id,organization_id,customer_id),
  FOREIGN KEY(tenant_id,organization_id) REFERENCES sv_data.organization(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id) REFERENCES sv_data.branch(tenant_id,id),
  FOREIGN KEY(tenant_id,level_id) REFERENCES sv_data.distribution_hierarchy_level(tenant_id,id),
  FOREIGN KEY(tenant_id,customer_id) REFERENCES sv_data.customer(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_hierarchy_node_scope_idx
  ON sv_data.distribution_hierarchy_node(tenant_id,organization_id,branch_id,level_id);

CREATE TABLE IF NOT EXISTS sv_data.distribution_hierarchy_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  node_id uuid NOT NULL,
  old_status text,
  new_status text NOT NULL CHECK(new_status IN ('ACTIVE','SUSPENDED')),
  reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
  actor_user_id uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,node_id) REFERENCES sv_data.distribution_hierarchy_node(tenant_id,id)
);
CREATE OR REPLACE FUNCTION sv_data.prevent_distribution_history_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'DISTRIBUTION_HISTORY_IMMUTABLE' USING ERRCODE='42501';
END;
$$;
DROP TRIGGER IF EXISTS distribution_hierarchy_status_history_guard ON sv_data.distribution_hierarchy_status_history;
CREATE TRIGGER distribution_hierarchy_status_history_guard BEFORE UPDATE OR DELETE
ON sv_data.distribution_hierarchy_status_history FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_distribution_history_mutation();

CREATE TABLE IF NOT EXISTS sv_data.distribution_hierarchy_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  node_id uuid NOT NULL,
  parent_node_id uuid,
  territory_id uuid,
  warehouse_id uuid,
  effective_from date NOT NULL,
  effective_to date,
  reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_node_id IS NULL OR parent_node_id<>node_id),
  CHECK (effective_to IS NULL OR effective_to>=effective_from),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,node_id,effective_from),
  FOREIGN KEY(tenant_id,node_id) REFERENCES sv_data.distribution_hierarchy_node(tenant_id,id),
  FOREIGN KEY(tenant_id,parent_node_id) REFERENCES sv_data.distribution_hierarchy_node(tenant_id,id),
  FOREIGN KEY(tenant_id,territory_id) REFERENCES sv_data.distribution_territory(tenant_id,id),
  FOREIGN KEY(tenant_id,warehouse_id) REFERENCES sv_data.warehouse(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS distribution_hierarchy_assignment_period_idx
  ON sv_data.distribution_hierarchy_assignment(tenant_id,node_id,effective_from DESC);

CREATE TABLE IF NOT EXISTS sv_data.distribution_product_authorization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  node_id uuid NOT NULL,
  product_id uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to>=effective_from),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,node_id,product_id,effective_from),
  FOREIGN KEY(tenant_id,node_id) REFERENCES sv_data.distribution_hierarchy_node(tenant_id,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES sv_data.product(tenant_id,id)
);

CREATE OR REPLACE FUNCTION sv_data.guard_distribution_hierarchy_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE node_org uuid; parent_org uuid; node_position smallint; parent_position smallint;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'DISTRIBUTION_ASSIGNMENT_IMMUTABLE' USING ERRCODE='42501'; END IF;
  SELECT n.organization_id,l.position INTO node_org,node_position
  FROM sv_data.distribution_hierarchy_node n JOIN sv_data.distribution_hierarchy_level l ON l.tenant_id=n.tenant_id AND l.id=n.level_id
  WHERE n.tenant_id=NEW.tenant_id AND n.id=NEW.node_id;
  IF NEW.parent_node_id IS NOT NULL THEN
    SELECT n.organization_id,l.position INTO parent_org,parent_position
    FROM sv_data.distribution_hierarchy_node n JOIN sv_data.distribution_hierarchy_level l ON l.tenant_id=n.tenant_id AND l.id=n.level_id
    WHERE n.tenant_id=NEW.tenant_id AND n.id=NEW.parent_node_id;
    IF parent_org IS DISTINCT FROM node_org OR parent_position>=node_position THEN
      RAISE EXCEPTION 'DISTRIBUTION_HIERARCHY_PARENT_INVALID' USING ERRCODE='23514';
    END IF;
  ELSIF node_position<>1 THEN
    RAISE EXCEPTION 'DISTRIBUTION_HIERARCHY_PARENT_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS distribution_hierarchy_assignment_guard ON sv_data.distribution_hierarchy_assignment;
CREATE TRIGGER distribution_hierarchy_assignment_guard BEFORE INSERT OR UPDATE OR DELETE
ON sv_data.distribution_hierarchy_assignment FOR EACH ROW EXECUTE FUNCTION sv_data.guard_distribution_hierarchy_assignment();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'distribution_hierarchy_level','distribution_hierarchy_node','distribution_hierarchy_status_history',
    'distribution_hierarchy_assignment','distribution_product_authorization'
  ] LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('DROP POLICY IF EXISTS distribution_scope_%I ON sv_data.%I',table_name,table_name);
    EXECUTE format('CREATE POLICY distribution_scope_%I ON sv_data.%I TO sv_tenant_api USING (tenant_id=sv_control.request_tenant() AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id=sv_control.request_tenant() AND m.user_id=sv_control.request_user() AND m.active)) WITH CHECK (tenant_id=sv_control.request_tenant())',table_name,table_name);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC,sv_platform_api,sv_auth_api,sv_worker_api',table_name);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sv_data.%I TO sv_tenant_api',table_name);
  END LOOP;
END;
$$;
REVOKE UPDATE ON sv_data.distribution_hierarchy_status_history FROM sv_tenant_api;
COMMIT;
