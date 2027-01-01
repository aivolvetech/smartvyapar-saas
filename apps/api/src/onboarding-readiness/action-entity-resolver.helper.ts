import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema } from '../common/validation.js';

export interface ResolvedOrgBranchWarehouse {
  organizationId: string;
  organizationName: string;
  organizationStateCode: string;
  branchId: string;
  branchName: string;
  warehouseId: string;
  warehouseName: string;
}

export async function resolveActionOrgBranchWarehouse(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  hints: {
    organizationId?: string | null;
    branchId?: string | null;
    warehouseId?: string | null;
    requireWarehouse?: boolean;
  }
): Promise<{
  ok: true;
  scope: ResolvedOrgBranchWarehouse;
} | {
  ok: false;
  clarificationPrompt: string;
  missingFields: string[];
  options?: string[];
}> {
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  const warehouseId = hints.warehouseId ?? null;
  const branchId = hints.branchId ?? null;
  const organizationId = hints.organizationId ?? null;

  if (warehouseId) {
    const wh = (
      await client.query<{
        id: string;
        name: string;
        branch_id: string;
        branch_name: string;
        organization_id: string;
        org_name: string;
      }>(
        `SELECT w.id, w.name, b.id AS branch_id, b.name AS branch_name, o.id AS organization_id, o.name AS org_name
         FROM sv_data.warehouse w
         JOIN sv_data.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
         JOIN sv_data.organization o ON o.tenant_id = w.tenant_id AND o.id = w.organization_id
         WHERE w.tenant_id = $1 AND w.id = $2 AND w.active = true`,
        [ctx.tenantId, warehouseId]
      )
    ).rows[0];
    if (!wh) {
      return {
        ok: false,
        clarificationPrompt: 'Selected warehouse was not found or is inactive.',
        missingFields: ['warehouseId']
      };
    }
    if (!isAdmin && !ctx.allowedWarehouses.includes(wh.id)) {
      return {
        ok: false,
        clarificationPrompt: 'You are not authorized for the selected warehouse.',
        missingFields: ['warehouseId']
      };
    }
    return {
      ok: true,
      scope: {
        organizationId: wh.organization_id,
        organizationName: wh.org_name,
        organizationStateCode: '27',
        branchId: wh.branch_id,
        branchName: wh.branch_name,
        warehouseId: wh.id,
        warehouseName: wh.name
      }
    };
  }

  const whRows = (
    await client.query<{
      id: string;
      name: string;
      branch_id: string;
      branch_name: string;
      organization_id: string;
      org_name: string;
    }>(
      `SELECT w.id, w.name, b.id AS branch_id, b.name AS branch_name, o.id AS organization_id, o.name AS org_name
       FROM sv_data.warehouse w
       JOIN sv_data.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
       JOIN sv_data.organization o ON o.tenant_id = w.tenant_id AND o.id = w.organization_id
       WHERE w.tenant_id = $1 AND w.active = true AND b.active = true AND o.active = true
         AND ($2::uuid IS NULL OR w.organization_id = $2)
         AND ($3::uuid IS NULL OR w.branch_id = $3)
         AND ($4::boolean = true OR w.id = ANY($5::uuid[]))
       ORDER BY w.created_at ASC
       LIMIT 10`,
      [ctx.tenantId, organizationId, branchId, isAdmin, ctx.allowedWarehouses]
    )
  ).rows;

  if (whRows.length === 0) {
    return {
      ok: false,
      clarificationPrompt:
        'No active authorized warehouse was found for this organization/branch. Please create or select an active warehouse first.',
      missingFields: ['warehouseId']
    };
  }

  if (whRows.length > 1 && !hints.warehouseId && hints.requireWarehouse !== false) {
    return {
      ok: false,
      clarificationPrompt: 'Multiple active warehouses exist. Please specify which warehouse to use:',
      missingFields: ['warehouseId'],
      options: whRows.map((w) => `${w.name} (${w.branch_name})`)
    };
  }

  const chosen = whRows[0]!;
  return {
    ok: true,
    scope: {
      organizationId: chosen.organization_id,
      organizationName: chosen.org_name,
      organizationStateCode: '27',
      branchId: chosen.branch_id,
      branchName: chosen.branch_name,
      warehouseId: chosen.id,
      warehouseName: chosen.name
    }
  };
}

export async function resolveActionOrganization(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  organizationId?: string | null
): Promise<{ ok: true; id: string; name: string } | { ok: false; prompt: string; options?: string[] }> {
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  const rows = (
    await client.query<{ id: string; name: string; code: string }>(
      `SELECT id, name, code FROM sv_data.organization
       WHERE tenant_id = $1 AND active = true
         AND ($2::uuid IS NULL OR id = $2)
         AND ($3::boolean = true OR id = ANY($4::uuid[]))
       ORDER BY created_at ASC
       LIMIT 10`,
      [ctx.tenantId, organizationId ?? null, isAdmin, ctx.allowedOrganizations]
    )
  ).rows;
  if (rows.length === 0) {
    return { ok: false, prompt: 'No active authorized organization found.' };
  }
  if (rows.length > 1 && !organizationId) {
    return {
      ok: false,
      prompt: 'Multiple organizations exist. Which organization should be used?',
      options: rows.map((r) => `${r.name} (${r.code})`)
    };
  }
  return { ok: true, id: rows[0]!.id, name: rows[0]!.name };
}

export async function resolveProductRef(
  client: PoolClient,
  tenantId: string,
  ref: string
): Promise<
  | {
      status: 'FOUND';
      product: {
        id: string;
        product_code: string;
        name: string;
        base_uom_id: string;
        base_uom_code: string;
        tax_rate_id: string | null;
        selling_price: string;
        purchase_price: string;
      };
    }
  | { status: 'AMBIGUOUS'; options: string[] }
  | { status: 'NOT_FOUND' }
> {
  const trimmed = ref.trim();
  if (!trimmed) return { status: 'NOT_FOUND' };

  if (uuidSchema.safeParse(trimmed).success) {
    const byId = (
      await client.query<{
        id: string;
        product_code: string;
        name: string;
        base_uom_id: string;
        base_uom_code: string;
        tax_rate_id: string | null;
        selling_price: string;
        purchase_price: string;
      }>(
        `SELECT p.id, p.product_code, p.name, p.base_uom_id, u.code AS base_uom_code,
                p.tax_rate_id, p.selling_price::text, p.purchase_price::text
         FROM sv_data.product p
         JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
         WHERE p.tenant_id = $1 AND p.id = $2 AND p.archived = false AND p.active = true`,
        [tenantId, trimmed]
      )
    ).rows[0];
    return byId ? { status: 'FOUND', product: byId } : { status: 'NOT_FOUND' };
  }

  // 1. Exact barcode or product_code or exact case-insensitive name
  const exact = (
    await client.query<{
      id: string;
      product_code: string;
      name: string;
      base_uom_id: string;
      base_uom_code: string;
      tax_rate_id: string | null;
      selling_price: string;
      purchase_price: string;
    }>(
      `SELECT DISTINCT p.id, p.product_code, p.name, p.base_uom_id, u.code AS base_uom_code,
              p.tax_rate_id, p.selling_price::text, p.purchase_price::text
       FROM sv_data.product p
       JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
       LEFT JOIN sv_data.product_barcode pb ON pb.tenant_id = p.tenant_id AND pb.product_id = p.id AND pb.active = true
       WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true
         AND (
           lower(p.product_code) = lower($2)
           OR lower(p.name) = lower($2)
           OR pb.normalized_barcode = upper($2)
         )
       LIMIT 5`,
      [tenantId, trimmed]
    )
  ).rows;

  if (exact.length === 1) {
    return { status: 'FOUND', product: exact[0]! };
  }
  if (exact.length > 1) {
    return { status: 'AMBIGUOUS', options: exact.map((p) => `${p.name} (${p.product_code})`) };
  }

  // 2. Fuzzy match only if unambiguous (single match)
  const fuzzy = (
    await client.query<{
      id: string;
      product_code: string;
      name: string;
      base_uom_id: string;
      base_uom_code: string;
      tax_rate_id: string | null;
      selling_price: string;
      purchase_price: string;
    }>(
      `SELECT p.id, p.product_code, p.name, p.base_uom_id, u.code AS base_uom_code,
              p.tax_rate_id, p.selling_price::text, p.purchase_price::text
       FROM sv_data.product p
       JOIN sv_data.unit_of_measure u ON u.tenant_id = p.tenant_id AND u.id = p.base_uom_id
       WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true
         AND (p.name ILIKE '%' || $2 || '%' OR p.product_code ILIKE '%' || $2 || '%')
       ORDER BY p.name ASC
       LIMIT 5`,
      [tenantId, trimmed]
    )
  ).rows;

  if (fuzzy.length === 1) {
    return { status: 'FOUND', product: fuzzy[0]! };
  }
  if (fuzzy.length > 1) {
    return { status: 'AMBIGUOUS', options: fuzzy.map((p) => `${p.name} (${p.product_code})`) };
  }
  return { status: 'NOT_FOUND' };
}

export async function resolvePartyRef(
  client: PoolClient,
  tenantId: string,
  partyType: 'CUSTOMER' | 'SUPPLIER',
  ref: string
): Promise<
  | { status: 'FOUND'; party: { id: string; code: string; name: string } }
  | { status: 'AMBIGUOUS'; options: string[] }
  | { status: 'NOT_FOUND' }
> {
  const trimmed = ref.trim();
  if (!trimmed) return { status: 'NOT_FOUND' };

  const table = partyType === 'CUSTOMER' ? 'sv_data.customer' : 'sv_data.supplier';
  const codeCol = partyType === 'CUSTOMER' ? 'customer_code' : 'supplier_code';

  if (uuidSchema.safeParse(trimmed).success) {
    const byId = (
      await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, ${codeCol} AS code, name FROM ${table}
         WHERE tenant_id = $1 AND id = $2 AND archived = false AND active = true`,
        [tenantId, trimmed]
      )
    ).rows[0];
    return byId ? { status: 'FOUND', party: byId } : { status: 'NOT_FOUND' };
  }

  const exact = (
    await client.query<{ id: string; code: string; name: string }>(
      `SELECT id, ${codeCol} AS code, name FROM ${table}
       WHERE tenant_id = $1 AND archived = false AND active = true
         AND (lower(${codeCol}) = lower($2) OR lower(name) = lower($2))
       LIMIT 5`,
      [tenantId, trimmed]
    )
  ).rows;

  if (exact.length === 1) return { status: 'FOUND', party: exact[0]! };
  if (exact.length > 1) {
    return { status: 'AMBIGUOUS', options: exact.map((r) => `${r.name} (${r.code})`) };
  }

  const fuzzy = (
    await client.query<{ id: string; code: string; name: string }>(
      `SELECT id, ${codeCol} AS code, name FROM ${table}
       WHERE tenant_id = $1 AND archived = false AND active = true
         AND (name ILIKE '%' || $2 || '%' OR ${codeCol} ILIKE '%' || $2 || '%')
       ORDER BY name ASC
       LIMIT 5`,
      [tenantId, trimmed]
    )
  ).rows;

  if (fuzzy.length === 1) return { status: 'FOUND', party: fuzzy[0]! };
  if (fuzzy.length > 1) {
    return { status: 'AMBIGUOUS', options: fuzzy.map((r) => `${r.name} (${r.code})`) };
  }
  return { status: 'NOT_FOUND' };
}

export async function resolveUomId(
  client: PoolClient,
  tenantId: string,
  uomRef?: string | null,
  fallbackUomId?: string | null
): Promise<{ id: string; code: string } | null> {
  if (uomRef && uuidSchema.safeParse(uomRef.trim()).success) {
    const r = (
      await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2 AND active = true`,
        [tenantId, uomRef.trim()]
      )
    ).rows[0];
    return r ?? null;
  }
  if (uomRef && uomRef.trim()) {
    const codeUpper = uomRef.trim().toUpperCase();
    const aliasMap: Record<string, string> = {
      PIECE: 'PCS',
      PIECES: 'PCS',
      PC: 'PCS',
      PCS: 'PCS',
      NOS: 'PCS',
      UNIT: 'PCS',
      UNITS: 'PCS',
      KG: 'KG',
      KGS: 'KG',
      KILOGRAM: 'KG',
      GM: 'GM',
      GRAM: 'GM',
      BOX: 'BOX',
      BOXES: 'BOX',
      CASE: 'CASE',
      CARTON: 'CARTON',
      LTR: 'LTR',
      LITRE: 'LTR'
    };
    const normalized = aliasMap[codeUpper] ?? codeUpper;
    const r = (
      await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM sv_data.unit_of_measure
         WHERE tenant_id = $1 AND active = true AND (upper(code) = $2 OR upper(name) = $3)
         LIMIT 1`,
        [tenantId, normalized, codeUpper]
      )
    ).rows[0];
    if (r) return r;
  }
  if (fallbackUomId) {
    const r = (
      await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND id = $2 AND active = true`,
        [tenantId, fallbackUomId]
      )
    ).rows[0];
    return r ?? null;
  }
  if (!uomRef) {
    const def = (
      await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND active = true ORDER BY created_at ASC LIMIT 1`,
        [tenantId]
      )
    ).rows[0];
    return def ?? null;
  }
  return null;
}
