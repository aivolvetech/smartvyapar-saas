import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';

const hasLiveE2E = Boolean(
  process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    process.env.AUTH_DATABASE_URL &&
    process.env.BETTER_AUTH_SECRET &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveE2E
  ? false
  : 'BLOCKED: Live PostgreSQL and Better Auth environment not configured locally';

async function waitForUrl(url, retries = 90) {
  for (let i = 0; i < retries; i++) {
    try {
      return await fetch(url);
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`Timeout waiting for ${url}`);
}

test('E2E Better Auth: login, pre-MFA denial on admin route, and session revocation', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle, 'BetterAuth bundle must initialize');

  const testEmail = `e2e-${randomBytes(6).toString('hex')}@demo.invalid`;
  const testPassword = randomBytes(16).toString('base64url');
  const ctx = await bundle.auth.$context;
  const hashedPassword = await ctx.password.hash(testPassword);
  const created = await ctx.internalAdapter.createUser({
    email: testEmail,
    name: 'E2E Test User',
    emailVerified: true
  });
  await ctx.internalAdapter.linkAccount({
    userId: created.id,
    providerId: 'credential',
    accountId: created.id,
    password: hashedPassword
  });

  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: '3105', BETTER_AUTH_URL: 'http://127.0.0.1:3105' }
  });

  try {
    const ready = await waitForUrl('http://127.0.0.1:3105/v1/health/ready');
    assert.equal(ready.status, 200);

    // 1. Public sign-up is disabled
    const signUpRes = await fetch('http://127.0.0.1:3105/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ email: 'rogue@example.com', password: 'Password123456!', name: 'Rogue' })
    });
    assert.notEqual(signUpRes.status, 200);

    // 2. Valid Better Auth email+password login returns session cookie
    const signInRes = await fetch('http://127.0.0.1:3105/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ email: testEmail, password: testPassword })
    });
    assert.equal(signInRes.status, 200);
    const rawCookie = signInRes.headers.get('set-cookie');
    assert.ok(rawCookie, 'Session cookie must be issued');
    const cookieHeader = rawCookie.split(';')[0];

    // 3. Password-only (aal1) session is denied on Platform Admin route (403)
    const platformDenied = await fetch('http://127.0.0.1:3105/v1/platform/dashboard', {
      headers: { Cookie: cookieHeader }
    });
    assert.equal(platformDenied.status, 403);

    // 4. Tenant listing works for authenticated session (returns empty array for new user)
    const tenantsRes = await fetch('http://127.0.0.1:3105/v1/tenants', {
      headers: { Cookie: cookieHeader }
    });
    assert.equal(tenantsRes.status, 200);
    assert.deepEqual(await tenantsRes.json(), []);

    // 5. Session revocation invalidates the session immediately
    const revokeRes = await fetch('http://127.0.0.1:3105/api/auth/revoke-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', Cookie: cookieHeader },
      body: JSON.stringify({})
    });
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await fetch('http://127.0.0.1:3105/v1/tenants', {
      headers: { Cookie: cookieHeader }
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
    const authPool = new pg.Pool({ connectionString: env.AUTH_DATABASE_URL });
    await authPool.query('DELETE FROM sv_auth.ba_user WHERE id = $1', [created.id]);
    await authPool.end();
    await bundle.pool.end();
  }
});

test('E2E Platform Admin: protected routes fail closed without MFA operator session', { skip: skipReason }, async () => {
  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: '3106' }
  });
  try {
    const ready = await waitForUrl('http://127.0.0.1:3106/v1/health/ready');
    assert.equal(ready.status, 200);
    const unauth = await fetch('http://127.0.0.1:3106/v1/platform/tenants');
    assert.equal(unauth.status, 401);
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
  }
});

test('E2E Client Portal: protected tenant routes fail closed without session', { skip: skipReason }, async () => {
  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: '3107' }
  });
  try {
    const ready = await waitForUrl('http://127.0.0.1:3107/v1/health/ready');
    assert.equal(ready.status, 200);
    const unauth = await fetch('http://127.0.0.1:3107/v1/tenants/20000000-0000-4000-8000-000000000001/organizations');
    assert.equal(unauth.status, 401);
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
  }
});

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

test('E2E Better Auth MFA: pre-MFA operator denied 403, verified TOTP session granted aal2 & 200 dashboard', { skip: skipReason }, async () => {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  assert.ok(bundle);

  const opEmail = `op-mfa-${randomBytes(5).toString('hex')}@demo.invalid`;
  const opPassword = randomBytes(16).toString('base64url');
  const ctx = await bundle.auth.$context;
  const created = await ctx.internalAdapter.createUser({
    email: opEmail,
    name: 'E2E MFA Operator',
    emailVerified: true
  });
  await ctx.internalAdapter.linkAccount({
    userId: created.id,
    providerId: 'credential',
    accountId: created.id,
    password: await ctx.password.hash(opPassword)
  });

  const adminPool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  await adminPool.query(
    `INSERT INTO sv_control.operator (user_id, email, role, active) VALUES ($1, $2, 'SUPER_ADMIN', true)`,
    [created.id, opEmail]
  );

  const api = spawn('node', ['--env-file=apps/api/.env', 'apps/api/dist/main.js'], {
    stdio: 'ignore',
    env: { ...process.env, PORT: '3108', BETTER_AUTH_URL: 'http://127.0.0.1:3108' }
  });

  try {
    const ready = await waitForUrl('http://127.0.0.1:3108/v1/health/ready');
    assert.equal(ready.status, 200);

    // 1. Password-only login -> pre-MFA aal1 session
    const s1 = await fetch('http://127.0.0.1:3108/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5174' },
      body: JSON.stringify({ email: opEmail, password: opPassword })
    });
    assert.equal(s1.status, 200);
    const c1 = s1.headers.get('set-cookie').split(';')[0];

    // 2. Pre-MFA operator MUST be rejected (403)
    const preMfaDash = await fetch('http://127.0.0.1:3108/v1/platform/dashboard', {
      headers: { Cookie: c1 }
    });
    assert.equal(preMfaDash.status, 403);

    // 3. Enroll TOTP MFA
    const enableRes = await fetch('http://127.0.0.1:3108/api/auth/two-factor/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5174', Cookie: c1 },
      body: JSON.stringify({ password: opPassword })
    });
    assert.equal(enableRes.status, 200);
    const { totpURI } = await enableRes.json();
    const secret = new URL(totpURI).searchParams.get('secret');
    assert.ok(secret);

    // 4. Verify TOTP -> upgrades session to aal2
    const verifyRes = await fetch('http://127.0.0.1:3108/api/auth/two-factor/verify-totp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5174', Cookie: c1 },
      body: JSON.stringify({ code: generateTotp(secret) })
    });
    assert.equal(verifyRes.status, 200);
    const c2 = verifyRes.headers.get('set-cookie')?.split(';')[0] ?? c1;

    // 5. Verified aal2 operator accesses live DB-backed Platform Admin dashboard (200)
    const dashRes = await fetch('http://127.0.0.1:3108/v1/platform/dashboard', {
      headers: { Cookie: c2 }
    });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.databaseHealth, 'healthy');
    assert.equal(dash.authHealth, 'healthy');
    assert.ok(dash.totalTenants >= 2);
  } finally {
    if (api.pid) spawn('taskkill', ['/pid', String(api.pid), '/f', '/t']);
    await adminPool.query('DELETE FROM sv_control.operator WHERE user_id = $1', [created.id]);
    await adminPool.query('DELETE FROM sv_auth.ba_user WHERE id = $1', [created.id]);
    await adminPool.end();
    await bundle.pool.end();
  }
});
