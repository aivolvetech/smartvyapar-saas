-- Smart Vyapar RDMS — M11.2 Mobile Sales Force Automation (GPS Attendance, Visit Geo-Coordinates, Outlet Geo-Pinning)
-- Execute as migration owner (sv_migrator). Never modifies applied migrations 000..051.

BEGIN;

-- 1. Outlet address geo-coordinates for retailer/distributor check-in verification
ALTER TABLE sv_data.customer_address
  ADD COLUMN IF NOT EXISTS latitude numeric(9,6) CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  ADD COLUMN IF NOT EXISTS longitude numeric(9,6) CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  ADD COLUMN IF NOT EXISTS geo_fence_radius_m integer CHECK (geo_fence_radius_m IS NULL OR geo_fence_radius_m BETWEEN 10 AND 50000);

-- 2. GPS coordinates on outlet visit check-in and check-out
ALTER TABLE sv_data.distribution_outlet_visit
  ADD COLUMN IF NOT EXISTS check_in_latitude numeric(9,6) CHECK (check_in_latitude IS NULL OR (check_in_latitude >= -90 AND check_in_latitude <= 90)),
  ADD COLUMN IF NOT EXISTS check_in_longitude numeric(9,6) CHECK (check_in_longitude IS NULL OR (check_in_longitude >= -180 AND check_in_longitude <= 180)),
  ADD COLUMN IF NOT EXISTS check_in_accuracy_m numeric(8,2) CHECK (check_in_accuracy_m IS NULL OR check_in_accuracy_m >= 0),
  ADD COLUMN IF NOT EXISTS check_out_latitude numeric(9,6) CHECK (check_out_latitude IS NULL OR (check_out_latitude >= -90 AND check_out_latitude <= 90)),
  ADD COLUMN IF NOT EXISTS check_out_longitude numeric(9,6) CHECK (check_out_longitude IS NULL OR (check_out_longitude >= -180 AND check_out_longitude <= 180)),
  ADD COLUMN IF NOT EXISTS check_out_accuracy_m numeric(8,2) CHECK (check_out_accuracy_m IS NULL OR check_out_accuracy_m >= 0);

-- 3. Sales Rep GPS Attendance (day start / day end)
CREATE TABLE IF NOT EXISTS sv_data.sales_rep_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid,
  user_id uuid NOT NULL,
  attendance_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('CHECKED_IN', 'CHECKED_OUT')),
  check_in_at timestamptz NOT NULL DEFAULT now(),
  check_in_latitude numeric(9,6) NOT NULL CHECK (check_in_latitude >= -90 AND check_in_latitude <= 90),
  check_in_longitude numeric(9,6) NOT NULL CHECK (check_in_longitude >= -180 AND check_in_longitude <= 180),
  check_in_accuracy_m numeric(8,2) CHECK (check_in_accuracy_m IS NULL OR check_in_accuracy_m >= 0),
  check_in_notes text NOT NULL DEFAULT '',
  check_out_at timestamptz,
  check_out_latitude numeric(9,6) CHECK (check_out_latitude IS NULL OR (check_out_latitude >= -90 AND check_out_latitude <= 90)),
  check_out_longitude numeric(9,6) CHECK (check_out_longitude IS NULL OR (check_out_longitude >= -180 AND check_out_longitude <= 180)),
  check_out_accuracy_m numeric(8,2) CHECK (check_out_accuracy_m IS NULL OR check_out_accuracy_m >= 0),
  check_out_notes text NOT NULL DEFAULT '',
  check_in_idempotency_key text NOT NULL,
  check_out_idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, attendance_date),
  UNIQUE (tenant_id, check_in_idempotency_key),
  UNIQUE (tenant_id, check_out_idempotency_key),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES sv_control.membership(tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS sales_rep_attendance_date_idx
  ON sv_data.sales_rep_attendance(tenant_id, attendance_date DESC, user_id);

ALTER TABLE sv_data.sales_rep_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.sales_rep_attendance FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON sv_data.sales_rep_attendance TO sv_tenant_api;

DROP POLICY IF EXISTS tenant_isolation ON sv_data.sales_rep_attendance;
CREATE POLICY tenant_isolation ON sv_data.sales_rep_attendance
  FOR ALL TO sv_tenant_api
  USING (tenant_id = sv_control.request_tenant())
  WITH CHECK (tenant_id = sv_control.request_tenant());

COMMIT;
