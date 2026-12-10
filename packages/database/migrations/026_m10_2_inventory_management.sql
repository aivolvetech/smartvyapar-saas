-- Smart Vyapar RDMS — M10.2 Enterprise Inventory Management
-- Additive migration preserving 000..025 checksums cleanly.

BEGIN;

-- 1. Enable Verified M10.2 Commercial Inventory Features (POS/Sales/Purchase/GST Filing remain disabled)
UPDATE sv_control.feature_catalog
SET implementation_available = true
WHERE code IN ('inventory', 'warehouse_management');

-- 2. Granular Inventory & Warehouse Permissions
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('inventory.read', 'inventory_balance', 'READ', 'View inventory stock balances, ledger movements, and reports'),
  ('inventory.location.manage', 'warehouse_location', 'UPDATE', 'Create and manage warehouse storage locations, zones, racks, and bins'),
  ('inventory.transaction.create', 'inventory_transaction', 'CREATE', 'Create draft inventory transactions and receipts/issues'),
  ('inventory.opening.post', 'inventory_transaction', 'POST', 'Post opening stock initialization transactions'),
  ('inventory.post', 'inventory_transaction', 'POST', 'Post draft inventory transactions into stock ledger and balances'),
  ('inventory.reverse', 'inventory_transaction', 'POST', 'Post controlled reversal transactions for posted stock movements'),
  ('inventory.adjustment.create', 'inventory_adjustment', 'CREATE', 'Create draft stock adjustments (excess, shortage, damage, expiry, loss)'),
  ('inventory.adjustment.approve', 'inventory_adjustment', 'APPROVE', 'Approve pending stock adjustment documents'),
  ('inventory.adjustment.post', 'inventory_adjustment', 'POST', 'Post approved stock adjustments into ledger and balances'),
  ('inventory.adjustment.reverse', 'inventory_adjustment', 'POST', 'Reverse posted stock adjustment transactions'),
  ('inventory.transfer.create', 'stock_transfer', 'CREATE', 'Create warehouse-to-warehouse stock transfer requests'),
  ('inventory.transfer.approve', 'stock_transfer', 'APPROVE', 'Approve stock transfer requests'),
  ('inventory.transfer.dispatch', 'stock_transfer', 'POST', 'Dispatch stock from source warehouse into in-transit inventory'),
  ('inventory.transfer.receive', 'stock_transfer', 'POST', 'Receive dispatched stock at destination warehouse'),
  ('inventory.reservation.manage', 'stock_reservation', 'UPDATE', 'Reserve, release, and consume available stock'),
  ('inventory.count.manage', 'physical_stock_count', 'CREATE', 'Create physical stock counts and enter counted quantities'),
  ('inventory.count.approve', 'physical_stock_count', 'APPROVE', 'Approve physical stock counts and generate variance adjustments'),
  ('inventory.cost.read', 'inventory_valuation', 'READ', 'View inventory unit costs, cost layers, and valuation asset totals'),
  ('inventory.valuation.manage', 'inventory_valuation', 'UPDATE', 'Configure or migrate inventory valuation policy (FIFO vs Moving Weighted Average)')
ON CONFLICT (code) DO NOTHING;

-- Append M10.2 Inventory permissions onto active OWNER / ADMIN memberships
UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(
      grants || ARRAY[
        'inventory.read','inventory.location.manage','inventory.transaction.create',
        'inventory.opening.post','inventory.post','inventory.reverse',
        'inventory.adjustment.create','inventory.adjustment.approve','inventory.adjustment.post','inventory.adjustment.reverse',
        'inventory.transfer.create','inventory.transfer.approve','inventory.transfer.dispatch','inventory.transfer.receive',
        'inventory.reservation.manage','inventory.count.manage','inventory.count.approve',
        'inventory.cost.read','inventory.valuation.manage'
      ]
    ) AS g
  )
)
WHERE active = true
  AND role IN ('OWNER', 'ADMIN');

-- Preserve ALL 017..025 invitation & membership role guards while granting M10.2 permissions to OWNER / ADMIN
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
        'admin.apps',
        'master_data.read','master_data.create','master_data.update','master_data.delete',
        'products.read','products.create','products.update','products.delete',
        'customers.read','customers.create','customers.update','customers.delete',
        'suppliers.read','suppliers.create','suppliers.update','suppliers.delete',
        'suppliers.bank_details.read','suppliers.bank_details.edit',
        'pricing.read','pricing.create','pricing.update','pricing.delete','pricing.override_min_price',
        'tax.read','tax.create','tax.update','tax.delete',
        'inventory.read','inventory.location.manage','inventory.transaction.create',
        'inventory.opening.post','inventory.post','inventory.reverse',
        'inventory.adjustment.create','inventory.adjustment.approve','inventory.adjustment.post','inventory.adjustment.reverse',
        'inventory.transfer.create','inventory.transfer.approve','inventory.transfer.dispatch','inventory.transfer.receive',
        'inventory.reservation.manage','inventory.count.manage','inventory.count.approve',
        'inventory.cost.read','inventory.valuation.manage'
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
        'admin.apps',
        'master_data.read','master_data.create','master_data.update','master_data.delete',
        'products.read','products.create','products.update','products.delete',
        'customers.read','customers.create','customers.update','customers.delete',
        'suppliers.read','suppliers.create','suppliers.update','suppliers.delete',
        'suppliers.bank_details.read','suppliers.bank_details.edit',
        'pricing.read','pricing.create','pricing.update','pricing.delete','pricing.override_min_price',
        'tax.read','tax.create','tax.update','tax.delete',
        'inventory.read','inventory.location.manage','inventory.transaction.create',
        'inventory.opening.post','inventory.post','inventory.reverse',
        'inventory.adjustment.create','inventory.adjustment.approve','inventory.adjustment.post','inventory.adjustment.reverse',
        'inventory.transfer.create','inventory.transfer.approve','inventory.transfer.dispatch','inventory.transfer.receive',
        'inventory.reservation.manage','inventory.count.manage','inventory.count.approve',
        'inventory.cost.read','inventory.valuation.manage'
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

-- 3. Tenant Inventory & Valuation Policy Settings
CREATE TABLE IF NOT EXISTS sv_data.inventory_settings (
  tenant_id uuid PRIMARY KEY REFERENCES sv_control.tenant(id),
  default_valuation_method text NOT NULL DEFAULT 'MOVING_WEIGHTED_AVERAGE'
    CHECK (default_valuation_method IN ('FIFO', 'MOVING_WEIGHTED_AVERAGE')),
  valuation_locked boolean NOT NULL DEFAULT false,
  allow_negative_stock boolean NOT NULL DEFAULT false,
  enforce_financial_year_opening boolean NOT NULL DEFAULT true,
  default_reservation_expiry_hours integer NOT NULL DEFAULT 72
    CHECK (default_reservation_expiry_hours >= 1 AND default_reservation_expiry_hours <= 8760),
  near_expiry_alert_days integer NOT NULL DEFAULT 30
    CHECK (near_expiry_alert_days >= 1 AND near_expiry_alert_days <= 3650),
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Warehouse Storage Locations (Zones, Racks, Bins, Default, Restricted/Damaged/Expired/Quarantine)
CREATE TABLE IF NOT EXISTS sv_data.warehouse_location (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  zone text NOT NULL DEFAULT '',
  rack text NOT NULL DEFAULT '',
  bin text NOT NULL DEFAULT '',
  location_type text NOT NULL DEFAULT 'AVAILABLE'
    CHECK (location_type IN ('AVAILABLE', 'RESTRICTED', 'DAMAGED', 'EXPIRED', 'QUARANTINE')),
  is_default boolean NOT NULL DEFAULT false,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, warehouse_id, normalized_code),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS warehouse_location_default_avail_uidx
  ON sv_data.warehouse_location(tenant_id, warehouse_id)
  WHERE is_default = true AND location_type = 'AVAILABLE' AND active = true;

-- 5. Stock Batch Master
CREATE TABLE IF NOT EXISTS sv_data.stock_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  product_id uuid NOT NULL,
  batch_number text NOT NULL CHECK (length(trim(batch_number)) BETWEEN 1 AND 80),
  normalized_batch_number text NOT NULL,
  manufacturing_date date NULL,
  expiry_date date NULL,
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'QUARANTINED', 'EXPIRED', 'DEPLETED')),
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expiry_date IS NULL OR manufacturing_date IS NULL OR expiry_date >= manufacturing_date),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, normalized_batch_number),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS stock_batch_expiry_idx
  ON sv_data.stock_batch(tenant_id, product_id, expiry_date ASC NULLS LAST);

-- 6. Stock Serial Numbers & Immutable Serial Movement History
CREATE TABLE IF NOT EXISTS sv_data.stock_serial (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  product_id uuid NOT NULL,
  serial_number text NOT NULL CHECK (length(trim(serial_number)) BETWEEN 1 AND 120),
  normalized_serial_number text NOT NULL,
  organization_id uuid NULL,
  branch_id uuid NULL,
  warehouse_id uuid NULL,
  location_id uuid NULL,
  batch_id uuid NULL,
  status text NOT NULL DEFAULT 'IN_STOCK'
    CHECK (status IN ('IN_STOCK', 'RESERVED', 'IN_TRANSIT', 'ISSUED', 'DAMAGED', 'EXPIRED', 'LOST', 'QUARANTINED')),
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  reservation_id uuid NULL,
  last_transaction_id uuid NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, normalized_serial_number),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS stock_serial_wh_idx
  ON sv_data.stock_serial(tenant_id, warehouse_id, product_id, status);

-- 7. Inventory Transactions Header & Lines
CREATE TABLE IF NOT EXISTS sv_data.inventory_transaction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  transaction_number text NOT NULL CHECK (length(trim(transaction_number)) BETWEEN 1 AND 48),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  transaction_type text NOT NULL CHECK (transaction_type IN (
    'OPENING_STOCK', 'GOODS_RECEIPT', 'GOODS_ISSUE', 'STOCK_ADJUSTMENT',
    'TRANSFER_DISPATCH', 'TRANSFER_RECEIPT', 'DAMAGE', 'EXPIRY', 'LOSS',
    'SALES_RETURN_RECEIPT', 'PURCHASE_RETURN_ISSUE', 'RESERVATION', 'RESERVATION_RELEASE', 'REVERSAL'
  )),
  sub_type text NULL,
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'CANCELLED', 'REVERSED')),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  financial_year_id uuid NULL,
  effective_date date NOT NULL,
  reference_type text NULL,
  reference_id uuid NULL,
  reference_number text NULL,
  reversed_transaction_id uuid NULL,
  reversal_transaction_id uuid NULL,
  reason text NOT NULL DEFAULT '',
  remarks text NOT NULL DEFAULT '',
  posted_at timestamptz NULL,
  posted_by uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, transaction_number),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, financial_year_id) REFERENCES sv_data.financial_year(tenant_id, id),
  FOREIGN KEY (tenant_id, reversed_transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS inventory_tx_lookup_idx
  ON sv_data.inventory_transaction(tenant_id, warehouse_id, transaction_type, status, effective_date DESC);

-- Prevent editing/deleting posted/reversed inventory transaction headers except marking POSTED -> REVERSED once
CREATE OR REPLACE FUNCTION sv_data.prevent_posted_inventory_tx_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'POSTED_INVENTORY_TRANSACTION_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'REVERSED_INVENTORY_TRANSACTION_IMMUTABLE' USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'POSTED' THEN
    IF NEW.status = 'REVERSED'
       AND OLD.reversal_transaction_id IS NULL
       AND NEW.reversal_transaction_id IS NOT NULL
       AND NEW.tenant_id = OLD.tenant_id
       AND NEW.transaction_number = OLD.transaction_number
       AND NEW.transaction_type = OLD.transaction_type
       AND NEW.warehouse_id = OLD.warehouse_id
       AND NEW.effective_date = OLD.effective_date
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'POSTED_INVENTORY_TRANSACTION_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_tx_immutable ON sv_data.inventory_transaction;
CREATE TRIGGER trg_inventory_tx_immutable
  BEFORE UPDATE OR DELETE ON sv_data.inventory_transaction
  FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_posted_inventory_tx_mutation();

CREATE TABLE IF NOT EXISTS sv_data.inventory_transaction_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  transaction_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number >= 1),
  product_id uuid NOT NULL,
  location_id uuid NOT NULL,
  batch_id uuid NULL,
  input_uom_id uuid NOT NULL,
  input_quantity numeric(18,6) NOT NULL CHECK (input_quantity > 0),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  direction smallint NOT NULL CHECK (direction IN (1, -1)),
  target_bucket text NOT NULL DEFAULT 'SELLABLE'
    CHECK (target_bucket IN ('SELLABLE', 'DAMAGED', 'EXPIRED', 'QUARANTINED', 'IN_TRANSIT')),
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  total_cost numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  serial_numbers_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  reservation_id uuid NULL,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, transaction_id, line_number),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id),
  FOREIGN KEY (tenant_id, input_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);

-- 8. Authoritative Immutable Stock Ledger
CREATE TABLE IF NOT EXISTS sv_data.stock_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  transaction_id uuid NOT NULL,
  transaction_line_id uuid NOT NULL,
  transaction_number text NOT NULL,
  transaction_type text NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  location_id uuid NOT NULL,
  product_id uuid NOT NULL,
  batch_id uuid NULL,
  serial_id uuid NULL,
  bucket text NOT NULL CHECK (bucket IN ('SELLABLE', 'DAMAGED', 'EXPIRED', 'QUARANTINED', 'IN_TRANSIT')),
  quantity_delta numeric(18,6) NOT NULL CHECK (quantity_delta <> 0),
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  total_cost numeric(18,4) NOT NULL DEFAULT 0,
  balance_after numeric(18,6) NOT NULL,
  effective_date date NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid NOT NULL,
  reason text NOT NULL DEFAULT '',
  reversed_ledger_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_line_id) REFERENCES sv_data.inventory_transaction_line(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES sv_data.stock_serial(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS stock_ledger_reconcile_idx
  ON sv_data.stock_ledger(tenant_id, warehouse_id, location_id, product_id, batch_id, bucket);
CREATE INDEX IF NOT EXISTS stock_ledger_timeline_idx
  ON sv_data.stock_ledger(tenant_id, posted_at DESC);

DROP TRIGGER IF EXISTS trg_stock_ledger_immutable ON sv_data.stock_ledger;
CREATE TRIGGER trg_stock_ledger_immutable
  BEFORE UPDATE OR DELETE ON sv_data.stock_ledger
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 9. Immutable Serial Movement History
CREATE TABLE IF NOT EXISTS sv_data.stock_serial_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  serial_id uuid NOT NULL,
  product_id uuid NOT NULL,
  ledger_id uuid NULL,
  transaction_id uuid NOT NULL,
  from_warehouse_id uuid NULL,
  from_location_id uuid NULL,
  to_warehouse_id uuid NULL,
  to_location_id uuid NULL,
  from_status text NULL,
  to_status text NOT NULL,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES sv_data.stock_serial(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES sv_data.stock_ledger(tenant_id, id)
);
DROP TRIGGER IF EXISTS trg_stock_serial_history_immutable ON sv_data.stock_serial_history;
CREATE TRIGGER trg_stock_serial_history_immutable
  BEFORE UPDATE OR DELETE ON sv_data.stock_serial_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 10. Real-Time Inventory Balance Projections (maintained atomically with Stock Ledger)
CREATE TABLE IF NOT EXISTS sv_data.inventory_balance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  balance_key text NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  location_id uuid NOT NULL,
  product_id uuid NOT NULL,
  batch_id uuid NULL,
  sellable_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (sellable_qty >= 0),
  reserved_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0 AND reserved_qty <= sellable_qty),
  available_qty numeric(18,6) GENERATED ALWAYS AS (sellable_qty - reserved_qty) STORED,
  damaged_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  expired_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (expired_qty >= 0),
  quarantined_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (quarantined_qty >= 0),
  on_hand_qty numeric(18,6) GENERATED ALWAYS AS (sellable_qty + damaged_qty + expired_qty + quarantined_qty) STORED,
  in_transit_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (in_transit_qty >= 0),
  avg_unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (avg_unit_cost >= 0),
  valuation_total numeric(18,4) NOT NULL DEFAULT 0 CHECK (valuation_total >= 0),
  last_movement_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, balance_key),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS inventory_balance_prod_idx
  ON sv_data.inventory_balance(tenant_id, product_id, warehouse_id);

-- 11. FIFO Cost Layers, Consumption Map & Immutable Valuation History
CREATE TABLE IF NOT EXISTS sv_data.inventory_cost_layer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  location_id uuid NOT NULL,
  product_id uuid NOT NULL,
  batch_id uuid NULL,
  source_ledger_id uuid NOT NULL,
  original_qty numeric(18,6) NOT NULL CHECK (original_qty > 0),
  remaining_qty numeric(18,6) NOT NULL CHECK (remaining_qty >= 0 AND remaining_qty <= original_qty),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id),
  FOREIGN KEY (tenant_id, source_ledger_id) REFERENCES sv_data.stock_ledger(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS inventory_cost_layer_fifo_idx
  ON sv_data.inventory_cost_layer(tenant_id, warehouse_id, product_id, received_at ASC, id ASC)
  WHERE remaining_qty > 0;

CREATE TABLE IF NOT EXISTS sv_data.inventory_cost_consumption (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  issue_ledger_id uuid NOT NULL,
  cost_layer_id uuid NOT NULL,
  consumed_qty numeric(18,6) NOT NULL CHECK (consumed_qty > 0),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  total_cost numeric(18,4) NOT NULL CHECK (total_cost >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, issue_ledger_id) REFERENCES sv_data.stock_ledger(tenant_id, id),
  FOREIGN KEY (tenant_id, cost_layer_id) REFERENCES sv_data.inventory_cost_layer(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.inventory_valuation_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  ledger_id uuid NULL,
  transaction_id uuid NULL,
  warehouse_id uuid NULL,
  product_id uuid NULL,
  valuation_method text NOT NULL CHECK (valuation_method IN ('FIFO', 'MOVING_WEIGHTED_AVERAGE')),
  event_type text NOT NULL CHECK (event_type IN ('RECEIPT', 'ISSUE', 'TRANSFER_IN', 'TRANSFER_OUT', 'REVERSAL', 'METHOD_MIGRATION', 'ROUNDING_RESIDUAL')),
  quantity numeric(18,6) NOT NULL DEFAULT 0,
  unit_cost numeric(14,4) NOT NULL DEFAULT 0,
  total_cost numeric(18,4) NOT NULL DEFAULT 0,
  valuation_after numeric(18,4) NOT NULL DEFAULT 0,
  accounting_event_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES sv_data.stock_ledger(tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id)
);
DROP TRIGGER IF EXISTS trg_inventory_valuation_history_immutable ON sv_data.inventory_valuation_history;
CREATE TRIGGER trg_inventory_valuation_history_immutable
  BEFORE UPDATE OR DELETE ON sv_data.inventory_valuation_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 12. Stock Reservations
CREATE TABLE IF NOT EXISTS sv_data.stock_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  reservation_number text NOT NULL,
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  location_id uuid NOT NULL,
  product_id uuid NOT NULL,
  batch_id uuid NULL,
  serial_id uuid NULL,
  reference_type text NOT NULL,
  reference_id uuid NULL,
  reference_number text NULL,
  reserved_qty numeric(18,6) NOT NULL CHECK (reserved_qty > 0),
  consumed_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (consumed_qty >= 0),
  remaining_qty numeric(18,6) NOT NULL CHECK (remaining_qty >= 0 AND remaining_qty <= reserved_qty),
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PARTIALLY_CONSUMED', 'CONSUMED', 'RELEASED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  released_by uuid NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reservation_number),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES sv_data.stock_serial(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS stock_reservation_active_idx
  ON sv_data.stock_reservation(tenant_id, warehouse_id, product_id, status, expires_at);

-- 13. Inter-Warehouse Stock Transfers (Intra-Legal-Entity Only Until M10.5 Accounting)
CREATE TABLE IF NOT EXISTS sv_data.stock_transfer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  transfer_number text NOT NULL CHECK (length(trim(transfer_number)) BETWEEN 1 AND 48),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED', 'REVERSED')),
  organization_id uuid NOT NULL,
  source_branch_id uuid NOT NULL,
  source_warehouse_id uuid NOT NULL,
  dest_branch_id uuid NOT NULL,
  dest_warehouse_id uuid NOT NULL,
  dispatch_transaction_id uuid NULL,
  dispatched_at timestamptz NULL,
  dispatched_by uuid NULL,
  received_at timestamptz NULL,
  received_by uuid NULL,
  notes text NOT NULL DEFAULT '',
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_warehouse_id <> dest_warehouse_id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, transfer_number),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, source_branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, source_warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, dest_branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, dest_warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, dispatch_transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.stock_transfer_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  transfer_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number >= 1),
  product_id uuid NOT NULL,
  source_location_id uuid NOT NULL,
  dest_location_id uuid NOT NULL,
  batch_id uuid NULL,
  input_uom_id uuid NOT NULL,
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  requested_base_qty numeric(18,6) NOT NULL CHECK (requested_base_qty > 0),
  dispatched_base_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (dispatched_base_qty >= 0),
  received_base_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (received_base_qty >= 0 AND received_base_qty <= dispatched_base_qty),
  shortage_base_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (shortage_base_qty >= 0),
  damaged_base_qty numeric(18,6) NOT NULL DEFAULT 0 CHECK (damaged_base_qty >= 0),
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  serial_numbers_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  dispatched_serial_numbers_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  received_serial_numbers_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, transfer_id, line_number),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES sv_data.stock_transfer(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, source_location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, dest_location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id),
  FOREIGN KEY (tenant_id, input_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);

-- 14. Physical Inventory & Cycle Counting
CREATE TABLE IF NOT EXISTS sv_data.physical_stock_count (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  count_number text NOT NULL CHECK (length(trim(count_number)) BETWEEN 1 AND 48),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'COUNTING', 'PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'CANCELLED')),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  location_id uuid NULL,
  snapshot_at timestamptz NOT NULL DEFAULT now(),
  adjustment_transaction_id uuid NULL,
  notes text NOT NULL DEFAULT '',
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, count_number),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES sv_data.warehouse(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, adjustment_transaction_id) REFERENCES sv_data.inventory_transaction(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sv_data.physical_stock_count_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  count_id uuid NOT NULL,
  product_id uuid NOT NULL,
  location_id uuid NOT NULL,
  batch_id uuid NULL,
  expected_qty numeric(18,6) NOT NULL DEFAULT 0,
  counted_qty numeric(18,6) NULL CHECK (counted_qty IS NULL OR counted_qty >= 0),
  variance_qty numeric(18,6) NOT NULL DEFAULT 0,
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  recount_required boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, count_id) REFERENCES sv_data.physical_stock_count(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES sv_data.warehouse_location(tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES sv_data.stock_batch(tenant_id, id)
);

-- 15. Enforce ENABLE + FORCE ROW LEVEL SECURITY & Strict Role Grants
DO $$
DECLARE
  tbl text;
  m102_rw_tables text[] := ARRAY[
    'inventory_settings',
    'warehouse_location',
    'stock_batch',
    'stock_serial',
    'inventory_transaction',
    'inventory_transaction_line',
    'inventory_balance',
    'inventory_cost_layer',
    'inventory_cost_consumption',
    'stock_reservation',
    'stock_transfer',
    'stock_transfer_line',
    'physical_stock_count',
    'physical_stock_count_line'
  ];
BEGIN
  FOREACH tbl IN ARRAY m102_rw_tables
  LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON sv_data.%I
       FOR ALL TO sv_tenant_api
       USING (EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id
           AND m.user_id = sv_control.request_user()
           AND m.active = true
           AND m.tenant_id = sv_control.request_tenant()
       ))
       WITH CHECK (EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id
           AND m.user_id = sv_control.request_user()
           AND m.active = true
           AND m.tenant_id = sv_control.request_tenant()
       ))',
      tbl, tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS definer_all ON sv_data.%I', tbl);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.%I TO sv_tenant_api', tbl);
  END LOOP;
END;
$$;

-- Append-only RLS & strict INSERT/SELECT-only grants for authoritative ledger, serial history, and valuation history
DO $$
DECLARE
  tbl text;
  m102_ro_tables text[] := ARRAY[
    'stock_ledger',
    'stock_serial_history',
    'inventory_valuation_history'
  ];
BEGIN
  FOREACH tbl IN ARRAY m102_ro_tables
  LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_read_history ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_read_history ON sv_data.%I
       FOR SELECT TO sv_tenant_api
       USING (EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id
           AND m.user_id = sv_control.request_user()
           AND m.active = true
           AND m.tenant_id = sv_control.request_tenant()
       ))',
      tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS tenant_insert_history ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_insert_history ON sv_data.%I
       FOR INSERT TO sv_tenant_api
       WITH CHECK (EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id
           AND m.user_id = sv_control.request_user()
           AND m.active = true
           AND m.tenant_id = sv_control.request_tenant()
       ))',
      tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS definer_all ON sv_data.%I', tbl);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api, sv_worker_api', tbl);
    EXECUTE format('GRANT SELECT, INSERT ON sv_data.%I TO sv_tenant_api', tbl);
  END LOOP;
END;
$$;

COMMIT;
