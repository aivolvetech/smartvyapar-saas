import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { withTenantScope } from '../packages/database/dist/index.js';

const hasLiveEnv = Boolean(
  process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    process.env.AUTH_DATABASE_URL &&
    process.env.ADMIN_DATABASE_URL &&
    process.env.BETTER_AUTH_SECRET &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveEnv
  ? false
  : 'BLOCKED: Live PostgreSQL (Neon) and Better Auth credentials not configured locally';

const TENANT_ALPHA = '20000000-0000-4000-8000-000000000001';
const TENANT_BETA = '20000000-0000-4000-8000-000000000002';
const ADMIN_ALPHA = '30000000-0000-4000-8000-000000000001';
const OPERATOR_ALPHA = '30000000-0000-4000-8000-000000000002';
const PLAN_PRO = '10000000-0000-4000-8000-000000000002';
const TEST_TENANT = '20000000-0000-4000-8000-000000000502';

function generateTotp(secretBase32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String(((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

async function waitForUrl(url, retries = 90) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry until server boots
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

async function jsonReq(baseUrl, path, { method = 'GET', cookie, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

test('live PostgreSQL: SECURITY DEFINER quota caller validation blocks cross-tenant, missing context, non-admin, reserved & negative tampering', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  const platformPool = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });

  try {
    // 1. Restricted role checks: sv_platform_api CANNOT call consume_tenant_quota or consume_invitation_seat_quota;
    // sv_tenant_api CANNOT call provision_initial_organization.
    await assert.rejects(
      () => platformPool.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', 1)`, [TENANT_ALPHA]),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        platformPool.query(
          `SELECT * FROM sv_control.consume_invitation_seat_quota($1, $2)`,
          [TENANT_ALPHA, '00000000-0000-4000-8000-000000000001']
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
          c.query(
            `SELECT sv_control.provision_initial_organization($1, 'ROGUE', 'Rogue', 'Rogue LLC')`,
            [TENANT_ALPHA]
          )
        ),
      (err) => err.code === '42501'
    );

    // 2. Missing tenant context (sv.tenant_id = '') rejected fail-closed even for active ADMIN_ALPHA
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ADMIN_ALPHA, null, (c) =>
          c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', 1)`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501' && /TENANT_CONTEXT_REQUIRED/.test(err.message)
    );

    // 3. Cross-tenant quota manipulation: scoped to TENANT_ALPHA trying to mutate TENANT_BETA
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', 1)`, [TENANT_BETA])
        ),
      (err) => err.code === '42501' && /TENANT_CONTEXT_REQUIRED/.test(err.message)
    );

    // 4. Non-admin OPERATOR calling consume_tenant_quota directly rejected
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, OPERATOR_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', 1)`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501' && /TENANT_ADMIN_MEMBERSHIP_REQUIRED/.test(err.message)
    );

    // 5. Reserved unimplemented metrics rejected cleanly (0A000) and unknown metrics rejected (22023)
    for (const reserved of ['custom_objects', 'custom_fields', 'api_requests', 'file_storage_mb', 'automation_executions']) {
      await assert.rejects(
        () =>
          withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
            c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, $2, 1)`, [TENANT_ALPHA, reserved])
          ),
        (err) => err.code === '0A000' && /RESERVED_QUOTA_METRIC/.test(err.message)
      );
    }
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'bogus_metric', 1)`, [TENANT_ALPHA])
        ),
      (err) => err.code === '22023' && /INVALID_QUOTA_METRIC/.test(err.message)
    );

    // 6. Unauthorized multi-unit / arbitrary negative quota adjustment rejected
    for (const badDelta of [0, 5, -5]) {
      await assert.rejects(
        () =>
          withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
            c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', $2)`, [TENANT_ALPHA, badDelta])
          ),
        (err) => err.code === '22023' && /INVALID_QUOTA_DELTA/.test(err.message)
      );
    }

    // Attempting -1 without actually deleting/deactivating a branch row fails anti-tampering check (42501)
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ADMIN_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.consume_tenant_quota($1, 'branches', -1)`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501' && /UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT/.test(err.message)
    );
  } finally {
    await Promise.all([tenantPool.end(), platformPool.end()]);
  }
});

test('live API + Neon: M05.2 zero permission fabrication, RBAC profile + permission-set grants, feature separation & org/branch/warehouse/field scopes', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle);

  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const port = 3113;
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: String(port), BETTER_AUTH_URL: baseUrl }
  });

  const createdBaUsers = [];

  async function makeUser(email, password, withMfa) {
    const ctx = await bundle.auth.$context;
    const created = await ctx.internalAdapter.createUser({
      email,
      name: email.split('@')[0],
      emailVerified: true
    });
    await ctx.internalAdapter.linkAccount({
      userId: created.id,
      providerId: 'credential',
      accountId: created.id,
      password: await ctx.password.hash(password)
    });
    createdBaUsers.push(created.id);

    const s1 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(s1.status, 200);
    let cookie = s1.headers.get('set-cookie').split(';')[0];

    if (withMfa) {
      const enableRes = await fetch(`${baseUrl}/api/auth/two-factor/enable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', Cookie: cookie },
        body: JSON.stringify({ password })
      });
      assert.equal(enableRes.status, 200);
      const { totpURI } = await enableRes.json();
      const secret = new URL(totpURI).searchParams.get('secret');
      const verifyRes = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', Cookie: cookie },
        body: JSON.stringify({ code: generateTotp(secret) })
      });
      assert.equal(verifyRes.status, 200);
      cookie = verifyRes.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    }
    return { id: created.id, cookie };
  }

  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);

    const ownerUser = await makeUser(`m052-own-${randomBytes(4).toString('hex')}@demo.invalid`, randomBytes(16).toString('base64url'), true);
    const opUser = await makeUser(`m052-op-${randomBytes(4).toString('hex')}@demo.invalid`, randomBytes(16).toString('base64url'), false);

    const fullLtId = (
      await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
    ).rows[0].id;

    // Clean mutable TEST_TENANT rows
    await adminPool.query(`DELETE FROM sv_data.permission_set_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.permission_set_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.permission_set WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_access_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.field_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.profile_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.profile WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_warehouse_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_branch_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_preference WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.warehouse WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization_settings WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.entitlement WHERE tenant_id = $1`, [TEST_TENANT]);

    const futureIso = new Date(Date.now() + 90 * 86_400_000).toISOString();
    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, name, slug, status)
       VALUES ($1, 'M05.2 Closure Tenant', 'm052-closure-tenant', 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', updated_at = now()`,
      [TEST_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
       VALUES ($1, 'ACTIVE', 5, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET status = 'ACTIVE', seats = 5, license_type_id = $2, expires_at = $3`,
      [TEST_TENANT, fullLtId, futureIso]
    );
    const existingSub = (await adminPool.query(`SELECT id FROM sv_control.subscription WHERE tenant_id = $1 LIMIT 1`, [TEST_TENANT])).rows[0];
    if (existingSub) {
      await adminPool.query(
        `UPDATE sv_control.subscription SET plan_id = $2, status = 'ACTIVE', starts_at = now() - interval '1 day', ends_at = $3, grace_ends_at = NULL WHERE id = $1`,
        [existingSub.id, PLAN_PRO, futureIso]
      );
    } else {
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now() - interval '1 day', $3)`,
        [TEST_TENANT, PLAN_PRO, futureIso]
      );
    }

    await adminPool.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
       VALUES ($1, $2, 5, true)`,
      [TEST_TENANT, fullLtId]
    );
    await adminPool.query(
      `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled) VALUES ($1, 'sales', true)`,
      [TEST_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
       VALUES ($1, 'active_users', 2, 5), ($1, 'organizations', 1, 5), ($1, 'branches', 2, 5), ($1, 'warehouses', 2, 5)`,
      [TEST_TENANT]
    );

    const orgAllowed = '40000000-0000-4000-8000-000000000521';
    const orgUnassigned = '40000000-0000-4000-8000-000000000522';
    const brAllowed = '50000000-0000-4000-8000-000000000521';
    const brDenied = '50000000-0000-4000-8000-000000000522';
    const whAllowed = '60000000-0000-4000-8000-000000000521';
    const whDenied = '60000000-0000-4000-8000-000000000522';

    await adminPool.query(
      `INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name) VALUES
       ($1, $3, 'ORG_ALLOW', 'Org Allowed', 'Org Allowed LLC'),
       ($2, $3, 'ORG_OTHER', 'Org Other', 'Org Other LLC')`,
      [orgAllowed, orgUnassigned, TEST_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_data.branch (id, tenant_id, organization_id, code, name) VALUES
       ($1, $3, $4, 'BR_ALLOW', 'Branch Allowed'),
       ($2, $3, $5, 'BR_DENY', 'Branch Denied')`,
      [brAllowed, brDenied, TEST_TENANT, orgAllowed, orgUnassigned]
    );
    await adminPool.query(
      `INSERT INTO sv_data.warehouse (id, tenant_id, organization_id, branch_id, code, name) VALUES
       ($1, $3, $4, $5, 'WH_ALLOW', 'Warehouse Allowed'),
       ($2, $3, $6, $7, 'WH_DENY', 'Warehouse Denied')`,
      [whAllowed, whDenied, TEST_TENANT, orgAllowed, brAllowed, orgUnassigned, brDenied]
    );

    // Owner intentionally starts with admin.users & admin.access ONLY (NO admin.organization -> must reject createBranch 403!)
    // Operator intentionally starts with EMPTY grants '{}' (must reject context/preference/sales 403 — zero fabrication!)
    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants) VALUES
       ($1, $2, true, 'OWNER', ARRAY['core.context.read','core.preference.write','admin.users','admin.access','admin.licensing']),
       ($1, $3, true, 'OPERATOR', '{}')`,
      [TEST_TENANT, ownerUser.id, opUser.id]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by) VALUES
       ($1, $2, 'ACTIVE', $4, $5, $2),
       ($1, $3, 'ACTIVE', $4, $5, $2)`,
      [TEST_TENANT, ownerUser.id, opUser.id, fullLtId, futureIso]
    );

    // 1. Missing core administration permission rejected (admin.users != admin.organization)
    const missingOrgAdminPerm = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/branches`, {
      method: 'POST',
      cookie: ownerUser.cookie,
      body: { organizationId: orgAllowed, code: 'BR_NO_PERM', name: 'Should Fail' }
    });
    assert.equal(missingOrgAdminPerm.status, 403);
    assert.match(missingOrgAdminPerm.json.message, /Insufficient role, profile, or permission-set permission/i);

    // 2. Zero permission fabrication: licensed operator with '{}' grants is rejected 403 everywhere
    const noGrantCtx = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, { cookie: opUser.cookie });
    assert.equal(noGrantCtx.status, 403);
    const noGrantPref = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/preference`, {
      method: 'PATCH',
      cookie: opUser.cookie,
      body: { uiMode: 'MODERN' }
    });
    assert.equal(noGrantPref.status, 403);
    const noGrantSales = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access`, { cookie: opUser.cookie });
    assert.equal(noGrantSales.status, 403);

    // 3. Configure Profile + Field Permissions + Permission Set + Branch/Warehouse Scope via API
    const profRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/profiles`, {
      method: 'POST',
      cookie: ownerUser.cookie,
      body: { code: 'SALES_REP_M052', name: 'Sales Rep M052' }
    });
    assert.equal(profRes.status, 201);
    const profileId = profRes.json.id;

    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/profiles/${profileId}/permissions`, {
          method: 'PUT',
          cookie: ownerUser.cookie,
          body: {
            permissions: [
              { code: 'core.context.read', allowed: true },
              { code: 'sales.read', allowed: true }
            ]
          }
        })
      ).status,
      200
    );
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/profiles/${profileId}/fields`, {
          method: 'PUT',
          cookie: ownerUser.cookie,
          body: {
            fields: [{ objectName: 'sales', fieldName: 'discount', canRead: true, canEdit: false }]
          }
        })
      ).status,
      200
    );

    const psetRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/permission-sets`, {
      method: 'POST',
      cookie: ownerUser.cookie,
      body: { code: 'PREF_ADDON_M052', name: 'Workspace Preference Addon' }
    });
    assert.equal(psetRes.status, 201);
    const psetId = psetRes.json.id;

    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/permission-sets/${psetId}/permissions`, {
          method: 'PUT',
          cookie: ownerUser.cookie,
          body: { permissions: [{ code: 'core.preference.write', allowed: true }] }
        })
      ).status,
      200
    );
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/permission-sets/${psetId}/assign`, {
          method: 'PUT',
          cookie: ownerUser.cookie,
          body: { userId: opUser.id }
        })
      ).status,
      200
    );

    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/users/${opUser.id}/assignments`, {
          method: 'PUT',
          cookie: ownerUser.cookie,
          body: { profileId, branchIds: [brAllowed], warehouseIds: [whAllowed] }
        })
      ).status,
      200
    );

    // Profile + permission-set grants now allow context, preference, and scoped sales.read
    assert.equal(
      (await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, { cookie: opUser.cookie })).status,
      200
    );
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/preference`, {
          method: 'PATCH',
          cookie: opUser.cookie,
          body: { uiMode: 'MODERN' }
        })
      ).status,
      200
    );

    // Allowed Org + Branch + Warehouse + Field READ -> 200
    assert.equal(
      (
        await jsonReq(
          baseUrl,
          `/v1/tenants/${TEST_TENANT}/sales/access?organizationId=${orgAllowed}&branchId=${brAllowed}&warehouseId=${whAllowed}&objectName=sales&fieldName=discount&fieldMode=READ`,
          { cookie: opUser.cookie }
        )
      ).status,
      200
    );

    // 4. Organizational, branch, warehouse, field & write permission enforcement
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access?organizationId=${orgUnassigned}`, {
          cookie: opUser.cookie
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access?branchId=${brDenied}`, {
          cookie: opUser.cookie
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access?warehouseId=${whDenied}`, {
          cookie: opUser.cookie
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonReq(
          baseUrl,
          `/v1/tenants/${TEST_TENANT}/sales/access?objectName=sales&fieldName=discount&fieldMode=EDIT`,
          { cookie: opUser.cookie }
        )
      ).status,
      403
    );
    assert.equal(
      (await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access?write=true`, { cookie: opUser.cookie })).status,
      403
    );

    // 5. Missing feature entitlement: disable 'sales' -> commercial probe denied 403, core tenant context still 200
    await adminPool.query(
      `UPDATE sv_control.entitlement SET enabled = false WHERE tenant_id = $1 AND feature_code = 'sales'`,
      [TEST_TENANT]
    );
    const featOffRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/sales/access`, {
      cookie: opUser.cookie
    });
    assert.equal(featOffRes.status, 403);
    assert.match(featOffRes.json.message, /commercial feature entitlement/i);

    assert.equal(
      (await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, { cookie: opUser.cookie })).status,
      200
    );
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
    await adminPool.query(`DELETE FROM sv_data.permission_set_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.permission_set_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.permission_set WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_access_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.field_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.profile_permission WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.profile WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_warehouse_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_branch_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.user_preference WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.warehouse WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization_settings WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [TEST_TENANT]);
    for (const uid of createdBaUsers) {
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uid]);
    }
    await adminPool.end();
    await bundle.pool.end();
  }
});

test('live PostgreSQL + API: M05.3 invitation email binding, single-use seat quota anti-replay & invitation-only registration/acceptance', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle);

  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  const port = 3114;
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: String(port), BETTER_AUTH_URL: baseUrl }
  });

  const createdBaUsers = [];
  const createdInvIds = [];

  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);

    const fullLtId = (
      await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
    ).rows[0].id;

    // Clean mutable TEST_TENANT rows (preserving immutable audit/license_history)
    await adminPool.query(`DELETE FROM sv_auth.user_invitation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [TEST_TENANT]);

    const futureIso = new Date(Date.now() + 90 * 86_400_000).toISOString();
    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, name, slug, status)
       VALUES ($1, 'M05.3 Invite Tenant', 'm053-invite-tenant', 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', updated_at = now()`,
      [TEST_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
       VALUES ($1, 'ACTIVE', 3, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET status = 'ACTIVE', seats = 3, license_type_id = $2, expires_at = $3`,
      [TEST_TENANT, fullLtId, futureIso]
    );
    const existingSub = (await adminPool.query(`SELECT id FROM sv_control.subscription WHERE tenant_id = $1 LIMIT 1`, [TEST_TENANT])).rows[0];
    if (existingSub) {
      await adminPool.query(
        `UPDATE sv_control.subscription SET plan_id = $2, status = 'ACTIVE', starts_at = now() - interval '1 day', ends_at = $3, grace_ends_at = NULL WHERE id = $1`,
        [existingSub.id, PLAN_PRO, futureIso]
      );
    } else {
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now() - interval '1 day', $3)`,
        [TEST_TENANT, PLAN_PRO, futureIso]
      );
    }
    await adminPool.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
       VALUES ($1, $2, 3, true)`,
      [TEST_TENANT, fullLtId]
    );

    const { createHash } = await import('node:crypto');
    const sha = (raw) => createHash('sha256').update(raw, 'utf8').digest('hex');

    // Create direct SQL fixture users in sv_auth.ba_user + sv_auth.user to test restricted-role consume_invitation_seat_quota
    const directEmail = `m053-direct-${randomBytes(4).toString('hex')}@demo.invalid`;
    const otherEmail = `m053-other-${randomBytes(4).toString('hex')}@demo.invalid`;
    const ctx = await bundle.auth.$context;
    const directBa = await ctx.internalAdapter.createUser({ email: directEmail, name: 'Direct Invitee', emailVerified: true });
    const otherBa = await ctx.internalAdapter.createUser({ email: otherEmail, name: 'Wrong Caller', emailVerified: true });
    createdBaUsers.push(directBa.id, otherBa.id);

    const rawTokenDirect = randomBytes(24).toString('hex');
    const invDirect = (
      await adminPool.query(
        `INSERT INTO sv_auth.user_invitation (tenant_id, email, role, token_hash, status, invited_by, expires_at)
         VALUES ($1, $2, 'OPERATOR', $3, 'PENDING', $4, now() + interval '3 days')
         RETURNING id`,
        [TEST_TENANT, directEmail, sha(rawTokenDirect), ADMIN_ALPHA]
      )
    ).rows[0].id;
    createdInvIds.push(invDirect);

    // 1. Restricted role sv_tenant_api: unauthenticated / NULL sv.user_id rejected (42501)
    await assert.rejects(
      () =>
        tenantPool.query(`SELECT * FROM sv_control.consume_invitation_seat_quota($1, $2)`, [TEST_TENANT, invDirect]),
      (err) => err.code === '42501' && /INVITATION_QUOTA_CONTEXT_REQUIRED/.test(err.message)
    );

    // 2. Wrong verified caller cannot consume another recipient's invitation quota
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, otherBa.id, null, (c) =>
          c.query(`SELECT * FROM sv_control.consume_invitation_seat_quota($1, $2)`, [TEST_TENANT, invDirect])
        ),
      (err) => err.code === '42501' && /INVITATION_RECIPIENT_MISMATCH/.test(err.message)
    );

    // 3. Correct recipient passing WRONG tenant ID (cross-tenant attempt) rejected
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, directBa.id, null, (c) =>
          c.query(`SELECT * FROM sv_control.consume_invitation_seat_quota($1, $2)`, [TENANT_BETA, invDirect])
        ),
      (err) => err.code === '42501' && /VALID_PENDING_INVITATION_REQUIRED/.test(err.message)
    );

    // 4. Correct recipient consumes quota cleanly ONCE; repeated call on SAME invitation blocked (single-use anti-replay)
    const firstConsume = await withTenantScope(tenantPool, directBa.id, null, (c) =>
      c.query(`SELECT used_count::int, limit_value::int FROM sv_control.consume_invitation_seat_quota($1, $2)`, [
        TEST_TENANT,
        invDirect
      ])
    );
    assert.equal(firstConsume.rows[0].used_count, 1);
    assert.equal(firstConsume.rows[0].limit_value, 3);

    await assert.rejects(
      () =>
        withTenantScope(tenantPool, directBa.id, null, (c) =>
          c.query(`SELECT * FROM sv_control.consume_invitation_seat_quota($1, $2)`, [TEST_TENANT, invDirect])
        ),
      (err) => err.code === '42501' && /INVITATION_QUOTA_ALREADY_CONSUMED/.test(err.message)
    );

    // Verify quota was NOT inflated past 1 by the rejected replay
    const quotaAfterReplay = await adminPool.query(
      `SELECT used_count::int FROM sv_control.tenant_quota_usage WHERE tenant_id = $1 AND metric_code = 'active_users'`,
      [TEST_TENANT]
    );
    assert.equal(quotaAfterReplay.rows[0].used_count, 1);

    // 5. E2E HTTP flow: POST /v1/invitations/register (invitation-only) + Better Auth login + POST /v1/invitations/accept
    const e2eEmail = `m053-e2e-${randomBytes(4).toString('hex')}@demo.invalid`;
    const e2ePassword = `SvPass!${randomBytes(8).toString('hex')}`;
    const rawTokenE2e = randomBytes(24).toString('hex');
    const invE2e = (
      await adminPool.query(
        `INSERT INTO sv_auth.user_invitation (tenant_id, email, role, token_hash, status, invited_by, expires_at)
         VALUES ($1, $2, 'OWNER', $3, 'PENDING', $4, now() + interval '3 days')
         RETURNING id`,
        [TEST_TENANT, e2eEmail, sha(rawTokenE2e), ADMIN_ALPHA]
      )
    ).rows[0].id;
    createdInvIds.push(invE2e);

    // Invalid token rejected cleanly on /invitations/register
    const badRegRes = await jsonReq(baseUrl, '/v1/invitations/register', {
      method: 'POST',
      body: { token: 'invalid-token-value-1234567890123456', displayName: 'Bad User', password: e2ePassword }
    });
    assert.equal(badRegRes.status, 400);

    // Valid token registers invitation-bound Better Auth user
    const regRes = await jsonReq(baseUrl, '/v1/invitations/register', {
      method: 'POST',
      body: { token: rawTokenE2e, displayName: 'E2E Owner', password: e2ePassword }
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.json.email, e2eEmail);
    assert.equal(regRes.json.registered, true);

    const createdE2eRow = (await adminPool.query(`SELECT id FROM sv_auth.ba_user WHERE lower(email) = $1`, [e2eEmail])).rows[0];
    assert.ok(createdE2eRow);
    createdBaUsers.push(createdE2eRow.id);

    // Cannot overwrite existing account password via re-calling /invitations/register
    const dupRegRes = await jsonReq(baseUrl, '/v1/invitations/register', {
      method: 'POST',
      body: { token: rawTokenE2e, displayName: 'Hijack Attempt', password: e2ePassword }
    });
    assert.equal(dupRegRes.status, 409);

    // Sign in with real Better Auth cookie
    const signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ email: e2eEmail, password: e2ePassword })
    });
    assert.equal(signInRes.status, 200);
    const e2eCookie = signInRes.headers.get('set-cookie').split(';')[0];

    // Wrong authenticated user cannot accept E2E Owner's invitation token
    await ctx.internalAdapter.linkAccount({
      userId: otherBa.id,
      providerId: 'credential',
      accountId: otherBa.id,
      password: await ctx.password.hash(e2ePassword)
    });
    const wrongSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ email: otherEmail, password: e2ePassword })
    });
    const wrongCookie = wrongSignIn.headers.get('set-cookie').split(';')[0];
    const mismatchAcceptRes = await jsonReq(baseUrl, '/v1/invitations/accept', {
      method: 'POST',
      cookie: wrongCookie,
      body: { token: rawTokenE2e, displayName: 'Wrong User' }
    });
    assert.equal(mismatchAcceptRes.status, 403);

    // Legitimate recipient accepts invitation via sv_control.accept_tenant_invitation under RLS
    const acceptRes = await jsonReq(baseUrl, '/v1/invitations/accept', {
      method: 'POST',
      cookie: e2eCookie,
      body: { token: rawTokenE2e, displayName: 'E2E Owner' }
    });
    assert.equal(acceptRes.status, 201);
    assert.equal(acceptRes.json.tenantId, TEST_TENANT);
    assert.equal(acceptRes.json.role, 'OWNER');

    // Replay of accepted invitation fails cleanly
    const replayAcceptRes = await jsonReq(baseUrl, '/v1/invitations/accept', {
      method: 'POST',
      cookie: e2eCookie,
      body: { token: rawTokenE2e, displayName: 'E2E Owner Replay' }
    });
    assert.equal(replayAcceptRes.status, 400);

    // Verify membership, non-null license_type_id/expires_at & ACCEPTED status
    const memRow = (
      await adminPool.query(`SELECT role, active FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2`, [
        TEST_TENANT,
        createdE2eRow.id
      ])
    ).rows[0];
    assert.equal(memRow.role, 'OWNER');
    assert.equal(memRow.active, true);

    const laRow = (
      await adminPool.query(
        `SELECT status, license_type_id, expires_at FROM sv_control.license_assignment WHERE tenant_id = $1 AND user_id = $2`,
        [TEST_TENANT, createdE2eRow.id]
      )
    ).rows[0];
    assert.equal(laRow.status, 'ACTIVE');
    assert.ok(laRow.license_type_id);
    assert.ok(laRow.expires_at);
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
    await adminPool.query(`DELETE FROM sv_auth.user_invitation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [TEST_TENANT]);
    for (const uid of createdBaUsers) {
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uid]);
      await adminPool.query(`DELETE FROM sv_auth.user WHERE id = $1`, [uid]);
    }
    await Promise.all([adminPool.end(), tenantPool.end(), bundle.pool.end()]);
  }
});
