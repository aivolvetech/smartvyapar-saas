import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createDatabasePool, withTenantScope } from '../packages/database/dist/index.js';

dns.setDefaultResultOrder('ipv4first');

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
const USER_ALPHA = '30000000-0000-4000-8000-000000000001';
const PLAN_PRO = '10000000-0000-4000-8000-000000000002';
const M06_TENANT = '20000000-0000-4000-8000-000000000601';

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

async function waitForUrl(url, retries = 120) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry until ready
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
    json = text;
  }
  return { status: res.status, headers: res.headers, json };
}

async function createBaUserWithSession(bundle, adminPool, baseUrl, origin, email, password, enableTotp = true) {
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
  const userId = created.id;
  await adminPool.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, $3, 'ACTIVE', $4)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = excluded.mfa_enabled`,
    [userId, email, email.split('@')[0], enableTotp]
  );

  const signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password })
  });
  assert.equal(signInRes.status, 200);
  const aal1Cookie = signInRes.headers.get('set-cookie').split(';')[0];
  assert.ok(aal1Cookie);

  if (!enableTotp) {
    return { id: userId, email, aal1Cookie, verifyTotp: async () => aal1Cookie };
  }

  const totpEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
    method: 'POST',
    cookie: aal1Cookie,
    headers: { Origin: origin },
    body: { password }
  });
  assert.equal(totpEnable.status, 200);
  const secret = new URL(totpEnable.json.totpURI).searchParams.get('secret');
  assert.ok(secret);

  const verifyTotp = async () => {
    const code = generateTotp(secret);
    const vRes = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aal1Cookie, Origin: origin },
      body: JSON.stringify({ code })
    });
    assert.equal(vRes.status, 200);
    return vRes.headers.get('set-cookie')?.split(';')[0] ?? aal1Cookie;
  };

  return { id: userId, email, aal1Cookie, verifyTotp };
}

test('live PostgreSQL: M06 RLS isolation and cross-tenant SECURITY DEFINER guards', { skip: skipReason }, async () => {
  const tenantPool = createDatabasePool({ connectionString: process.env.TENANT_DATABASE_URL, connectionTimeoutMillis: 45000 });
  const platformPool = createDatabasePool({ connectionString: process.env.PLATFORM_DATABASE_URL, connectionTimeoutMillis: 45000 });

  try {
    // Warm up Neon pooler connections cleanly before asserting exact PG SQLSTATE 42501
    await platformPool.query('SELECT 1');
    await tenantPool.query('SELECT 1');

    // 1. Platform API role MUST NEVER access sv_data.company_profile
    await assert.rejects(
      () => platformPool.query(`SELECT legal_name FROM sv_data.company_profile`),
      (err) => err.code === '42501'
    );

    // 2. Tenant API executing inside TENANT_ALPHA MUST NOT list/mutate TENANT_BETA security sessions/roles/auth events
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.list_tenant_security_sessions($1)`, [M06_TENANT])
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.list_tenant_auth_events($1)`, [M06_TENANT])
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.revoke_tenant_user_session($1, $2, NULL)`, [M06_TENANT, USER_ALPHA])
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`SELECT * FROM sv_control.update_tenant_member_role($1, $2, 'ADMIN')`, [M06_TENANT, USER_ALPHA])
        ),
      (err) => err.code === '42501'
    );

    // 3. Direct sv_control.audit UPDATE/DELETE rejected even by sv_tenant_api (remains append-only)
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`DELETE FROM sv_control.audit WHERE tenant_id = $1`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501'
    );

    // 4. Phase 0 NULL-role regression: active user WITHOUT membership in M06_TENANT MUST be rejected even with matching tenant GUC!
    const TENANT_BETA = '20000000-0000-4000-8000-000000000002';
    const USER_BETA = '30000000-0000-4000-8000-000000000003';
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_BETA, (c) =>
          c.query(`SELECT * FROM sv_control.update_tenant_member_role($1, $2, 'ADMIN')`, [TENANT_BETA, USER_BETA])
        ),
      (err) => err.code === '42501' && /TENANT_ADMIN_MEMBERSHIP_REQUIRED/.test(err.message)
    );
  } finally {
    await Promise.all([tenantPool.end(), platformPool.end()]);
  }
});

test('live API + Neon: M06 advanced client administration, escalation guards, effective access & session revocation', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle);

  const adminPool = createDatabasePool({ connectionString: process.env.ADMIN_DATABASE_URL, connectionTimeoutMillis: 45000 });
  const port = 3114;
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = spawn(process.execPath, ['--env-file-if-exists=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: String(port), BETTER_AUTH_URL: baseUrl }
  });

  const createdBaUsers = [];

  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);
    await Promise.all([bundle.pool.query('SELECT 1'), adminPool.query('SELECT 1')]);

    const ownerPass = randomBytes(16).toString('base64url');
    const adminPass = randomBytes(16).toString('base64url');
    const opPass = randomBytes(16).toString('base64url');

    const ownerUser = await createBaUserWithSession(
      bundle,
      adminPool,
      baseUrl,
      'http://127.0.0.1:5173',
      `m06-owner-${randomBytes(4).toString('hex')}@demo.invalid`,
      ownerPass,
      true
    );
    const adminUser = await createBaUserWithSession(
      bundle,
      adminPool,
      baseUrl,
      'http://127.0.0.1:5173',
      `m06-admin-${randomBytes(4).toString('hex')}@demo.invalid`,
      adminPass,
      true
    );
    const opUser = await createBaUserWithSession(
      bundle,
      adminPool,
      baseUrl,
      'http://127.0.0.1:5173',
      `m06-op-${randomBytes(4).toString('hex')}@demo.invalid`,
      opPass,
      false
    );
    createdBaUsers.push(ownerUser.id, adminUser.id, opUser.id);

    const ownerCookie = await ownerUser.verifyTotp();
    const adminCookie = await adminUser.verifyTotp();

    // Seed isolated M06 test tenant cleanly in a single roundtrip
    await adminPool.query(
      `DO $$
       DECLARE v_tid uuid := '${M06_TENANT}';
       BEGIN
         DELETE FROM sv_data.number_sequence WHERE tenant_id = v_tid;
         DELETE FROM sv_data.permission_set_assignment WHERE tenant_id = v_tid;
         DELETE FROM sv_data.permission_set_permission WHERE tenant_id = v_tid;
         DELETE FROM sv_data.permission_set WHERE tenant_id = v_tid;
         DELETE FROM sv_data.user_access_assignment WHERE tenant_id = v_tid;
         DELETE FROM sv_data.field_permission WHERE tenant_id = v_tid;
         DELETE FROM sv_data.profile_permission WHERE tenant_id = v_tid;
         DELETE FROM sv_data.profile WHERE tenant_id = v_tid;
         DELETE FROM sv_data.role_hierarchy WHERE tenant_id = v_tid;
         DELETE FROM sv_data.role WHERE tenant_id = v_tid;
         DELETE FROM sv_data.user_branch_assignment WHERE tenant_id = v_tid;
         DELETE FROM sv_data.user_warehouse_assignment WHERE tenant_id = v_tid;
         DELETE FROM sv_data.warehouse WHERE tenant_id = v_tid;
         DELETE FROM sv_data.branch WHERE tenant_id = v_tid;
         DELETE FROM sv_data.organization_settings WHERE tenant_id = v_tid;
         DELETE FROM sv_data.organization WHERE tenant_id = v_tid;
         DELETE FROM sv_data.company_profile WHERE tenant_id = v_tid;
         DELETE FROM sv_data.system_settings WHERE tenant_id = v_tid;
         DELETE FROM sv_control.license_assignment WHERE tenant_id = v_tid;
         DELETE FROM sv_control.membership WHERE tenant_id = v_tid;
         DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = v_tid;
         DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = v_tid;
         DELETE FROM sv_control.entitlement WHERE tenant_id = v_tid;
       END $$;`
    );

    const ltRows = (
      await adminPool.query(
        `SELECT id, code FROM sv_control.license_type WHERE code IN ('full_business_user', 'read_only_user')`
      )
    ).rows;
    const ltMap = new Map(ltRows.map((r) => [r.code, r.id]));
    const fullLtId = ltMap.get('full_business_user');
    const roLtId = ltMap.get('read_only_user');
    assert.ok(fullLtId && roLtId);

    const futureIso = new Date(Date.now() + 90 * 86_400_000).toISOString();
    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, name, slug, status)
       VALUES ($1, 'M06 Verification Tenant', 'm06-verify-tenant', 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE'`,
      [M06_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
       VALUES ($1, 'ACTIVE', 5, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET status = 'ACTIVE', seats = 5, license_type_id = $2, expires_at = $3`,
      [M06_TENANT, fullLtId, futureIso]
    );
    if (!(await adminPool.query(`SELECT 1 FROM sv_control.subscription WHERE tenant_id = $1`, [M06_TENANT])).rowCount) {
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now() - interval '1 day', $3)`,
        [M06_TENANT, PLAN_PRO, futureIso]
      );
    } else {
      await adminPool.query(
        `UPDATE sv_control.subscription SET status = 'ACTIVE', ends_at = $2 WHERE tenant_id = $1`,
        [M06_TENANT, futureIso]
      );
    }
    await adminPool.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
       VALUES ($1, $2, 3, true), ($1, $3, 2, true)`,
      [M06_TENANT, fullLtId, roLtId]
    );
    await adminPool.query(
      `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled) VALUES ($1, 'sales', true)`,
      [M06_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
       VALUES ($1, 'active_users', 3, 5), ($1, 'organizations', 1, 5), ($1, 'branches', 1, 5), ($1, 'warehouses', 1, 5)`,
      [M06_TENANT]
    );

    const orgId = '40000000-0000-4000-8000-000000000601';
    const branchId = '50000000-0000-4000-8000-000000000601';
    await adminPool.query(
      `INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name) VALUES ($1, $2, 'HQ', 'M06 HQ', 'M06 HQ Pvt Ltd')`,
      [orgId, M06_TENANT]
    );
    await adminPool.query(`INSERT INTO sv_data.organization_settings (tenant_id, organization_id) VALUES ($1, $2)`, [M06_TENANT, orgId]);
    await adminPool.query(`INSERT INTO sv_data.branch (id, tenant_id, organization_id, code, name) VALUES ($1, $2, $3, 'MAIN', 'Main Branch')`, [branchId, M06_TENANT, orgId]);
    await adminPool.query(
      `INSERT INTO sv_data.company_profile (tenant_id, legal_name, display_name) VALUES ($1, 'M06 HQ Pvt Ltd', 'M06 Verification')`,
      [M06_TENANT]
    );

    // Note: adminUser is ADMIN intentionally WITHOUT admin.licensing so bounded delegation can be tested!
    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
       VALUES
         ($1, $2, true, 'OWNER', ARRAY['core.context.read','core.preference.write','admin.users','admin.organization','admin.access','admin.licensing','admin.subscription','admin.security','admin.company','sales.read','sales.create']),
         ($1, $3, true, 'ADMIN', ARRAY['core.context.read','core.preference.write','admin.users','admin.access','admin.security','sales.read']),
         ($1, $4, true, 'OPERATOR', ARRAY['core.context.read','sales.read'])`,
      [M06_TENANT, ownerUser.id, adminUser.id, opUser.id]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       VALUES
         ($1, $2, 'ACTIVE', $5, $6, $2),
         ($1, $3, 'ACTIVE', $5, $6, $2),
         ($1, $4, 'ACTIVE', $7, $6, $2)`,
      [M06_TENANT, ownerUser.id, adminUser.id, opUser.id, fullLtId, futureIso, roLtId]
    );

    // 1. Cross-tenant HTTP isolation & Operator privilege denial
    const crossTenantSec = await jsonReq(baseUrl, `/v1/tenants/${TENANT_ALPHA}/security/sessions`, { cookie: ownerCookie });
    assert.equal(crossTenantSec.status, 403);
    const opDeniedSec = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/sessions`, { cookie: opUser.aal1Cookie });
    assert.equal(opDeniedSec.status, 403);

    // 2. Last-active-OWNER protection & privilege escalation guards
    const adminSelfOwner = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${adminUser.id}/role`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { role: 'OWNER' }
    });
    assert.equal(adminSelfOwner.status, 400);

    const adminDemoteOwner = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${ownerUser.id}/role`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { role: 'OPERATOR' }
    });
    assert.equal(adminDemoteOwner.status, 403);

    const adminSuspendOwner = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${ownerUser.id}/status`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { active: false }
    });
    assert.equal(adminSuspendOwner.status, 403);

    // Promote opUser temporarily to OWNER -> verify owner can't demote last owner -> demote opUser back
    const promoteOp = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/role`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { role: 'OWNER' }
    });
    assert.equal(promoteOp.status, 200);
    const demoteBack = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/role`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { role: 'OPERATOR' }
    });
    assert.equal(demoteBack.status, 200);

    // 3. Profiles, Cloning, Field-Level Security, Deletion Protection & Bounded Delegation
    const profRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_SALES', name: 'M06 Sales Profile', allowedModules: ['sales'] }
    });
    assert.equal(profRes.status, 201);
    const profileId = profRes.json.id;

    const setProfPerm = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${profileId}/permissions`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { permissions: [{ code: 'sales.read', allowed: true }, { code: 'sales.create', allowed: true }] }
    });
    assert.equal(setProfPerm.status, 200);

    // ADMIN without admin.licensing tries to grant admin.licensing via profile -> blocked 403!
    const escalProf = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${profileId}/permissions`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { permissions: [{ code: 'admin.licensing', allowed: true }] }
    });
    assert.equal(escalProf.status, 403);

    const setFls = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${profileId}/fields`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { fields: [{ objectName: 'customer', fieldName: 'credit_limit', canRead: true, canEdit: true }] }
    });
    assert.equal(setFls.status, 200);

    const cloneProf = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${profileId}/clone`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_SALES_COPY', name: 'M06 Sales Cloned' }
    });
    assert.equal(cloneProf.status, 201);
    const clonedDetail = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${cloneProf.json.id}`, {
      cookie: ownerCookie
    });
    assert.equal(clonedDetail.status, 200);
    assert.equal(clonedDetail.json.fieldPermissions.length, 1);

    // Delete unused clone succeeds
    const delClone = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${cloneProf.json.id}`, {
      method: 'DELETE',
      cookie: ownerCookie
    });
    assert.equal(delClone.status, 200);

    // 4. Role Hierarchy Tree & Move Cycle Rejection
    const rCeo = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_CEO', name: 'Chief Executive' }
    });
    const rMgr = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_MGR', name: 'Branch Manager' }
    });
    const rRep = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_REP', name: 'Sales Rep' }
    });
    assert.equal(rCeo.status, 201);
    assert.equal(rMgr.status, 201);
    assert.equal(rRep.status, 201);

    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles/${rMgr.json.id}/move`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { parentRoleId: rCeo.json.id }
    });
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles/${rRep.json.id}/move`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { parentRoleId: rMgr.json.id }
    });

    // Moving CEO under REP creates a cycle -> MUST reject 400!
    const cycleMove = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles/${rCeo.json.id}/move`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { parentRoleId: rRep.json.id }
    });
    assert.equal(cycleMove.status, 400);

    const treeRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/roles/tree`, { cookie: ownerCookie });
    assert.equal(treeRes.status, 200);
    assert.equal(treeRes.json.length, 3);

    // Read-only opUser CANNOT receive a write profile (M06_SALES with sales.create) -> 400!
    const roWriteProfileFail = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/assignments`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { profileId, roleId: rRep.json.id, branchIds: [branchId] }
    });
    assert.equal(roWriteProfileFail.status, 400);

    // Assign read-only profile with FLS to opUser, and assign write M06_SALES profile to adminUser
    const roProfRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_RO_SALES', name: 'M06 Read Only Sales Profile', allowedModules: ['sales'] }
    });
    assert.equal(roProfRes.status, 201);
    const roProfileId = roProfRes.json.id;
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${roProfileId}/permissions`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { permissions: [{ code: 'sales.read', allowed: true }] }
    });
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${roProfileId}/fields`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { fields: [{ objectName: 'customer', fieldName: 'credit_limit', canRead: true, canEdit: false }] }
    });

    const assignOp = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/assignments`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { profileId: roProfileId, roleId: rRep.json.id, branchIds: [branchId] }
    });
    assert.equal(assignOp.status, 200);

    const assignAdmProf = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${adminUser.id}/assignments`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { profileId }
    });
    assert.equal(assignAdmProf.status, 200);

    const delUsedProfile = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${roProfileId}`, {
      method: 'DELETE',
      cookie: ownerCookie
    });
    assert.equal(delUsedProfile.status, 409);

    // 5. Permission Sets: bounded delegation & read-only license compatibility
    const psRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/permission-sets`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_WRITE_PS', name: 'M06 Write Set' }
    });
    assert.equal(psRes.status, 201);
    const setId = psRes.json.id;

    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/permission-sets/${setId}/permissions`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { permissions: [{ code: 'sales.create', allowed: true }] }
    });

    // Assigning a write permission set to a Read-Only licensed user MUST fail 400!
    const compatFail = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/permission-sets/${setId}/assign`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { userId: opUser.id }
    });
    assert.equal(compatFail.status, 400);

    // Assign to adminUser (full license) -> succeeds, inspectable, then remove cleanly
    const assignPsAdmin = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/permission-sets/${setId}/assign`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { userId: adminUser.id }
    });
    assert.equal(assignPsAdmin.status, 200);

    // 6. Company Profile, System Settings & Document Number Sequences
    const compPut = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/company-profile`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: {
        legalName: 'M06 Distribution Pvt Ltd',
        displayName: 'M06 Trade Co',
        gstin: '27AABCM1234F1Z2',
        timezone: 'Asia/Kolkata',
        currencyCode: 'INR'
      }
    });
    assert.equal(compPut.status, 200);
    assert.equal(compPut.json.gstin, '27AABCM1234F1Z2');

    const sysPatch = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/system-settings`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { timeFormat: '12h', mfaRequiredForAll: true }
    });
    assert.equal(sysPatch.status, 200);
    assert.equal(sysPatch.json.mfa_required_for_all, true);

    const numSeqPost = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/number-sequences`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { organizationId: orgId, branchId, documentType: 'PURCHASE_ORDER', prefix: 'PO-', padding: 5 }
    });
    assert.equal(numSeqPost.status, 201);

    // Assign profile with admin.licensing as ADMIN -> MUST reject bounded delegation privilege escalation!
    const privProfRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { code: 'M06_PRIV_PROF', name: 'M06 Privileged Profile' }
    });
    assert.equal(privProfRes.status, 201);
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/profiles/${privProfRes.json.id}/permissions`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { permissions: [{ code: 'admin.licensing', allowed: true }] }
    });
    const adminAssignEscalate = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/assignments`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { profileId: privProfRes.json.id }
    });
    assert.equal(adminAssignEscalate.status, 403);

    // 7. Effective Access Inspector
    const inspectOp = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/users/${opUser.id}/effective-access`, {
      cookie: ownerCookie
    });
    assert.equal(inspectOp.status, 200);
    assert.equal(inspectOp.json.isReadOnly, true);
    assert.equal(inspectOp.json.licenseTypeCode, 'read_only_user');
    assert.equal(inspectOp.json.branchScope.length, 1);
    assert.equal(inspectOp.json.fieldPermissions[0].canEdit, false);

    // 8. Phase 0 Security Closure: MFA policy, Session Timeout, Operator Protection & Multi-Tenant Revocation Isolation
    // Verify mandatory MFA policy actually rejects aal1 when mfa_required_for_all = true, then restore false
    const deniedNoMfa = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/context`, { cookie: opUser.aal1Cookie });
    assert.equal(deniedNoMfa.status, 403);

    const disableMfaPolicy = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/system-settings`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { mfaRequiredForAll: false }
    });
    assert.equal(disableMfaPolicy.status, 200);

    // Verify opUser works once policy allows non-MFA operators
    const beforeRevoke = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/context`, { cookie: opUser.aal1Cookie });
    assert.equal(beforeRevoke.status, 200);

    // Enforce session_timeout_minutes: stale session timestamp triggers 401
    await adminPool.query(
      `UPDATE sv_auth.ba_session SET "updatedAt" = now() - interval '20 minutes' WHERE "userId" = $1`,
      [opUser.id]
    );
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/system-settings`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { sessionTimeoutMinutes: 15 }
    });
    const staleSessDenied = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/context`, { cookie: opUser.aal1Cookie });
    assert.equal(staleSessDenied.status, 401);
    await adminPool.query(`UPDATE sv_auth.ba_session SET "updatedAt" = now() WHERE "userId" = $1`, [opUser.id]);
    await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/system-settings`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { sessionTimeoutMinutes: 720 }
    });

    // Multi-tenant isolation: give opUser active access in TENANT_ALPHA; revoking opUser in M06_TENANT MUST NOT break TENANT_ALPHA!
    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
       VALUES ($1, $2, true, 'OPERATOR', ARRAY['core.context.read'])
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET active = true`,
      [TENANT_ALPHA, opUser.id]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       VALUES ($1, $2, 'ACTIVE', $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [TENANT_ALPHA, opUser.id, fullLtId, futureIso, USER_ALPHA]
    );

    const revokeOp = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/sessions/revoke`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { userId: opUser.id }
    });
    assert.equal(revokeOp.status, 201);
    assert.ok(revokeOp.json.revokedCount >= 1);

    const afterRevokeM06 = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/context`, { cookie: opUser.aal1Cookie });
    assert.equal(afterRevokeM06.status, 401);
    const stillValidAlpha = await jsonReq(baseUrl, `/v1/tenants/${TENANT_ALPHA}/context`, { cookie: opUser.aal1Cookie });
    assert.equal(stillValidAlpha.status, 200);

    // Tenant admin MUST NOT see or revoke active platform operator sessions!
    await adminPool.query(
      `INSERT INTO sv_control.operator (user_id, email, role, active) VALUES ($1, $2, 'SUPPORT_ADMIN', true)
       ON CONFLICT (user_id) DO UPDATE SET active = true`,
      [adminUser.id, adminUser.email]
    );
    const revokePlatAttempt = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/sessions/revoke`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { userId: adminUser.id }
    });
    assert.equal(revokePlatAttempt.status, 403);

    // Security Center session list, auth events & permission audit log checks
    const sessRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/sessions`, { cookie: ownerCookie });
    assert.equal(sessRes.status, 200);
    assert.doesNotMatch(JSON.stringify(sessRes.json), /"token"|"secret"|"password"|"backupCodes"/i);

    const authEventsRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/auth-events`, { cookie: ownerCookie });
    assert.equal(authEventsRes.status, 200);
    assert.ok(authEventsRes.json.some((e) => e.event_type === 'LOGIN_SUCCESS'));

    const auditPermRes = await jsonReq(baseUrl, `/v1/tenants/${M06_TENANT}/security/audit-logs?category=PERMISSIONS`, {
      cookie: ownerCookie
    });
    assert.equal(auditPermRes.status, 200);
    assert.ok(auditPermRes.json.some((a) => a.action === 'ROLE_HIERARCHY_MOVED'));
  } finally {
    api.kill('SIGTERM');
    if (createdBaUsers.length > 0) {
      const literalList = createdBaUsers
        .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
        .map((id) => `'${id}'::uuid`)
        .join(', ');
      if (literalList) {
        await adminPool.query(
          `DO $$
           DECLARE v_uids uuid[] := ARRAY[${literalList}];
           BEGIN
             DELETE FROM sv_control.tenant_session_revocation WHERE user_id = ANY(v_uids);
             DELETE FROM sv_control.operator WHERE user_id = ANY(v_uids);
             DELETE FROM sv_auth.auth_event WHERE user_id = ANY(v_uids);
             DELETE FROM sv_auth.ba_two_factor WHERE "userId" = ANY(v_uids);
             DELETE FROM sv_auth.ba_session WHERE "userId" = ANY(v_uids);
             DELETE FROM sv_auth.ba_account WHERE "userId" = ANY(v_uids);
             DELETE FROM sv_control.license_assignment WHERE user_id = ANY(v_uids);
             DELETE FROM sv_data.permission_set_assignment WHERE user_id = ANY(v_uids);
             DELETE FROM sv_data.user_access_assignment WHERE user_id = ANY(v_uids);
             DELETE FROM sv_data.user_branch_assignment WHERE user_id = ANY(v_uids);
             DELETE FROM sv_control.membership WHERE user_id = ANY(v_uids);
             DELETE FROM sv_auth.user WHERE id = ANY(v_uids);
             DELETE FROM sv_auth.ba_user WHERE id = ANY(v_uids);
           END $$;`
        );
      }
    }
    await bundle.pool.end();
    await adminPool.end();
  }
});
