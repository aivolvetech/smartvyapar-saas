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
    process.env.AUTH_DATABASE_URL &&
    process.env.ADMIN_DATABASE_URL &&
    process.env.BETTER_AUTH_SECRET &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveEnv
  ? false
  : 'BLOCKED: Live PostgreSQL (Neon) and Better Auth credentials not configured locally';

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

async function waitForApiReady(port, getChild, restartChild, retries = 140) {
  const url = `http://127.0.0.1:${port}/v1/health/ready`;
  let restarts = 0;
  for (let i = 0; i < retries; i++) {
    const c = getChild();
    if (c && c.exitCode !== null && restarts < 4) {
      restarts += 1;
      await warmupNeonDns([
        process.env.ADMIN_DATABASE_URL,
        process.env.TENANT_DATABASE_URL,
        process.env.AUTH_DATABASE_URL
      ]);
      restartChild();
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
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
  if (signInRes.status !== 200) {
    const errBody = await signInRes.text().catch(() => '');
    assert.equal(signInRes.status, 200, `sign-in failed for ${email}: ${errBody}`);
  }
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

function startApiChild(port, extraEnv = {}) {
  const baseUrl = `http://127.0.0.1:${port}`;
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
        BETTER_AUTH_URL: baseUrl,
        ...extraEnv
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stdout?.resume();
  child.stderr.on('data', (d) => process.stderr.write(d));
  return child;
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
    for (let i = 0; i < 6; i++) {
      try {
        await dns.promises.lookup(host, { family: 4 });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }
}

test('M07 live security & Service Request acceptance across Neon PostgreSQL + NestJS API', { skip: skipReason }, async () => {
  await warmupNeonDns([
    process.env.ADMIN_DATABASE_URL,
    process.env.TENANT_DATABASE_URL,
    process.env.AUTH_DATABASE_URL
  ]);
  const runTag = randomBytes(4).toString('hex');
  const apiPort = 3240 + Math.floor(Math.random() * 50);
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const origin = apiBase;
  const env = parseEnv({ ...process.env, PORT: String(apiPort), BETTER_AUTH_URL: apiBase });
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
  const bundle = createBetterAuthInstance(env);
  let child = startApiChild(apiPort);

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const planId = randomUUID();
  const createdUsers = [];

  try {
    await waitForApiReady(apiPort, () => child, () => {
      child = startApiChild(apiPort);
    });
    console.error('[M07] initial API ready on port', apiPort);

    // 1. Create isolated plan (max_custom_objects = 2 to test quota overflow cleanly) & two isolated tenants
    const fullLic = (
      await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user'`)
    ).rows[0];
    const readOnlyLic = (
      await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'read_only_user'`)
    ).rows[0];
    assert.ok(fullLic && readOnlyLic);

    await adminPool.query(
      `INSERT INTO sv_control.subscription_plan (
         id, code, name, max_seats, max_organizations, max_branches, max_warehouses,
         max_custom_objects, max_custom_fields, monthly_price_minor
       ) VALUES ($1,$2,'M07 Quota Test Plan',10,3,5,5,2,12,0)`,
      [planId, `m07_test_${runTag}`]
    );

    const ownerUser = await createBaUserWithSession(
      bundle,
      adminPool,
      apiBase,
      origin,
      `m07-owner-${runTag}@aivolve.in`,
      `Sv#Pass_${runTag}!`,
      true
    );
    const memberUser = await createBaUserWithSession(
      bundle,
      adminPool,
      apiBase,
      origin,
      `m07-member-${runTag}@aivolve.in`,
      `Sv#Pass_${runTag}!`,
      true
    );
    const roUser = await createBaUserWithSession(
      bundle,
      adminPool,
      apiBase,
      origin,
      `m07-ro-${runTag}@aivolve.in`,
      `Sv#Pass_${runTag}!`,
      true
    );
    const tenantBAdmin = await createBaUserWithSession(
      bundle,
      adminPool,
      apiBase,
      origin,
      `m07-tb-${runTag}@aivolve.in`,
      `Sv#Pass_${runTag}!`,
      true
    );
    createdUsers.push(ownerUser.id, memberUser.id, roUser.id, tenantBAdmin.id);

    const memberCookie = await memberUser.verifyTotp();
    const roCookie = await roUser.verifyTotp();
    const tenantBCookie = await tenantBAdmin.verifyTotp();
    console.error('[M07] step 1: 4 users created');

    // Provision Tenant A & Tenant B directly via DB (cleanly seeded isolated test tenants)
    for (const [tid, slug, admId] of [
      [tenantA, `m07-sr-a-${runTag}`, ownerUser.id],
      [tenantB, `m07-sr-b-${runTag}`, tenantBAdmin.id]
    ]) {
      await adminPool.query(
        `INSERT INTO sv_control.tenant (id, slug, name, status) VALUES ($1,$2,$3,'ACTIVE')`,
        [tid, slug, `M07 Tenant ${slug}`]
      );
      await adminPool.query(
        `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
         VALUES ($1,$2,'ACTIVE','MONTHLY', now() - interval '1 day', now() + interval '30 days')`,
        [tid, planId]
      );
      await adminPool.query(
        `INSERT INTO sv_control.license (tenant_id, status, seats, expires_at, license_type_id)
         VALUES ($1,'ACTIVE',10, now() + interval '30 days', $2)`,
        [tid, fullLic.id]
      );
      await adminPool.query(
        `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
         VALUES ($1,$2,5,true), ($1,$3,5,true)`,
        [tid, fullLic.id, readOnlyLic.id]
      );
      await adminPool.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1,$2,'OWNER',true, ARRAY['core.context.read','admin.customization','admin.access'])`,
        [tid, admId]
      );
      await adminPool.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, assigned_by, expires_at)
         VALUES ($1,$2,'ACTIVE',$3,$2, now() + interval '30 days')`,
        [tid, admId, fullLic.id]
      );
    }

    await adminPool.query(
      `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
       VALUES ($1,$2,'OPERATOR',true, ARRAY['core.context.read']),
              ($1,$3,'OPERATOR',true, ARRAY['core.context.read'])`,
      [tenantA, memberUser.id, roUser.id]
    );
    await adminPool.query(
      `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, assigned_by, expires_at)
       VALUES ($1,$2,'ACTIVE',$3,$4, now() + interval '30 days'),
              ($1,$5,'ACTIVE',$6,$4, now() + interval '30 days')`,
      [tenantA, memberUser.id, fullLic.id, ownerUser.id, roUser.id, readOnlyLic.id]
    );

    // Seed profiles & assign Member and ReadOnly profiles via owner API
    const unverifiedMfaCreate = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerUser.aal1Cookie,
      body: {
        apiName: 'blocked_no_mfa',
        singularLabel: 'Blocked',
        pluralLabel: 'Blocked'
      }
    });
    assert.equal(unverifiedMfaCreate.status, 403);
    const ownerCookie = await ownerUser.verifyTotp();

    const profRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/profiles`, { cookie: ownerCookie });
    assert.equal(profRes.status, 200);
    const salesProfile = await jsonReq(apiBase, `/v1/tenants/${tenantA}/profiles`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        code: `SR_AGENT_${runTag}`.toUpperCase().slice(0, 24),
        name: 'Service Desk Agent',
        allowedModules: ['core', 'sales']
      }
    });
    assert.equal(salesProfile.status, 201);
    const restrictedProfileId = salesProfile.json.id;

    // Grant core.context.read to salesProfile + hide estimated_amount via FLS!
    const setPermRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/profiles/${restrictedProfileId}/permissions`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: {
        permissions: [{ code: 'core.context.read', allowed: true }]
      }
    });
    assert.equal(setPermRes.status, 200);

    const setFlsRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/profiles/${restrictedProfileId}/fields`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: {
        fields: [
          {
            objectName: 'service_request',
            fieldName: 'estimated_amount',
            canRead: false,
            canEdit: false
          }
        ]
      }
    });
    assert.equal(setFlsRes.status, 200);

    await adminPool.query(
      `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, profile_id)
       VALUES ($1,$2,$3), ($1,$4,$3)`,
      [tenantA, memberUser.id, restrictedProfileId, roUser.id]
    );

    // 2. Create Lookup target object "account_ref" (count = 1/2 quota) + "service_request" (count = 2/2 quota)
    console.error('[M07] step 2: tenants & FLS ready');
    const acctObj = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        apiName: 'account_ref',
        singularLabel: 'Customer Account',
        pluralLabel: 'Customer Accounts',
        recordNameLabel: 'Account Name',
        recordNameType: 'TEXT'
      }
    });
    assert.equal(acctObj.status, 201);
    assert.equal(
      (await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${acctObj.json.id}/publish`, {
        method: 'POST',
        cookie: ownerCookie
      })).status,
      201
    );

    const srObj = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        apiName: 'service_request',
        singularLabel: 'Service Request',
        pluralLabel: 'Service Requests',
        description: 'Customer technical service ticket',
        recordNameLabel: 'Summary',
        recordNameType: 'AUTO_NUMBER',
        autoNumberFormat: 'SR-{0000}'
      }
    });
    assert.equal(srObj.status, 201);
    const srObjId = srObj.json.id;

    // Duplicate API name must return 409
    const dupObj = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { apiName: 'service_request', singularLabel: 'Dup', pluralLabel: 'Dups' }
    });
    assert.equal(dupObj.status, 409);

    // Atomic quota overflow (max_custom_objects = 2 exhausted!)
    const overQuotaObj = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { apiName: 'third_object', singularLabel: 'Third', pluralLabel: 'Thirds' }
    });
    assert.equal(overQuotaObj.status, 409);

    // Direct quota manipulation from restricted tenant role must be rejected
    await assert.rejects(
      () =>
        withTenantScope(tenantPool, ownerUser.id, tenantA, (c) =>
          c.query(`SELECT sv_control.consume_tenant_quota($1, 'custom_objects', 1)`, [tenantB])
        ),
      /TENANT_CONTEXT_MISMATCH|TENANT_CONTEXT_REQUIRED|CROSS_TENANT|42501/
    );

    // Create all 7 Service Request fields + unique & lookup fields
    const fieldsSpec = [
      { apiName: 'request_number', label: 'Request Number', fieldType: 'AUTO_NUMBER', autoNumberFormat: 'REQ-{0000}' },
      { apiName: 'customer_name', label: 'Customer Name', fieldType: 'TEXT', required: true },
      { apiName: 'request_date', label: 'Request Date', fieldType: 'DATE', required: true },
      {
        apiName: 'priority',
        label: 'Priority',
        fieldType: 'PICKLIST',
        required: true,
        picklistValues: ['Low', 'Medium', 'High', 'Critical']
      },
      {
        apiName: 'status',
        label: 'Status',
        fieldType: 'PICKLIST',
        required: true,
        picklistValues: ['Open', 'In Progress', 'Resolved', 'Closed']
      },
      { apiName: 'estimated_amount', label: 'Estimated Amount', fieldType: 'CURRENCY' },
      { apiName: 'description', label: 'Description', fieldType: 'LONG_TEXT' },
      { apiName: 'ticket_ref', label: 'Ticket Code', fieldType: 'TEXT', uniqueEnforced: true },
      { apiName: 'customer_account', label: 'Customer Account', fieldType: 'LOOKUP', lookupObjectId: acctObj.json.id }
    ];
    for (let i = 0; i < fieldsSpec.length; i++) {
      const fRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}/fields`, {
        method: 'POST',
        cookie: ownerCookie,
        body: { ...fieldsSpec[i], sortOrder: (i + 1) * 10 }
      });
      assert.equal(fRes.status, 201, `Field ${fieldsSpec[i].apiName} failed: ${JSON.stringify(fRes.json)}`);
    }

    // Publish Service Request object -> version 1 snapshot
    const pubSr = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}/publish`, {
      method: 'POST',
      cookie: ownerCookie
    });
    assert.equal(pubSr.status, 201);
    assert.equal(pubSr.json.published_version, 1);

    // API name immutable after publish!
    const renameAfterPub = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { apiName: 'renamed_sr' }
    });
    assert.equal(renameAfterPub.status, 400);

    // Configure Object CRUD Permissions for Service Desk Agent profile
    console.error('[M07] step 3: SR object + 9 fields published');
    const setObjPerms = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/customization/objects/${srObjId}/permissions`,
      {
        method: 'PUT',
        cookie: ownerCookie,
        body: {
          permissions: [
            {
              profileId: restrictedProfileId,
              canRead: true,
              canCreate: true,
              canUpdate: true,
              canDelete: false
            }
          ]
        }
      }
    );
    assert.equal(setObjPerms.status, 200);

    // Page Layout + Publish v1 -> Update -> Publish v2
    const layoutRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}/layouts`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'Service Request Default Layout',
        layoutType: 'ALL',
        isDefault: true,
        sections: [
          {
            id: 'sec_main',
            title: 'Request Overview',
            columns: 2,
            fields: [
              { fieldApiName: 'customer_name', requiredUi: true },
              { fieldApiName: 'request_date', requiredUi: true },
              { fieldApiName: 'priority' },
              { fieldApiName: 'status' },
              { fieldApiName: 'estimated_amount' },
              { fieldApiName: 'description' }
            ]
          }
        ]
      }
    });
    assert.equal(layoutRes.status, 201);
    const layoutId = layoutRes.json.id;
    assert.equal(
      (await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/layouts/${layoutId}/publish`, {
        method: 'POST',
        cookie: ownerCookie
      })).json.published_version,
      1
    );
    assert.equal(
      (await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/layouts/${layoutId}/publish`, {
        method: 'POST',
        cookie: ownerCookie
      })).json.published_version,
      2
    );

    // 2 Record Types (STANDARD_SR for everyone, URGENT_SR with restricted picklist & profile allowlist)
    const rtStd = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}/record-types`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        developerName: 'STANDARD_SR',
        label: 'Standard Service Request',
        isDefault: true,
        layoutId
      }
    });
    assert.equal(rtStd.status, 201);

    const rtUrgent = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects/${srObjId}/record-types`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        developerName: 'URGENT_SR',
        label: 'Urgent Escalation',
        isDefault: false,
        layoutId,
        picklistRestrictions: { priority: ['High', 'Critical'] },
        allowedProfileIds: [restrictedProfileId]
      }
    });
    assert.equal(rtUrgent.status, 201);

    // Validation Rule: Critical priority requires positive estimated_amount (or non-blank description)
    // Reject SQL/eval injection rule first!
    const badRule = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/customization/objects/${srObjId}/validation-rules`,
      {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          ruleName: 'Unsafe_SQL_Rule',
          expressionJson: {
            op: 'EQUALS_VALUE',
            field: 'priority',
            value: "Critical'; DROP TABLE dynamic_record; --"
          },
          errorMessage: 'Blocked'
        }
      }
    );
    assert.equal(badRule.status, 400);

    const valRule = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/customization/objects/${srObjId}/validation-rules`,
      {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          ruleName: 'Critical_Requires_Description',
          expressionJson: {
            op: 'AND',
            children: [
              { op: 'EQUALS_VALUE', field: 'priority', value: 'Critical' },
              { op: 'IS_BLANK', field: 'description' }
            ]
          },
          errorFieldApiName: 'description',
          errorMessage: 'Critical Service Requests require an incident description.'
        }
      }
    );
    assert.equal(valRule.status, 201);

    // Custom Tab + Shared List View
    const tabRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/tabs/${srObjId}`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: { label: 'Service Requests', iconKey: 'wrench', sortOrder: 10, active: true }
    });
    assert.equal(tabRes.status, 200);

    const viewRes = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/views`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'Urgent High-Priority Queue',
        visibility: 'SHARED',
        isDefault: true,
        columns: ['name', 'record_number', 'customer_name', 'priority', 'status'],
        filters: [{ field: 'priority', operator: 'EQUALS', value: 'Critical' }],
        filterLogic: 'AND'
      }
    });
    assert.equal(viewRes.status, 201);

    // Seed Customer Account record in Tenant A and Tenant B for lookup isolation test
    const acctRecordA = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/account_ref/records`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { name: 'Bharat Distributors Pvt Ltd', data: {} }
    });
    assert.equal(acctRecordA.status, 201);

    // Tenant B creates its own custom object to prove cross-tenant lookup & metadata isolation
    const objB = await jsonReq(apiBase, `/v1/tenants/${tenantB}/customization/objects`, {
      method: 'POST',
      cookie: tenantBCookie,
      body: { apiName: 'account_ref', singularLabel: 'Acct B', pluralLabel: 'Accts B' }
    });
    assert.equal(objB.status, 201);
    await jsonReq(apiBase, `/v1/tenants/${tenantB}/customization/objects/${objB.json.id}/publish`, {
      method: 'POST',
      cookie: tenantBCookie
    });
    const recB = await jsonReq(apiBase, `/v1/tenants/${tenantB}/objects/account_ref/records`, {
      method: 'POST',
      cookie: tenantBCookie,
      body: { name: 'Cross Tenant Victim', data: {} }
    });
    assert.equal(recB.status, 201);

    // 4. Runtime bundle & FLS enforcement verification as Member user
    console.error('[M07] step 4: layouts, RTs, rules, views, lookup records ready');
    const memberRuntime = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/runtime`, {
      cookie: memberCookie
    });
    assert.equal(memberRuntime.status, 200);
    assert.equal(memberRuntime.json.fields.some((f) => f.api_name === 'estimated_amount'), false);

    // Writing FLS hidden field estimated_amount rejected (403)
    const flsWrite = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: memberCookie,
      body: {
        recordTypeId: rtUrgent.json.id,
        data: {
          customer_name: 'Mehta Foods',
          request_date: '2026-12-09',
          priority: 'High',
          status: 'Open',
          estimated_amount: 5000
        }
      }
    });
    assert.equal(flsWrite.status, 403);

    // Picklist restriction on URGENT_SR blocks 'Low' (400)
    const restrictedPicklistFail = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: memberCookie,
      body: {
        recordTypeId: rtUrgent.json.id,
        data: {
          customer_name: 'Mehta Foods',
          request_date: '2026-12-09',
          priority: 'Low',
          status: 'Open'
        }
      }
    });
    assert.equal(restrictedPicklistFail.status, 400);

    // Declarative Validation Rule fires for Critical + blank description (400)
    const ruleFire = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: memberCookie,
      body: {
        recordTypeId: rtUrgent.json.id,
        data: {
          customer_name: 'Mehta Foods',
          request_date: '2026-12-09',
          priority: 'Critical',
          status: 'Open'
        }
      }
    });
    assert.equal(ruleFire.status, 400);
    assert.ok(String(ruleFire.json.message).includes('incident description'));

    // Cross-tenant Lookup rejected (400)
    const crossLookup = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        recordTypeId: rtStd.json.id,
        data: {
          customer_name: 'Mehta Foods',
          request_date: '2026-12-09',
          priority: 'High',
          status: 'Open',
          customer_account: recB.json.id
        }
      }
    });
    assert.equal(crossLookup.status, 400);

    // Owner creates SR-0001 with estimated_amount = 12500 (to test FLS hiding when Member queries)
    const sr1 = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'POS Terminal Down',
        recordTypeId: rtStd.json.id,
        data: {
          customer_name: 'Bharat Distributors Pvt Ltd',
          request_date: '2026-12-09',
          priority: 'Critical',
          status: 'Open',
          estimated_amount: 12500,
          description: 'Terminal failed at billing counter #2',
          ticket_ref: 'TKT-9001',
          customer_account: acctRecordA.json.id
        }
      }
    });
    assert.equal(sr1.status, 201);
    assert.equal(sr1.json.record_number, 'SR-0001');
    assert.equal(sr1.json.data_json.request_number, 'REQ-0001');

    // Duplicate unique ticket_ref rejected with 409 Conflict
    const dupUnique = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'Duplicate Ticket Ref',
        recordTypeId: rtStd.json.id,
        data: {
          customer_name: 'Other',
          request_date: '2026-12-09',
          priority: 'Low',
          status: 'Open',
          ticket_ref: 'tkt-9001'
        }
      }
    });
    assert.equal(dupUnique.status, 409);

    // Member lists records using Shared List View -> FLS MUST strip estimated_amount from data_json!
    const memberList = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records?viewId=${viewRes.json.id}`,
      { cookie: memberCookie }
    );
    assert.equal(memberList.status, 200);
    assert.equal(memberList.json.total, 1);
    assert.equal('estimated_amount' in memberList.json.items[0].data_json, false);

    // Member attempting to filter or sort by FLS-hidden field estimated_amount rejected with 403!
    const flsFilterAttempt = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records?filterField=estimated_amount&filterOp=GT&filterValue=0`,
      { cookie: memberCookie }
    );
    assert.equal(flsFilterAttempt.status, 403);
    const flsSortAttempt = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records?sortField=estimated_amount`,
      { cookie: memberCookie }
    );
    assert.equal(flsSortAttempt.status, 403);

    // Phase 0 regression: custom-field sort + count query must NOT fail with PG 08P01
    const ownerCustomNumSort = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records?sortField=estimated_amount&sortDir=DESC`,
      { cookie: ownerCookie }
    );
    assert.equal(ownerCustomNumSort.status, 200);
    assert.equal(ownerCustomNumSort.json.total, 1);
    const ownerCustomPickSort = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records?sortField=priority&sortDir=ASC`,
      { cookie: ownerCookie }
    );
    assert.equal(ownerCustomPickSort.status, 200);
    assert.equal(ownerCustomPickSort.json.total, 1);

    // Optimistic Concurrency Control: Member updates SR-0001 to version 2, stale version 1 fails with 409
    const updOk = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records/${sr1.json.id}`, {
      method: 'PATCH',
      cookie: memberCookie,
      body: {
        version: 1,
        data: { status: 'In Progress' }
      }
    });
    assert.equal(updOk.status, 200);
    assert.equal(updOk.json.version, 2);

    const staleUpd = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records/${sr1.json.id}`,
      {
        method: 'PATCH',
        cookie: memberCookie,
        body: {
          version: 1,
          data: { status: 'Resolved' }
        }
      }
    );
    assert.equal(staleUpd.status, 409);

    // Read-only licensed user blocked from creating/updating records
    const roWrite = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/service_request/records`, {
      method: 'POST',
      cookie: roCookie,
      body: {
        data: { customer_name: 'X', request_date: '2026-12-09', priority: 'Low', status: 'Open' }
      }
    });
    assert.equal(roWrite.status, 403);

    // Cross-tenant metadata & record access from Tenant B blocked with 403
    const crossTenantList = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records`,
      { cookie: tenantBCookie }
    );
    assert.equal(crossTenantList.status, 403);

    // Phase 0 regression: parent-child org -> branch -> warehouse validation & strict NULL scope blocking
    const org1Id = randomUUID();
    const org2Id = randomUUID();
    const br1Id = randomUUID();
    const br2Id = randomUUID();
    const wh1Id = randomUUID();
    const wh2Id = randomUUID();
    await adminPool.query(
      `INSERT INTO sv_data.organization (id, tenant_id, code, name, legal_name)
       VALUES ($1,$3,'ORG1','Org One','Org One Pvt Ltd'), ($2,$3,'ORG2','Org Two','Org Two Pvt Ltd')`,
      [org1Id, org2Id, tenantA]
    );
    await adminPool.query(
      `INSERT INTO sv_data.branch (id, tenant_id, organization_id, code, name)
       VALUES ($1,$3,$4,'BR1','Branch One'), ($2,$3,$5,'BR2','Branch Two')`,
      [br1Id, br2Id, tenantA, org1Id, org2Id]
    );
    await adminPool.query(
      `INSERT INTO sv_data.warehouse (id, tenant_id, organization_id, branch_id, code, name)
       VALUES ($1,$3,$6,$4,'WH1','WH One'), ($2,$3,$7,$5,'WH2','WH Two')`,
      [wh1Id, wh2Id, tenantA, br1Id, br2Id, org1Id, org2Id]
    );

    const mismatchedScopeCreate = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records`,
      {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          recordTypeId: rtStd.json.id,
          branchId: br1Id,
          warehouseId: wh2Id,
          data: {
            customer_name: 'Mismatch',
            request_date: '2026-12-09',
            priority: 'Low',
            status: 'Open'
          }
        }
      }
    );
    assert.equal(mismatchedScopeCreate.status, 400);

    // Account record strictly in branch2 / warehouse2 for cross-branch lookup rejection
    const acctBr2 = await jsonReq(apiBase, `/v1/tenants/${tenantA}/objects/account_ref/records`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { name: 'Branch2 Account', organizationId: org2Id, branchId: br2Id, warehouseId: wh2Id, data: {} }
    });
    assert.equal(acctBr2.status, 201);

    // Scope memberUser strictly to org1 / branch1 / warehouse1
    await adminPool.query(
      `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id) VALUES ($1,$2,$3)`,
      [tenantA, memberUser.id, br1Id]
    );
    await adminPool.query(
      `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
      [tenantA, memberUser.id, wh1Id]
    );

    // Scoped member CANNOT read or mutate NULL-scoped sr1
    const scopedNullList = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records`,
      { cookie: memberCookie }
    );
    assert.equal(scopedNullList.status, 200);
    assert.equal(scopedNullList.json.total, 0);
    const scopedNullGet = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records/${sr1.json.id}`,
      { cookie: memberCookie }
    );
    assert.equal(scopedNullGet.status, 403);
    const scopedNullPatch = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records/${sr1.json.id}`,
      { method: 'PATCH', cookie: memberCookie, body: { version: 2, data: { status: 'Closed' } } }
    );
    assert.equal(scopedNullPatch.status, 403);

    // Scoped member CANNOT bind lookup record belonging to branch2 / wh2
    const crossScopeLookup = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records`,
      {
        method: 'POST',
        cookie: memberCookie,
        body: {
          recordTypeId: rtUrgent.json.id,
          warehouseId: wh1Id,
          data: {
            customer_name: 'Branch1 Customer',
            request_date: '2026-12-09',
            priority: 'High',
            status: 'Open',
            customer_account: acctBr2.json.id
          }
        }
      }
    );
    assert.equal(crossScopeLookup.status, 403);

    // Scoped member CAN create using warehouseId only (auto-derives branch1 & org1)
    const srScopedOk = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/objects/service_request/records`,
      {
        method: 'POST',
        cookie: memberCookie,
        body: {
          recordTypeId: rtUrgent.json.id,
          warehouseId: wh1Id,
          data: {
            customer_name: 'Branch1 Customer',
            request_date: '2026-12-09',
            priority: 'High',
            status: 'Open'
          }
        }
      }
    );
    assert.equal(srScopedOk.status, 201);
    assert.equal(srScopedOk.json.organization_id, org1Id);
    assert.equal(srScopedOk.json.branch_id, br1Id);
    assert.equal(srScopedOk.json.warehouse_id, wh1Id);

    // Archiving account_ref releases custom_objects quota so a replacement object can be created
    const archAcct = await jsonReq(
      apiBase,
      `/v1/tenants/${tenantA}/customization/objects/${acctObj.json.id}/archive`,
      { method: 'POST', cookie: ownerCookie }
    );
    assert.equal(archAcct.status, 201);
    const afterQuotaRelease = await jsonReq(apiBase, `/v1/tenants/${tenantA}/customization/objects`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { apiName: 'warranty_claim', singularLabel: 'Warranty Claim', pluralLabel: 'Warranty Claims' }
    });
    assert.equal(afterQuotaRelease.status, 201);

    // 5. Persistence across full API server restart!
    console.error('[M07] restarting API for persistence check');
    child.kill();
    await new Promise((r) => setTimeout(r, 400));
    const restartPort = apiPort + 1;
    const restartBase = `http://127.0.0.1:${restartPort}`;
    child = startApiChild(restartPort);
    await waitForApiReady(restartPort, () => child, () => {
      child = startApiChild(restartPort);
    });
    console.error('[M07] restarted API ready on port', restartPort);

    const postRestartRead = await jsonReq(
      restartBase,
      `/v1/tenants/${tenantA}/objects/service_request/records/${sr1.json.id}`,
      { cookie: ownerCookie }
    );
    assert.equal(postRestartRead.status, 200);
    assert.equal(postRestartRead.json.record.record_number, 'SR-0001');
    assert.equal(postRestartRead.json.record.version, 2);
    assert.equal(postRestartRead.json.record.data_json.status, 'In Progress');
    assert.equal(postRestartRead.json.record.data_json.estimated_amount, 12500);
    assert.ok(postRestartRead.json.history.length >= 2);
    console.error('[M07] post-restart verification passed');
  } finally {
    child?.kill('SIGKILL');
    const tids = [tenantA, tenantB];
    const cleanupTables = [
      'sv_data.dynamic_record_history',
      'sv_data.dynamic_record_unique_index',
      'sv_data.dynamic_record',
      'sv_data.custom_tab_definition',
      'sv_data.validation_rule_definition',
      'sv_data.list_view_definition',
      'sv_data.record_type_definition',
      'sv_data.page_layout_version',
      'sv_data.page_layout_definition',
      'sv_data.custom_field_definition',
      'sv_data.custom_object_permission',
      'sv_data.custom_object_version',
      'sv_data.custom_object_definition',
      'sv_data.field_permission',
      'sv_data.profile_permission',
      'sv_data.user_access_assignment',
      'sv_data.user_warehouse_assignment',
      'sv_data.user_branch_assignment',
      'sv_data.warehouse',
      'sv_data.branch',
      'sv_data.organization',
      'sv_data.profile',
      'sv_control.tenant_quota',
      'sv_control.license_assignment',
      'sv_control.tenant_license_allocation',
      'sv_control.license',
      'sv_control.subscription',
      'sv_control.membership'
    ];
    for (const tbl of cleanupTables) {
      await adminPool.query(`DELETE FROM ${tbl} WHERE tenant_id = ANY($1::uuid[])`, [tids]).catch(() => {});
    }
    await adminPool.query(`DELETE FROM sv_control.tenant WHERE id = ANY($1::uuid[])`, [tids]).catch(() => {});
    await adminPool.query(`DELETE FROM sv_control.subscription_plan WHERE id = $1`, [planId]).catch(() => {});
    if (createdUsers.length > 0) {
      await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = ANY($1::text[])`, [createdUsers]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = ANY($1::text[])`, [createdUsers]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = ANY($1::text[])`, [createdUsers]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = ANY($1::text[])`, [createdUsers]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.user WHERE id = ANY($1::uuid[])`, [createdUsers]).catch(() => {});
    }
    await Promise.allSettled([tenantPool.end(), adminPool.end(), bundle.pool?.end()]);
    console.error('[M07] cleanup complete');
  }
});
