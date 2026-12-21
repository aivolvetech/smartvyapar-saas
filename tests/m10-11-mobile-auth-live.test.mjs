import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';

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
  : 'BLOCKED: Live PostgreSQL and Better Auth credentials not configured locally';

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
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function waitForUrl(url, retries = 90) {
  for (let i = 0; i < retries; i += 1) {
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

async function apiReq(baseUrl, path, { method = 'GET', bearerToken, cookie, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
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

test('M10.11 live: native mobile bearer auth, TOTP aal2, expiry/logout/revocation, mobile license, cross-tenant & warehouse scope', { skip: skipReason }, async () => {
  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const apiPort = 3390 + Math.floor(Math.random() * 100);
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const clientOrigin = 'http://127.0.0.1:5173';

  let apiLogs = '';
  const apiProc = spawn('node', ['apps/api/dist/main.js'], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(apiPort),
      HOST: '127.0.0.1',
      BETTER_AUTH_URL: baseUrl,
      CLIENT_WEB_ORIGIN: clientOrigin,
      PLATFORM_ADMIN_ORIGIN: 'http://127.0.0.1:5174'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  apiProc.stdout.on('data', (chunk) => {
    apiLogs += chunk.toString('utf8');
  });
  apiProc.stderr.on('data', (chunk) => {
    apiLogs += chunk.toString('utf8');
  });

  const createdBaUsers = [];
  const createdTenantIds = [];
  const createdLicenseTypeIds = [];
  const observedTokens = [];
  let authBundle = null;

  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);

    const env = parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl });
    authBundle = createBetterAuthInstance(env);
    assert.ok(authBundle);
    const baCtx = await authBundle.auth.$context;

    // Seed two isolated tenants, orgs, branches, warehouses, and license types
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    createdTenantIds.push(tenantA, tenantB);

    const orgA = randomUUID();
    const branchA = randomUUID();
    const branchB = randomUUID();
    const whA = randomUUID();
    const whB = randomUUID();

    await adminPool.query(
      `INSERT INTO sv_control.tenant (id, slug, name, status)
       VALUES ($1, $2, 'Mobile Tenant A', 'ACTIVE'), ($3, $4, 'Mobile Tenant B', 'ACTIVE')`,
      [tenantA, `mob-a-${tenantA.slice(0, 8)}`, tenantB, `mob-b-${tenantB.slice(0, 8)}`]
    );

    const fullLt = (
      await adminPool.query(
        `SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`
      )
    ).rows[0];
    assert.ok(fullLt);

    const noMobileLtId = randomUUID();
    createdLicenseTypeIds.push(noMobileLtId);
    await adminPool.query(
      `INSERT INTO sv_control.license_type
         (id, code, name, description, allowed_modules, max_permissions, default_validity_days, user_capacity, api_access, desktop_access, mobile_access, active)
       VALUES ($1, $2, 'Web Only Test', 'Blocks mobile channel', ARRAY['inventory'], 50, 365, 100, false, true, false, true)`,
      [noMobileLtId, `web_only_${noMobileLtId.slice(0, 8)}`]
    );

    const plan = (await adminPool.query(`SELECT id FROM sv_control.subscription_plan WHERE active = true LIMIT 1`)).rows[0];
    assert.ok(plan);

    for (const tid of [tenantA, tenantB]) {
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now(), now() + interval '1 year')`,
        [tid, plan.id]
      );
      await adminPool.query(
        `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
         VALUES ($1, 'ACTIVE', 10, $2, now() + interval '1 year')`,
        [tid, fullLt.id]
      );
      await adminPool.query(
        `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
         VALUES ($1, 'inventory', true)
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [tid]
      );
    }

    await adminPool.query(
      `INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name, active)
       VALUES ($1, $2, 'ORG_A', 'Org A', 'Org A Pvt Ltd', true)`,
      [orgA, tenantA]
    );
    await adminPool.query(
      `INSERT INTO sv_data.branch (id, tenant_id, organization_id, code, name, active)
       VALUES ($1, $2, $3, 'BR_A', 'Branch A', true), ($4, $2, $3, 'BR_B', 'Branch B', true)`,
      [branchA, tenantA, orgA, branchB]
    );
    await adminPool.query(
      `INSERT INTO sv_data.warehouse (id, tenant_id, organization_id, branch_id, code, name, active)
       VALUES ($1, $2, $3, $4, 'WH_A', 'Warehouse A', true), ($5, $2, $3, $6, 'WH_B', 'Warehouse B', true)`,
      [whA, tenantA, orgA, branchA, whB, branchB]
    );

    // Create Mobile OWNER user in Tenant A
    const ownerEmail = `mob-owner-${randomBytes(4).toString('hex')}@acme.invalid`;
    const ownerPass = `MobOwner!${randomBytes(6).toString('hex')}`;
    const ownerBa = await baCtx.internalAdapter.createUser({
      email: ownerEmail,
      name: 'Mobile Owner',
      emailVerified: true
    });
    createdBaUsers.push(ownerBa.id);
    await baCtx.internalAdapter.linkAccount({
      userId: ownerBa.id,
      providerId: 'credential',
      accountId: ownerBa.id,
      password: await baCtx.password.hash(ownerPass)
    });
    await adminPool.query(
      `INSERT INTO sv_auth."user" (id, email, display_name, status, mfa_enabled)
       VALUES ($1, $2, 'Mobile Owner', 'ACTIVE', false)`,
      [ownerBa.id, ownerEmail]
    );
    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
       VALUES ($1, $2, true, 'OWNER', ARRAY['core.context.read', 'admin.users', 'admin.security', 'inventory.read'])`,
      [tenantA, ownerBa.id]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       VALUES ($1, $2, 'ACTIVE', $3, now() + interval '1 year', $2)`,
      [tenantA, ownerBa.id, fullLt.id]
    );

    // 1. Native sign-in: capture bearer token from set-auth-token WITHOUT cookies
    const signIn1 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    });
    assert.equal(signIn1.status, 200);
    let bearerToken = signIn1.headers.get('set-auth-token');
    assert.ok(bearerToken && bearerToken.length >= 16, 'Better Auth bearer() plugin must issue set-auth-token');
    observedTokens.push(bearerToken);

    // 2. Authenticate protected API endpoint without browser cookies + MOBILE channel
    const tenantsRes = await apiReq(baseUrl, '/v1/tenants', {
      bearerToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(tenantsRes.status, 200);
    assert.ok(tenantsRes.json.some((t) => t.id === tenantA));

    const ctxRes = await apiReq(baseUrl, `/v1/tenants/${tenantA}/context`, {
      bearerToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(ctxRes.status, 200);
    assert.equal(ctxRes.json.tenantId, tenantA);
    assert.equal(ctxRes.json.role, 'OWNER');

    // 3. Pre-MFA access denial on CORE_ADMIN endpoint, then TOTP enrollment & post-MFA aal2 success
    const preMfaAdmin = await apiReq(baseUrl, `/v1/tenants/${tenantA}/invitations`, {
      bearerToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(preMfaAdmin.status, 403);

    const totpEnable = await apiReq(baseUrl, '/api/auth/two-factor/enable', {
      method: 'POST',
      bearerToken,
      headers: { Origin: clientOrigin },
      body: { password: ownerPass }
    });
    assert.equal(totpEnable.status, 200);
    const totpSecret = new URL(totpEnable.json.totpURI).searchParams.get('secret');
    assert.ok(totpSecret);

    const totpVerify = await apiReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      bearerToken,
      headers: { Origin: clientOrigin },
      body: { code: generateTotp(totpSecret) }
    });
    assert.equal(totpVerify.status, 200);
    const rotatedToken = totpVerify.headers.get('set-auth-token');
    if (rotatedToken) {
      bearerToken = rotatedToken;
      observedTokens.push(bearerToken);
    }

    const postMfaAdmin = await apiReq(baseUrl, `/v1/tenants/${tenantA}/invitations`, {
      bearerToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(postMfaAdmin.status, 200);

    // 4a. Cross-tenant denial with valid bearer token
    const crossTenantRes = await apiReq(baseUrl, `/v1/tenants/${tenantB}/context`, {
      bearerToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(crossTenantRes.status, 403);

    // 4b. Invalid and short bearer tokens rejected with 401
    const badTokRes = await apiReq(baseUrl, '/v1/tenants', {
      bearerToken: 'invalid_bearer_token_0123456789'
    });
    assert.equal(badTokRes.status, 401);

    const shortTokRes = await apiReq(baseUrl, '/v1/tenants', {
      bearerToken: 'short'
    });
    assert.equal(shortTokRes.status, 401);

    // 4c. Session expiry rejection
    await adminPool.query(
      `UPDATE sv_auth.ba_session SET "expiresAt" = now() - interval '1 hour' WHERE "userId" = $1`,
      [ownerBa.id]
    );
    const expiredRes = await apiReq(baseUrl, '/v1/tenants', { bearerToken });
    assert.equal(expiredRes.status, 401);

    // 4d. Fresh mobile sign-in (with 2FA enabled) -> TOTP -> bearer token -> logout invalidates bearer token
    const signIn2 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    });
    assert.equal(signIn2.status, 200);
    const twoFactorChallengeCookie = signIn2.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const verify2 = await apiReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      cookie: twoFactorChallengeCookie,
      headers: { Origin: clientOrigin },
      body: { code: generateTotp(totpSecret) }
    });
    assert.equal(verify2.status, 200);
    const token2 = verify2.headers.get('set-auth-token');
    assert.ok(token2, 'verify-totp must emit real bearer token via set-auth-token');
    observedTokens.push(token2);

    const sessCheck2 = await apiReq(baseUrl, '/api/auth/get-session', { bearerToken: token2 });
    const dbSessCount = (
      await adminPool.query(
        `SELECT count(*)::int AS n FROM sv_auth.ba_session WHERE "userId" = $1 AND "expiresAt" > now()`,
        [ownerBa.id]
      )
    ).rows[0]?.n;
    assert.equal(
      sessCheck2.status,
      200,
      `get-session failed: status=${sessCheck2.status} dbActiveSessions=${dbSessCount} body=${JSON.stringify(sessCheck2.json)}`
    );

    const okBeforeLogout = await apiReq(baseUrl, '/v1/tenants', { bearerToken: token2 });
    assert.equal(
      okBeforeLogout.status,
      200,
      `tenants failed: getSession=${JSON.stringify(sessCheck2.json)} dbActiveSessions=${dbSessCount} res=${JSON.stringify(okBeforeLogout.json)}`
    );

    const signOutRes = await apiReq(baseUrl, '/api/auth/sign-out', {
      method: 'POST',
      bearerToken: token2,
      headers: { Origin: clientOrigin },
      body: {}
    });
    assert.equal(signOutRes.status, 200);

    const afterLogout = await apiReq(baseUrl, '/v1/tenants', { bearerToken: token2 });
    assert.equal(afterLogout.status, 401);

    // 5. Preserve existing web cookie authentication (including TOTP 2FA challenge)
    const webSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    });
    assert.equal(webSignIn.status, 200);
    const webChallengeCookie = webSignIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const webVerify = await apiReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      cookie: webChallengeCookie,
      headers: { Origin: clientOrigin },
      body: { code: generateTotp(totpSecret) }
    });
    assert.equal(webVerify.status, 200);
    const webCookie = webVerify.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith('better-auth.session_token='));
    assert.ok(webCookie);
    const webTenants = await apiReq(baseUrl, '/v1/tenants', { cookie: webCookie });
    assert.equal(webTenants.status, 200);

    // 6. Mobile licensing restriction (mobile_access = false) & branch/warehouse scope enforcement
    const opEmail = `mob-op-${randomBytes(4).toString('hex')}@acme.invalid`;
    const opPass = `MobOp!${randomBytes(6).toString('hex')}`;
    const opBa = await baCtx.internalAdapter.createUser({
      email: opEmail,
      name: 'Mobile Operator',
      emailVerified: true
    });
    createdBaUsers.push(opBa.id);
    await baCtx.internalAdapter.linkAccount({
      userId: opBa.id,
      providerId: 'credential',
      accountId: opBa.id,
      password: await baCtx.password.hash(opPass)
    });
    await adminPool.query(
      `INSERT INTO sv_auth."user" (id, email, display_name, status, mfa_enabled)
       VALUES ($1, $2, 'Mobile Operator', 'ACTIVE', false)`,
      [opBa.id, opEmail]
    );
    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
       VALUES ($1, $2, true, 'OPERATOR', ARRAY['core.context.read', 'inventory.read'])`,
      [tenantA, opBa.id]
    );
    await adminPool.query(
      `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id, is_default, active)
       VALUES ($1, $2, $3, true, true)`,
      [tenantA, opBa.id, branchA]
    );
    await adminPool.query(
      `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id, is_default, active)
       VALUES ($1, $2, $3, true, true)`,
      [tenantA, opBa.id, whA]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       VALUES ($1, $2, 'ACTIVE', $3, now() + interval '1 year', $2)`,
      [tenantA, opBa.id, fullLt.id]
    );

    const opSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: opEmail, password: opPass })
    });
    assert.equal(opSignIn.status, 200);
    const opToken = opSignIn.headers.get('set-auth-token');
    assert.ok(opToken);
    observedTokens.push(opToken);

    // Allowed warehouse A succeeds; unauthorized warehouse B is denied (403)
    const whARes = await apiReq(baseUrl, `/v1/tenants/${tenantA}/inventory/balances?warehouseId=${whA}`, {
      bearerToken: opToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(whARes.status, 200);

    const whBRes = await apiReq(baseUrl, `/v1/tenants/${tenantA}/inventory/balances?warehouseId=${whB}`, {
      bearerToken: opToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(whBRes.status, 403);

    // Switch operator license to web-only (mobile_access = false) -> immediate 403 on MOBILE channel
    await adminPool.query(
      `UPDATE sv_control.license_assignment SET license_type_id = $3 WHERE tenant_id = $1 AND user_id = $2`,
      [tenantA, opBa.id, noMobileLtId]
    );
    const deniedMobileRes = await apiReq(baseUrl, `/v1/tenants/${tenantA}/context`, {
      bearerToken: opToken,
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(deniedMobileRes.status, 403);

    // Admin session revocation invalidates operator's active mobile bearer token
    const ownerSignIn3 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    });
    assert.equal(ownerSignIn3.status, 200);
    const ownerChallengeCookie3 = ownerSignIn3.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const ownerVerify3 = await apiReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      cookie: ownerChallengeCookie3,
      headers: { Origin: clientOrigin },
      body: { code: generateTotp(totpSecret) }
    });
    assert.equal(ownerVerify3.status, 200);
    const ownerToken3 = ownerVerify3.headers.get('set-auth-token');
    assert.ok(ownerToken3);
    observedTokens.push(ownerToken3);

    const revokeRes = await apiReq(baseUrl, `/v1/tenants/${tenantA}/security/sessions/revoke`, {
      method: 'POST',
      bearerToken: ownerToken3,
      headers: { 'X-SV-Client-Channel': 'MOBILE' },
      body: { userId: opBa.id }
    });
    assert.equal(revokeRes.status, 201);

    const afterAdminRevoke = await apiReq(baseUrl, `/v1/tenants/${tenantA}/context`, {
      bearerToken: opToken,
      headers: { 'X-SV-Client-Channel': 'WEB' }
    });
    assert.ok(afterAdminRevoke.status === 401 || afterAdminRevoke.status === 403);

    // 7. Ensure bearer tokens were never leaked in API stdout/stderr logs
    for (const tok of observedTokens) {
      assert.ok(!apiLogs.includes(tok), 'Bearer token must never appear in API logs');
    }
  } finally {
    apiProc.kill('SIGTERM');
    for (const uid of createdBaUsers) {
      await adminPool.query(`DELETE FROM sv_data.user_warehouse_assignment WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_data.user_branch_assignment WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.membership WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth."user" WHERE id = $1`, [uid]).catch(() => {});
    }
    for (const tid of createdTenantIds) {
      await adminPool.query(`DELETE FROM sv_data.warehouse WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.entitlement WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.license WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.subscription WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.tenant WHERE id = $1`, [tid]).catch(() => {});
    }
    for (const ltid of createdLicenseTypeIds) {
      await adminPool.query(`DELETE FROM sv_control.license_type WHERE id = $1`, [ltid]).catch(() => {});
    }
    await adminPool.end();
    if (authBundle?.pool) {
      await authBundle.pool.end();
    }
  }
});
