-- Smart Vyapar RDMS — M10.1 Master Data & Pricing Engine
-- Additive migration preserving 000..024 checksums cleanly.

BEGIN;

-- 1. Seed Commercial Features & Mark Implemented M10.1 Modules Available
INSERT INTO sv_control.feature_catalog (code, label, category, implementation_available, depends_on) VALUES
  ('product_catalog', 'Product Catalog, Categories, Brands & UOM', 'MASTER_DATA', true, '{}'),
  ('customer_management', 'Customer Management', 'MASTER_DATA', true, '{}'),
  ('supplier_management', 'Supplier Management', 'MASTER_DATA', true, '{}'),
  ('pricing_management', 'Price Books & UOM Pricing', 'MASTER_DATA', true, '{}'),
  ('tax_configuration', 'Tax & GST Rate Configuration', 'MASTER_DATA', true, '{}')
ON CONFLICT (code) DO UPDATE SET
  label = excluded.label,
  category = excluded.category,
  implementation_available = true,
  depends_on = excluded.depends_on;

-- Extend License Types with M10.1 Commercial Modules (preserving existing restrictions & tests)
UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['product_catalog','customer_management','supplier_management','pricing_management','tax_configuration']
    ) AS m
  )
)
WHERE code = 'full_business_user';

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['product_catalog','customer_management','pricing_management','tax_configuration']
    ) AS m
  )
)
WHERE code = 'sales_user';

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['product_catalog','supplier_management']
    ) AS m
  )
)
WHERE code = 'inventory_user';

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['customer_management','supplier_management','tax_configuration']
    ) AS m
  )
)
WHERE code = 'accounting_user';

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['product_catalog','customer_management','pricing_management']
    ) AS m
  )
)
WHERE code = 'pos_user';

UPDATE sv_control.license_type
SET allowed_modules = (
  SELECT ARRAY(
    SELECT DISTINCT m FROM unnest(
      allowed_modules || ARRAY['product_catalog','pricing_management']
    ) AS m
  )
)
WHERE code = 'read_only_user';

-- 2. Seed Fine-Grained Master Data & Pricing Permissions
INSERT INTO sv_control.permission (code, object_name, action, description) VALUES
  ('master_data.read', 'master_data', 'READ', 'View shared Master Data catalogs and lookups'),
  ('master_data.create', 'master_data', 'CREATE', 'Create Master Data categories, brands, and units'),
  ('master_data.update', 'master_data', 'UPDATE', 'Update Master Data categories, brands, and units'),
  ('master_data.delete', 'master_data', 'DELETE', 'Archive Master Data categories, brands, and units'),
  ('products.read', 'product', 'READ', 'View products, barcodes, and product UOM conversions'),
  ('products.create', 'product', 'CREATE', 'Create and clone products'),
  ('products.update', 'product', 'UPDATE', 'Update product master attributes and UOM mappings'),
  ('products.delete', 'product', 'DELETE', 'Archive or restore products'),
  ('customers.read', 'customer', 'READ', 'View customer directory and addresses'),
  ('customers.create', 'customer', 'CREATE', 'Create customer master records'),
  ('customers.update', 'customer', 'UPDATE', 'Update customer master records and shipping addresses'),
  ('customers.delete', 'customer', 'DELETE', 'Archive or restore customers'),
  ('suppliers.read', 'supplier', 'READ', 'View supplier directory and supplied product mappings'),
  ('suppliers.create', 'supplier', 'CREATE', 'Create supplier master records'),
  ('suppliers.update', 'supplier', 'UPDATE', 'Update supplier master records'),
  ('suppliers.delete', 'supplier', 'DELETE', 'Archive or restore suppliers'),
  ('suppliers.bank_details.read', 'supplier', 'READ', 'View unmasked supplier banking details'),
  ('suppliers.bank_details.edit', 'supplier', 'UPDATE', 'Edit supplier banking details'),
  ('pricing.read', 'price_book', 'READ', 'View price books, price entries, tiers, and resolve prices'),
  ('pricing.create', 'price_book', 'CREATE', 'Create price books and price entries'),
  ('pricing.update', 'price_book', 'UPDATE', 'Update price entries, tiers, and clone price lists'),
  ('pricing.delete', 'price_book', 'DELETE', 'Archive or deactivate price books'),
  ('pricing.override_min_price', 'price_book', 'ADMIN', 'Set selling prices below minimum selling price floor'),
  ('tax.read', 'tax_rate', 'READ', 'View tax master rates and run tax calculations'),
  ('tax.create', 'tax_rate', 'CREATE', 'Create tax rates'),
  ('tax.update', 'tax_rate', 'UPDATE', 'Update tax rates'),
  ('tax.delete', 'tax_rate', 'DELETE', 'Archive or deactivate tax rates')
ON CONFLICT (code) DO NOTHING;

-- Append Master Data & Pricing permissions onto active OWNER / ADMIN memberships
UPDATE sv_control.membership
SET grants = (
  SELECT ARRAY(
    SELECT DISTINCT g FROM unnest(
      grants || ARRAY[
        'master_data.read','master_data.create','master_data.update','master_data.delete',
        'products.read','products.create','products.update','products.delete',
        'customers.read','customers.create','customers.update','customers.delete',
        'suppliers.read','suppliers.create','suppliers.update','suppliers.delete',
        'suppliers.bank_details.read','suppliers.bank_details.edit',
        'pricing.read','pricing.create','pricing.update','pricing.delete','pricing.override_min_price',
        'tax.read','tax.create','tax.update','tax.delete'
      ]
    ) AS g
  )
)
WHERE active = true
  AND role IN ('OWNER', 'ADMIN');

-- Preserve ALL 017/018/022/023/024 security invariants while granting M10.1 defaults to OWNER / ADMIN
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
        'tax.read','tax.create','tax.update','tax.delete'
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
        'tax.read','tax.create','tax.update','tax.delete'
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

-- 3. Product Category Master (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.product_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  parent_category_id uuid NULL,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  normalized_name text NOT NULL,
  description text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 100,
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_category_id IS NULL OR parent_category_id <> id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_category_id) REFERENCES sv_data.product_category(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_category_code_uniq
  ON sv_data.product_category(tenant_id, normalized_code)
  WHERE archived = false;
CREATE UNIQUE INDEX IF NOT EXISTS product_category_name_parent_uniq
  ON sv_data.product_category(tenant_id, normalized_name, COALESCE(parent_category_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE archived = false;

-- 4. Brand Master (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.brand (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  normalized_name text NOT NULL,
  manufacturer text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_code_uniq
  ON sv_data.brand(tenant_id, normalized_code)
  WHERE archived = false;
CREATE UNIQUE INDEX IF NOT EXISTS brand_name_uniq
  ON sv_data.brand(tenant_id, normalized_name)
  WHERE archived = false;

-- 5. Unit of Measure Engine (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.unit_of_measure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 24),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  normalized_name text NOT NULL,
  unit_category text NOT NULL DEFAULT 'COUNT' CHECK (unit_category IN ('COUNT','WEIGHT','VOLUME','LENGTH','OTHER')),
  decimal_allowed boolean NOT NULL DEFAULT false,
  decimal_places smallint NOT NULL DEFAULT 0 CHECK (decimal_places BETWEEN 0 AND 6),
  is_system boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uom_code_uniq
  ON sv_data.unit_of_measure(tenant_id, normalized_code)
  WHERE archived = false;
CREATE UNIQUE INDEX IF NOT EXISTS uom_name_uniq
  ON sv_data.unit_of_measure(tenant_id, normalized_name)
  WHERE archived = false;

-- 6. Tax Configuration Master (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.tax_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  tax_code text NOT NULL CHECK (length(trim(tax_code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  tax_type text NOT NULL CHECK (tax_type IN ('GST','EXEMPT','ZERO_RATED','NIL_RATED','NON_GST')),
  rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (rate_percent BETWEEN 0 AND 100),
  cgst_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (cgst_percent BETWEEN 0 AND 100),
  sgst_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (sgst_percent BETWEEN 0 AND 100),
  igst_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (igst_percent BETWEEN 0 AND 100),
  cess_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (cess_percent BETWEEN 0 AND 100),
  rounding_mode text NOT NULL DEFAULT 'HALF_UP' CHECK (rounding_mode IN ('HALF_UP','HALF_EVEN','CEILING','FLOOR','NEAREST_RUPEE')),
  rounding_scale smallint NOT NULL DEFAULT 2 CHECK (rounding_scale BETWEEN 0 AND 4),
  effective_from date NOT NULL,
  effective_to date NULL,
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (
    (tax_type IN ('EXEMPT','ZERO_RATED','NIL_RATED','NON_GST') AND rate_percent = 0 AND cgst_percent = 0 AND sgst_percent = 0 AND igst_percent = 0 AND cess_percent = 0)
    OR
    (tax_type = 'GST' AND igst_percent = rate_percent AND cgst_percent + sgst_percent = rate_percent)
  ),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tax_rate_code_effective_uniq
  ON sv_data.tax_rate(tenant_id, normalized_code, effective_from)
  WHERE archived = false;

-- 7. Price Book Engine (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.price_book (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  book_type text NOT NULL DEFAULT 'STANDARD' CHECK (book_type IN ('STANDARD','RETAIL','DISTRIBUTOR','WHOLESALE','CUSTOM')),
  description text NOT NULL DEFAULT '',
  currency char(3) NOT NULL DEFAULT 'INR',
  organization_id uuid NULL,
  branch_id uuid NULL,
  effective_from date NULL,
  effective_to date NULL,
  priority integer NOT NULL DEFAULT 100 CHECK (priority >= 1 AND priority <= 10000),
  is_default boolean NOT NULL DEFAULT false,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS price_book_code_uniq
  ON sv_data.price_book(tenant_id, normalized_code)
  WHERE archived = false;
CREATE UNIQUE INDEX IF NOT EXISTS price_book_single_default_uniq
  ON sv_data.price_book(tenant_id)
  WHERE is_default = true AND archived = false;

-- 8. Product Master, Barcodes & Product-UOM Conversions (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  product_code text NOT NULL CHECK (length(trim(product_code)) BETWEEN 1 AND 40),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  normalized_name text NOT NULL,
  sku text NULL,
  primary_barcode text NULL,
  category_id uuid NULL,
  subcategory_id uuid NULL,
  brand_id uuid NULL,
  manufacturer text NOT NULL DEFAULT '',
  hsn_sac_code text NULL CHECK (hsn_sac_code IS NULL OR hsn_sac_code ~ '^[0-9]{4,8}$'),
  product_type text NOT NULL DEFAULT 'GOODS' CHECK (product_type IN ('GOODS','SERVICE')),
  base_uom_id uuid NOT NULL,
  default_sales_uom_id uuid NULL,
  default_purchase_uom_id uuid NULL,
  tax_rate_id uuid NULL,
  tax_inclusive boolean NOT NULL DEFAULT false,
  purchase_price numeric(18,4) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  selling_price numeric(18,4) NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  mrp numeric(18,4) NOT NULL DEFAULT 0 CHECK (mrp >= 0),
  min_selling_price numeric(18,4) NULL CHECK (min_selling_price IS NULL OR min_selling_price >= 0),
  batch_tracking boolean NOT NULL DEFAULT false,
  expiry_tracking boolean NOT NULL DEFAULT false,
  serial_tracking boolean NOT NULL DEFAULT false,
  min_stock_level numeric(18,3) NOT NULL DEFAULT 0 CHECK (min_stock_level >= 0),
  max_stock_level numeric(18,3) NULL CHECK (max_stock_level IS NULL OR max_stock_level >= 0),
  reorder_level numeric(18,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  image_url text NULL,
  description text NOT NULL DEFAULT '',
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (mrp = 0 OR selling_price <= mrp),
  CHECK (max_stock_level IS NULL OR max_stock_level >= min_stock_level),
  CHECK (product_type <> 'SERVICE' OR (batch_tracking = false AND expiry_tracking = false AND serial_tracking = false)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES sv_data.product_category(tenant_id, id),
  FOREIGN KEY (tenant_id, subcategory_id) REFERENCES sv_data.product_category(tenant_id, id),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES sv_data.brand(tenant_id, id),
  FOREIGN KEY (tenant_id, base_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id),
  FOREIGN KEY (tenant_id, default_sales_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id),
  FOREIGN KEY (tenant_id, default_purchase_uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES sv_data.tax_rate(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_code_uniq
  ON sv_data.product(tenant_id, normalized_code)
  WHERE archived = false;
CREATE INDEX IF NOT EXISTS product_search_idx
  ON sv_data.product(tenant_id, archived, active, updated_at DESC);

CREATE TABLE IF NOT EXISTS sv_data.product_barcode (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  uom_id uuid NULL,
  barcode text NOT NULL CHECK (length(trim(barcode)) BETWEEN 2 AND 64),
  normalized_barcode text NOT NULL,
  barcode_type text NOT NULL DEFAULT 'CODE128' CHECK (barcode_type IN ('EAN13','EAN8','UPC','CODE128','CUSTOM')),
  is_primary boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_barcode_uniq
  ON sv_data.product_barcode(tenant_id, normalized_barcode)
  WHERE active = true;
CREATE UNIQUE INDEX IF NOT EXISTS product_barcode_primary_uniq
  ON sv_data.product_barcode(tenant_id, product_id)
  WHERE is_primary = true AND active = true;

CREATE TABLE IF NOT EXISTS sv_data.product_uom (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  is_base boolean NOT NULL DEFAULT false,
  sales_allowed boolean NOT NULL DEFAULT true,
  purchase_allowed boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_base OR conversion_factor = 1),
  UNIQUE (tenant_id, product_id, uom_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_uom_single_base_uniq
  ON sv_data.product_uom(tenant_id, product_id)
  WHERE is_base = true AND active = true;

-- 9. Customer Master & Multiple Addresses (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.customer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  customer_code text NOT NULL CHECK (length(trim(customer_code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  normalized_name text NOT NULL,
  customer_type text NOT NULL DEFAULT 'RETAILER' CHECK (customer_type IN ('RETAILER','DISTRIBUTOR','WHOLESALER','INDIVIDUAL','BUSINESS')),
  parent_distributor_id uuid NULL,
  contact_person text NOT NULL DEFAULT '',
  mobile text NULL,
  email text NULL,
  gstin text NULL,
  pan text NULL,
  credit_limit numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  credit_period_days integer NOT NULL DEFAULT 0 CHECK (credit_period_days >= 0),
  payment_terms text NOT NULL DEFAULT '',
  assigned_price_book_id uuid NULL,
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_distributor_id IS NULL OR parent_distributor_id <> id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_distributor_id) REFERENCES sv_data.customer(tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_price_book_id) REFERENCES sv_data.price_book(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_code_uniq
  ON sv_data.customer(tenant_id, normalized_code)
  WHERE archived = false;

CREATE TABLE IF NOT EXISTS sv_data.customer_address (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  address_type text NOT NULL CHECK (address_type IN ('BILLING','SHIPPING')),
  label text NOT NULL DEFAULT 'Primary',
  line1 text NOT NULL CHECK (length(trim(line1)) BETWEEN 1 AND 240),
  line2 text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  state_code char(2) NULL,
  postal_code text NOT NULL DEFAULT '',
  country char(2) NOT NULL DEFAULT 'IN',
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES sv_data.customer(tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_default_address_uniq
  ON sv_data.customer_address(tenant_id, customer_id, address_type)
  WHERE is_default = true AND active = true;

-- 10. Supplier Master & Supplied Products (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.supplier (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  supplier_code text NOT NULL CHECK (length(trim(supplier_code)) BETWEEN 1 AND 32),
  normalized_code text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  normalized_name text NOT NULL,
  contact_person text NOT NULL DEFAULT '',
  gstin text NULL,
  pan text NULL,
  phone text NULL,
  email text NULL,
  billing_address_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  shipping_address_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  payment_terms text NOT NULL DEFAULT '',
  credit_period_days integer NOT NULL DEFAULT 0 CHECK (credit_period_days >= 0),
  bank_account_holder text NULL,
  bank_name text NULL,
  bank_account_number text NULL,
  bank_ifsc text NULL,
  bank_branch text NULL,
  organization_id uuid NULL,
  branch_id uuid NULL,
  record_type_id uuid NULL,
  owner_user_id uuid NOT NULL,
  custom_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES sv_data.organization(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES sv_data.branch(tenant_id, id),
  FOREIGN KEY (tenant_id, record_type_id) REFERENCES sv_data.record_type_definition(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_code_uniq
  ON sv_data.supplier(tenant_id, normalized_code)
  WHERE archived = false;

CREATE TABLE IF NOT EXISTS sv_data.supplier_product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  product_id uuid NOT NULL,
  supplier_sku text NULL,
  last_quoted_price numeric(18,4) NULL CHECK (last_quoted_price IS NULL OR last_quoted_price >= 0),
  lead_time_days integer NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
  is_preferred boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, supplier_id, product_id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES sv_data.supplier(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id) ON DELETE CASCADE
);

-- 11. Price Book Entries, Quantity Tiers & Immutable Price Revision History (sv_data)
CREATE TABLE IF NOT EXISTS sv_data.price_book_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  price_book_id uuid NOT NULL,
  product_id uuid NOT NULL,
  uom_id uuid NULL,
  purchase_price numeric(18,4) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  selling_price numeric(18,4) NOT NULL CHECK (selling_price >= 0),
  mrp numeric(18,4) NOT NULL DEFAULT 0 CHECK (mrp >= 0),
  min_selling_price numeric(18,4) NULL CHECK (min_selling_price IS NULL OR min_selling_price >= 0),
  wholesale_price numeric(18,4) NULL CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
  max_discount_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (max_discount_percent BETWEEN 0 AND 100),
  tax_inclusive boolean NOT NULL DEFAULT false,
  effective_from date NOT NULL,
  effective_to date NULL,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (mrp = 0 OR selling_price <= mrp),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, price_book_id) REFERENCES sv_data.price_book(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, uom_id) REFERENCES sv_data.unit_of_measure(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS price_book_entry_lookup_idx
  ON sv_data.price_book_entry(tenant_id, price_book_id, product_id, active, effective_from DESC);

CREATE TABLE IF NOT EXISTS sv_data.price_book_tier (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  price_book_entry_id uuid NOT NULL,
  min_qty numeric(18,6) NOT NULL CHECK (min_qty > 0),
  max_qty numeric(18,6) NULL CHECK (max_qty IS NULL OR max_qty >= min_qty),
  unit_price numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_percent numeric(5,2) NULL CHECK (discount_percent IS NULL OR discount_percent BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, price_book_entry_id) REFERENCES sv_data.price_book_entry(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sv_data.price_revision_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES sv_control.tenant(id),
  price_book_id uuid NOT NULL,
  price_book_entry_id uuid NULL,
  product_id uuid NOT NULL,
  uom_id uuid NULL,
  action text NOT NULL CHECK (action IN ('CREATED','UPDATED','TIER_UPDATED','DEACTIVATED')),
  old_values_json jsonb NULL,
  new_values_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, price_book_id) REFERENCES sv_data.price_book(tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES sv_data.product(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS price_revision_history_idx
  ON sv_data.price_revision_history(tenant_id, product_id, created_at DESC);

-- Make price revision history strictly append-only (no UPDATE, DELETE, TRUNCATE)
DROP TRIGGER IF EXISTS trg_price_revision_history_immutable ON sv_data.price_revision_history;
CREATE TRIGGER trg_price_revision_history_immutable
  BEFORE UPDATE OR DELETE ON sv_data.price_revision_history
  FOR EACH ROW EXECUTE FUNCTION sv_control.prevent_history_mutation();

-- 12. Enforce ENABLE + FORCE ROW LEVEL SECURITY & Strict Role Grants
DO $$
DECLARE
  tbl text;
  m10_tables text[] := ARRAY[
    'product_category',
    'brand',
    'unit_of_measure',
    'tax_rate',
    'price_book',
    'product',
    'product_barcode',
    'product_uom',
    'customer',
    'customer_address',
    'supplier',
    'supplier_product',
    'price_book_entry',
    'price_book_tier'
  ];
BEGIN
  FOREACH tbl IN ARRAY m10_tables LOOP
    EXECUTE format('ALTER TABLE sv_data.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON sv_data.%I FOR ALL TO sv_tenant_api USING (tenant_id = sv_control.request_tenant() AND sv_control.request_user() IS NOT NULL AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = %I.tenant_id AND m.user_id = sv_control.request_user() AND m.active)) WITH CHECK (tenant_id = sv_control.request_tenant() AND sv_control.request_user() IS NOT NULL AND EXISTS (SELECT 1 FROM sv_control.membership m WHERE m.tenant_id = %I.tenant_id AND m.user_id = sv_control.request_user() AND m.active))',
      tbl, tbl, tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS definer_all ON sv_data.%I', tbl);
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
    EXECUTE format('REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON sv_data.%I TO sv_tenant_api', tbl);
  END LOOP;
END $$;

-- Append-only RLS and grants for price_revision_history
ALTER TABLE sv_data.price_revision_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sv_data.price_revision_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_read_history ON sv_data.price_revision_history;
CREATE POLICY tenant_read_history ON sv_data.price_revision_history
  FOR SELECT TO sv_tenant_api
  USING (
    tenant_id = sv_control.request_tenant()
    AND sv_control.request_user() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = price_revision_history.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
DROP POLICY IF EXISTS tenant_insert_history ON sv_data.price_revision_history;
CREATE POLICY tenant_insert_history ON sv_data.price_revision_history
  FOR INSERT TO sv_tenant_api
  WITH CHECK (
    tenant_id = sv_control.request_tenant()
    AND actor_user_id = sv_control.request_user()
    AND EXISTS (
      SELECT 1 FROM sv_control.membership m
      WHERE m.tenant_id = price_revision_history.tenant_id
        AND m.user_id = sv_control.request_user()
        AND m.active
    )
  );
DROP POLICY IF EXISTS definer_all ON sv_data.price_revision_history;
CREATE POLICY definer_all ON sv_data.price_revision_history FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON sv_data.price_revision_history FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api, sv_worker_api;
GRANT SELECT, INSERT ON sv_data.price_revision_history TO sv_tenant_api;

COMMIT;
