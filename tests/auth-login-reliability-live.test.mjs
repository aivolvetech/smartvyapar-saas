import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

function totpCode(secretBase32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const h = createHmac('sha1', Buffer.from(bytes)).update(b).digest();
  const off = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function provisionBaUser(authBundle, admin, email, password, enableMfa = false) {
  const ctx = await authBundle.auth.$context;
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
  await admin.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, $3, 'ACTIVE', $4)
     ON CONFLICT (id) DO UPDATE SET status='ACTIVE', mfa_enabled=$4`,
    [created.id, email, email.split('@')[0], enableMfa]
  );
  return { id: created.id, email, password };
}

function mergeCookies(existing, headers) {
  const jar = new Map();
  if (existing) {
    for (const part of existing.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) jar.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
  for (const sc of setCookies) {
    const first = sc.split(';')[0] ?? '';
    const idx = first.indexOf('=');
    if (idx > 0) jar.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
  }
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

let ipSeq = 10;
function nextIp() {
  ipSeq++;
  return `198.51.100.${(ipSeq % 240) + 10}`;
}

async function signInClient(email, password, ua = 'Mozilla/5.0 AuthReliabilityQA/1.0', ip = nextIp()) {
  const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'user-agent': ua, 'x-forwarded-for': ip },
    body: JSON.stringify({ email, password })
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, cookie: mergeCookies('', res.headers), body, ip };
}

test(
  'Auth Login Reliability LIVE: 35 independent login, readiness, CORS, MFA, isolation & concurrency scenarios',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 240_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const authBundle = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    const platOrigin = 'http://127.0.0.1:5174';
    const password = 'QaLoginRel#2026!';
    let api;
    let passedScenarios = 0;

    try {
      api = await startApi();
      const f = await fixture(admin, authBundle);

      // Scenario 1: /v1/health liveness
      const liveness = await fetch(`${baseUrl}/v1/health`);
      assert.equal(liveness.status, 200);
      passedScenarios++;

      // Scenario 2: /v1/health/ready readiness (checks tenant, platform, auth, worker pools)
      const readiness = await fetch(`${baseUrl}/v1/health/ready`);
      assert.equal(readiness.status, 200);
      const readyJson = await readiness.json();
      assert.equal(readyJson.status, 'ready');
      assert.equal(readyJson.databaseConfigured, true);
      assert.equal(readyJson.authConfigured, true);
      passedScenarios++;

      // Scenario 3: Client Portal CORS preflight
      const clientCors = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' }
      });
      assert.equal(clientCors.status, 204);
      assert.equal(clientCors.headers.get('access-control-allow-origin'), origin);
      assert.equal(clientCors.headers.get('access-control-max-age'), '600');
      passedScenarios++;

      // Scenario 4: Platform Admin CORS preflight
      const platCors = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
        method: 'OPTIONS',
        headers: { origin: platOrigin, 'access-control-request-method': 'POST' }
      });
      assert.equal(platCors.status, 204);
      assert.equal(platCors.headers.get('access-control-allow-origin'), platOrigin);
      passedScenarios++;

      // Provision 6 client users under OPTIONAL MFA policy (Scenarios 5-10)
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'OPTIONAL', false, now())
         ON CONFLICT (tenant_id) DO UPDATE SET mfa_policy = excluded.mfa_policy, mfa_required_for_all = excluded.mfa_required_for_all, mfa_policy_updated_at = now()`,
        [f.tenant]
      );
      const optUsers = [];
      for (let i = 1; i <= 6; i++) {
        const u = await provisionBaUser(authBundle, admin, `opt-rel-${i}-${randomUUID().slice(0, 6)}@sv.local`, password);
        await admin.query(
          `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
           VALUES ($1, $2, 'OWNER', true, ARRAY['core.context.read','admin.org']::text[])`,
          [f.tenant, u.id]
        );
        await admin.query(
          `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
           SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
           FROM sv_control.license_assignment
           WHERE tenant_id = $1 AND user_id = $3
           LIMIT 1`,
          [f.tenant, u.id, f.owner.id]
        );
        optUsers.push(u);
      }

      // Scenarios 5-10: 6 warm first-attempt logins under OPTIONAL MFA
      for (const u of optUsers) {
        const s = await signInClient(u.email, u.password);
        assert.equal(s.status, 200);
        const me = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: s.cookie, origin } });
        assert.equal(me.status, 200);
        const meJson = await me.json();
        assert.equal(meJson.user?.email, u.email);
        const ctxRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: s.cookie, origin } });
        assert.equal(ctxRes.status, 200);
        passedScenarios++;
      }

      // Scenarios 11-14: 4 logins under DISABLED MFA policy
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'DISABLED', false, now())
         ON CONFLICT (tenant_id) DO UPDATE SET mfa_policy = excluded.mfa_policy, mfa_required_for_all = excluded.mfa_required_for_all, mfa_policy_updated_at = now()`,
        [f.tenant]
      );
      for (let i = 0; i < 4; i++) {
        const s = await signInClient(optUsers[i].email, optUsers[i].password);
        assert.equal(s.status, 200);
        const me = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: s.cookie, origin } });
        assert.equal(me.status, 200);
        passedScenarios++;
      }

      // Scenarios 15-17: 3 logins under REQUIRED MFA policy + TOTP enrollment -> aal2
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'REQUIRED', true, now())
         ON CONFLICT (tenant_id) DO UPDATE SET mfa_policy = excluded.mfa_policy, mfa_required_for_all = excluded.mfa_required_for_all, mfa_policy_updated_at = now()`,
        [f.tenant]
      );
      const reqUsers = [];
      for (let i = 1; i <= 3; i++) {
        const u = await provisionBaUser(authBundle, admin, `req-rel-${i}-${randomUUID().slice(0, 6)}@sv.local`, password);
        await admin.query(
          `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
           VALUES ($1, $2, 'OWNER', true, ARRAY['core.context.read','admin.org']::text[])`,
          [f.tenant, u.id]
        );
        await admin.query(
          `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
           SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
           FROM sv_control.license_assignment
           WHERE tenant_id = $1 AND user_id = $3
           LIMIT 1`,
          [f.tenant, u.id, f.owner.id]
        );
        const s = await signInClient(u.email, u.password);
        assert.equal(s.status, 200);
        // Before TOTP: /v1/tenants/:id/system-settings must reject aal1 with 403
        const preMfa = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: s.cookie, origin } });
        assert.equal(preMfa.status, 403);
        const en = await fetch(`${baseUrl}/api/auth/two-factor/enable`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: s.cookie, origin, 'x-forwarded-for': s.ip },
          body: JSON.stringify({ password })
        });
        assert.equal(en.status, 200);
        const enData = await en.json();
        const secret = new URL(enData.totpURI).searchParams.get('secret');
        const ver = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: s.cookie, origin, 'x-forwarded-for': s.ip },
          body: JSON.stringify({ code: totpCode(secret) })
        });
        assert.equal(ver.status, 200);
        const aal2Cookie = mergeCookies(s.cookie, ver.headers);
        const postMfa = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: aal2Cookie, origin } });
        assert.equal(postMfa.status, 200);
        reqUsers.push({ ...u, secret });
        passedScenarios++;
      }

      // Scenarios 18-20: 3 twoFactorRedirect logins + TOTP verify for already-enrolled users
      for (const u of reqUsers) {
        const s = await signInClient(u.email, u.password);
        assert.equal(s.status, 200);
        assert.equal(Boolean(s.body.twoFactorRedirect), true);
        const ver = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: s.cookie, origin, 'x-forwarded-for': s.ip },
          body: JSON.stringify({ code: totpCode(u.secret) })
        });
        assert.equal(ver.status, 200);
        const aal2Cookie = mergeCookies(s.cookie, ver.headers);
        const me = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: aal2Cookie, origin } });
        assert.equal(me.status, 200);
        passedScenarios++;
      }

      // Scenarios 21-22: Platform Admin login + TOTP aal2 + dashboard access (2 operators)
      for (let i = 1; i <= 2; i++) {
        const op = await provisionBaUser(authBundle, admin, `plat-rel-${i}-${randomUUID().slice(0, 6)}@sv.local`, password);
        await admin.query(
          `INSERT INTO sv_control.operator (user_id, email, role, active)
           VALUES ($1, $2, 'PLATFORM_ADMIN', true)
           ON CONFLICT (user_id) DO UPDATE SET role = 'PLATFORM_ADMIN', active = true`,
          [op.id, op.email]
        );
        const pIp = nextIp();
        const pSign = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: platOrigin, 'x-forwarded-for': pIp },
          body: JSON.stringify({ email: op.email, password })
        });
        assert.equal(pSign.status, 200);
        const pCookie = mergeCookies('', pSign.headers);
        const pEn = await fetch(`${baseUrl}/api/platform-auth/two-factor/enable`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: pCookie, origin: platOrigin, 'x-forwarded-for': pIp },
          body: JSON.stringify({ password })
        });
        assert.equal(pEn.status, 200);
        const pEnData = await pEn.json();
        const pSecret = new URL(pEnData.totpURI).searchParams.get('secret');
        const pVer = await fetch(`${baseUrl}/api/platform-auth/two-factor/verify-totp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: pCookie, origin: platOrigin, 'x-forwarded-for': pIp },
          body: JSON.stringify({ code: totpCode(pSecret) })
        });
        assert.equal(pVer.status, 200);
        const pAal2 = mergeCookies(pCookie, pVer.headers);
        const dash = await fetch(`${baseUrl}/v1/platform/dashboard`, { headers: { cookie: pAal2, origin: platOrigin } });
        assert.equal(dash.status, 200);
        passedScenarios++;
      }

      // Scenarios 23-24: Cross-portal isolation (client rejected on platform auth & platform dashboard)
      const clientOnPlatAuth = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: platOrigin, 'x-forwarded-for': nextIp() },
        body: JSON.stringify({ email: optUsers[0].email, password })
      });
      assert.equal(clientOnPlatAuth.status, 403);
      passedScenarios++;

      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'OPTIONAL', false, now())
         ON CONFLICT (tenant_id) DO UPDATE SET mfa_policy = excluded.mfa_policy, mfa_required_for_all = excluded.mfa_required_for_all, mfa_policy_updated_at = now()`,
        [f.tenant]
      );
      const clientSess = await signInClient(optUsers[0].email, password);
      const clientOnPlatDash = await fetch(`${baseUrl}/v1/platform/dashboard`, {
        headers: { cookie: clientSess.cookie, origin: platOrigin }
      });
      assert.equal(clientOnPlatDash.status, 403);
      passedScenarios++;

      // Scenarios 25-27: Invalid password (401), unknown email (401), invalid TOTP code (400/401)
      const badPass = await signInClient(optUsers[0].email, 'WrongPassword999!');
      assert.equal(badPass.status, 401);
      passedScenarios++;

      const badUser = await signInClient(`nobody-${randomUUID().slice(0, 6)}@sv.local`, password);
      assert.equal(badUser.status, 401);
      passedScenarios++;

      const badTotp = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientSess.cookie, origin, 'x-forwarded-for': nextIp() },
        body: JSON.stringify({ code: '000000' })
      });
      assert.ok(badTotp.status === 400 || badTotp.status === 401);
      passedScenarios++;

      // Scenario 28: Logout invalidates session & first-attempt re-login succeeds
      const signOutRes = await fetch(`${baseUrl}/api/auth/sign-out`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientSess.cookie, origin, 'x-forwarded-for': clientSess.ip },
        body: '{}'
      });
      assert.equal(signOutRes.status, 200);
      const afterLogoutMe = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, {
        headers: { cookie: clientSess.cookie, origin }
      });
      assert.equal(afterLogoutMe.status, 401);
      const relogin = await signInClient(optUsers[0].email, password);
      assert.equal(relogin.status, 200);
      passedScenarios++;

      // Scenarios 29-34: 6 concurrent user logins simultaneously (zero cross-contamination)
      const concurrentResults = await Promise.all(
        optUsers.map(async (u) => {
          const s = await signInClient(u.email, u.password);
          assert.equal(s.status, 200);
          const me = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: s.cookie, origin } });
          assert.equal(me.status, 200);
          const meJson = await me.json();
          assert.equal(meJson.user?.email, u.email);
          return meJson.user.email;
        })
      );
      assert.equal(concurrentResults.length, 6);
      passedScenarios += 6;

      // Scenario 35: Simulated cold restart (stopApi -> startApi) + readiness + first-attempt login
      await stopApi(api);
      api = await startApi();
      const postRestartReady = await fetch(`${baseUrl}/v1/health/ready`);
      assert.equal(postRestartReady.status, 200);
      const coldLogin = await signInClient(optUsers[0].email, password);
      assert.equal(coldLogin.status, 200);
      const coldMe = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: coldLogin.cookie, origin } });
      assert.equal(coldMe.status, 200);
      passedScenarios++;

      assert.ok(passedScenarios >= 35, `Expected >= 35 scenarios, ran ${passedScenarios}`);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
