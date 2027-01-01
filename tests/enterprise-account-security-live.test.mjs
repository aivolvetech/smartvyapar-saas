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

async function createUser(authBundle, admin, email, password, enableMfa, ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36') {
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
  const sRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'user-agent': ua },
    body: JSON.stringify({ email, password })
  });
  assert.equal(sRes.status, 200);
  let cookie = sRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  let totpSecret = null;
  if (enableMfa) {
    const enRes = await fetch(`${baseUrl}/api/auth/two-factor/enable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin, 'user-agent': ua },
      body: JSON.stringify({ password })
    });
    assert.equal(enRes.status, 200);
    const enData = await enRes.json();
    totpSecret = new URL(enData.totpURI).searchParams.get('secret');
    const vRes = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin, 'user-agent': ua },
      body: JSON.stringify({ code: totpCode(totpSecret) })
    });
    assert.equal(vRes.status, 200);
    cookie = vRes.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  }
  return { id: created.id, email, cookie, password, totpSecret };
}

test(
  'Enterprise Account Security LIVE: Multi-tenant MFA preference, Portal Isolation, ATO Throttle/Lockout, Device Alerts, Session Revocation & Platform Security Center',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 240_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const authBundle = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, authBundle);
      await admin.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         SELECT $1, code, true FROM sv_control.feature_catalog
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );

      // Platform operator setup BEFORE platform sign-in
      const platOrigin = 'http://127.0.0.1:5174';
      const platEmail = `sec-plat-${randomUUID().slice(0, 6)}@test.invalid`;
      const platPass = 'PlatSec!987654';
      const platCtx = await authBundle.auth.$context;
      const platCreated = await platCtx.internalAdapter.createUser({
        email: platEmail,
        name: 'Platform Admin',
        emailVerified: true
      });
      await platCtx.internalAdapter.linkAccount({
        userId: platCreated.id,
        providerId: 'credential',
        accountId: platCreated.id,
        password: await platCtx.password.hash(platPass)
      });
      await admin.query(
        `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
         VALUES ($1, $2, 'Platform Admin', 'ACTIVE', true)
         ON CONFLICT (id) DO UPDATE SET status='ACTIVE', mfa_enabled=true`,
        [platCreated.id, platEmail]
      );
      await admin.query(
        `INSERT INTO sv_control.operator (user_id, email, role, active)
         VALUES ($1, $2, 'SUPER_ADMIN', true)
         ON CONFLICT (user_id) DO UPDATE SET role='SUPER_ADMIN', active=true`,
        [platCreated.id, platEmail]
      );
      const pSignIn = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: platOrigin, 'x-sv-portal': 'PLATFORM' },
        body: JSON.stringify({ email: platEmail, password: platPass })
      });
      assert.equal(pSignIn.status, 200);
      const platAal1Cookie = pSignIn.headers.get('set-cookie').split(';')[0];

      // Pre-MFA platform session check passes /auth/session but blocks admin endpoints
      const preSession = await fetch(`${baseUrl}/v1/platform/auth/session`, {
        headers: { cookie: platAal1Cookie, origin: platOrigin }
      });
      assert.equal(preSession.status, 200);
      assert.equal((await preSession.json()).mfaVerified, false);

      const preConfigDenied = await fetch(`${baseUrl}/v1/platform/security/config`, {
        headers: { cookie: platAal1Cookie, origin: platOrigin }
      });
      assert.equal(preConfigDenied.status, 403);

      // Client account rejected at /api/platform-auth/sign-in/email
      const clientEmail = `client-only-${randomUUID().slice(0, 6)}@test.invalid`;
      const clientPass = 'ClientPass!987654';
      const clientOnly = await createUser(authBundle, admin, clientEmail, clientPass, true);
      const clientOnPlatDenied = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: platOrigin, 'x-sv-portal': 'PLATFORM' },
        body: JSON.stringify({ email: clientEmail, password: clientPass })
      });
      assert.equal(clientOnPlatDenied.status, 403);

      // Client cookie rejected at /v1/platform/security/config
      const clientSessionOnPlat = await fetch(`${baseUrl}/v1/platform/security/config`, {
        headers: { cookie: clientOnly.cookie, origin: platOrigin }
      });
      assert.equal(clientSessionOnPlat.status, 403);

      // Elevate platform operator to aal2
      const pEnable = await (
        await fetch(`${baseUrl}/api/platform-auth/two-factor/enable`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: platAal1Cookie, origin: platOrigin },
          body: JSON.stringify({ password: platPass })
        })
      ).json();
      const pSec = new URL(pEnable.totpURI).searchParams.get('secret');
      const pVer = await fetch(`${baseUrl}/api/platform-auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: platAal1Cookie, origin: platOrigin },
        body: JSON.stringify({ code: totpCode(pSec) })
      });
      assert.equal(pVer.status, 200);
      const platAal2Cookie = pVer.headers.get('set-cookie')?.split(';')[0] ?? platAal1Cookie;

      // Platform session CANNOT be reused against client endpoints!
      const platOnClientDenied = await fetch(`${baseUrl}/v1/account/security/sessions`, {
        headers: { cookie: platAal2Cookie, origin }
      });
      assert.equal(platOnClientDenied.status, 403);

      // 1. Multi-tenant membership: user belongs to REQUIRED Tenant B + OPTIONAL Tenant A
      const tenantB = randomUUID();
      await admin.query(
        `INSERT INTO sv_control.tenant (id, name, status) VALUES ($1, 'Strict Required Corp', 'ACTIVE')`,
        [tenantB]
      );
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'REQUIRED', true, now())`,
        [tenantB]
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OWNER', true, ARRAY['core.context.read']::text[]),
                ($3, $2, 'OWNER', true, ARRAY['core.context.read','admin.company']::text[])
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET active=true`,
        [tenantB, clientOnly.id, f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3 FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, clientOnly.id, f.owner.id]
      );

      // Set Tenant A to OPTIONAL; try full disable in Tenant A -> BLOCKED because Tenant B requires shared MFA!
      const setOpt = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal2Cookie, origin: platOrigin },
        body: JSON.stringify({ mfaPolicy: 'OPTIONAL', confirm: true, reason: 'Per-user opt-out enabled' })
      });
      assert.equal(setOpt.status, 200);

      const blockedGlobalDisable = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/disable`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientOnly.cookie, origin },
        body: JSON.stringify({ currentPassword: clientPass, confirm: true })
      });
      assert.equal(blockedGlobalDisable.status, 403);

      // Per-tenant preference opt-out in OPTIONAL Tenant A succeeds AND preserves shared ba_two_factor for Tenant B!
      const prefRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/preference`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: clientOnly.cookie, origin },
        body: JSON.stringify({ personalMfaEnabled: false })
      });
      assert.equal(prefRes.status, 200);
      const prefJson = await prefRes.json();
      assert.equal(prefJson.effective_mfa_required, false);
      assert.equal(prefJson.shared_factor_preserved, true);

      // Shared MFA factor preserved: signing in on a NEW device challenges with TOTP (cannot bypass Tenant B MFA),
      // creates a 2nd session, and fires NEW_DEVICE_LOGIN alert.
      const extractCookieHeader = (res) => {
        const list =
          typeof res.headers.getSetCookie === 'function'
            ? res.headers.getSetCookie().map((c) => c.split(';')[0])
            : (res.headers.get('set-cookie') ?? '').split(/,\s*/).map((c) => c.split(';')[0]);
        return list.filter((c) => c.includes('=') && !c.endsWith('=')).join('; ');
      };
      const newDeviceUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/135.0';
      const newDevSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'user-agent': newDeviceUa },
        body: JSON.stringify({ email: clientEmail, password: clientPass })
      });
      assert.equal(newDevSignIn.status, 200);
      const pendingTwoFactorCookie = extractCookieHeader(newDevSignIn);
      const newDevTotp = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: pendingTwoFactorCookie,
          origin,
          'user-agent': newDeviceUa
        },
        body: JSON.stringify({ code: totpCode(clientOnly.totpSecret) })
      });
      assert.equal(newDevTotp.status, 200, `verify-totp failed: ${await newDevTotp.clone().text()}`);
      const clientNewDevCookie = extractCookieHeader(newDevTotp);

      const tenantAOkAfterTotp = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, {
        headers: { cookie: clientNewDevCookie, origin }
      });
      assert.equal(tenantAOkAfterTotp.status, 200);

      // Separate multi-tenant user without TOTP enrolled (aal1): allowed in OPTIONAL Tenant A, STILL blocked in REQUIRED Tenant B!
      const dualAal1Email = `dual-aal1-${randomUUID().slice(0, 6)}@test.invalid`;
      const dualAal1User = await createUser(authBundle, admin, dualAal1Email, 'DualAal1!987654', false);
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OWNER', true, ARRAY['core.context.read']::text[]),
                ($3, $2, 'OWNER', true, ARRAY['core.context.read','admin.company']::text[])
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET active=true`,
        [tenantB, dualAal1User.id, f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3 FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, dualAal1User.id, f.owner.id]
      );
      assert.equal(
        (await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, { headers: { cookie: dualAal1User.cookie, origin } })).status,
        200
      );
      assert.equal(
        (await fetch(`${baseUrl}/v1/tenants/${tenantB}/system-settings`, { headers: { cookie: dualAal1User.cookie, origin } })).status,
        403
      );

      // Also verify New Device Security Alert + Personal Session Listing + Single Session Revocation!
      const alertsRes = await fetch(`${baseUrl}/v1/account/security/alerts`, {
        headers: { cookie: clientOnly.cookie, origin }
      });
      assert.equal(alertsRes.status, 200);
      const alerts = await alertsRes.json();
      assert.ok(alerts.some((a) => a.alert_type === 'NEW_DEVICE_LOGIN'));
      assert.ok(alerts.some((a) => a.alert_type === 'MFA_PREFERENCE_CHANGED'));

      const sessionsRes = await fetch(`${baseUrl}/v1/account/security/sessions`, {
        headers: { cookie: clientOnly.cookie, origin }
      });
      assert.equal(sessionsRes.status, 200);
      const sessions = await sessionsRes.json();
      assert.ok(sessions.length >= 2);
      assert.doesNotMatch(JSON.stringify(sessions), /"token"|"secret"|"password"/i);

      // Revoke other sessions from clientOnly -> clientNewDevCookie immediately fails (401)!
      const revOthers = await fetch(`${baseUrl}/v1/account/security/sessions/revoke-others`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientOnly.cookie, origin },
        body: '{}'
      });
      assert.equal(revOthers.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/v1/account/security/sessions`, { headers: { cookie: clientNewDevCookie, origin } })).status,
        401
      );

      // 2. Weak / Compromised password rejection & Strong password change revoking other sessions
      const weakPwd = await fetch(`${baseUrl}/v1/account/security/change-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientOnly.cookie, origin },
        body: JSON.stringify({ currentPassword: clientPass, newPassword: 'Welcome@123' })
      });
      assert.equal(weakPwd.status, 400);

      const newPass = 'Vyapar!Enterprise#90210';
      const strongPwd = await fetch(`${baseUrl}/v1/account/security/change-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: clientOnly.cookie, origin },
        body: JSON.stringify({ currentPassword: clientPass, newPassword: newPass })
      });
      assert.equal(strongPwd.status, 200);

      // 3. Account Takeover Protection: Progressive Throttling & Lockout on repeated failures
      const atoEmail = `ato-target-${randomUUID().slice(0, 6)}@test.invalid`;
      await createUser(authBundle, admin, atoEmail, 'AtoStrongPass!2026', false);

      // Update Platform Security Policy config: maxFailedAttempts=3, lockoutDurationMinutes=15
      const cfgPatch = await fetch(`${baseUrl}/v1/platform/security/config`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal2Cookie, origin: platOrigin },
        body: JSON.stringify({
          maxFailedAttempts: 3,
          suspiciousFailureThreshold: 2,
          lockoutDurationMinutes: 15,
          confirm: true,
          reason: 'QA verify brute-force lockout policy'
        })
      });
      assert.equal(cfgPatch.status, 200);

      for (let i = 0; i < 3; i++) {
        const failSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ email: atoEmail, password: 'WrongPassword!123' })
        });
        assert.equal(failSignIn.status, 401);
      }
      // 4th attempt (even with CORRECT password) must be throttled with HTTP 429!
      const lockedAttempt = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email: atoEmail, password: 'AtoStrongPass!2026' })
      });
      assert.equal(lockedAttempt.status, 429);

      // Platform Security Control Center sees login activity & suspicious events
      const platActivity = await fetch(`${baseUrl}/v1/platform/security/login-activity?email=${encodeURIComponent(atoEmail)}`, {
        headers: { cookie: platAal2Cookie, origin: platOrigin }
      });
      assert.equal(platActivity.status, 200);
      assert.ok((await platActivity.json()).some((e) => e.event_type === 'LOGIN_LOCKED'));

      const platSuspicious = await fetch(`${baseUrl}/v1/platform/security/suspicious-events`, {
        headers: { cookie: platAal2Cookie, origin: platOrigin }
      });
      assert.equal(platSuspicious.status, 200);
      const suspJson = await platSuspicious.json();
      assert.ok(suspJson.some((a) => a.alert_type === 'REPEATED_AUTH_FAILURES'));
      assert.doesNotMatch(JSON.stringify(suspJson), /WrongPassword|ClientPass|Vyapar!Enterprise/i);

      // Platform operator suspend revokes sessions immediately and recover restores account
      const suspendRes = await fetch(`${baseUrl}/v1/platform/security/users/${clientOnly.id}/suspend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: platAal2Cookie, origin: platOrigin },
        body: JSON.stringify({ confirm: true, reason: 'QA suspension test' })
      });
      assert.equal(suspendRes.status, 200);
      assert.equal(
        (await fetch(`${baseUrl}/v1/account/security/sessions`, { headers: { cookie: clientOnly.cookie, origin } })).status,
        401
      );

      const recoverRes = await fetch(`${baseUrl}/v1/platform/security/users/${clientOnly.id}/recover`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: platAal2Cookie, origin: platOrigin },
        body: JSON.stringify({ confirm: true, reason: 'QA recovery test' })
      });
      assert.equal(recoverRes.status, 200);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
