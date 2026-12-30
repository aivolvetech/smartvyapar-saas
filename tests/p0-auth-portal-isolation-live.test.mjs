import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstances } from '../apps/api/dist/auth/better-auth.server.js';

const hasLiveDb = Boolean(
  process.env.ADMIN_DATABASE_URL &&
    process.env.AUTH_DATABASE_URL &&
    process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    process.env.BETTER_AUTH_SECRET
);
const skipReason = hasLiveDb ? false : 'Live database & Better Auth environment required';

function generateTotp(base32Secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32Secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const step = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
  return code;
}

async function waitForUrl(url, retries = 80) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function extractCookies(res, fallback = '') {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (raw.length === 0) {
    const single = res.headers.get('set-cookie');
    return single ? single.split(';')[0] : fallback;
  }
  const active = raw
    .map((c) => c.split(';')[0])
    .filter((pair) => {
      const idx = pair.indexOf('=');
      return idx > 0 && pair.slice(idx + 1).length > 0;
    });
  return active.length > 0 ? active.join('; ') : fallback;
}

async function jsonReq(baseUrl, pathname, { method = 'GET', cookie, bearer, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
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

test(
  'P0 auth portal isolation live: client credentials, client sessions, suspended/dual-role operators, and OWNER branch permissions',
  { skip: skipReason, timeout: 180_000 },
  async () => {
    const port = 3390 + Math.floor(Math.random() * 80);
    const baseUrl = `http://127.0.0.1:${port}`;
    const clientOrigin = 'http://127.0.0.1:5173';
    const adminOrigin = 'http://127.0.0.1:5174';

    const env = parseEnv({
      ...process.env,
      PORT: String(port),
      BETTER_AUTH_URL: baseUrl,
      CLIENT_WEB_ORIGIN: clientOrigin,
      PLATFORM_ADMIN_ORIGIN: adminOrigin
    });
    const bundles = createBetterAuthInstances(env);
    assert.ok(bundles);
    const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const ctx = await bundles.clientAuth.$context;

    const api = spawn('node', ['apps/api/dist/main.js'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        HOST: '127.0.0.1',
        BETTER_AUTH_URL: baseUrl,
        CLIENT_WEB_ORIGIN: clientOrigin,
        PLATFORM_ADMIN_ORIGIN: adminOrigin
      }
    });

    const userIds = [];
    const tenantIds = [];

    async function provisionUser(email, password, name) {
      const created = await ctx.internalAdapter.createUser({
        email,
        name,
        emailVerified: true
      });
      userIds.push(created.id);
      await ctx.internalAdapter.linkAccount({
        userId: created.id,
        providerId: 'credential',
        accountId: created.id,
        password: await ctx.password.hash(password)
      });
      await adminPool.query(
        `INSERT INTO sv_auth."user" (id, email, display_name, status, mfa_enabled)
         VALUES ($1, lower($2), $3, 'ACTIVE', false)
         ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE'`,
        [created.id, email, name]
      );
      return created;
    }

    try {
      await waitForUrl(`${baseUrl}/v1/health/ready`);

      const suffix = randomBytes(4).toString('hex');
      const clientEmail = `p0-client-${suffix}@demo.invalid`;
      const clientPass = `ClientPass!${randomBytes(6).toString('hex')}`;
      const clientMfaEmail = `p0-client-mfa-${suffix}@demo.invalid`;
      const clientMfaPass = `ClientMfa!${randomBytes(6).toString('hex')}`;
      const opEmail = `p0-op-${suffix}@demo.invalid`;
      const opPass = `OpPass!${randomBytes(6).toString('hex')}`;
      const dualEmail = `p0-dual-${suffix}@demo.invalid`;
      const dualPass = `DualPass!${randomBytes(6).toString('hex')}`;
      const tenantBUserEmail = `p0-tb-${suffix}@demo.invalid`;
      const tenantBUserPass = `TbPass!${randomBytes(6).toString('hex')}`;

      await provisionUser(clientEmail, clientPass, 'Client Only');
      await provisionUser(clientMfaEmail, clientMfaPass, 'Client MFA');
      const opUser = await provisionUser(opEmail, opPass, 'Platform Operator');
      const dualUser = await provisionUser(dualEmail, dualPass, 'Dual Role Operator');
      await provisionUser(tenantBUserEmail, tenantBUserPass, 'Tenant B Owner');

      await adminPool.query(
        `INSERT INTO sv_control.operator (user_id, email, role, active) VALUES
         ($1, lower($2), 'PLATFORM_ADMIN', true),
         ($3, lower($4), 'SUPER_ADMIN', true)`,
        [opUser.id, opEmail, dualUser.id, dualEmail]
      );

      // 1. Client-only user rejected at BOTH /api/platform-auth/sign-in/email AND /api/auth/sign-in/email with Platform Origin
      const clientPlatSignIn = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: clientEmail, password: clientPass }
      });
      assert.equal(clientPlatSignIn.status, 403);
      assert.equal(clientPlatSignIn.headers.get('set-cookie'), null);

      const clientLegacyPlatSignIn = await jsonReq(baseUrl, '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: clientEmail, password: clientPass }
      });
      assert.equal(clientLegacyPlatSignIn.status, 403);
      assert.equal(clientLegacyPlatSignIn.headers.get('set-cookie'), null);

      // Wrong password on Platform Admin still returns 401/400 (no user enumeration)
      const badPassSignIn = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: clientEmail, password: 'WrongPassword123!' }
      });
      assert.equal(badPassSignIn.status, 401);

      // 2. Client user signs into Client Portal legitimately -> gets CLIENT session cookie + bearer
      const clientLogin = await jsonReq(baseUrl, '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: clientOrigin },
        body: { email: clientEmail, password: clientPass }
      });
      assert.equal(clientLogin.status, 200);
      const clientCookie = clientLogin.headers.get('set-cookie').split(';')[0];
      const clientBearer = clientLogin.headers.get('set-auth-token');
      assert.ok(clientCookie && clientBearer);

      // Client session reused against /v1/platform/auth/session or /v1/platform/dashboard -> DENIED (403/401)
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/auth/session', { cookie: clientCookie })).status,
        403
      );
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: clientCookie })).status,
        403
      );
      const platGetSessWithClientBearer = await jsonReq(baseUrl, '/api/platform-auth/get-session', {
        bearer: clientBearer
      });
      assert.equal(platGetSessWithClientBearer.json, null);
      assert.ok(
        [401, 403].includes(
          (await jsonReq(baseUrl, '/v1/platform/dashboard', { bearer: clientBearer })).status
        )
      );

      // 3. Client user WITH TOTP enrolled on client portal is ALSO rejected at /api/platform-auth/sign-in/email BEFORE 2FA challenge
      const cmLogin = await jsonReq(baseUrl, '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: clientOrigin },
        body: { email: clientMfaEmail, password: clientMfaPass }
      });
      assert.equal(cmLogin.status, 200);
      const cmCookie = cmLogin.headers.get('set-cookie').split(';')[0];
      const cmEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
        method: 'POST',
        cookie: cmCookie,
        headers: { Origin: clientOrigin },
        body: { password: clientMfaPass }
      });
      assert.equal(cmEnable.status, 200);
      const cmSecret = new URL(cmEnable.json.totpURI).searchParams.get('secret');
      const cmVerify = await jsonReq(baseUrl, '/api/auth/two-factor/verify-totp', {
        method: 'POST',
        cookie: cmCookie,
        headers: { Origin: clientOrigin },
        body: { code: generateTotp(cmSecret) }
      });
      assert.equal(cmVerify.status, 200);
      const cmAal2Cookie = cmVerify.headers.get('set-cookie')?.split(';')[0] ?? cmCookie;
      const cmAal2Bearer = cmVerify.headers.get('set-auth-token');

      const cmPlatAttempt = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: clientMfaEmail, password: clientMfaPass }
      });
      assert.equal(cmPlatAttempt.status, 403);
      assert.equal(cmPlatAttempt.headers.get('set-cookie'), null);
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/auth/session', { cookie: cmAal2Cookie })).status,
        403
      );
      assert.ok(
        [401, 403].includes(
          (await jsonReq(baseUrl, '/v1/platform/dashboard', { bearer: cmAal2Bearer })).status
        )
      );

      // 4. Authorized operator without MFA (aal1): /v1/platform/auth/session returns mfaVerified=false, protected routes return 403
      const opLogin = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: opEmail, password: opPass }
      });
      assert.equal(opLogin.status, 200);
      let opCookie = opLogin.headers.get('set-cookie').split(';')[0];
      assert.ok(opCookie.startsWith('sv-platform-auth.session_token='));

      const opSessionAal1 = await jsonReq(baseUrl, '/v1/platform/auth/session', { cookie: opCookie });
      assert.equal(opSessionAal1.status, 200);
      assert.equal(opSessionAal1.json.operatorAuthorized, true);
      assert.equal(opSessionAal1.json.mfaVerified, false);
      assert.equal(opSessionAal1.json.role, 'PLATFORM_ADMIN');
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: opCookie })).status,
        403
      );

      // Enroll & verify TOTP on platform auth -> aal2 grants /v1/platform/dashboard 200
      const opEnable = await jsonReq(baseUrl, '/api/platform-auth/two-factor/enable', {
        method: 'POST',
        cookie: opCookie,
        headers: { Origin: adminOrigin },
        body: { password: opPass }
      });
      assert.equal(opEnable.status, 200);
      const opSecret = new URL(opEnable.json.totpURI).searchParams.get('secret');
      const opVerify = await jsonReq(baseUrl, '/api/platform-auth/two-factor/verify-totp', {
        method: 'POST',
        cookie: opCookie,
        headers: { Origin: adminOrigin },
        body: { code: generateTotp(opSecret) }
      });
      assert.equal(opVerify.status, 200);
      opCookie = opVerify.headers.get('set-cookie')?.split(';')[0] ?? opCookie;

      const opSessionAal2 = await jsonReq(baseUrl, '/v1/platform/auth/session', { cookie: opCookie });
      assert.equal(opSessionAal2.status, 200);
      assert.equal(opSessionAal2.json.mfaVerified, true);
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: opCookie })).status,
        200
      );

      // 5. Suspending operator immediately revokes platform access & invalidates /api/platform-auth/get-session
      await adminPool.query(
        `UPDATE sv_control.operator SET active = false WHERE user_id = $1`,
        [opUser.id]
      );
      assert.ok(
        [401, 403].includes(
          (await jsonReq(baseUrl, '/v1/platform/auth/session', { cookie: opCookie })).status
        )
      );
      assert.ok(
        [401, 403].includes(
          (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: opCookie })).status
        )
      );
      const opSuspendedLogin = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: opEmail, password: opPass }
      });
      assert.equal(opSuspendedLogin.status, 403);

      // 6. Dual-role account: independent CLIENT and PLATFORM sessions + onboarded OWNER branch creation checks
      const dualPlatLogin = await jsonReq(baseUrl, '/api/platform-auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: adminOrigin },
        body: { email: dualEmail, password: dualPass }
      });
      assert.equal(dualPlatLogin.status, 200);
      let dualPlatCookie = dualPlatLogin.headers.get('set-cookie').split(';')[0];
      const dualEnable = await jsonReq(baseUrl, '/api/platform-auth/two-factor/enable', {
        method: 'POST',
        cookie: dualPlatCookie,
        headers: { Origin: adminOrigin },
        body: { password: dualPass }
      });
      const dualSecret = new URL(dualEnable.json.totpURI).searchParams.get('secret');
      const dualVerify = await jsonReq(baseUrl, '/api/platform-auth/two-factor/verify-totp', {
        method: 'POST',
        cookie: dualPlatCookie,
        headers: { Origin: adminOrigin },
        body: { code: generateTotp(dualSecret) }
      });
      assert.equal(dualVerify.status, 200);
      dualPlatCookie = dualVerify.headers.get('set-cookie')?.split(';')[0] ?? dualPlatCookie;
      const dualPlatBearer = dualVerify.headers.get('set-auth-token');
      assert.ok(dualPlatBearer);

      // Onboard two tenants via dual-role SUPER_ADMIN to test dual-role client isolation, cross-tenant denial, & OWNER branch creation
      const plansRes = await jsonReq(baseUrl, '/v1/platform/plans', { cookie: dualPlatCookie });
      assert.equal(plansRes.status, 200);
      const planId = plansRes.json[0].id;

      const onboardA = await jsonReq(baseUrl, '/v1/platform/tenants/onboard', {
        method: 'POST',
        cookie: dualPlatCookie,
        body: {
          idempotencyKey: `p0-dual-a-${suffix}`,
          tenantName: `P0 Dual Tenant A ${suffix}`,
          tenantCode: `p0-dual-a-${suffix}`,
          companyName: 'P0 Dual Trading A',
          contactPerson: 'Dual Admin',
          contactEmail: dualEmail,
          planId,
          seats: 5,
          expiresAt: '2027-12-31T23:59:59Z',
          featureCodes: [],
          initialOrgCode: 'HQ_A',
          initialOrgName: 'HQ A',
          initialOrgLegalName: 'P0 Dual Trading A',
          adminName: 'Dual Admin',
          adminEmail: dualEmail
        }
      });
      assert.equal(onboardA.status, 201);
      tenantIds.push(onboardA.json.tenantId);

      const onboardB = await jsonReq(baseUrl, '/v1/platform/tenants/onboard', {
        method: 'POST',
        cookie: dualPlatCookie,
        body: {
          idempotencyKey: `p0-dual-b-${suffix}`,
          tenantName: `P0 Tenant B ${suffix}`,
          tenantCode: `p0-tb-${suffix}`,
          companyName: 'P0 Trading B',
          contactPerson: 'Tenant B Owner',
          contactEmail: tenantBUserEmail,
          planId,
          seats: 5,
          expiresAt: '2027-12-31T23:59:59Z',
          featureCodes: [],
          initialOrgCode: 'HQ_B',
          initialOrgName: 'HQ B',
          initialOrgLegalName: 'P0 Trading B',
          adminName: 'Tenant B Owner',
          adminEmail: tenantBUserEmail
        }
      });
      assert.equal(onboardB.status, 201);
      tenantIds.push(onboardB.json.tenantId);

      // Dual-role user signs into CLIENT portal independently
      const dualClientSignIn = await jsonReq(baseUrl, '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: clientOrigin },
        body: { email: dualEmail, password: dualPass }
      });
      assert.equal(dualClientSignIn.status, 200);
      assert.equal(dualClientSignIn.json.twoFactorRedirect, true);
      const dualClientChallengeCookie = extractCookies(dualClientSignIn);
      const dualClientVerify = await jsonReq(baseUrl, '/api/auth/two-factor/verify-totp', {
        method: 'POST',
        cookie: dualClientChallengeCookie,
        headers: { Origin: clientOrigin },
        body: { code: generateTotp(dualSecret) }
      });
      assert.equal(dualClientVerify.status, 200);
      const dualClientCookie = extractCookies(dualClientVerify);
      const dualClientBearer = dualClientVerify.headers.get('set-auth-token');

      // Dual-role user's CLIENT session MUST NOT access Platform Admin (Requirement 7 & 9)
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: dualClientCookie })).status,
        403
      );
      assert.ok(
        [401, 403].includes(
          (await jsonReq(baseUrl, '/v1/platform/dashboard', { bearer: dualClientBearer })).status
        )
      );

      // Dual-role user's PLATFORM session MUST NOT access Client Tenant endpoints
      // Platform-prefixed cookie is ignored by client /api/auth (401), and platform bearer is explicitly rejected (403)
      assert.equal(
        (await jsonReq(baseUrl, '/v1/tenants', { cookie: dualPlatCookie })).status,
        401
      );
      assert.equal(
        (await jsonReq(baseUrl, '/v1/tenants', { bearer: dualPlatBearer })).status,
        403
      );

      // Dual-role user accepts OWNER invitation on Client Portal cleanly
      const acceptDual = await jsonReq(baseUrl, '/v1/invitations/accept', {
        method: 'POST',
        cookie: dualClientCookie,
        body: { token: onboardA.json.invitationToken, displayName: 'Dual Admin' }
      });
      assert.equal(acceptDual.status, 201);
      assert.equal(acceptDual.json.role, 'OWNER');

      // Cross-tenant access from Dual Admin (Tenant A) to Tenant B -> DENIED (403)
      assert.equal(
        (
          await jsonReq(baseUrl, `/v1/tenants/${onboardB.json.tenantId}/context`, {
            cookie: dualClientCookie
          })
        ).status,
        403
      );

      // 7. Requirement 11: OWNER branch creation behavior without weakening security
      // Onboard Tenant B owner WITHOUT MFA (aal1) -> accept invitation -> branch creation MUST fail 403 requiring aal2
      const tbSignIn = await jsonReq(baseUrl, '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { Origin: clientOrigin },
        body: { email: tenantBUserEmail, password: tenantBUserPass }
      });
      assert.equal(tbSignIn.status, 200);
      let tbCookie = tbSignIn.headers.get('set-cookie').split(';')[0];
      const tbAccept = await jsonReq(baseUrl, '/v1/invitations/accept', {
        method: 'POST',
        cookie: tbCookie,
        body: { token: onboardB.json.invitationToken, displayName: 'Tenant B Owner' }
      });
      assert.equal(tbAccept.status, 201);
      assert.equal(tbAccept.json.role, 'OWNER');

      const tbOrgs = await jsonReq(baseUrl, `/v1/tenants/${onboardB.json.tenantId}/organizations`, {
        cookie: tbCookie
      });
      assert.equal(tbOrgs.status, 200);
      const tbOrgId = tbOrgs.json[0].id;

      // OWNER at aal1 denied on createBranch (403 MFA required)
      const branchAal1 = await jsonReq(baseUrl, `/v1/tenants/${onboardB.json.tenantId}/branches`, {
        method: 'POST',
        cookie: tbCookie,
        body: { organizationId: tbOrgId, code: 'BR_AAL1', name: 'Denied AAL1' }
      });
      assert.equal(branchAal1.status, 403);
      assert.match(branchAal1.json.message, /MFA \(aal2\) required/i);

      // Enroll & verify TOTP for Tenant B OWNER -> branch creation at aal2 SUCCEEDS (201)
      const tbEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
        method: 'POST',
        cookie: tbCookie,
        headers: { Origin: clientOrigin },
        body: { password: tenantBUserPass }
      });
      const tbSecret = new URL(tbEnable.json.totpURI).searchParams.get('secret');
      const tbVerify = await jsonReq(baseUrl, '/api/auth/two-factor/verify-totp', {
        method: 'POST',
        cookie: tbCookie,
        headers: { Origin: clientOrigin },
        body: { code: generateTotp(tbSecret) }
      });
      assert.equal(tbVerify.status, 200);
      tbCookie = tbVerify.headers.get('set-cookie')?.split(';')[0] ?? tbCookie;

      const branchAal2 = await jsonReq(baseUrl, `/v1/tenants/${onboardB.json.tenantId}/branches`, {
        method: 'POST',
        cookie: tbCookie,
        body: { organizationId: tbOrgId, code: 'BR_MAIN', name: 'Main Branch' }
      });
      assert.equal(branchAal2.status, 201);
      assert.equal(branchAal2.json.code, 'BR_MAIN');

      // Existing browser dual-cookie header test: Client & Platform cookies coexisting without leaking
      const combinedCookies = `${dualClientCookie}; ${dualPlatCookie}`;
      assert.equal(
        (await jsonReq(baseUrl, '/v1/platform/dashboard', { cookie: combinedCookies })).status,
        200
      );
      assert.equal(
        (
          await jsonReq(baseUrl, `/v1/tenants/${onboardA.json.tenantId}/context`, {
            cookie: combinedCookies
          })
        ).status,
        200
      );
    } finally {
      api.kill('SIGTERM');
      for (const tId of tenantIds) {
        await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.organization_settings WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.user_invitation WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.onboarding_job WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.entitlement WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.license WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.subscription WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant_settings WHERE tenant_id = $1`, [tId]).catch(() => {});
      }
      if (userIds.length > 0) {
        await adminPool.query(`DELETE FROM sv_control.operator WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = ANY($1::uuid[])`, [userIds]).catch(() => {});
      }
      await adminPool.end();
      await bundles.pool.end();
    }
  }
);
