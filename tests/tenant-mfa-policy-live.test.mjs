import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

async function createAal1User(authBundle, adminPool, apiOrigin, reqOrigin, email, password) {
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
  await adminPool.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, $3, 'ACTIVE', false)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = false`,
    [created.id, email, email.split('@')[0]]
  );
  const signInRes = await fetch(`${apiOrigin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: reqOrigin },
    body: JSON.stringify({ email, password })
  });
  assert.equal(signInRes.status, 200);
  const cookie = signInRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { id: created.id, email, cookie, password };
}

test(
  'Tenant MFA LIVE: Platform policy management, REQUIRED/OPTIONAL/DISABLED enforcement, personal disable, AI actions & multi-tenant isolation',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 240_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const authBundle = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, authBundle);

      // Enable all entitlements + AI action agent for Tenant A
      await admin.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         SELECT $1, code, true FROM sv_control.feature_catalog
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.ai_tenant_config (
           tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
           provider_mode, monthly_request_quota, daily_rate_limit, daily_action_limit
         ) VALUES ($1, true, true, true, true, 'DETERMINISTIC', 500, 200, 100)
         ON CONFLICT (tenant_id) DO UPDATE
           SET ai_enabled = true, bi_enabled = true, action_agent_enabled = true, multi_step_workflow_enabled = true`,
        [f.tenant]
      );

      // Platform operators: insert operator record BEFORE signing in at platform origin (P0 portal isolation!)
      const platOrigin = 'http://127.0.0.1:5174';
      const createPlatUser = async (email, password, enableMfa) => {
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
           ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = $4`,
          [created.id, email, email.split('@')[0], enableMfa]
        );
        await admin.query(
          `INSERT INTO sv_control.operator (user_id, email, role, active)
           VALUES ($1, $2, 'PLATFORM_ADMIN', true)
           ON CONFLICT (user_id) DO UPDATE SET role = 'PLATFORM_ADMIN', active = true`,
          [created.id, email]
        );
        const sRes = await fetch(`${baseUrl}/api/platform-auth/sign-in/email`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: platOrigin, 'x-sv-portal': 'PLATFORM' },
          body: JSON.stringify({ email, password })
        });
        assert.equal(sRes.status, 200);
        let cookie = sRes.headers.get('set-cookie')?.split(';')[0] ?? '';
        if (enableMfa) {
          const enRes = await fetch(`${baseUrl}/api/platform-auth/two-factor/enable`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie, origin: platOrigin },
            body: JSON.stringify({ password })
          });
          assert.equal(enRes.status, 200);
          const enData = await enRes.json();
          const sec = new URL(enData.totpURI).searchParams.get('secret');
          const { createHmac } = await import('node:crypto');
          const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
          let bits = '';
          for (const ch of sec.toUpperCase()) {
            const idx = alpha.indexOf(ch);
            if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
          }
          const bytes = [];
          for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
          const b = Buffer.alloc(8);
          b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
          const h = createHmac('sha1', Buffer.from(bytes)).update(b).digest();
          const off = h[h.length - 1] & 0xf;
          const totp = String((h.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
          const vRes = await fetch(`${baseUrl}/api/platform-auth/two-factor/verify-totp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie, origin: platOrigin },
            body: JSON.stringify({ code: totp })
          });
          assert.equal(vRes.status, 200);
          cookie = vRes.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        }
        return { id: created.id, email, cookie };
      };
      const platAal1 = await createPlatUser(
        `plat-aal1-${randomUUID().slice(0, 6)}@test.invalid`,
        'PlatPass!12345',
        false
      );
      const platAal2 = await createPlatUser(
        `plat-aal2-${randomUUID().slice(0, 6)}@test.invalid`,
        'PlatPass!12345',
        true
      );

      // 1. Platform operator without aal2 is rejected (403)
      const platDenyRes = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal1.cookie, origin },
        body: JSON.stringify({ mfaPolicy: 'REQUIRED', confirm: true, reason: 'Enforce strict MFA' })
      });
      assert.equal(platDenyRes.status, 403);

      // 2. Platform operator with aal2 sets Tenant A to REQUIRED with audit
      const platSetReq = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal2.cookie, origin },
        body: JSON.stringify({ mfaPolicy: 'REQUIRED', confirm: true, reason: 'Initial compliance policy' })
      });
      assert.equal(platSetReq.status, 200);
      const platSetReqJson = await platSetReq.json();
      assert.equal(platSetReqJson.mfa_policy, 'REQUIRED');
      assert.equal(platSetReqJson.mfa_required_for_all, true);

      // 3. Create an aal1 user in Tenant A (OWNER) and test REQUIRED enforcement
      const aal1User = await createAal1User(
        authBundle,
        admin,
        baseUrl,
        origin,
        `owner-aal1-${randomUUID().slice(0, 6)}@test.invalid`,
        'OwnerPass!12345'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OWNER', true, ARRAY['core.context.read','admin.company','ai.action.use','sales.orders.create']::text[])`,
        [f.tenant, aal1User.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
         FROM sv_control.license_assignment
         WHERE tenant_id = $1 AND user_id = $3
         LIMIT 1`,
        [f.tenant, aal1User.id, f.owner.id]
      );

      // Status discovery succeeds at aal1, but disable is rejected (403) and system-settings is rejected (403)
      const reqStatus = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/status`, {
        headers: { cookie: aal1User.cookie, origin }
      });
      assert.equal(reqStatus.status, 200);
      const reqStatusJson = await reqStatus.json();
      assert.equal(reqStatusJson.tenant_policy, 'REQUIRED');
      assert.equal(reqStatusJson.can_disable_personal_mfa, false);

      const reqSettingsBlocked = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, {
        headers: { cookie: aal1User.cookie, origin }
      });
      assert.equal(reqSettingsBlocked.status, 403);

      const reqDisableBlocked = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/disable`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: aal1User.cookie, origin },
        body: JSON.stringify({ currentPassword: aal1User.password, confirm: true })
      });
      assert.equal(reqDisableBlocked.status, 403);

      // 4. Switch Tenant A to OPTIONAL; aal1 user without MFA can run business + AI actions
      const platSetOpt = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal2.cookie, origin },
        body: JSON.stringify({ mfaPolicy: 'OPTIONAL', confirm: true, reason: 'Allow user choice' })
      });
      assert.equal(platSetOpt.status, 200);

      const optSettingsOk = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, {
        headers: { cookie: aal1User.cookie, origin }
      });
      assert.equal(optSettingsOk.status, 200);

      const optAiPreview = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: aal1User.cookie, origin },
        body: JSON.stringify({
          actionId: 'sales.create_order',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          rawInput: {
            customerId: f.customer,
            lines: [{ productId: f.product, quantity: '1', unitPrice: '100.0000' }]
          }
        })
      });
      assert.equal(optAiPreview.status, 201);
      const optAiPreviewJson = await optAiPreview.json();
      assert.equal(optAiPreviewJson.plan.preview.requiresMfa, false);
      const optAiConfirm = await fetch(
        `${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/${optAiPreviewJson.plan.id}/confirm`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: aal1User.cookie, origin },
          body: JSON.stringify({
            confirmationToken: optAiPreviewJson.plan.confirmationToken,
            payloadHash: optAiPreviewJson.plan.payloadHash,
            organizationId: f.organization,
            branchId: f.branch,
            warehouseId: f.warehouse
          })
        }
      );
      assert.equal(optAiConfirm.status, 201);

      // 5. Personal MFA disable on enrolled user in OPTIONAL tenant
      const optEnrolled = await createBaUserWithSession(
        authBundle,
        admin,
        baseUrl,
        origin,
        `opt-enrolled-${randomUUID().slice(0, 6)}@test.invalid`,
        'OptEnrolled!12345'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OPERATOR', true, ARRAY['core.context.read']::text[])`,
        [f.tenant, optEnrolled.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
         FROM sv_control.license_assignment
         WHERE tenant_id = $1 AND user_id = $3
         LIMIT 1`,
        [f.tenant, optEnrolled.id, f.owner.id]
      );

      const badPwdDisable = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/disable`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: optEnrolled.cookie, origin },
        body: JSON.stringify({ currentPassword: 'WrongPassword!1', confirm: true })
      });
      assert.equal(badPwdDisable.status, 401);

      const disableOk = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/disable`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: optEnrolled.cookie, origin },
        body: JSON.stringify({ currentPassword: 'OptEnrolled!12345', confirm: true })
      });
      assert.equal(disableOk.status, 200);
      const disableOkJson = await disableOk.json();
      assert.equal(disableOkJson.personal_mfa_enrolled, false);
      assert.ok(disableOkJson.sessions_revoked >= 1);

      // Stale session cookie must be rejected (401)
      const staleSessionRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/status`, {
        headers: { cookie: optEnrolled.cookie, origin }
      });
      assert.equal(staleSessionRes.status, 401);

      // 6. Switch Tenant A to DISABLED; aal1 owner can run CORE_ADMIN system-settings without MFA,
      //    while Platform Admin still requires aal2 AND cross-tenant REQUIRED Tenant B rejects aal1User!
      const platSetDis = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: platAal2.cookie, origin },
        body: JSON.stringify({ mfaPolicy: 'DISABLED', confirm: true, reason: 'Client requested MFA off' })
      });
      assert.equal(platSetDis.status, 200);

      const disabledAdminPatch = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/system-settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: aal1User.cookie, origin },
        body: JSON.stringify({ sessionTimeoutMinutes: 60 })
      });
      assert.equal(disabledAdminPatch.status, 200);

      // Platform Admin still denies aal1 even when tenant is DISABLED
      const platStillNeedsMfa = await fetch(`${baseUrl}/v1/platform/tenants/${f.tenant}/mfa-policy`, {
        headers: { cookie: platAal1.cookie, origin }
      });
      assert.equal(platStillNeedsMfa.status, 403);

      // Same aal1User in Tenant B (REQUIRED) is denied (403)
      const tenantB = randomUUID();
      await admin.query(
        `INSERT INTO sv_control.tenant (id, name, status) VALUES ($1, 'Tenant B Required', 'ACTIVE')`,
        [tenantB]
      );
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_policy, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, 'REQUIRED', true, now())`,
        [tenantB]
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active)
         VALUES ($1, $2, 'OWNER', true)`,
        [tenantB, aal1User.id]
      );
      const tenantBDenied = await fetch(`${baseUrl}/v1/tenants/${tenantB}/system-settings`, {
        headers: { cookie: aal1User.cookie, origin }
      });
      assert.equal(tenantBDenied.status, 403);

      // Outsider cross-tenant denial in DISABLED Tenant A
      const outsiderDenied = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/mfa/status`, {
        headers: { cookie: f.outsider.cookie, origin }
      });
      assert.equal(outsiderDenied.status, 403);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
