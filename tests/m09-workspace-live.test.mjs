import './helpers/neon-dns-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createDatabasePool, withTenantScope } from '../packages/database/dist/index.js';
import { resolveTenantCalendarDate } from '../apps/api/dist/automation/automation-worker.service.js';
import { verifyWorkerExecutionContext } from '../apps/api/dist/common/tenant-guard.helper.js';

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
  : 'BLOCKED: Live PostgreSQL (Neon), sv_worker_api, and Better Auth credentials not configured locally';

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
        SV_DISABLE_AUTOMATION_POLL: 'true',
        ...extraEnv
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
        // Ignore already exited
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
  assert.equal(signInRes.status, 200);
  const aal1Cookie = signInRes.headers.get('set-cookie').split(';')[0];

  if (!enableTotp) {
    return { id: userId, email, cookie: aal1Cookie };
  }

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
  'M09 + Phase 0 LIVE: Application Manager, Dashboards, Search, Branding, Preferences, Record Insights, and Scheduled Worker Fixes',
  { skip: skipReason, timeout: 420000 },
  async () => {
    const port = 34200 + Math.floor(Math.random() * 400);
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
    const workerPool = createDatabasePool({
      connectionString: process.env.WORKER_DATABASE_URL,
      max: 4,
      connectionTimeoutMillis: 45000
    });
    adminPool.on('error', () => {});
    workerPool.on('error', () => {});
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
        process.env.WORKER_DATABASE_URL,
        process.env.AUTH_DATABASE_URL
      ]);
      await waitForApiReady(port, () => apiChild, () => {
        apiChild = startApiChild(port);
      });

      const suffix = randomBytes(4).toString('hex');
      const pw = `SvM09!${suffix}#99`;
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();
      createdTenantIds.push(tenantAId, tenantBId);

      console.error('[M09-LIVE] API ready, creating test users...');
      const adminA = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m09-admina-${suffix}@test.local`, pw, true);
      const userA1 = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m09-u1-${suffix}@test.local`, pw, true);
      const userA2 = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m09-u2-${suffix}@test.local`, pw, true);
      const adminB = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m09-adminb-${suffix}@test.local`, pw, true);
      createdUserIds.push(adminA.id, userA1.id, userA2.id, adminB.id);
      console.error('[M09-LIVE] Users created, provisioning tenants...');

      const fullLicenseId = (
        await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
      ).rows[0].id;

      await adminPool.query(
        `INSERT INTO sv_control.subscription_plan (
           id, code, name, max_seats, max_organizations, max_branches, max_warehouses,
           max_custom_objects, max_custom_fields, max_automation_executions, monthly_price_minor
         ) VALUES ($1,$2,'M09 Workspace Plan',25,5,10,10,50,200,200,0)`,
        [planId, `m09_plan_${suffix}`]
      );

      for (const [tId, slug, ownerId, users] of [
        [tenantAId, `m09a-${suffix}`, adminA.id, [{ id: adminA.id, role: 'OWNER' }, { id: userA1.id, role: 'OPERATOR' }, { id: userA2.id, role: 'OPERATOR' }]],
        [tenantBId, `m09b-${suffix}`, adminB.id, [{ id: adminB.id, role: 'OWNER' }]]
      ]) {
        await adminPool.query(
          `INSERT INTO sv_control.tenant (id, slug, name, status) VALUES ($1,$2,$3,'ACTIVE')`,
          [tId, slug, `M09 Test ${slug}`]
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
        for (const u of users) {
          const grants =
            u.role === 'OWNER'
              ? [
                  'core.context.read',
                  'core.preference.write',
                  'admin.customization',
                  'admin.automation',
                  'admin.users',
                  'admin.access',
                  'admin.apps',
                  'admin.company',
                  'admin.organization'
                ]
              : ['core.context.read', 'core.preference.write'];
          await adminPool.query(
            `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
             VALUES ($1,$2,$3,true,$4)`,
            [tId, u.id, u.role, grants]
          );
          await adminPool.query(
            `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, assigned_by, expires_at)
             VALUES ($1,$2,'ACTIVE',$3,$4, now() + interval '30 days')`,
            [tId, u.id, fullLicenseId, ownerId]
          );
        }
      }

      // Create Profiles A and B
      const profARes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: `PROF_A_${suffix}`.toUpperCase().slice(0, 24), name: 'Profile A', allowedModules: ['core', 'sales'] }
      });
      assert.equal(profARes.status, 201, JSON.stringify(profARes.json));
      const profAId = profARes.json.id;

      const profBRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { code: `PROF_B_${suffix}`.toUpperCase().slice(0, 24), name: 'Profile B', allowedModules: ['core', 'sales'] }
      });
      assert.equal(profBRes.status, 201, JSON.stringify(profBRes.json));
      const profBId = profBRes.json.id;

      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profAId}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { code: 'core.context.read', allowed: true },
            { code: 'core.preference.write', allowed: true }
          ]
        }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profBId}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { code: 'core.context.read', allowed: true },
            { code: 'core.preference.write', allowed: true }
          ]
        }
      });

      await adminPool.query(
        `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, profile_id)
         VALUES ($1,$2,$3), ($1,$4,$5)`,
        [tenantAId, userA1.id, profAId, userA2.id, profBId]
      );

      // Setup Custom Objects: ticket_m09 (allowed for Prof A), secret_vault (denied for Prof A), child_note (lookup -> ticket_m09)
      const ticketObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'ticket_m09', singularLabel: 'Ticket', pluralLabel: 'Tickets', recordNameLabel: 'Subject' }
      });
      assert.equal(ticketObj.status, 201);
      const secretObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'secret_vault', singularLabel: 'Secret', pluralLabel: 'Secrets', recordNameLabel: 'Title' }
      });
      assert.equal(secretObj.status, 201);
      const childObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'child_note', singularLabel: 'Note', pluralLabel: 'Notes', recordNameLabel: 'Summary' }
      });
      assert.equal(childObj.status, 201);

      // Custom fields on ticket_m09: due_date, priority, secret_margin
      await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${ticketObj.json.id}/fields`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'due_date', label: 'Due Date', fieldType: 'DATE' }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${ticketObj.json.id}/fields`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'priority', label: 'Priority', fieldType: 'PICKLIST', picklistValues: ['High', 'Low'] }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${ticketObj.json.id}/fields`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'secret_margin', label: 'Secret Margin', fieldType: 'TEXT' }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${childObj.json.id}/fields`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { apiName: 'parent_ticket', label: 'Ticket', fieldType: 'LOOKUP', lookupObjectId: ticketObj.json.id }
      });

      // Publish all 3 objects + create tab for ticket_m09 + set permissions for profAId
      for (const objId of [ticketObj.json.id, secretObj.json.id, childObj.json.id]) {
        const pub = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${objId}/publish`, {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin }
        });
        assert.equal(pub.status, 201);
      }

      const pTick = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${ticketObj.json.id}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { profileId: profAId, canRead: true, canCreate: true, canUpdate: true, canDelete: false }
          ]
        }
      });
      assert.equal(pTick.status, 200, JSON.stringify(pTick.json));

      const pChild = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${childObj.json.id}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { profileId: profAId, canRead: true, canCreate: true, canUpdate: true, canDelete: false }
          ]
        }
      });
      assert.equal(pChild.status, 200, JSON.stringify(pChild.json));

      // Explicit zero access for profAId on secret_vault
      const pSec = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${secretObj.json.id}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            { profileId: profAId, canRead: false, canCreate: false, canUpdate: false, canDelete: false }
          ]
        }
      });
      assert.equal(pSec.status, 200, JSON.stringify(pSec.json));

      const flsRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${profAId}/fields`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          fields: [
            { objectName: 'ticket_m09', fieldName: 'due_date', canRead: true, canEdit: true },
            { objectName: 'ticket_m09', fieldName: 'priority', canRead: true, canEdit: true },
            { objectName: 'ticket_m09', fieldName: 'secret_margin', canRead: false, canEdit: false },
            { objectName: 'child_note', fieldName: 'parent_ticket', canRead: true, canEdit: true }
          ]
        }
      });
      assert.equal(flsRes.status, 200, JSON.stringify(flsRes.json));

      const tabRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/tabs/${ticketObj.json.id}`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { label: 'Tickets', iconKey: 'clipboard', sortOrder: 10, active: true }
      });
      assert.equal(tabRes.status, 200, JSON.stringify(tabRes.json));

      // 1. M09 Page Layout Highlights (FLS filtering) & Quick Actions + Record Insights
      const layRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${ticketObj.json.id}/layouts`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          name: 'Default Ticket Layout',
          layoutType: 'ALL',
          isDefault: true,
          sections: [
            {
              id: 'sec_1',
              title: 'Ticket Details',
              columns: 2,
              fields: [{ fieldApiName: 'due_date' }, { fieldApiName: 'priority' }, { fieldApiName: 'secret_margin' }]
            }
          ],
          highlightsFields: ['due_date', 'priority', 'secret_margin'],
          quickActions: ['EDIT', 'CLONE', 'SUBMIT_APPROVAL']
        }
      });
      assert.equal(layRes.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/layouts/${layRes.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      const rtUserA1 = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/ticket_m09/runtime`, {
        cookie: userA1.cookie
      });
      assert.equal(rtUserA1.status, 200);
      assert.deepEqual(rtUserA1.json.layouts[0].highlights_fields_json, ['due_date', 'priority']);
      assert.ok(!rtUserA1.json.layouts[0].highlights_fields_json.includes('secret_margin'));
      assert.deepEqual(rtUserA1.json.layouts[0].quick_actions_json, ['EDIT', 'CLONE', 'SUBMIT_APPROVAL']);

      // Seed 52 ticket records for today's date in Asia/Kolkata + verify reverse-lookup insights
      const todayIst = resolveTenantCalendarDate('Asia/Kolkata', 0);
      const t1Rec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/ticket_m09/records`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          name: 'Alpha Search Ticket',
          data: { due_date: todayIst, priority: 'High', secret_margin: 'CONFIDENTIAL_NEEDLE' }
        }
      });
      assert.equal(t1Rec.status, 201);

      const childRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/child_note/records`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { name: 'Follow-up Check', data: { parent_ticket: t1Rec.json.id } }
      });
      assert.equal(childRec.status, 201);

      const insightsRes = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/records/ticket_m09/${t1Rec.json.id}/insights`,
        { cookie: userA1.cookie }
      );
      assert.equal(insightsRes.status, 200);
      assert.equal(insightsRes.json.relatedLists.length, 1);
      assert.equal(insightsRes.json.relatedLists[0].records[0].name, 'Follow-up Check');

      console.error('[M09-LIVE] Objects & records seeded, checking Phase 0 worker isolation...');
      // 2. Phase 0: verifyWorkerExecutionContext NEVER synthesizes aal2 & checks active membership
      const wCtx = await withTenantScope(workerPool, adminA.id, tenantAId, async (c) =>
        verifyWorkerExecutionContext(c, { actorUserId: adminA.id, tenantId: tenantAId, write: true })
      );
      assert.equal(wCtx.executionPrincipal, 'WORKER_DELEGATED');
      assert.equal(wCtx.role, 'OWNER');

      await adminPool.query(`UPDATE sv_control.membership SET active = false WHERE tenant_id = $1 AND user_id = $2`, [
        tenantAId,
        userA1.id
      ]);
      await assert.rejects(
        () =>
          withTenantScope(workerPool, userA1.id, tenantAId, async (c) =>
            verifyWorkerExecutionContext(c, { actorUserId: userA1.id, tenantId: tenantAId, write: false })
          ),
        /ForbiddenException|membership/i
      );
      await adminPool.query(`UPDATE sv_control.membership SET active = true WHERE tenant_id = $1 AND user_id = $2`, [
        tenantAId,
        userA1.id
      ]);

      // 3. Phase 0: Sibling SCHEDULED workflow isolation + atomic lease recovery + DATE_BASED > 50 pagination
      const schedAlpha = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'sched_alpha',
          name: 'Alpha Cron',
          triggerType: 'SCHEDULED',
          scheduleCron: '@hourly',
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'n',
                type: 'ACTION',
                label: 'Notify',
                x: 100,
                y: 0,
                config: { actionKind: 'CREATE_NOTIFICATION', notificationTitle: 'Alpha Due', notificationBody: 'Alpha OK' }
              },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'n' },
              { id: 'e2', source: 'n', target: 'e' }
            ]
          }
        }
      });
      const schedBeta = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'sched_beta',
          name: 'Beta Cron',
          triggerType: 'SCHEDULED',
          scheduleCron: '@hourly',
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'n',
                type: 'ACTION',
                label: 'Notify',
                x: 100,
                y: 0,
                config: { actionKind: 'CREATE_NOTIFICATION', notificationTitle: 'Beta', notificationBody: 'Should stay idle' }
              },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'n' },
              { id: 'e2', source: 'n', target: 'e' }
            ]
          }
        }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${schedAlpha.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${schedBeta.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      // Test crash recovery lease function (only sv_worker_api permitted!) before running sweep
      await adminPool.query(
        `UPDATE sv_data.workflow_definition SET next_run_at = now() - interval '10 seconds' WHERE id = $1`,
        [schedAlpha.json.id]
      );
      await adminPool.query(
        `UPDATE sv_data.workflow_definition SET next_run_at = now() + interval '1 day' WHERE id = $1`,
        [schedBeta.json.id]
      );
      await assert.rejects(
        () => adminPool.query(`SELECT workflow_id FROM sv_control.claim_due_scheduled_workflows('non-worker-caller', 10)`),
        /WORKER_ROLE_REQUIRED|42501/i
      );
      const claimedRows = await workerPool.query(
        `SELECT workflow_id, scheduled_for_at FROM sv_control.claim_due_scheduled_workflows('m09-crash-sim', 10)`
      );
      const alphaClaim = claimedRows.rows.find((r) => r.workflow_id === schedAlpha.json.id);
      assert.ok(alphaClaim, 'Due workflow must be leased cleanly by sv_worker_api');
      // Release failed enqueue -> next_run_at MUST remain due in the past!
      await workerPool.query(
        `SELECT sv_control.complete_scheduled_workflow_enqueue($1, $2, 'm09-crash-sim', $3, false)`,
        [tenantAId, schedAlpha.json.id, alphaClaim.scheduled_for_at]
      );
      const stillDue = (
        await adminPool.query(
          `SELECT next_run_at <= now() AS is_due FROM sv_data.workflow_definition WHERE id = $1`,
          [schedAlpha.json.id]
        )
      ).rows[0].is_due;
      assert.equal(stillDue, true);

      // Now run sweep -> schedAlpha MUST execute once and schedBeta MUST NOT execute!
      const sweep1 = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(sweep1.status, 201);
      const execAlpha = (
        await adminPool.query(`SELECT count(*)::int AS cnt FROM sv_data.workflow_execution WHERE workflow_id = $1`, [
          schedAlpha.json.id
        ])
      ).rows[0].cnt;
      const execBeta = (
        await adminPool.query(`SELECT count(*)::int AS cnt FROM sv_data.workflow_execution WHERE workflow_id = $1`, [
          schedBeta.json.id
        ])
      ).rows[0].cnt;
      assert.equal(execAlpha, 1, 'Due scheduled workflow must execute exactly once');
      assert.equal(execBeta, 0, 'Non-due sibling SCHEDULED workflow must NEVER fire');

      console.error('[M09-LIVE] Testing 52-record DATE_BASED pagination...');
      // Bulk insert 51 additional ticket records (total 52 matching today) in a single atomic batch and test DATE_BASED keyset pagination > 50!
      await adminPool.query(
        `INSERT INTO sv_data.dynamic_record (tenant_id, object_id, name, data_json, owner_user_id, created_by, updated_by)
         SELECT $1, $2, 'Bulk Ticket ' || g, jsonb_build_object('due_date', $3::text, 'priority', 'Low'), $4, $4, $4
         FROM generate_series(2, 52) AS g`,
        [tenantAId, ticketObj.json.id, todayIst, adminA.id]
      );
      const dateWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'date_reminder_52',
          name: 'Date Reminder 52',
          triggerType: 'DATE_BASED',
          objectId: ticketObj.json.id,
          dateFieldApiName: 'due_date',
          dateOffsetDays: 0,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'n',
                type: 'ACTION',
                label: 'Notify',
                x: 100,
                y: 0,
                config: { actionKind: 'CREATE_NOTIFICATION', notificationTitle: 'Due Today', notificationBody: 'Ticket due' }
              },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'n' },
              { id: 'e2', source: 'n', target: 'e' }
            ]
          }
        }
      });
      assert.equal(dateWf.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${dateWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      await adminPool.query(`UPDATE sv_data.workflow_definition SET next_run_at = now() - interval '5 seconds' WHERE id = $1`, [
        dateWf.json.id
      ]);
      const dateSweep = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep?limit=2`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(dateSweep.status, 201);
      assert.ok(dateSweep.json.scheduledEnqueued >= 52, JSON.stringify(dateSweep.json));
      const queuedDateCount = (
        await adminPool.query(
          `SELECT count(*)::int AS cnt FROM sv_data.automation_outbox WHERE tenant_id = $1 AND target_workflow_id = $2`,
          [tenantAId, dateWf.json.id]
        )
      ).rows[0].cnt;
      assert.equal(queuedDateCount, 52, 'All 52 DATE_BASED records across multiple keyset pages must be enqueued');

      console.error('[M09-LIVE] Testing App Manager, Dashboards, Search, Branding & Preferences...');
      // 4. M09 Application Manager: seed starter, create profile-restricted app, test backend non-escalation
      const seedRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps/seed-starter`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {}
      });
      assert.equal(seedRes.status, 201);
      assert.ok(seedRes.json.length >= 6);

      const appBOnly = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'prof_b_app',
          name: 'Profile B Exclusive App',
          allowedProfileIds: [profBId],
          navItems: [{ id: 'n1', kind: 'CUSTOM_OBJECT', route: 'object:secret_vault', label: 'Secrets', objectApiName: 'secret_vault' }]
        }
      });
      assert.equal(appBOnly.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps/${appBOnly.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { activate: true }
      });

      const userA1Apps = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps`, { cookie: userA1.cookie });
      const userA2Apps = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps`, { cookie: userA2.cookie });
      assert.ok(!userA1Apps.json.some((a) => a.api_name === 'prof_b_app'), 'Profile A user must not see Profile B app');
      assert.ok(userA2Apps.json.some((a) => a.api_name === 'prof_b_app'), 'Profile B user must see Profile B app');

      // Draft listing & creation rejected for non-admins
      const memDraftApps = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/apps?includeDrafts=true`, {
        cookie: userA1.cookie
      });
      assert.equal(memDraftApps.status, 403);
      const directSecretAccess = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/secret_vault/records`, {
        cookie: userA1.cookie
      });
      assert.equal(directSecretAccess.status, 403);

      // 5. M09 Dashboard Builder: Shared FLS/Object enforcement + Personal isolation
      const sharedDash = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/dashboards`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'ops_fls_dash',
          name: 'Operations FLS Dashboard',
          visibility: 'SHARED',
          widgets: [
            { id: 'w_sec', type: 'KPI', title: 'Restricted Vault Count', colSpan: 1, objectApiName: 'secret_vault', metric: 'COUNT' },
            { id: 'w_fls', type: 'BAR', title: 'Hidden Field Breakdown', colSpan: 1, objectApiName: 'ticket_m09', metric: 'COUNT', groupByField: 'secret_margin' },
            { id: 'w_ok', type: 'RECENT_RECORDS', title: 'Allowed Tickets', colSpan: 1, objectApiName: 'ticket_m09', limit: 5 }
          ]
        }
      });
      assert.equal(sharedDash.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/dashboards/${sharedDash.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {}
      });

      const execU1 = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/dashboards/${sharedDash.json.id}/execute`, {
        method: 'POST',
        cookie: userA1.cookie,
        headers: { Origin: origin },
        body: {}
      });
      assert.equal(execU1.status, 200);
      const wSec = execU1.json.widgets.find((w) => w.widgetId === 'w_sec');
      const wFls = execU1.json.widgets.find((w) => w.widgetId === 'w_fls');
      const wOk = execU1.json.widgets.find((w) => w.widgetId === 'w_ok');
      assert.equal(wSec.allowed, false, 'Unauthorized object widget must fail closed');
      assert.equal(wFls.allowed, false, 'FLS-hidden groupByField widget must fail closed without leaking values');
      assert.equal(wOk.allowed, true);
      assert.ok(wOk.rows.length >= 1);

      const personalDash = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/dashboards`, {
        method: 'POST',
        cookie: userA1.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'u1_private_dash',
          name: 'U1 Private',
          visibility: 'PERSONAL',
          widgets: [{ id: 'w_p', type: 'ASSIGNED_TASKS', title: 'My Tasks', colSpan: 1 }]
        }
      });
      assert.equal(personalDash.status, 201);
      const stolenDash = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/dashboards/${personalDash.json.id}/execute`, {
        method: 'POST',
        cookie: userA2.cookie,
        headers: { Origin: origin },
        body: {}
      });
      assert.ok(
        stolenDash.status === 403 || stolenDash.status === 404,
        `Private personal dashboard must be denied or hidden by RLS (got ${stolenDash.status})`
      );

      // 6. M09 Universal Search FLS + Cross-Tenant Isolation
      const searchSecret = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/search?q=CONFIDENTIAL_NEEDLE`,
        { cookie: userA1.cookie }
      );
      assert.equal(searchSecret.status, 200);
      assert.equal(searchSecret.json.records.length, 0, 'FLS-hidden values must not leak in universal search');

      const searchAlpha = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/workspace/search?q=${encodeURIComponent('Alpha Search')}`,
        { cookie: userA1.cookie }
      );
      assert.equal(searchAlpha.status, 200);
      assert.ok(searchAlpha.json.records.some((r) => r.title === 'Alpha Search Ticket'));

      const searchCross = await jsonReq(
        baseUrl,
        `/tenants/${tenantBId}/workspace/search?q=${encodeURIComponent('Alpha Search')}`,
        { cookie: adminB.cookie }
      );
      assert.equal(searchCross.status, 200);
      assert.equal(searchCross.json.records.length, 0, 'Tenant B must not search Tenant A records');

      // 7. M09 Branding XSS Validation & Personal Preference Isolation + Reset
      const xssBrand = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/branding`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { logoUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }
      });
      assert.equal(xssBrand.status, 400);

      const okBrand = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/branding`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          appDisplayName: 'Acme Distribution Workspace',
          logoUrl: 'https://cdn.example.com/acme-logo.png',
          primaryColor: '#1d4ed8',
          defaultTheme: 'dark',
          defaultDensity: 'compact'
        }
      });
      assert.equal(okBrand.status, 200);
      assert.equal(okBrand.json.product_name, 'Smart Vyapar RDMS');
      assert.ok(okBrand.json.company_attribution.includes('AIVOLVE Tech'));

      await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/preferences`, {
        method: 'PATCH',
        cookie: userA1.cookie,
        headers: { Origin: origin },
        body: {
          theme: 'light',
          density: 'comfortable',
          uiMode: 'CLASSIC',
          openTabsJson: [{ id: 'rec:ticket', kind: 'RECORD', route: 'custom:ticket_m09', title: 'Alpha Search Ticket', objectApiName: 'ticket_m09', recordId: t1Rec.json.id }]
        }
      });
      const prefU2 = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/preferences`, { cookie: userA2.cookie });
      assert.equal(prefU2.status, 200);
      assert.equal(prefU2.json.theme, 'dark');
      assert.equal(prefU2.json.density, 'compact');
      assert.equal(prefU2.json.open_tabs_json.length, 0);

      const resetU1 = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/preferences/reset`, {
        method: 'POST',
        cookie: userA1.cookie,
        headers: { Origin: origin },
        body: {}
      });
      assert.equal(resetU1.status, 200);
      assert.equal(resetU1.json.theme, 'dark');
      assert.equal(resetU1.json.open_tabs_json.length, 0);

      const crossPref = await jsonReq(baseUrl, `/tenants/${tenantAId}/workspace/preferences`, { cookie: adminB.cookie });
      assert.equal(crossPref.status, 403);
    } finally {
      await stopChild(apiChild);
      for (const tId of createdTenantIds) {
        await adminPool.query(`DELETE FROM sv_data.workspace_preference WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.user_preference WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.dashboard_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.business_application WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.company_profile WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.dynamic_record WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.approval_request WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_task WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.in_app_notification WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_execution WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.automation_outbox WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.custom_tab_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.page_layout_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.custom_object_permission WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.custom_field_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.custom_object_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.user_access_assignment WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.field_permission WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.profile_permission WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.profile WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.license WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.subscription WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_control.tenant WHERE id = $1`, [tId]).catch(() => {});
      }
      await adminPool.query(`DELETE FROM sv_control.subscription_plan WHERE id = $1`, [planId]).catch(() => {});
      for (const uId of createdUserIds) {
        await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_auth.user WHERE id = $1`, [uId]).catch(() => {});
      }
      await Promise.allSettled([adminPool.end(), workerPool.end(), authBundle.pool?.end()]);
    }
  }
);
