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
const USER_ALPHA = '30000000-0000-4000-8000-000000000001';
const PLAN_STARTER = '10000000-0000-4000-8000-000000000001';
const PLAN_PRO = '10000000-0000-4000-8000-000000000002';
const TEST_TENANT = '20000000-0000-4000-8000-000000000501';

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
  return { status: res.status, json, headers: res.headers };
}

async function createBaUserWithSession(
  bundle,
  baseUrl,
  origin,
  email,
  password,
  enableMfa,
  beforeSignIn
) {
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

  if (beforeSignIn) {
    await beforeSignIn(created.id);
  }

  const s1 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password })
  });
  assert.equal(s1.status, 200);
  const aal1Cookie = s1.headers.get('set-cookie').split(';')[0];

  let secret = null;
  if (enableMfa) {
    const enableRes = await fetch(`${baseUrl}/api/auth/two-factor/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: aal1Cookie },
      body: JSON.stringify({ password })
    });
    assert.equal(enableRes.status, 200);
    const { totpURI } = await enableRes.json();
    secret = new URL(totpURI).searchParams.get('secret');
  }

  const verifyTotp = async () => {
    assert.ok(secret, 'TOTP must be enabled before verification');
    const verifyRes = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: aal1Cookie },
      body: JSON.stringify({ code: generateTotp(secret) })
    });
    assert.equal(verifyRes.status, 200);
    return verifyRes.headers.get('set-cookie')?.split(';')[0] ?? aal1Cookie;
  };

  return { id: created.id, aal1Cookie, aal2Cookie: null, verifyTotp };
}

test('live PostgreSQL: restricted roles & audit/commercial history immutability enforcement', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  const platformPool = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });

  try {
    // 1. sv_tenant_api cannot modify subscription, license, or tenant_license_allocation
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`UPDATE sv_control.subscription SET status = 'ACTIVE' WHERE tenant_id = $1`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(`UPDATE sv_control.license SET seats = 999 WHERE tenant_id = $1`, [TENANT_ALPHA])
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(
            `UPDATE sv_control.tenant_license_allocation SET allocated_seats = 999 WHERE tenant_id = $1`,
            [TENANT_ALPHA]
          )
        ),
      (err) => err.code === '42501'
    );

    // 2. sv_tenant_api cannot forge license_history with another actor or commercial CAPACITY_ADJUSTED action
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(
            `INSERT INTO sv_control.license_history (tenant_id, user_id, action, actor, reason)
             VALUES ($1, $2, 'CAPACITY_ADJUSTED', $2, 'forged')`,
            [TENANT_ALPHA, USER_ALPHA]
          )
        ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(
            `INSERT INTO sv_control.license_history (tenant_id, user_id, action, actor, reason)
             VALUES ($1, $2, 'ASSIGNED', $3, 'spoofed actor')`,
            [TENANT_ALPHA, USER_ALPHA, '30000000-0000-4000-8000-000000000002']
          )
        ),
      (err) => err.code === '42501'
    );

    // Ensure TEST_TENANT + at least 1 row exist in audit/license_history/subscription_history so FOR EACH ROW triggers fire
    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, name, slug, status)
       VALUES ($1, 'M05.1 Verification Tenant', 'm051-verify-tenant', 'ACTIVE')
       ON CONFLICT (id) DO NOTHING`,
      [TEST_TENANT]
    );
    const ensureSub = (
      await adminPool.query(`SELECT id FROM sv_control.subscription WHERE tenant_id = $1 LIMIT 1`, [TEST_TENANT])
    ).rows[0] ?? (
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now(), now() + interval '30 days')
         RETURNING id`,
        [TEST_TENANT, PLAN_STARTER]
      )
    ).rows[0];
    if (!(await adminPool.query(`SELECT 1 FROM sv_control.license_history LIMIT 1`)).rowCount) {
      await adminPool.query(
        `INSERT INTO sv_control.license_history (tenant_id, action, actor, reason)
         VALUES ($1, 'CAPACITY_ADJUSTED', $2, 'M05.1 immutability seed')`,
        [TEST_TENANT, USER_ALPHA]
      );
    }
    if (!(await adminPool.query(`SELECT 1 FROM sv_control.subscription_history LIMIT 1`)).rowCount) {
      await adminPool.query(
        `INSERT INTO sv_control.subscription_history (tenant_id, subscription_id, action, new_status, actor, reason)
         VALUES ($1, $2, 'CREATED', 'ACTIVE', $3, 'M05.1 immutability seed')`,
        [TEST_TENANT, ensureSub.id, USER_ALPHA]
      );
    }
    if (!(await adminPool.query(`SELECT 1 FROM sv_control.audit LIMIT 1`)).rowCount) {
      await adminPool.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, reason)
         VALUES ($1, $2, 'IMMUTABILITY_CHECK', 'M05.1 immutability seed')`,
        [TEST_TENANT, USER_ALPHA]
      );
    }

    // 3. Audit & commercial history mutation rejected for BOTH sv_platform_api (privilege 42501)
    // AND table owner neondb_owner (trigger 42501)
    for (const pool of [platformPool, adminPool]) {
      await assert.rejects(
        () => pool.query(`UPDATE sv_control.license_history SET reason = 'tampered'`),
        (err) => err.code === '42501'
      );
      await assert.rejects(
        () => pool.query(`DELETE FROM sv_control.license_history`),
        (err) => err.code === '42501'
      );
      await assert.rejects(
        () => pool.query(`UPDATE sv_control.subscription_history SET reason = 'tampered'`),
        (err) => err.code === '42501'
      );
      await assert.rejects(
        () => pool.query(`DELETE FROM sv_control.subscription_history`),
        (err) => err.code === '42501'
      );
      await assert.rejects(
        () => pool.query(`UPDATE sv_control.audit SET reason = 'tampered'`),
        (err) => err.code === '42501'
      );
    }

    // 4. Cross-tenant insert blocked by RLS (42501)
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_ALPHA, (c) =>
          c.query(
            `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, assigned_by)
             VALUES ($1, $2, 'ACTIVE', $3)`,
            [TENANT_BETA, USER_ALPHA, USER_ALPHA]
          )
        ),
      (err) => err.code === '42501'
    );
  } finally {
    await Promise.all([tenantPool.end(), platformPool.end(), adminPool.end()]);
  }
});

test('live API + Neon: M05.1 concurrency, license types, subscription lifecycle, quotas, MFA & isolation', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle);

  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const port = 3111;
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = spawn(process.execPath, ['--env-file-if-exists=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: String(port), BETTER_AUTH_URL: baseUrl }
  });

  const createdBaUsers = [];
  const tempOrgUserIds = [];
  let customLicenseTypeId = null;

  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);

    // Create 3 authenticated identities: Platform SUPER_ADMIN (aal2), Tenant OWNER (aal2), Tenant OPERATOR (read-only tests)
    const platPass = randomBytes(16).toString('base64url');
    const tenantAdminPass = randomBytes(16).toString('base64url');
    const tenantOpPass = randomBytes(16).toString('base64url');
    const platEmail = `m051-plat-${randomBytes(4).toString('hex')}@demo.invalid`;
    const adminEmail = `m051-adm-${randomBytes(4).toString('hex')}@demo.invalid`;
    const opEmail = `m051-op-${randomBytes(4).toString('hex')}@demo.invalid`;

    const platUser = await createBaUserWithSession(
      bundle,
      baseUrl,
      'http://127.0.0.1:5174',
      platEmail,
      platPass,
      true,
      async (uid) => {
        await adminPool.query(
          `INSERT INTO sv_control.operator (user_id, email, role, active) VALUES ($1, $2, 'SUPER_ADMIN', true)`,
          [uid, platEmail]
        );
      }
    );
    const adminUser = await createBaUserWithSession(
      bundle,
      baseUrl,
      'http://127.0.0.1:5173',
      adminEmail,
      tenantAdminPass,
      true
    );
    const opUser = await createBaUserWithSession(
      bundle,
      baseUrl,
      'http://127.0.0.1:5173',
      opEmail,
      tenantOpPass,
      false
    );
    createdBaUsers.push(platUser.id, adminUser.id, opUser.id);

    // Resolve license type IDs
    const ltRows = (
      await adminPool.query(
        `SELECT id, code FROM sv_control.license_type WHERE code IN ('full_business_user', 'sales_user', 'read_only_user')`
      )
    ).rows;
    const ltMap = new Map(ltRows.map((r) => [r.code, r.id]));
    const fullLtId = ltMap.get('full_business_user');
    const salesLtId = ltMap.get('sales_user');
    const roLtId = ltMap.get('read_only_user');
    assert.ok(fullLtId && salesLtId && roLtId);

    // Reset deterministic verification tenant TEST_TENANT cleanly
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

    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, name, slug, status)
       VALUES ($1, 'M05.1 Verification Tenant', 'm051-verify-tenant', 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', updated_at = now()`,
      [TEST_TENANT]
    );
    const futureIso = new Date(Date.now() + 90 * 86_400_000).toISOString();
    await adminPool.query(
      `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
       VALUES ($1, 'ACTIVE', 2, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET status = 'ACTIVE', seats = 2, license_type_id = $2, expires_at = $3`,
      [TEST_TENANT, fullLtId, futureIso]
    );
    await adminPool.query(
      `DELETE FROM sv_control.subscription WHERE tenant_id = $1 AND id NOT IN (SELECT subscription_id FROM sv_control.subscription_history WHERE tenant_id = $1)`,
      [TEST_TENANT]
    );
    const existingSub = (
      await adminPool.query(`SELECT id FROM sv_control.subscription WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`, [TEST_TENANT])
    ).rows[0];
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

    // Seed org & initial quota (2 seats total; 1 allocated to admin -> EXACTLY 1 seat available for final-seat concurrency test)
    const testOrgId = '40000000-0000-4000-8000-000000000501';
    await adminPool.query(
      `INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name)
       VALUES ($1, $2, 'M051_ORG', 'M05.1 Verification Org', 'M05.1 LLC')`,
      [testOrgId, TEST_TENANT]
    );
    await adminPool.query(
      `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled) VALUES ($1, 'sales', true)`,
      [TEST_TENANT]
    );
    // Allocate full_business_user (2 seats) + read_only_user (2 seats), intentionally NOT sales_user
    await adminPool.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
       VALUES ($1, $2, 2, true), ($1, $3, 2, true)`,
      [TEST_TENANT, fullLtId, roLtId]
    );

    // Add 3 non-login candidate users for concurrency/transfer tests
    const candA = '30000000-0000-4000-8000-000000000511';
    const candB = '30000000-0000-4000-8000-000000000512';
    const candC = '30000000-0000-4000-8000-000000000513';
    tempOrgUserIds.push(candA, candB, candC);
    for (const [uid, em] of [
      [candA, `canda-${randomBytes(3).toString('hex')}@demo.invalid`],
      [candB, `candb-${randomBytes(3).toString('hex')}@demo.invalid`],
      [candC, `candc-${randomBytes(3).toString('hex')}@demo.invalid`]
    ]) {
      await adminPool.query(
        `INSERT INTO sv_auth.user (id, email, display_name, status) VALUES ($1, $2, 'Candidate', 'ACTIVE')
         ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE'`,
        [uid, em]
      );
    }

    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
       VALUES
         ($1, $2, true, 'OWNER', ARRAY['core.context.read','core.preference.write','admin.users','admin.organization','admin.access','admin.licensing','admin.subscription','sales.read','sales.create']),
         ($1, $3, true, 'OPERATOR', ARRAY['core.context.read','core.preference.write','sales.read','sales.create']),
         ($1, $4, true, 'OPERATOR', ARRAY['core.context.read','sales.read']),
         ($1, $5, true, 'OPERATOR', ARRAY['core.context.read','sales.read']),
         ($1, $6, true, 'OPERATOR', ARRAY['core.context.read','sales.read'])`,
      [TEST_TENANT, adminUser.id, opUser.id, candA, candB, candC]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       VALUES ($1, $2, 'ACTIVE', $3, $4, $2)`,
      [TEST_TENANT, adminUser.id, fullLtId, futureIso]
    );
    // Quotas: 1 active user used of 2; 1 branch limit = 1 (so 1 concurrent branch creation test succeeds, 1 fails)
    await adminPool.query(
      `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
       VALUES ($1, 'active_users', 1, 2), ($1, 'organizations', 1, 3), ($1, 'branches', 0, 1), ($1, 'warehouses', 0, 10)`,
      [TEST_TENANT]
    );

    // -------------------------------------------------------------------------
    // A. MFA Enforcement (aal1 rejected 403, then verify TOTP -> aal2 allowed)
    // -------------------------------------------------------------------------
    const platAal1Denied = await jsonReq(baseUrl, '/v1/platform/subscriptions', {
      cookie: platUser.aal1Cookie
    });
    assert.equal(platAal1Denied.status, 403);

    const tenantAal1Denied = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
      method: 'POST',
      cookie: adminUser.aal1Cookie,
      body: { userId: candA, licenseTypeId: fullLtId }
    });
    assert.equal(tenantAal1Denied.status, 403);
    assert.match(tenantAal1Denied.json.message, /MFA \(aal2\)/i);

    platUser.aal2Cookie = await platUser.verifyTotp();
    adminUser.aal2Cookie = await adminUser.verifyTotp();

    // -------------------------------------------------------------------------
    // B. Real Final-Seat Concurrency Test via actual API endpoints
    // -------------------------------------------------------------------------
    const histBefore = (
      await adminPool.query(
        `SELECT count(*)::int AS n FROM sv_control.license_history WHERE tenant_id = $1 AND action = 'ASSIGNED'`,
        [TEST_TENANT]
      )
    ).rows[0].n;

    const [assignA, assignB] = await Promise.all([
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { userId: candA, licenseTypeId: fullLtId, reason: 'Concurrent race A' }
      }),
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { userId: candB, licenseTypeId: fullLtId, reason: 'Concurrent race B' }
      })
    ]);

    const successes = [assignA, assignB].filter((r) => r.status >= 200 && r.status < 300);
    const conflicts = [assignA, assignB].filter((r) => r.status === 409);
    assert.equal(successes.length, 1, `Expected 1 success, got ${JSON.stringify([assignA, assignB])}`);
    assert.equal(conflicts.length, 1, `Expected 1 409 conflict, got ${JSON.stringify([assignA, assignB])}`);
    assert.match(conflicts[0].json.message, /capacity exhausted|quota exceeded/i);

    const winnerId = assignA.status < 300 ? candA : candB;
    const loserId = assignA.status < 300 ? candB : candA;

    const finalCap = (
      await adminPool.query(
        `SELECT
           (SELECT count(*)::int FROM sv_control.license_assignment WHERE tenant_id = $1 AND status = 'ACTIVE') AS active_seats,
           (SELECT used_count::int FROM sv_control.tenant_quota_usage WHERE tenant_id = $1 AND metric_code = 'active_users') AS quota_used,
           (SELECT count(*)::int FROM sv_control.license_history WHERE tenant_id = $1 AND action = 'ASSIGNED') AS assigned_hist`,
        [TEST_TENANT]
      )
    ).rows[0];
    assert.equal(finalCap.active_seats, 2);
    assert.equal(finalCap.quota_used, 2);
    assert.equal(finalCap.assigned_hist, histBefore + 1);

    // -------------------------------------------------------------------------
    // C. Capacity Overflow + Concurrent Transfer + Concurrent Revocation
    // -------------------------------------------------------------------------
    const overflowAttempt = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { userId: candC, licenseTypeId: fullLtId }
    });
    assert.equal(overflowAttempt.status, 409);

    // Cross-tenant transfer rejection (destination belongs to TENANT_BETA, not TEST_TENANT)
    const crossTenantTransfer = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/transfer`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { fromUserId: winnerId, toUserId: '30000000-0000-4000-8000-000000000003' }
    });
    assert.equal(crossTenantTransfer.status, 403);
    assert.match(crossTenantTransfer.json.message, /active membership in this tenant/i);

    // Simultaneous transfer race on the same source user
    const [tx1, tx2] = await Promise.all([
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/transfer`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { fromUserId: winnerId, toUserId: loserId }
      }),
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/transfer`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { fromUserId: winnerId, toUserId: candC }
      })
    ]);
    assert.equal([tx1, tx2].filter((r) => r.status >= 200 && r.status < 300).length, 1);
    assert.equal([tx1, tx2].filter((r) => r.status === 400).length, 1);
    const holderAfterTransfer = tx1.status < 300 ? loserId : candC;

    // Simultaneous revocation race
    const [rev1, rev2] = await Promise.all([
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/revoke`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { userId: holderAfterTransfer, reason: 'Concurrent revoke 1' }
      }),
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/revoke`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { userId: holderAfterTransfer, reason: 'Concurrent revoke 2' }
      })
    ]);
    assert.equal([rev1, rev2].filter((r) => r.status >= 200 && r.status < 300).length, 1);
    assert.equal([rev1, rev2].filter((r) => r.status === 400).length, 1);

    // -------------------------------------------------------------------------
    // D. Concurrent Atomic Quota Consumption (Branches limit = 1)
    // -------------------------------------------------------------------------
    const [br1, br2] = await Promise.all([
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/branches`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { organizationId: testOrgId, code: 'BR_RACE_1', name: 'Branch Race 1' }
      }),
      jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/branches`, {
        method: 'POST',
        cookie: adminUser.aal2Cookie,
        body: { organizationId: testOrgId, code: 'BR_RACE_2', name: 'Branch Race 2' }
      })
    ]);
    assert.equal([br1, br2].filter((r) => r.status >= 200 && r.status < 300).length, 1);
    assert.equal([br1, br2].filter((r) => r.status === 409).length, 1);

    // -------------------------------------------------------------------------
    // E. License Type Enforcement: Unallocated, Inactive, Read-Only & Channel
    // -------------------------------------------------------------------------
    // Unallocated license type (sales_user was NOT allocated to TEST_TENANT)
    const unallocRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { userId: opUser.id, licenseTypeId: salesLtId }
    });
    assert.equal(unallocRes.status, 403);
    assert.match(unallocRes.json.message, /not allocated/i);

    // Create custom license type & deactivate it -> reject assignment + reject active holder
    const customLtRes = await jsonReq(baseUrl, '/v1/platform/license-types', {
      method: 'POST',
      cookie: platUser.aal2Cookie,
      body: {
        code: `m051_tmp_${randomBytes(3).toString('hex')}`,
        name: 'Temp M051 Type',
        allowedModules: ['sales_orders'],
        maxPermissions: 50,
        userCapacity: 5,
        apiAccess: false,
        desktopAccess: true,
        mobileAccess: false,
        isReadOnly: false
      }
    });
    assert.equal(customLtRes.status, 201);
    customLicenseTypeId = customLtRes.json.id;

    // Assign read_only_user to opUser -> READ allowed, WRITE rejected, API channel rejected even with x-sv-client-channel: WEB
    const assignRo = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { userId: opUser.id, licenseTypeId: roLtId, reason: 'Read-only test' }
    });
    assert.equal(assignRo.status, 201);

    const roContext = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, {
      cookie: opUser.aal1Cookie
    });
    assert.equal(roContext.status, 200);

    const roWritePref = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/preference`, {
      method: 'PATCH',
      cookie: opUser.aal1Cookie,
      headers: { 'x-sv-client-channel': 'WEB' },
      body: { uiMode: 'MODERN' }
    });
    assert.equal(roWritePref.status, 403);
    assert.match(roWritePref.json.message, /Read-only license prohibits write/i);

    const apiChannelDenied = await jsonReq(
      baseUrl,
      `/v1/tenants/${TEST_TENANT}/sales/access?channel=API`,
      { cookie: opUser.aal1Cookie }
    );
    assert.equal(apiChannelDenied.status, 403);

    // Inactive license type rejection: point opUser to customLicenseTypeId, then deactivate it
    await adminPool.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
       VALUES ($1, $2, 2, true) ON CONFLICT DO NOTHING`,
      [TEST_TENANT, customLicenseTypeId]
    );
    await adminPool.query(
      `UPDATE sv_control.license_assignment SET license_type_id = $3
       WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [TEST_TENANT, opUser.id, customLicenseTypeId]
    );
    const deactLt = await jsonReq(baseUrl, `/v1/platform/license-types/${customLicenseTypeId}`, {
      method: 'PATCH',
      cookie: platUser.aal2Cookie,
      body: { active: false }
    });
    assert.equal(deactLt.status, 200);

    const inactiveLtUse = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, {
      cookie: opUser.aal1Cookie
    });
    assert.equal(inactiveLtUse.status, 403);
    assert.match(inactiveLtUse.json.message, /license type is inactive/i);

    // -------------------------------------------------------------------------
    // F. Revoked & Expired User License Denial (existing authenticated session blocked!)
    // -------------------------------------------------------------------------
    await adminPool.query(
      `UPDATE sv_control.license_assignment SET license_type_id = $3
       WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [TEST_TENANT, opUser.id, fullLtId]
    );
    const opBeforeRevoke = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, {
      cookie: opUser.aal1Cookie
    });
    assert.equal(opBeforeRevoke.status, 200);

    // Set expired timestamp -> existing session denied immediately
    await adminPool.query(
      `UPDATE sv_control.license_assignment SET expires_at = now() - interval '1 hour'
       WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [TEST_TENANT, opUser.id]
    );
    const expiredUserLic = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, {
      cookie: opUser.aal1Cookie
    });
    assert.equal(expiredUserLic.status, 403);
    assert.match(expiredUserLic.json.message, /Active non-expired user license assignment required/i);

    await adminPool.query(
      `UPDATE sv_control.license_assignment SET expires_at = $3
       WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [TEST_TENANT, opUser.id, futureIso]
    );
    // Revoke opUser's license -> existing session immediately denied
    const revOp = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/revoke`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { userId: opUser.id, reason: 'Revocation blocks active session' }
    });
    assert.equal(revOp.status, 201);

    const revokedOpCtx = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/context`, {
      cookie: opUser.aal1Cookie
    });
    assert.equal(revokedOpCtx.status, 403);

    // With seat capacity available (1/2 used), assigning inactive license type is rejected 400
    const assignInactiveLt = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/licenses/assign`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { userId: candA, licenseTypeId: customLicenseTypeId }
    });
    assert.equal(assignInactiveLt.status, 400);
    assert.match(assignInactiveLt.json.message, /does not exist or is inactive/i);

    // -------------------------------------------------------------------------
    // G. Subscription Downgrade Reconciliation + Lifecycle Transitions + Recovery
    // -------------------------------------------------------------------------
    // Downgrade from Pro to Starter (max_seats = 5). Expand seats & assign 2nd? Test incompatible orgs > 1 or branches > 2!
    // Give tenant 6 active licenses or 2 orgs on Pro, verify incompatible downgrade returns 409 and does NOT silently revoke licenses!
    await adminPool.query(`UPDATE sv_control.license SET seats = 10 WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(
      `UPDATE sv_control.tenant_quota_usage SET used_count = 2 WHERE tenant_id = $1 AND metric_code = 'organizations'`,
      [TEST_TENANT]
    );
    const blockedDowngrade = await jsonReq(
      baseUrl,
      `/v1/platform/subscriptions/${TEST_TENANT}/change-plan`,
      {
        method: 'POST',
        cookie: platUser.aal2Cookie,
        body: { planId: PLAN_STARTER, reason: 'Downgrade before reconciliation' }
      }
    );
    assert.equal(blockedDowngrade.status, 409);
    assert.match(blockedDowngrade.json.message, /Incompatible downgrade/i);

    // Verify admin's active license was NEVER silently revoked
    const stillActive = (
      await adminPool.query(
        `SELECT count(*)::int AS n FROM sv_control.license_assignment WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [TEST_TENANT, adminUser.id]
      )
    ).rows[0].n;
    assert.equal(stillActive, 1);

    // Reconcile organizations usage back to 1 -> downgrade succeeds + reconciles quota & plan features
    await adminPool.query(
      `UPDATE sv_control.tenant_quota_usage SET used_count = 1 WHERE tenant_id = $1 AND metric_code = 'organizations'`,
      [TEST_TENANT]
    );
    const okDowngrade = await jsonReq(
      baseUrl,
      `/v1/platform/subscriptions/${TEST_TENANT}/change-plan`,
      {
        method: 'POST',
        cookie: platUser.aal2Cookie,
        body: { planId: PLAN_STARTER, reason: 'Downgrade after explicit reconciliation' }
      }
    );
    assert.equal(okDowngrade.status, 201);

    // Active TRIAL + expired TRIAL enforcement before transition to GRACE_PERIOD
    await adminPool.query(
      `UPDATE sv_control.subscription SET status = 'TRIAL', ends_at = now() + interval '7 days' WHERE tenant_id = $1`,
      [TEST_TENANT]
    );
    const activeTrialRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(activeTrialRes.status, 200);

    await adminPool.query(
      `UPDATE sv_control.subscription SET ends_at = now() - interval '1 minute' WHERE tenant_id = $1`,
      [TEST_TENANT]
    );
    const expiredTrialRes = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(expiredTrialRes.status, 403);

    await adminPool.query(
      `UPDATE sv_control.subscription SET status = 'ACTIVE', ends_at = $2 WHERE tenant_id = $1`,
      [TEST_TENANT, futureIso]
    );

    // Grace Period (valid -> 200, expired grace_ends_at -> 403) -> Expired -> Renewed -> Suspended
    const graceEnd = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const enterGrace = await jsonReq(baseUrl, `/v1/platform/subscriptions/${TEST_TENANT}/status`, {
      method: 'PATCH',
      cookie: platUser.aal2Cookie,
      body: { status: 'GRACE_PERIOD', graceEndsAt: graceEnd, reason: 'Grace period test' }
    });
    assert.equal(enterGrace.status, 200);
    const duringGrace = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(duringGrace.status, 200);

    await adminPool.query(
      `UPDATE sv_control.subscription SET grace_ends_at = now() - interval '1 minute' WHERE tenant_id = $1`,
      [TEST_TENANT]
    );
    const afterGraceExpired = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(afterGraceExpired.status, 403);

    // Expire subscription -> normal reads denied 403, BUT narrow recovery endpoint (POST upgrade-requests) allowed for MFA admin
    const expireSub = await jsonReq(baseUrl, `/v1/platform/subscriptions/${TEST_TENANT}/status`, {
      method: 'PATCH',
      cookie: platUser.aal2Cookie,
      body: { status: 'EXPIRED', reason: 'Expiration enforcement test' }
    });
    assert.equal(expireSub.status, 200);

    const deniedWhenExpired = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(deniedWhenExpired.status, 403);

    const recoveryReq = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/upgrade-requests`, {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      body: { targetPlanId: PLAN_PRO, requestedSeats: 10, notes: 'Subscription renewal recovery' }
    });
    assert.equal(recoveryReq.status, 201);

    // Renew subscription -> access restored
    const renewRes = await jsonReq(baseUrl, `/v1/platform/subscriptions/${TEST_TENANT}/renew`, {
      method: 'POST',
      cookie: platUser.aal2Cookie,
      body: { endsAt: futureIso, reason: 'Subscription renewed after payment' }
    });
    assert.equal(renewRes.status, 201);

    // Suspend subscription -> access denied 403
    const suspendSub = await jsonReq(baseUrl, `/v1/platform/subscriptions/${TEST_TENANT}/status`, {
      method: 'PATCH',
      cookie: platUser.aal2Cookie,
      body: { status: 'SUSPENDED', reason: 'Suspension blocks tenant operations' }
    });
    assert.equal(suspendSub.status, 200);
    const deniedWhenSuspended = await jsonReq(baseUrl, `/v1/tenants/${TEST_TENANT}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(deniedWhenSuspended.status, 403);

    // Tenant isolation: admin of TEST_TENANT cannot access TENANT_ALPHA via API
    const crossTenantApi = await jsonReq(baseUrl, `/v1/tenants/${TENANT_ALPHA}/organizations`, {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(crossTenantApi.status, 403);

    // Session revocation invalidates session immediately -> 401
    const revSess = await jsonReq(baseUrl, '/api/auth/revoke-sessions', {
      method: 'POST',
      cookie: adminUser.aal2Cookie,
      headers: { Origin: 'http://127.0.0.1:5173' },
      body: {}
    });
    assert.equal(revSess.status, 200);
    const afterSessRevoke = await jsonReq(baseUrl, '/v1/tenants', {
      cookie: adminUser.aal2Cookie
    });
    assert.equal(afterSessRevoke.status, 401);
  } finally {
    api.kill();
    await adminPool.query(`DELETE FROM sv_data.user_preference WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.warehouse WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization_settings WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.upgrade_request WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [TEST_TENANT]);
    await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [TEST_TENANT]);
    if (customLicenseTypeId) {
      await adminPool.query(
        `DELETE FROM sv_control.license_type WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM sv_control.license_history WHERE license_type_id = $1)`,
        [customLicenseTypeId]
      );
    }
    for (const uid of createdBaUsers) {
      await adminPool.query(`DELETE FROM sv_control.operator WHERE user_id = $1`, [uid]);
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uid]);
    }
    for (const uid of tempOrgUserIds) {
      await adminPool.query(`DELETE FROM sv_auth.user WHERE id = $1`, [uid]);
    }
    await adminPool.end();
    await bundle.pool.end();
  }
});
