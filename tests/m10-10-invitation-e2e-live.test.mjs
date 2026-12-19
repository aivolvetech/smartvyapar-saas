import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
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

test('M10.10 E2E live: Platform onboard -> SMTP email -> preview -> resend -> activate -> TOTP MFA -> existing user -> revoke', { skip: skipReason }, async () => {
  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const receivedEmails = [];

  const smtpServer = net.createServer((socket) => {
    socket.write('220 mock-smtp.local ESMTP\r\n');
    let inData = false;
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        if (buf.includes('\r\n.\r\n')) {
          receivedEmails.push(buf);
          inData = false;
          buf = '';
          socket.write('250 2.0.0 Ok: queued\r\n');
        }
        return;
      }
      const lines = buf.split('\r\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('EHLO')) socket.write('250-mock-smtp.local\r\n250 OK\r\n');
        else if (line.startsWith('MAIL FROM:')) socket.write('250 2.1.0 Ok\r\n');
        else if (line.startsWith('RCPT TO:')) socket.write('250 2.1.5 Ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (line === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        }
      }
    });
  });

  await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
  const smtpAddr = smtpServer.address();
  assert.ok(smtpAddr && typeof smtpAddr === 'object');

  const apiPort = 3290 + Math.floor(Math.random() * 100);
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const clientOrigin = 'http://127.0.0.1:5173';
  const adminOrigin = 'http://127.0.0.1:5174';

  const apiProc = spawn('node', ['apps/api/dist/main.js'], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(apiPort),
      HOST: '127.0.0.1',
      BETTER_AUTH_URL: baseUrl,
      CLIENT_WEB_ORIGIN: clientOrigin,
      PLATFORM_ADMIN_ORIGIN: adminOrigin,
      EMAIL_PROVIDER: 'smtp',
      EMAIL_FROM: 'Smart Vyapar RDMS <noreply@aivolvetech.in>',
      SUPPORT_EMAIL: 'support@aivolvetech.in',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtpAddr.port),
      SMTP_SECURE: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const createdBaUsers = [];
  const createdTenantIds = [];

  let authBundle = null;
  try {
    await waitForUrl(`${baseUrl}/v1/health/ready`);

    // Provision temporary SUPER_ADMIN with verified TOTP (aal2)
    const env = parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl });
    authBundle = createBetterAuthInstance(env);
    assert.ok(authBundle);
    const baCtx = await authBundle.auth.$context;

    const superEmail = `m1010-super-${randomBytes(4).toString('hex')}@aivolvetech.invalid`;
    const superPass = `SuperPass!${randomBytes(6).toString('hex')}`;
    const superBa = await baCtx.internalAdapter.createUser({
      email: superEmail,
      name: 'M10.10 Super Admin',
      emailVerified: true
    });
    createdBaUsers.push(superBa.id);
    await baCtx.internalAdapter.linkAccount({
      userId: superBa.id,
      providerId: 'credential',
      accountId: superBa.id,
      password: await baCtx.password.hash(superPass)
    });
    await adminPool.query(
      `INSERT INTO sv_auth."user" (id, email, display_name, status, mfa_enabled)
       VALUES ($1, $2, 'M10.10 Super Admin', 'ACTIVE', true)
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', mfa_enabled = true`,
      [superBa.id, superEmail]
    );
    await adminPool.query(
      `INSERT INTO sv_control.operator (user_id, email, role, active)
       VALUES ($1, $2, 'SUPER_ADMIN', true)
       ON CONFLICT (user_id) DO UPDATE SET role = 'SUPER_ADMIN', active = true`,
      [superBa.id, superEmail]
    );

    // Sign in SUPER_ADMIN and enroll/verify TOTP
    const superSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: adminOrigin },
      body: JSON.stringify({ email: superEmail, password: superPass })
    });
    assert.equal(superSignIn.status, 200);
    let superCookie = superSignIn.headers.get('set-cookie').split(';')[0];

    const superEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
      method: 'POST',
      cookie: superCookie,
      headers: { Origin: adminOrigin },
      body: { password: superPass }
    });
    assert.equal(superEnable.status, 200);
    const superSecret = new URL(superEnable.json.totpURI).searchParams.get('secret');
    assert.ok(superSecret);

    const superVerify = await jsonReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      cookie: superCookie,
      headers: { Origin: adminOrigin },
      body: { code: generateTotp(superSecret) }
    });
    assert.equal(superVerify.status, 200);
    const verifyCookie = superVerify.headers.get('set-cookie');
    if (verifyCookie) superCookie = verifyCookie.split(';')[0];

    // Fetch active plan
    const plansRes = await jsonReq(baseUrl, '/v1/platform/plans', { cookie: superCookie });
    assert.equal(plansRes.status, 200);
    assert.ok(plansRes.json.length > 0);
    const planId = plansRes.json[0].id;

    // 1. Onboard Tenant 1 via Platform Admin -> verify SMTP email sent
    const tenant1Slug = `m1010-t1-${randomBytes(3).toString('hex')}`;
    const ownerEmail = `m1010-owner-${randomBytes(4).toString('hex')}@acme.invalid`;
    const ownerPass = `OwnerPass!${randomBytes(6).toString('hex')}`;

    const onboard1 = await jsonReq(baseUrl, '/v1/platform/tenants/onboard', {
      method: 'POST',
      cookie: superCookie,
      body: {
        idempotencyKey: `onboard-${tenant1Slug}`,
        tenantName: 'Acme M10.10 Tenant',
        tenantCode: tenant1Slug,
        companyName: 'Acme M10.10 Trading Pvt Ltd',
        contactPerson: 'Aarav Sharma',
        contactEmail: ownerEmail,
        planId,
        seats: 5,
        expiresAt: '2027-12-31T23:59:59Z',
        featureCodes: [],
        initialOrgCode: 'HQ_ORG',
        initialOrgName: 'Acme HQ',
        initialOrgLegalName: 'Acme M10.10 Trading Pvt Ltd',
        adminName: 'Aarav Sharma',
        adminEmail: ownerEmail
      }
    });
    assert.equal(onboard1.status, 201);
    createdTenantIds.push(onboard1.json.tenantId);
    assert.equal(onboard1.json.emailDelivery.status, 'SENT');
    assert.ok(onboard1.json.invitationId);

    assert.equal(receivedEmails.length, 1);
    assert.ok(receivedEmails[0].includes('Acme M10.10 Trading Pvt Ltd'));
    assert.ok(receivedEmails[0].includes('Aarav Sharma'));
    assert.ok(receivedEmails[0].includes(`/?invite=${encodeURIComponent(onboard1.json.invitationToken)}`));
    assert.ok(!receivedEmails[0].includes(ownerPass));

    // 2. Public preview validates initial token
    const preview1 = await jsonReq(
      baseUrl,
      `/v1/invitations/preview?token=${encodeURIComponent(onboard1.json.invitationToken)}`
    );
    assert.equal(preview1.status, 200);
    assert.equal(preview1.json.valid, true);
    assert.equal(preview1.json.companyName, 'Acme M10.10 Trading Pvt Ltd');
    assert.equal(preview1.json.email, ownerEmail);
    assert.equal(preview1.json.recipientName, 'Aarav Sharma');
    assert.equal(preview1.json.role, 'OWNER');
    assert.equal(preview1.json.accountExists, false);

    // 3. Resend rotates token, sends new email, and invalidates old token
    const resendRes = await jsonReq(
      baseUrl,
      `/v1/platform/tenants/${onboard1.json.tenantId}/invitations/${onboard1.json.invitationId}/resend`,
      { method: 'POST', cookie: superCookie, body: {} }
    );
    assert.equal(resendRes.status, 201);
    assert.equal(resendRes.json.emailDelivery.status, 'SENT');
    assert.equal(receivedEmails.length, 2);

    const oldPreview = await jsonReq(
      baseUrl,
      `/v1/invitations/preview?token=${encodeURIComponent(onboard1.json.invitationToken)}`
    );
    assert.equal(oldPreview.status, 200);
    assert.equal(oldPreview.json.valid, false);

    // Extract rotated token from second email
    const match = /\?invite=([A-Za-z0-9_-]+)/.exec(receivedEmails[1]);
    assert.ok(match && match[1]);
    const rotatedToken = decodeURIComponent(match[1]);

    // 4. First-time user activation -> sign in -> accept -> enroll TOTP -> verify aal2 -> tenant access
    const regRes = await jsonReq(baseUrl, '/v1/invitations/register', {
      method: 'POST',
      body: { token: rotatedToken, displayName: 'Aarav Sharma', password: ownerPass }
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.json.email, ownerEmail);

    const ownerBa = (await adminPool.query(`SELECT id FROM sv_auth.ba_user WHERE lower(email) = $1`, [ownerEmail])).rows[0];
    assert.ok(ownerBa);
    createdBaUsers.push(ownerBa.id);

    const ownerSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: clientOrigin },
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    });
    assert.equal(ownerSignIn.status, 200);
    let ownerCookie = ownerSignIn.headers.get('set-cookie').split(';')[0];

    const accept1 = await jsonReq(baseUrl, '/v1/invitations/accept', {
      method: 'POST',
      cookie: ownerCookie,
      body: { token: rotatedToken, displayName: 'Aarav Sharma' }
    });
    assert.equal(accept1.status, 201);
    assert.equal(accept1.json.tenantId, onboard1.json.tenantId);
    assert.equal(accept1.json.role, 'OWNER');

    // Pre-MFA: admin endpoint must deny with 403
    const preMfaInvitations = await jsonReq(baseUrl, `/v1/tenants/${onboard1.json.tenantId}/invitations`, {
      cookie: ownerCookie
    });
    assert.equal(preMfaInvitations.status, 403);

    // Enroll & verify TOTP MFA
    const ownerEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
      method: 'POST',
      cookie: ownerCookie,
      headers: { Origin: clientOrigin },
      body: { password: ownerPass }
    });
    assert.equal(ownerEnable.status, 200);
    const ownerSecret = new URL(ownerEnable.json.totpURI).searchParams.get('secret');
    assert.ok(ownerSecret);

    const ownerVerify = await jsonReq(baseUrl, '/api/auth/two-factor/verify-totp', {
      method: 'POST',
      cookie: ownerCookie,
      headers: { Origin: clientOrigin },
      body: { code: generateTotp(ownerSecret) }
    });
    assert.equal(ownerVerify.status, 200);
    const ownerVerifyCookie = ownerVerify.headers.get('set-cookie');
    if (ownerVerifyCookie) ownerCookie = ownerVerifyCookie.split(';')[0];

    // Post-MFA: admin invitations endpoint succeeds
    const postMfaInvitations = await jsonReq(baseUrl, `/v1/tenants/${onboard1.json.tenantId}/invitations`, {
      cookie: ownerCookie
    });
    assert.equal(postMfaInvitations.status, 200);

    // Consumed token preview returns ACCEPTED / valid=false
    const usedPreview = await jsonReq(
      baseUrl,
      `/v1/invitations/preview?token=${encodeURIComponent(rotatedToken)}`
    );
    assert.equal(usedPreview.status, 200);
    assert.equal(usedPreview.json.valid, false);
    assert.equal(usedPreview.json.status, 'ACCEPTED');

    // 5. Duplicate pending invitation & revoke flow from Client Admin
    const dupEmail = `m1010-staff-${randomBytes(4).toString('hex')}@acme.invalid`;
    const staffInv1 = await jsonReq(baseUrl, `/v1/tenants/${onboard1.json.tenantId}/invitations`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { email: dupEmail, role: 'OPERATOR', recipientName: 'Staff One' }
    });
    assert.equal(staffInv1.status, 201);
    assert.equal(staffInv1.json.emailDelivery.status, 'SENT');

    const staffInvDup = await jsonReq(baseUrl, `/v1/tenants/${onboard1.json.tenantId}/invitations`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { email: dupEmail, role: 'OPERATOR' }
    });
    assert.equal(staffInvDup.status, 409);

    const revokeRes = await jsonReq(
      baseUrl,
      `/v1/tenants/${onboard1.json.tenantId}/invitations/${staffInv1.json.id}`,
      { method: 'DELETE', cookie: ownerCookie }
    );
    assert.equal(revokeRes.status, 200);

    const revokedPreview = await jsonReq(
      baseUrl,
      `/v1/invitations/preview?token=${encodeURIComponent(staffInv1.json.token)}`
    );
    assert.equal(revokedPreview.status, 200);
    assert.equal(revokedPreview.json.valid, false);
    assert.equal(revokedPreview.json.status, 'REVOKED');

    // 6. Existing user invited to Tenant 2: preview shows accountExists=true, register rejects 409, accept attaches membership
    const tenant2Slug = `m1010-t2-${randomBytes(3).toString('hex')}`;
    const onboard2 = await jsonReq(baseUrl, '/v1/platform/tenants/onboard', {
      method: 'POST',
      cookie: superCookie,
      body: {
        idempotencyKey: `onboard-${tenant2Slug}`,
        tenantName: 'Beta M10.10 Tenant',
        tenantCode: tenant2Slug,
        companyName: 'Beta M10.10 Enterprises',
        contactPerson: 'Aarav Sharma',
        contactEmail: ownerEmail,
        planId,
        seats: 5,
        expiresAt: '2027-12-31T23:59:59Z',
        featureCodes: [],
        initialOrgCode: 'BETA_HQ',
        initialOrgName: 'Beta HQ',
        initialOrgLegalName: 'Beta M10.10 Enterprises',
        adminName: 'Aarav Sharma',
        adminEmail: ownerEmail
      }
    });
    assert.equal(onboard2.status, 201);
    createdTenantIds.push(onboard2.json.tenantId);

    const existingPreview = await jsonReq(
      baseUrl,
      `/v1/invitations/preview?token=${encodeURIComponent(onboard2.json.invitationToken)}`
    );
    assert.equal(existingPreview.status, 200);
    assert.equal(existingPreview.json.valid, true);
    assert.equal(existingPreview.json.accountExists, true);

    const overwriteAttempt = await jsonReq(baseUrl, '/v1/invitations/register', {
      method: 'POST',
      body: {
        token: onboard2.json.invitationToken,
        displayName: 'Overwrite',
        password: 'NewPassword!99999'
      }
    });
    assert.equal(overwriteAttempt.status, 409);

    const accept2 = await jsonReq(baseUrl, '/v1/invitations/accept', {
      method: 'POST',
      cookie: ownerCookie,
      body: { token: onboard2.json.invitationToken, displayName: 'Aarav Sharma' }
    });
    assert.equal(accept2.status, 201);
    assert.equal(accept2.json.tenantId, onboard2.json.tenantId);

    const tenantsList = await jsonReq(baseUrl, '/v1/tenants', { cookie: ownerCookie });
    assert.equal(tenantsList.status, 200);
    const ids = tenantsList.json.map((t) => t.id);
    assert.ok(ids.includes(onboard1.json.tenantId));
    assert.ok(ids.includes(onboard2.json.tenantId));
  } finally {
    apiProc.kill('SIGTERM');
    await new Promise((resolve) => smtpServer.close(resolve));
    for (const uid of createdBaUsers) {
      await adminPool.query(`DELETE FROM sv_control.operator WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.membership WHERE user_id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth."user" WHERE id = $1`, [uid]).catch(() => {});
    }
    for (const tid of createdTenantIds) {
      await adminPool.query(`DELETE FROM sv_control.onboarding_job WHERE tenant_id = $1`, [tid]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.user_invitation WHERE tenant_id = $1`, [tid]).catch(() => {});
    }
    await adminPool.end();
    if (authBundle?.pool) {
      await authBundle.pool.end();
    }
  }
});
