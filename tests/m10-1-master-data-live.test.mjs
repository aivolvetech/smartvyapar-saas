import './helpers/neon-dns-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createDatabasePool, withTenantScope } from '../packages/database/dist/index.js';

dns.setDefaultResultOrder('ipv4first');

const hasLiveEnv = Boolean(
  process.env.TENANT_DATABASE_URL &&
  process.env.PLATFORM_DATABASE_URL &&
  process.env.WORKER_DATABASE_URL &&
  process.env.AUTH_DATABASE_URL &&
  process.env.ADMIN_DATABASE_URL &&
  process.env.BETTER_AUTH_SECRET &&
  !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveEnv
  ? false
  : 'BLOCKED: Live PostgreSQL (Neon) and Better Auth credentials not configured locally';

const M10_OWNER_GRANTS = [
  'core.context.read',
  'core.preference.write',
  'admin.customization',
  'admin.automation',
  'admin.users',
  'admin.access',
  'admin.apps',
  'admin.company',
  'admin.organization',
  'master_data.read',
  'master_data.create',
  'master_data.update',
  'master_data.archive',
  'products.read',
  'products.create',
  'products.update',
  'products.delete',
  'customers.read',
  'customers.create',
  'customers.update',
  'customers.delete',
  'suppliers.read',
  'suppliers.create',
  'suppliers.update',
  'suppliers.delete',
  'suppliers.bank_details.read',
  'suppliers.bank_details.edit',
  'pricing.read',
  'pricing.create',
  'pricing.update',
  'pricing.delete',
  'pricing.override_min_price',
  'tax.read',
  'tax.create',
  'tax.update'
];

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

async function warmupNeonDns(urls) {
  const hosts = Array.from(
    new Set(
      urls
        .filter(Boolean)
        .map((u) => {
          try {
            return new URL(u).hostname;
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  );
  for (const host of hosts) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await dns.promises.lookup(host, { family: 4 });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
}

function startApiChild(port) {
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [
      '--import',
      './tests/helpers/neon-dns-preload.mjs',
      '--env-file-if-exists=apps/api/.env',
      'apps/api/dist/main.js'
    ],
    {
      env: {
        ...process.env,
        PORT: String(port),
        BETTER_AUTH_URL: origin,
        SV_DISABLE_AUTOMATION_POLL: 'true'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stdout?.resume();
  child.stderr.on('data', (d) => process.stderr.write(d));
  return child;
}

async function waitForApiReady(port, getChild, restartChild, retries = 200) {
  const url = `http://127.0.0.1:${port}/v1/health/ready`;
  let restarts = 0;
  for (let i = 0; i < retries; i++) {
    const child = getChild();
    if (child.exitCode !== null) {
      if (restarts < 2) {
        restarts++;
        restartChild();
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw new Error(`API child exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API failed readiness at ${url}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function jsonReq(baseUrl, path, { method = 'GET', cookie, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

async function createBaUserWithSession(bundle, adminPool, baseUrl, origin, email, password) {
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
     VALUES ($1, $2, $3, 'ACTIVE', true)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = true`,
    [userId, email, email.split('@')[0]]
  );

  let signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password })
  });
  if (signInRes.status >= 500) {
    await new Promise((r) => setTimeout(r, 800));
    signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ email, password })
    });
  }
  assert.equal(signInRes.status, 200);
  const aal1Cookie = signInRes.headers.get('set-cookie').split(';')[0];
  const totpEnable = await jsonReq(baseUrl, '/api/auth/two-factor/enable', {
    method: 'POST',
    cookie: aal1Cookie,
    headers: { Origin: origin },
    body: { password }
  });
  assert.equal(totpEnable.status, 200);
  const secret = new URL(totpEnable.json.totpURI).searchParams.get('secret');
  const vRes = await fetch(`${baseUrl}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aal1Cookie, Origin: origin },
    body: JSON.stringify({ code: generateTotp(secret) })
  });
  assert.equal(vRes.status, 200);
  const cookie = vRes.headers.get('set-cookie')?.split(';')[0] ?? aal1Cookie;
  return { id: userId, email, cookie };
}

test(
  'M10.1 + Phase 0 LIVE: Master Data QA Acceptance (20+ Products), Pricing Precedence, Security, RLS, Standard Objects & M09 Insights FLS',
  { skip: skipReason, timeout: 600000 },
  async () => {
    const port = 34600 + Math.floor(Math.random() * 400);
    const origin = `http://127.0.0.1:${port}`;
    const baseUrl = `${origin}/v1`;
    const env = parseEnv({
      ...process.env,
      PORT: String(port),
      BETTER_AUTH_URL: origin
    });

    const adminPool = createDatabasePool({
      connectionString: process.env.ADMIN_DATABASE_URL,
      max: 4,
      connectionTimeoutMillis: 45000
    });
    const tenantPool = createDatabasePool({
      connectionString: process.env.TENANT_DATABASE_URL,
      max: 4,
      connectionTimeoutMillis: 45000
    });
    adminPool.on('error', () => {});
    tenantPool.on('error', () => {});
    const authBundle = createBetterAuthInstance(env);
    authBundle.pool?.on?.('error', () => {});
    let apiChild = startApiChild(port);

    const createdTenantIds = [];
    const createdUserIds = [];
    const planId = randomUUID();

    try {
      await warmupNeonDns([
        process.env.ADMIN_DATABASE_URL,
        process.env.TENANT_DATABASE_URL,
        process.env.AUTH_DATABASE_URL
      ]);
      await waitForApiReady(
        port,
        () => apiChild,
        () => {
          apiChild = startApiChild(port);
        }
      );

      const suffix = randomBytes(4).toString('hex');
      const pw = `SvM10!${suffix}#99`;
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();
      createdTenantIds.push(tenantAId, tenantBId);

      const adminA = await createBaUserWithSession(
        authBundle,
        adminPool,
        origin,
        origin,
        `m10-admina-${suffix}@test.local`,
        pw
      );
      const opA = await createBaUserWithSession(
        authBundle,
        adminPool,
        origin,
        origin,
        `m10-opa-${suffix}@test.local`,
        pw
      );
      const lockedA = await createBaUserWithSession(
        authBundle,
        adminPool,
        origin,
        origin,
        `m10-locka-${suffix}@test.local`,
        pw
      );
      const adminB = await createBaUserWithSession(
        authBundle,
        adminPool,
        origin,
        origin,
        `m10-adminb-${suffix}@test.local`,
        pw
      );
      createdUserIds.push(adminA.id, opA.id, lockedA.id, adminB.id);

      const fullLicenseId = (
        await adminPool.query(
          `SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`
        )
      ).rows[0].id;

      await adminPool.query(
        `INSERT INTO sv_control.subscription_plan (
           id, code, name, max_seats, max_organizations, max_branches, max_warehouses,
           max_custom_objects, max_custom_fields, max_automation_executions, monthly_price_minor
         ) VALUES ($1,$2,'M10 QA Plan',25,5,10,10,50,250,250,0)`,
        [planId, `m10_plan_${suffix}`]
      );

      for (const [tId, slug, ownerId, members] of [
        [
          tenantAId,
          `m10a-${suffix}`,
          adminA.id,
          [
            { id: adminA.id, role: 'OWNER', grants: M10_OWNER_GRANTS },
            {
              id: opA.id,
              role: 'OPERATOR',
              grants: [
                'core.context.read',
                'core.preference.write',
                'products.read',
                'customers.read',
                'suppliers.read',
                'pricing.read',
                'pricing.update',
                'tax.read'
              ]
            },
            { id: lockedA.id, role: 'OPERATOR', grants: ['core.context.read'] }
          ]
        ],
        [
          tenantBId,
          `m10b-${suffix}`,
          adminB.id,
          [{ id: adminB.id, role: 'OWNER', grants: M10_OWNER_GRANTS }]
        ]
      ]) {
        await adminPool.query(
          `INSERT INTO sv_control.tenant (id, slug, name, status) VALUES ($1,$2,$3,'ACTIVE')`,
          [tId, slug, `M10 QA ${slug}`]
        );
        await adminPool.query(
          `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
           VALUES ($1,$2,'ACTIVE','MONTHLY', now() - interval '1 day', now() + interval '30 days')`,
          [tId, planId]
        );
        await adminPool.query(
          `INSERT INTO sv_control.license (tenant_id, status, seats, expires_at, license_type_id)
           VALUES ($1,'ACTIVE',20, now() + interval '30 days', $2)`,
          [tId, fullLicenseId]
        );
        await adminPool.query(
          `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
           VALUES ($1,$2,20,true)`,
          [tId, fullLicenseId]
        );
        for (const feat of [
          'product_catalog',
          'customer_management',
          'supplier_management',
          'pricing_management',
          'tax_configuration'
        ]) {
          await adminPool.query(
            `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled) VALUES ($1,$2,true)
             ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
            [tId, feat]
          );
        }
        for (const u of members) {
          await adminPool.query(
            `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants) VALUES ($1,$2,$3,true,$4)`,
            [tId, u.id, u.role, u.grants]
          );
          await adminPool.query(
            `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, assigned_by, expires_at)
             VALUES ($1,$2,'ACTIVE',$3,$4, now() + interval '30 days')`,
            [tId, u.id, fullLicenseId, ownerId]
          );
        }
      }

      // Create Profile for opA with FLS & object access configured explicitly
      const profOpRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          code: `M10_OP_${suffix}`.toUpperCase().slice(0, 24),
          name: 'Restricted Sales Operator',
          allowedModules: [
            'core',
            'product_catalog',
            'customer_management',
            'supplier_management',
            'pricing_management',
            'tax_configuration'
          ]
        }
      });
      assert.equal(profOpRes.status, 201, JSON.stringify(profOpRes.json));
      const profOpId = profOpRes.json.id;
      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profOpId}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { code: 'core.context.read', allowed: true },
            { code: 'products.read', allowed: true },
            { code: 'customers.read', allowed: true },
            { code: 'suppliers.read', allowed: true },
            { code: 'pricing.read', allowed: true },
            { code: 'pricing.update', allowed: true },
            { code: 'tax.read', allowed: true }
          ]
        }
      });
      await adminPool.query(
        `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, profile_id) VALUES ($1,$2,$3)`,
        [tenantAId, opA.id, profOpId]
      );

      // ==================== PHASE 0: M09 getRecordInsights Lookup FLS & Approval/Task/Execution Isolation ====================
      const dealerObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'dealer_p0',
          singularLabel: 'Dealer P0',
          pluralLabel: 'Dealers P0',
          recordNameLabel: 'Dealer Name'
        }
      });
      const orderObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'order_p0',
          singularLabel: 'Order P0',
          pluralLabel: 'Orders P0',
          recordNameLabel: 'Order Ref'
        }
      });
      assert.equal(dealerObj.status, 201);
      assert.equal(orderObj.status, 201);

      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${orderObj.json.id}/fields`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            apiName: 'dealer_ref',
            label: 'Dealer Ref',
            fieldType: 'LOOKUP',
            lookupObjectId: dealerObj.json.id
          }
        }
      );
      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${dealerObj.json.id}/publish`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin }
        }
      );
      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${orderObj.json.id}/publish`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin }
        }
      );

      for (const objId of [dealerObj.json.id, orderObj.json.id]) {
        await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${objId}/permissions`, {
          method: 'PUT',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            permissions: [
              {
                profileId: profOpId,
                canRead: true,
                canCreate: false,
                canUpdate: false,
                canDelete: false
              }
            ]
          }
        });
      }
      // Hide order_p0.dealer_ref from opA via FLS!
      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profOpId}/fields`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          fields: [
            { objectName: 'order_p0', fieldName: 'dealer_ref', canRead: false, canEdit: false }
          ]
        }
      });

      const dRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/dealer_p0/records`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { name: 'Confidential P0 Dealer' }
      });
      assert.equal(dRec.status, 201);
      const oRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/order_p0/records`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { name: 'Private Order Linked', data: { dealer_ref: dRec.json.id } }
      });
      assert.equal(oRec.status, 201);

      // Seed admin-only approval process/request, admin-only task, and workflow execution on dRec
      const dummyProcId = randomUUID();
      await adminPool.query(
        `INSERT INTO sv_data.approval_process_definition (id, tenant_id, api_name, name, object_id, steps_json, created_by)
         VALUES ($1,$2,$3,'Dealer P0 Approval',$4,'[]'::jsonb,$5)`,
        [dummyProcId, tenantAId, `p0_ap_${suffix}`, dealerObj.json.id, adminA.id]
      );
      await adminPool.query(
        `INSERT INTO sv_data.approval_request (tenant_id, process_id, object_id, record_id, submitted_by, status, summary)
         VALUES ($1,$2,$3,$4,$5,'PENDING','Admin approval secret')`,
        [tenantAId, dummyProcId, dealerObj.json.id, dRec.json.id, adminA.id]
      );
      await adminPool.query(
        `INSERT INTO sv_data.workflow_task (tenant_id, title, object_id, record_id, assigned_to_user_id, created_by_user_id, status, priority)
         VALUES ($1,'Admin Private Task',$2,$3,$4,$4,'OPEN','HIGH')`,
        [tenantAId, dealerObj.json.id, dRec.json.id, adminA.id]
      );
      const dummyWfId = randomUUID();
      await adminPool.query(
        `INSERT INTO sv_data.workflow_definition (id, tenant_id, api_name, name, object_id, trigger_type, status, active, created_by, updated_by)
         VALUES ($1,$2,$3,'Dummy P0 WF',$4,'MANUAL','PUBLISHED',true,$5,$5)`,
        [dummyWfId, tenantAId, `p0_wf_${suffix}`, dealerObj.json.id, adminA.id]
      );
      await adminPool.query(
        `INSERT INTO sv_data.workflow_execution (tenant_id, workflow_id, version_number, idempotency_key, trigger_type, object_id, record_id, execution_user_id, correlation_id, status, timeout_at)
         VALUES ($1,$2,1,$3,'MANUAL',$4,$5,$6,$7,'COMPLETED', now() + interval '5 minutes')`,
        [
          tenantAId,
          dummyWfId,
          `p0_key_${suffix}`,
          dealerObj.json.id,
          dRec.json.id,
          adminA.id,
          `corr_${suffix}`
        ]
      );

      const insightsAdmin = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/records/dealer_p0/${dRec.json.id}/insights`,
        {
          cookie: adminA.cookie
        }
      );
      assert.equal(insightsAdmin.status, 200);
      assert.equal(insightsAdmin.json.relatedLists.length, 1);
      assert.equal(insightsAdmin.json.approvals.length, 1);
      assert.equal(insightsAdmin.json.tasks.length, 1);
      assert.equal(insightsAdmin.json.executions.length, 1);

      const insightsOp = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/records/dealer_p0/${dRec.json.id}/insights`,
        {
          cookie: opA.cookie
        }
      );
      assert.equal(insightsOp.status, 200);
      assert.equal(
        insightsOp.json.relatedLists.length,
        0,
        'Hidden lookup field FLS must conceal child related list'
      );
      assert.equal(
        insightsOp.json.approvals.length,
        0,
        'Admin approval must not leak to uninvolved operator'
      );
      assert.equal(
        insightsOp.json.tasks.length,
        0,
        'Admin task must not leak to uninvolved operator'
      );
      assert.equal(
        insightsOp.json.executions.length,
        0,
        'Workflow executions require admin.automation'
      );

      // ==================== M10.1 MASTER DATA, SECURITY & QA ACCEPTANCE ====================

      // 1. Unauthorized role denied & Disabled commercial feature denied
      const deniedProd = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        cookie: lockedA.cookie
      });
      assert.equal(deniedProd.status, 403);

      await adminPool.query(
        `UPDATE sv_control.entitlement SET enabled = false WHERE tenant_id = $1 AND feature_code = 'pricing_management'`,
        [tenantAId]
      );
      const disabledFeatRes = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/price-books`,
        { cookie: adminA.cookie }
      );
      assert.equal(disabledFeatRes.status, 403);
      await adminPool.query(
        `UPDATE sv_control.entitlement SET enabled = true WHERE tenant_id = $1 AND feature_code = 'pricing_management'`,
        [tenantAId]
      );

      // 2. Categories & Hierarchy Cycle Prevention
      const catBev = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/categories`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'BEV', name: 'Beverages' }
      });
      assert.equal(catBev.status, 201, JSON.stringify(catBev.json));
      const catCarb = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/categories`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'CARB', name: 'Carbonated Drinks', parentCategoryId: catBev.json.id }
      });
      assert.equal(catCarb.status, 201);
      const catStaples = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/categories`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'STPL', name: 'Staples & Grains' }
      });
      assert.equal(catStaples.status, 201);

      const cycleCat = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/categories/${catBev.json.id}`,
        {
          method: 'PATCH',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { version: catBev.json.version, parentCategoryId: catCarb.json.id }
        }
      );
      assert.equal(cycleCat.status, 409, 'Category hierarchy cycle must be rejected');
      assert.match(cycleCat.json.message, /Circular category hierarchy/i);

      const dupCat = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/categories`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'BEV', name: 'Duplicate Beverages' }
      });
      assert.equal(dupCat.status, 409);

      // 3. Brands
      const brandAqua = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/brands`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'AQUA', name: 'AquaPure Beverages', manufacturer: 'AquaPure Foods Pvt Ltd' }
      });
      assert.equal(brandAqua.status, 201);
      const brandKisan = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/brands`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: 'KISAN', name: 'Kisan Harvest', manufacturer: 'Kisan Agro' }
      });
      assert.equal(brandKisan.status, 201);

      // 4. Units of Measure (Seed 8 defaults)
      const seedUnits = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/units/seed-defaults`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {}
        }
      );
      assert.equal(seedUnits.status, 201);
      assert.ok(seedUnits.json.length >= 8);
      const uomByCode = Object.fromEntries(seedUnits.json.map((u) => [u.code, u]));

      // 5. Tax Rates & GST Calculation API
      const gst18 = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/tax-rates`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          taxCode: 'GST18',
          name: 'GST 18%',
          taxType: 'GST',
          ratePercent: '18.00',
          cgstPercent: '9.00',
          sgstPercent: '9.00',
          igstPercent: '18.00',
          roundingMode: 'HALF_UP',
          roundingScale: 2,
          effectiveFrom: '2026-01-01'
        }
      });
      assert.equal(gst18.status, 201);
      const exempt0 = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/tax-rates`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          taxCode: 'EXEMPT0',
          name: 'Exempt Goods 0%',
          taxType: 'EXEMPT',
          ratePercent: '0.00',
          effectiveFrom: '2026-01-01'
        }
      });
      assert.equal(exempt0.status, 201);

      const taxCalcIntra = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/tax-rates/calculate`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            taxRateId: gst18.json.id,
            unitPrice: '1000.00',
            quantity: '2',
            taxInclusive: false,
            supplyType: 'INTRA_STATE'
          }
        }
      );
      assert.equal(taxCalcIntra.status, 200);
      assert.equal(taxCalcIntra.json.cgst_amount, '180.00');
      assert.equal(taxCalcIntra.json.sgst_amount, '180.00');
      assert.equal(taxCalcIntra.json.gross_amount, '2360.00');

      // 6. Standard Object Customization (M07) & Workflow Trigger (M08) on `product`
      const seedStd = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/standard-objects/seed`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {}
        }
      );
      assert.equal(seedStd.status, 201);
      assert.deepEqual(seedStd.json.map((object) => object.api_name).sort(), [
        'brand',
        'customer',
        'goods_receipt',
        'inventory_transaction',
        'physical_stock_count',
        'price_book',
        'product',
        'product_category',
        'purchase_invoice',
        'purchase_order',
        'purchase_return',
        'sales_credit_note',
        'sales_delivery',
        'sales_invoice',
        'sales_order',
        'sales_quotation',
        'sales_return',
        'stock_transfer',
        'supplier',
        'supplier_debit_note',
        'tax_rate',
        'warehouse_location'
      ]);
      const stdObjs = Object.fromEntries(seedStd.json.map((o) => [o.api_name, o]));

      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${stdObjs.product.id}/fields`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { apiName: 'shelf_life_days', label: 'Shelf Life (Days)', fieldType: 'INTEGER' }
        }
      );
      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${stdObjs.product.id}/fields`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            apiName: 'internal_margin_note',
            label: 'Internal Margin Note',
            fieldType: 'TEXT'
          }
        }
      );
      const ruleCreate = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${stdObjs.product.id}/validation-rules`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            ruleName: 'Positive_Shelf_Life',
            errorFieldApiName: 'shelf_life_days',
            errorMessage: 'Shelf life must be at least 1 day when provided',
            expressionJson: {
              op: 'AND',
              children: [
                { op: 'IS_NOT_BLANK', field: 'shelf_life_days' },
                { op: 'NUMERIC_COMPARE', field: 'shelf_life_days', comparator: 'LT', value: 1 }
              ]
            }
          }
        }
      );
      assert.equal(ruleCreate.status, 201, JSON.stringify(ruleCreate.json));
      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/customization/objects/${stdObjs.product.id}/publish`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin }
        }
      );
      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profOpId}/fields`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          fields: [
            { objectName: 'product', fieldName: 'shelf_life_days', canRead: true, canEdit: true },
            {
              objectName: 'product',
              fieldName: 'internal_margin_note',
              canRead: false,
              canEdit: false
            }
          ]
        }
      });

      const stdWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: `prod_notify_${suffix}`,
          name: 'Product Created Audit Notify',
          triggerType: 'RECORD_CREATED',
          objectId: stdObjs.product.id,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'a',
                type: 'ACTION',
                label: 'Notify',
                x: 120,
                y: 0,
                config: {
                  actionKind: 'CREATE_NOTIFICATION',
                  notificationTitle: 'New SKU Added',
                  notificationBody: 'Catalog updated'
                }
              },
              { id: 'e', type: 'END', label: 'End', x: 240, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'a' },
              { id: 'e2', source: 'a', target: 'e' }
            ]
          }
        }
      });
      assert.equal(stdWf.status, 201);
      await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/automation/workflows/${stdWf.json.id}/publish`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin }
        }
      );

      // Validation rule rejects negative custom shelf_life_days
      const badRuleProd = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          productCode: 'QA-BAD-RULE',
          name: 'Invalid Shelf Life Item',
          baseUomId: uomByCode.PCS.id,
          customData: { shelf_life_days: -5 }
        }
      });
      assert.equal(badRuleProd.status, 400);

      // Unsafe XSS image URL rejected
      const badImgProd = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          productCode: 'QA-BAD-IMG',
          name: 'XSS Product',
          baseUomId: uomByCode.PCS.id,
          imageUrl: 'javascript:alert(1)'
        }
      });
      assert.equal(badImgProd.status, 400);

      // 7. Create 20 Representative QA Products (with Alternate CASE=12 PCS & Barcodes)
      const qaProducts = [];
      for (let i = 1; i <= 20; i++) {
        const num = String(i).padStart(2, '0');
        const created = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            productCode: `QA-PRD-${num}`,
            name: `QA Product ${num} Packaged Water`,
            sku: `SKU-QA-${num}`,
            primaryBarcode: `8901000000${num}1`,
            categoryId: i <= 10 ? catBev.json.id : catStaples.json.id,
            subcategoryId: i <= 10 ? catCarb.json.id : null,
            brandId: i <= 10 ? brandAqua.json.id : brandKisan.json.id,
            hsnSacCode: i <= 10 ? '22011010' : '10063020',
            productType: 'GOODS',
            baseUomId: uomByCode.PCS.id,
            taxRateId: i <= 10 ? gst18.json.id : exempt0.json.id,
            taxInclusive: false,
            purchasePrice: String(15 + i) + '.00',
            sellingPrice: String(20 + i * 2) + '.00',
            mrp: String(25 + i * 2) + '.00',
            minSellingPrice: String(18 + i) + '.00',
            batchTracking: i <= 5,
            expiryTracking: i <= 5,
            alternateUoms: [{ uomId: uomByCode.CASE.id, conversionFactor: '12' }],
            customData: { shelf_life_days: 180, internal_margin_note: 'Restricted HQ Margin Note' }
          }
        });
        assert.equal(
          created.status,
          201,
          `Failed creating QA-PRD-${num}: ${JSON.stringify(created.json)}`
        );
        qaProducts.push(created.json);
      }

      // Confirm NO duplicate dynamic_record rows created for standard product objects
      const dynProdRows = (
        await adminPool.query(
          `SELECT count(*)::int AS cnt FROM sv_data.dynamic_record WHERE tenant_id = $1 AND object_id = $2`,
          [tenantAId, stdObjs.product.id]
        )
      ).rows[0].cnt;
      assert.equal(
        dynProdRows,
        0,
        'Standard objects must not duplicate authoritative rows into sv_data.dynamic_record'
      );

      // Confirm FLS hides internal_margin_note from opA while keeping shelf_life_days
      const prod1Op = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/products/${qaProducts[0].id}`,
        {
          cookie: opA.cookie
        }
      );
      assert.equal(prod1Op.status, 200);
      assert.equal(prod1Op.json.custom_data_json.shelf_life_days, 180);
      assert.equal(prod1Op.json.custom_data_json.internal_margin_note, undefined);

      // Verify M08 outbox emitted for standard product creation
      const prodOutboxCnt = (
        await adminPool.query(
          `SELECT count(*)::int AS cnt FROM sv_data.automation_outbox WHERE tenant_id = $1 AND object_id = $2 AND event_type = 'RECORD_CREATED'`,
          [tenantAId, stdObjs.product.id]
        )
      ).rows[0].cnt;
      assert.ok(prodOutboxCnt >= 20, `Expected >=20 product outbox events, got ${prodOutboxCnt}`);

      // Duplicate product code & duplicate barcode rejection + Barcode lookup + UOM Conversion
      const dupCode = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { productCode: 'QA-PRD-01', name: 'Duplicate Code', baseUomId: uomByCode.PCS.id }
      });
      assert.equal(dupCode.status, 409);

      const dupBarcode = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          productCode: 'QA-DUP-BC',
          name: 'Dup Barcode',
          primaryBarcode: '8901000000011',
          baseUomId: uomByCode.PCS.id
        }
      });
      assert.equal(dupBarcode.status, 409);

      const byBarcode = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/products/barcode/8901000000011`,
        {
          cookie: opA.cookie
        }
      );
      assert.equal(byBarcode.status, 200);
      assert.equal(byBarcode.json.product_code, 'QA-PRD-01');

      const convRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/units/convert`, {
        method: 'POST',
        cookie: opA.cookie,
        headers: { Origin: origin },
        body: {
          productId: qaProducts[0].id,
          fromUomId: uomByCode.CASE.id,
          toUomId: uomByCode.PCS.id,
          quantity: '5'
        }
      });
      assert.equal(convRes.status, 200);
      assert.equal(convRes.json.convertedQuantity, '60');

      // Optimistic concurrency on product PATCH
      const stalePatch = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/products/${qaProducts[0].id}`,
        {
          method: 'PATCH',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { version: 99, description: 'Stale write attempt' }
        }
      );
      assert.equal(stalePatch.status, 409);

      // 8. Price Books, Tiers, Unauthorized Floor Override, Precedence & Immutable Revision History
      const retailBook = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/price-books`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          code: 'PB-RET',
          name: 'Retail Standard Book',
          bookType: 'RETAIL',
          isDefault: true,
          priority: 100
        }
      });
      const distBook = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/price-books`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          code: 'PB-DIST',
          name: 'Distributor Rate Book',
          bookType: 'DISTRIBUTOR',
          priority: 50
        }
      });
      assert.equal(retailBook.status, 201);
      assert.equal(distBook.status, 201);

      const retEntry = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/price-books/${retailBook.json.id}/entries`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            productId: qaProducts[0].id,
            purchasePrice: '16.00',
            sellingPrice: '24.00',
            mrp: '30.00',
            minSellingPrice: '20.00',
            effectiveFrom: '2026-01-01',
            tiers: [{ minQty: '10', maxQty: '49', unitPrice: '22.00' }]
          }
        }
      );
      assert.equal(retEntry.status, 201);

      const distEntry = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/price-books/${distBook.json.id}/entries`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: {
            productId: qaProducts[0].id,
            purchasePrice: '16.00',
            sellingPrice: '19.50',
            mrp: '30.00',
            minSellingPrice: '18.00',
            effectiveFrom: '2026-01-01'
          }
        }
      );
      assert.equal(distEntry.status, 201);

      // opA lacks pricing.override_min_price -> lowering sellingPrice below minSellingPrice MUST return 403!
      const unauthFloorOverride = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/price-books/${retailBook.json.id}/entries/${retEntry.json.id}`,
        {
          method: 'PATCH',
          cookie: opA.cookie,
          headers: { Origin: origin },
          body: {
            version: retEntry.json.version,
            sellingPrice: '17.00',
            reason: 'Unauthorized discount attempt'
          }
        }
      );
      assert.equal(unauthFloorOverride.status, 403);

      // 9. Customers & Suppliers (GSTIN validation, Distributor hierarchy, Bank Masking)
      const badGstin = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/customers`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { customerCode: 'BAD-GST', name: 'Bad GST Cust', gstin: '96AAPFU0939F1ZV' }
      });
      assert.equal(badGstin.status, 400);

      const distCust = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/customers`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          customerCode: 'CUST-DIST-1',
          name: 'Metro QA Distributor',
          customerType: 'DISTRIBUTOR',
          gstin: '27AAPFU0939F1ZV',
          pan: 'AAPFU0939F',
          assignedPriceBookId: distBook.json.id,
          creditLimit: '250000.00',
          billingAddress: {
            label: 'HQ',
            line1: 'Plot 12 MIDC',
            city: 'Pune',
            state: 'Maharashtra',
            postalCode: '411019'
          }
        }
      });
      assert.equal(distCust.status, 201, JSON.stringify(distCust.json));

      const retailCust = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/customers`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          customerCode: 'CUST-RET-1',
          name: 'Corner Kirana Store',
          customerType: 'RETAILER',
          parentDistributorId: distCust.json.id
        }
      });
      assert.equal(retailCust.status, 201);

      // Price resolution tests
      const walkInPrice = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/pricing/resolve`,
        {
          method: 'POST',
          cookie: opA.cookie,
          headers: { Origin: origin },
          body: {
            productId: qaProducts[0].id,
            quantity: '1',
            asOfDate: '2026-06-15',
            includeTaxBreakdown: true
          }
        }
      );
      assert.equal(walkInPrice.status, 200);
      assert.equal(walkInPrice.json.resolution_source, 'DEFAULT_PRICE_BOOK');
      assert.equal(Number(walkInPrice.json.unit_selling_price), 24);
      assert.equal(walkInPrice.json.tax_breakdown.total_tax_amount, '4.32');

      const tierCasePrice = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/pricing/resolve`,
        {
          method: 'POST',
          cookie: opA.cookie,
          headers: { Origin: origin },
          body: {
            productId: qaProducts[0].id,
            uomId: uomByCode.CASE.id,
            quantity: '1',
            asOfDate: '2026-06-15'
          }
        }
      );
      assert.equal(tierCasePrice.status, 200);
      assert.equal(tierCasePrice.json.derivation_mode, 'DERIVED_FROM_BASE_UOM');
      // 1 CASE = 12 base PCS -> triggers tier 10..49 @ 22.00 * 12 = 264.0000 per CASE
      assert.equal(Number(tierCasePrice.json.unit_selling_price), 264);
      assert.ok(tierCasePrice.json.applied_tier_id);

      const distResolved = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/pricing/resolve`,
        {
          method: 'POST',
          cookie: opA.cookie,
          headers: { Origin: origin },
          body: {
            productId: qaProducts[0].id,
            customerId: distCust.json.id,
            quantity: '1',
            asOfDate: '2026-06-15'
          }
        }
      );
      assert.equal(distResolved.status, 200);
      assert.equal(distResolved.json.resolution_source, 'CUSTOMER_PRICE_BOOK');
      assert.equal(Number(distResolved.json.unit_selling_price), 19.5);

      // Supplier Master & Masked Bank Account Security
      const supRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/suppliers`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          supplierCode: 'SUP-01',
          name: 'Apex Packaging & Bottling',
          gstin: '27AAPFU0939F1ZV',
          bankAccountHolder: 'Apex Packaging',
          bankName: 'HDFC Bank',
          bankAccountNumber: '112233445566',
          bankIfsc: 'HDFC0001234'
        }
      });
      assert.equal(supRes.status, 201);
      assert.equal(supRes.json.bank_account_number, '112233445566');

      const supOp = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/suppliers/${supRes.json.id}`,
        {
          cookie: opA.cookie
        }
      );
      assert.equal(supOp.status, 200);
      assert.equal(
        supOp.json.bank_account_number,
        null,
        'Restricted banking account number must be null without suppliers.bank_details.read'
      );
      assert.equal(supOp.json.bank_account_masked, '********5566');

      // Immutable price revision history check + direct SQL mutation denial
      const revs = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/master-data/pricing/revisions?priceBookId=${retailBook.json.id}`,
        {
          cookie: adminA.cookie
        }
      );
      assert.equal(revs.status, 200);
      assert.ok(revs.json.length >= 1);

      await withTenantScope(tenantPool, adminA.id, tenantAId, async (client) => {
        await assert.rejects(
          () =>
            client.query(`DELETE FROM sv_data.price_revision_history WHERE tenant_id = $1`, [
              tenantAId
            ]),
          /permission denied|immutable|cannot be modified/i
        );
      });

      // 10. Universal Search across Standard Master Objects + Cross-Tenant RLS/API Isolation
      const searchOk = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/search?q=QA-PRD-01`,
        {
          cookie: opA.cookie
        }
      );
      assert.equal(searchOk.status, 200);
      assert.ok(
        searchOk.json.records.some(
          (r) => r.objectApiName === 'product' && r.recordId === qaProducts[0].id
        )
      );

      const searchDenied = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/search?q=QA-PRD-01`,
        {
          cookie: lockedA.cookie
        }
      );
      assert.equal(searchDenied.status, 200);
      assert.equal(
        searchDenied.json.records.filter((r) => r.objectApiName === 'product').length,
        0
      );

      // Cross-tenant API + RLS verification
      const crossApi = await jsonReq(baseUrl, `/tenants/${tenantAId}/master-data/products`, {
        cookie: adminB.cookie
      });
      assert.equal(crossApi.status, 403);
      const crossProd = await jsonReq(
        baseUrl,
        `/tenants/${tenantBId}/master-data/products/${qaProducts[0].id}`,
        {
          cookie: adminB.cookie
        }
      );
      assert.equal(crossProd.status, 404);

      await withTenantScope(tenantPool, adminB.id, tenantBId, async (client) => {
        const leaked = await client.query(
          `SELECT count(*)::int AS cnt FROM sv_data.product WHERE tenant_id = $1`,
          [tenantAId]
        );
        assert.equal(
          leaked.rows[0].cnt,
          0,
          'FORCE RLS must prevent Tenant B from seeing Tenant A products'
        );
      });
    } finally {
      await stopChild(apiChild);
      for (const tId of createdTenantIds) {
        await adminPool
          .query(`UPDATE sv_control.tenant SET status = 'SUSPENDED' WHERE id = $1`, [tId])
          .catch(() => {});
      }
      for (const uId of createdUserIds) {
        await adminPool
          .query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uId])
          .catch(() => {});
        await adminPool
          .query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uId])
          .catch(() => {});
        await adminPool
          .query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uId])
          .catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uId]).catch(() => {});
      }
      await Promise.allSettled([adminPool.end(), tenantPool.end(), authBundle.pool?.end()]);
    }
  }
);
