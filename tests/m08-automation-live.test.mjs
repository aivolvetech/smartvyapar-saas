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
    const c = getChild();
    if (c && c.exitCode !== null && restarts < 8) {
      restarts += 1;
      await warmupNeonDns([
        process.env.ADMIN_DATABASE_URL,
        process.env.TENANT_DATABASE_URL,
        process.env.WORKER_DATABASE_URL,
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

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  if (child.exitCode === null) child.kill('SIGKILL');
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
  'M08 LIVE: End-to-End Service Request workflows, approvals, locking, worker restart recovery, RLS, FLS & quota enforcement',
  { skip: skipReason, timeout: 420000 },
  async () => {
    const port = 33800 + Math.floor(Math.random() * 400);
    let origin = `http://127.0.0.1:${port}`;
    let baseUrl = `${origin}/v1`;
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
    const authBundle = createBetterAuthInstance(env);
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
      const pw = `SvM08!${suffix}#99`;
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();
      createdTenantIds.push(tenantAId, tenantBId);

      // Users
      const adminA = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m08-admina-${suffix}@test.local`, pw, true);
      const submitter = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m08-sub-${suffix}@test.local`, pw, true);
      const bystander = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m08-bys-${suffix}@test.local`, pw, true);
      const adminB = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m08-adminb-${suffix}@test.local`, pw, true);
      createdUserIds.push(adminA.id, submitter.id, bystander.id, adminB.id);

      const fullLicenseId = (
        await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
      ).rows[0].id;

      await adminPool.query(
        `INSERT INTO sv_control.subscription_plan (
           id, code, name, max_seats, max_organizations, max_branches, max_warehouses,
           max_custom_objects, max_custom_fields, max_automation_executions, monthly_price_minor
         ) VALUES ($1,$2,'M08 Automation Test Plan',25,5,10,10,50,200,50,0)`,
        [planId, `m08_plan_${suffix}`]
      );

      // Provision isolated Tenants A and B
      for (const [tId, slug, ownerId, users] of [
        [tenantAId, `m08a-${suffix}`, adminA.id, [{ id: adminA.id, role: 'OWNER' }, { id: submitter.id, role: 'OPERATOR' }, { id: bystander.id, role: 'OPERATOR' }]],
        [tenantBId, `m08b-${suffix}`, adminB.id, [{ id: adminB.id, role: 'OWNER' }]]
      ]) {
        await adminPool.query(
          `INSERT INTO sv_control.tenant (id, slug, name, status) VALUES ($1,$2,$3,'ACTIVE')`,
          [tId, slug, `M08 Test ${slug}`]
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
              ? ['core.context.read', 'admin.customization', 'admin.automation', 'admin.users', 'admin.access']
              : ['core.context.read'];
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

      // Bootstrap profiles & FLS in Tenant A
      const profRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          code: `SR_USER_${suffix}`.toUpperCase().slice(0, 24),
          name: 'Standard Service User',
          allowedModules: ['core', 'sales']
        }
      });
      assert.equal(profRes.status, 201, JSON.stringify(profRes.json));
      const stdProfA = profRes.json.id;

      await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${stdProfA}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { permissions: [{ code: 'core.context.read', allowed: true }] }
      });

      await adminPool.query(
        `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, profile_id)
         VALUES ($1,$2,$3), ($1,$4,$3), ($1,$5,$3)`,
        [tenantAId, adminA.id, stdProfA, submitter.id, bystander.id]
      );

      // Configure adminA as direct manager of submitter via M08 API
      const setMgr = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/users/${submitter.id}/manager`, {
        method: 'PATCH',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { managerUserId: adminA.id }
      });
      assert.equal(setMgr.status, 200);

      // 1. Create custom object service_request + fields in Tenant A
      const objRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'service_request',
          singularLabel: 'Service Request',
          pluralLabel: 'Service Requests',
          recordNameLabel: 'Title',
          recordNameType: 'TEXT'
        }
      });
      assert.equal(objRes.status, 201, JSON.stringify(objRes.json));
      const objId = objRes.json.id;

      for (const [idx, fieldDef] of [
        { apiName: 'estimated_amount', label: 'Estimated Amount', fieldType: 'CURRENCY' },
        {
          apiName: 'status',
          label: 'Status',
          fieldType: 'PICKLIST',
          picklistValues: ['New', 'Pending Approval', 'Approved', 'Rejected'],
          defaultValue: 'New'
        },
        { apiName: 'internal_audit_notes', label: 'Internal Audit Notes', fieldType: 'TEXT' }
      ].entries()) {
        const fRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${objId}/fields`, {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { ...fieldDef, sortOrder: (idx + 1) * 10 }
        });
        assert.equal(fRes.status, 201, JSON.stringify(fRes.json));
      }

      // Publish service_request object
      const pubObj = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${objId}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(pubObj.status, 201, JSON.stringify(pubObj.json));

      // Grant STD_USER object CRUD on service_request + FLS deny on internal_audit_notes
      const objPermRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/customization/objects/${objId}/permissions`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          permissions: [
            {
              profileId: stdProfA,
              canRead: true,
              canCreate: true,
              canUpdate: true,
              canDelete: false
            }
          ]
        }
      });
      assert.equal(objPermRes.status, 200, JSON.stringify(objPermRes.json));

      const flsRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/profiles/${stdProfA}/fields`, {
        method: 'PUT',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          fields: [
            { objectName: 'service_request', fieldName: 'estimated_amount', canRead: true, canEdit: true },
            { objectName: 'service_request', fieldName: 'status', canRead: true, canEdit: true },
            { objectName: 'service_request', fieldName: 'internal_audit_notes', canRead: false, canEdit: false }
          ]
        }
      });
      assert.equal(flsRes.status, 200);

      // 2. Graph validation security test: EMAIL_STUB rejected on publish
      const badWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'bad_email_stub_wf',
          name: 'Blocked Stub Flow',
          triggerType: 'MANUAL',
          objectId: objId,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              { id: 'a', type: 'ACTION', label: 'Email Stub', x: 100, y: 0, config: { actionKind: 'EMAIL_STUB' } },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'a' },
              { id: 'e2', source: 'a', target: 'e' }
            ]
          }
        }
      });
      assert.equal(badWf.status, 201);
      const badPub = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${badWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(badPub.status, 400);

      const provRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/messaging-providers`, {
        cookie: adminA.cookie
      });
      assert.equal(provRes.status, 200);
      assert.equal(provRes.json.every((p) => p.configured === false), true);

      // 3. Create Approval Process for Service Request
      const apRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approval-processes`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'sr_manager_approval',
          name: 'Service Request Manager Approval',
          objectId: objId,
          entryConditionJson: { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'GT', value: 50000 },
          recordLockOnSubmit: true,
          allowRecall: true,
          allowSelfApproval: false,
          active: true,
          steps: [{ stepOrder: 1, stepName: 'Manager Signoff', approverType: 'MANAGER' }],
          onApproveActions: [{ actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: 'Approved' } }],
          onRejectActions: [{ actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: 'Rejected' } }]
        }
      });
      assert.equal(apRes.status, 201, JSON.stringify(apRes.json));
      const approvalProcessId = apRes.json.id;

      // 4. Create Service Request Workflow
      const wfRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'sr_intake_automation',
          name: 'Service Request Routing & Approval',
          triggerType: 'RECORD_CREATED',
          objectId: objId,
          priority: 10,
          graphJson: {
            nodes: [
              { id: 'start_1', type: 'START', label: 'SR Created', x: 20, y: 120, config: {} },
              {
                id: 'dec_amount',
                type: 'DECISION',
                label: 'Amount > 50,000?',
                x: 200,
                y: 120,
                config: {
                  outcomes: [
                    {
                      name: 'HIGH_VALUE',
                      label: 'High Value',
                      conditionAst: { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'GT', value: 50000 }
                    }
                  ]
                }
              },
              {
                id: 'app_mgr',
                type: 'APPROVAL',
                label: 'Manager Approval',
                x: 420,
                y: 40,
                config: { approvalProcessId }
              },
              {
                id: 'act_auto',
                type: 'ACTION',
                label: 'Auto Approve Status',
                x: 420,
                y: 220,
                config: { actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: 'Approved' } }
              },
              {
                id: 'act_task',
                type: 'ACTION',
                label: 'Create Follow-Up Task',
                x: 620,
                y: 220,
                config: {
                  actionKind: 'CREATE_TASK',
                  taskTitle: 'Fulfill auto-approved Service Request',
                  taskPriority: 'MEDIUM',
                  taskDueDays: 3
                }
              },
              {
                id: 'act_notify',
                type: 'ACTION',
                label: 'Notify Actor',
                x: 800,
                y: 130,
                config: {
                  actionKind: 'CREATE_NOTIFICATION',
                  notificationTitle: 'Service Request Processed',
                  notificationBody: 'Your Service Request workflow executed cleanly.'
                }
              },
              { id: 'end_1', type: 'END', label: 'Done', x: 960, y: 130, config: {} }
            ],
            edges: [
              { id: 'e1', source: 'start_1', target: 'dec_amount' },
              { id: 'e2', source: 'dec_amount', target: 'app_mgr', outcome: 'HIGH_VALUE' },
              { id: 'e3', source: 'dec_amount', target: 'act_auto', outcome: 'DEFAULT' },
              { id: 'e4', source: 'act_auto', target: 'act_task' },
              { id: 'e5', source: 'act_task', target: 'act_notify' },
              { id: 'e6', source: 'app_mgr', target: 'act_notify' },
              { id: 'e7', source: 'act_notify', target: 'end_1' }
            ]
          }
        }
      });
      assert.equal(wfRes.status, 201, JSON.stringify(wfRes.json));
      const srWorkflowId = wfRes.json.id;

      const pubWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${srWorkflowId}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(pubWf.status, 201, JSON.stringify(pubWf.json));
      assert.equal(pubWf.json.published_version, 1);

      const dryRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${srWorkflowId}/dry-run`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { sampleData: { estimated_amount: 85000, status: 'New' } }
      });
      assert.equal(dryRes.status, 201);
      assert.equal(dryRes.json.valid, true);
      assert.ok(dryRes.json.trace.some((s) => s.nodeId === 'app_mgr'));

      // 5. Branch 1: Low-value SR (25,000) -> Auto Approved + Task + Notification
      const lowRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { name: 'Laptop Mouse', data: { estimated_amount: 25000, status: 'New' } }
      });
      assert.equal(lowRec.status, 201, JSON.stringify(lowRec.json));
      const lowRecId = lowRec.json.id;

      const sweep1 = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(sweep1.status, 201);
      assert.ok(sweep1.json.processed >= 1);

      const lowFetched = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records/${lowRecId}`, {
        cookie: submitter.cookie
      });
      assert.equal(lowFetched.status, 200);
      assert.equal(lowFetched.json.record.data_json.status, 'Approved');

      // Verify exactly 1 execution per outbox event (idempotency)
      const execCount = Number(
        (
          await adminPool.query(
            `SELECT count(*)::int AS cnt FROM sv_data.workflow_execution WHERE tenant_id = $1 AND record_id = $2`,
            [tenantAId, lowRecId]
          )
        ).rows[0].cnt
      );
      assert.equal(execCount, 1);

      const subTasks = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/tasks`, { cookie: submitter.cookie });
      assert.equal(subTasks.status, 200);
      assert.ok(subTasks.json.some((t) => t.record_id === lowRecId && t.title.includes('Fulfill')));

      const subNotifs = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/notifications`, { cookie: submitter.cookie });
      assert.equal(subNotifs.status, 200);
      assert.ok(subNotifs.json.some((n) => n.link_record_id === lowRecId));

      // 6. Branch 2: High-value SR (85,000) -> Paused Approval + Locked + Self/Bystander/Concurrent Approval checks
      const highRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { name: 'Warehouse Forklift', data: { estimated_amount: 85000, status: 'New' } }
      });
      assert.equal(highRec.status, 201);
      const highRecId = highRec.json.id;

      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      // Record locked while PENDING approval -> 409
      const lockedPatch = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records/${highRecId}`, {
        method: 'PATCH',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { version: 1, data: { estimated_amount: 1000 } }
      });
      assert.equal(lockedPatch.status, 409);

      const mgrInbox = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approval-requests?scope=assigned`, {
        cookie: adminA.cookie
      });
      const pendingReq = mgrInbox.json.find((r) => r.record_id === highRecId);
      assert.ok(pendingReq);
      assert.equal(pendingReq.status, 'PENDING');
      const stepId = pendingReq.steps[0].id;

      // Self-approval -> 403
      const selfApprove = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/steps/${stepId}/decide`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { decision: 'APPROVED' }
      });
      assert.equal(selfApprove.status, 403);

      // Bystander -> 403
      const bystanderApprove = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/steps/${stepId}/decide`, {
        method: 'POST',
        cookie: bystander.cookie,
        headers: { Origin: origin },
        body: { decision: 'APPROVED' }
      });
      assert.equal(bystanderApprove.status, 403);

      // Concurrent approvals -> 1 wins (201), 1 conflicts (409)
      const [c1, c2] = await Promise.all([
        jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/steps/${stepId}/decide`, {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { decision: 'APPROVED', comment: 'Approved by manager' }
        }),
        jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/steps/${stepId}/decide`, {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { decision: 'APPROVED', comment: 'Duplicate concurrent click' }
        })
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], `Expected [201, 409] got ${JSON.stringify(statuses)}`);

      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      const highAfter = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records/${highRecId}`, {
        cookie: submitter.cookie
      });
      assert.equal(highAfter.status, 200);
      assert.equal(highAfter.json.record.data_json.status, 'Approved');

      // 7. Recall & Reject flows
      const recRecall = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { name: 'Generator Unit', data: { estimated_amount: 60000, status: 'New' } }
      });
      assert.equal(recRecall.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      const subReqs = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approval-requests?scope=submitted`, {
        cookie: submitter.cookie
      });
      const recallTarget = subReqs.json.find((r) => r.record_id === recRecall.json.id);
      assert.ok(recallTarget);
      const recallRes = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/${recallTarget.id}/recall`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { comment: 'Mistaken submission' }
      });
      assert.equal(recallRes.status, 201);
      assert.equal(recallRes.json.status, 'RECALLED');

      const reSub = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/approvals/submit`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { processId: approvalProcessId, objectId: objId, recordId: recRecall.json.id, summary: 'Second review' }
      });
      assert.equal(reSub.status, 201);
      const rejRes = await jsonReq(
        baseUrl,
        `/tenants/${tenantAId}/automation/approvals/steps/${reSub.json.steps[0].id}/decide`,
        {
          method: 'POST',
          cookie: adminA.cookie,
          headers: { Origin: origin },
          body: { decision: 'REJECTED', comment: 'Over budget' }
        }
      );
      assert.equal(rejRes.status, 201);
      assert.equal(rejRes.json.status, 'REJECTED');
      const rejectedRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records/${recRecall.json.id}`, {
        cookie: submitter.cookie
      });
      assert.equal(rejectedRec.json.record.data_json.status, 'Rejected');

      // 8. Delayed WAIT node + Server Restart Recovery
      const waitWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'delayed_wait_recovery',
          name: 'Delayed Wait Recovery',
          triggerType: 'MANUAL',
          objectId: objId,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              { id: 'w', type: 'WAIT', label: 'Wait 1 Min', x: 100, y: 0, config: { waitMinutes: 1 } },
              {
                id: 'n',
                type: 'ACTION',
                label: 'Post Wait Notify',
                x: 200,
                y: 0,
                config: {
                  actionKind: 'CREATE_NOTIFICATION',
                  notificationTitle: 'Resumed After Restart',
                  notificationBody: 'Durable resume OK'
                }
              },
              { id: 'e', type: 'END', label: 'End', x: 300, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'w' },
              { id: 'e2', source: 'w', target: 'n' },
              { id: 'e3', source: 'n', target: 'e' }
            ]
          }
        }
      });
      assert.equal(waitWf.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${waitWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      const runWait = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${waitWf.json.id}/run`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { recordId: lowRecId, idempotencyKey: `wait-${suffix}` }
      });
      assert.equal(runWait.status, 201);
      const waitExecId = runWait.json.id;

      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      const pausedDetail = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/executions/${waitExecId}`, {
        cookie: adminA.cookie
      });
      assert.equal(pausedDetail.json.execution.status, 'WAITING');

      // Advance resume_at & perform full NestJS API server restart on a clean port (same Better Auth origin cookie)
      await adminPool.query(
        `UPDATE sv_data.workflow_execution SET resume_at = now() - interval '5 seconds' WHERE id = $1`,
        [waitExecId]
      );
      await stopChild(apiChild);
      const restartPort = port + 200;
      origin = `http://127.0.0.1:${restartPort}`;
      apiChild = startApiChild(restartPort);
      await waitForApiReady(restartPort, () => apiChild, () => {
        apiChild = startApiChild(restartPort);
      });
      baseUrl = `${origin}/v1`;

      const postRestartSweep = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(postRestartSweep.status, 201, JSON.stringify(postRestartSweep.json));
      const resumedDetail = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/executions/${waitExecId}`, {
        cookie: adminA.cookie
      });
      assert.equal(resumedDetail.status, 200, JSON.stringify(resumedDetail.json));
      assert.equal(resumedDetail.json.execution.status, 'COMPLETED');

      // 9a. Unauthorized FLS mutation inside synchronous manual workflow blocked immediately (403)
      const flsWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'fls_restricted_update',
          name: 'FLS Restricted Update',
          triggerType: 'MANUAL',
          objectId: objId,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'u',
                type: 'ACTION',
                label: 'Forbidden Edit',
                x: 100,
                y: 0,
                config: { actionKind: 'UPDATE_RECORD', fieldValuesJson: { internal_audit_notes: 'TAMPERED' } }
              },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'u' },
              { id: 'e2', source: 'u', target: 'e' }
            ]
          }
        }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${flsWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      const runFls = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${flsWf.json.id}/run`, {
        method: 'POST',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { recordId: lowRecId, idempotencyKey: `fls-${suffix}` }
      });
      assert.equal(runFls.status, 403);

      // 9b. Asynchronous outbox FLS failure -> backoff retry -> DEAD_LETTER via sv_worker_api
      const flsAsyncWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'fls_async_retry_dl',
          name: 'FLS Async Retry & Dead-Letter',
          triggerType: 'RECORD_UPDATED',
          objectId: objId,
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Start', x: 0, y: 0, config: {} },
              {
                id: 'u',
                type: 'ACTION',
                label: 'Forbidden Async Edit',
                x: 100,
                y: 0,
                config: { actionKind: 'UPDATE_RECORD', fieldValuesJson: { internal_audit_notes: 'TAMPERED' } }
              },
              { id: 'e', type: 'END', label: 'End', x: 200, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'u' },
              { id: 'e2', source: 'u', target: 'e' }
            ]
          }
        }
      });
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${flsAsyncWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      const subPatchRec = await jsonReq(baseUrl, `/tenants/${tenantAId}/objects/service_request/records/${lowRecId}`, {
        method: 'PATCH',
        cookie: submitter.cookie,
        headers: { Origin: origin },
        body: { version: 2, data: { estimated_amount: 26000 } }
      });
      assert.equal(subPatchRec.status, 200);
      await adminPool.query(
        `UPDATE sv_data.automation_outbox SET max_retries = 2 WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantAId, `RECORD_UPDATED:${lowRecId}:v3`]
      );
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      await adminPool.query(
        `UPDATE sv_data.automation_outbox SET available_at = now() - interval '1 second' WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantAId, `RECORD_UPDATED:${lowRecId}:v3`]
      );
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      const outboxRow = (
        await adminPool.query(
          `SELECT status, retry_count, last_error FROM sv_data.automation_outbox WHERE tenant_id = $1 AND idempotency_key = $2`,
          [tenantAId, `RECORD_UPDATED:${lowRecId}:v3`]
        )
      ).rows[0];
      assert.equal(outboxRow.status, 'DEAD_LETTER');
      assert.equal(outboxRow.retry_count, 2);
      const rawNote = (
        await adminPool.query(`SELECT data_json->>'internal_audit_notes' AS note FROM sv_data.dynamic_record WHERE id = $1`, [
          lowRecId
        ])
      ).rows[0].note;
      assert.notEqual(rawNote, 'TAMPERED');
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${flsAsyncWf.json.id}/deactivate`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });

      // 9c. Scheduled workflow enqueue + execution via sv_worker_api
      const schedWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: {
          apiName: 'hourly_digest_sched',
          name: 'Hourly Scheduled Notice',
          triggerType: 'SCHEDULED',
          scheduleCron: '@hourly',
          graphJson: {
            nodes: [
              { id: 's', type: 'START', label: 'Cron Start', x: 0, y: 0, config: {} },
              {
                id: 'n',
                type: 'ACTION',
                label: 'Notify Digest',
                x: 120,
                y: 0,
                config: { actionKind: 'CREATE_NOTIFICATION', notificationTitle: 'Scheduled Run', notificationBody: 'Hourly sweep OK' }
              },
              { id: 'e', type: 'END', label: 'Done', x: 240, y: 0, config: {} }
            ],
            edges: [
              { id: 'e1', source: 's', target: 'n' },
              { id: 'e2', source: 'n', target: 'e' }
            ]
          }
        }
      });
      assert.equal(schedWf.status, 201);
      await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${schedWf.json.id}/publish`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      await adminPool.query(`UPDATE sv_data.workflow_definition SET next_run_at = now() - interval '5 seconds' WHERE id = $1`, [
        schedWf.json.id
      ]);
      const schedSweep = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/worker/sweep`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin }
      });
      assert.equal(schedSweep.status, 201);
      assert.ok(schedSweep.json.scheduledEnqueued >= 1);

      // 10. Cross-tenant API isolation + sv_worker_api FORCE RLS verification
      const crossWf = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows`, {
        cookie: adminB.cookie
      });
      assert.equal(crossWf.status, 403);

      const workerLeakCount = await withTenantScope(workerPool, adminB.id, tenantBId, async (client) => {
        const res = await client.query(`SELECT count(*)::int AS cnt FROM sv_data.workflow_definition WHERE tenant_id = $1`, [
          tenantAId
        ]);
        return res.rows[0].cnt;
      });
      assert.equal(workerLeakCount, 0);

      // 11. Monthly automation_executions quota enforcement & negative counter protection
      await assert.rejects(
        () =>
          withTenantScope(workerPool, submitter.id, tenantAId, async (c) =>
            c.query(`SELECT sv_control.consume_tenant_quota($1, 'automation_executions', -1)`, [tenantAId])
          ),
        /UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT|INVALID_QUOTA_DELTA|42501|permission/i
      );

      await adminPool.query(
        `UPDATE sv_control.tenant_quota_usage SET limit_value = used_count WHERE tenant_id = $1 AND metric_code = 'automation_executions'`,
        [tenantAId]
      );
      const quotaFail = await jsonReq(baseUrl, `/tenants/${tenantAId}/automation/workflows/${waitWf.json.id}/run`, {
        method: 'POST',
        cookie: adminA.cookie,
        headers: { Origin: origin },
        body: { recordId: lowRecId, idempotencyKey: `quota-exceeded-${suffix}` }
      });
      assert.equal(quotaFail.status, 409, JSON.stringify(quotaFail.json));
    } finally {
      await stopChild(apiChild);
      for (const tId of createdTenantIds) {
        await adminPool.query(`DELETE FROM sv_data.dynamic_record WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.approval_request WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_task WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.in_app_notification WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_execution WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.automation_outbox WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.workflow_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
        await adminPool.query(`DELETE FROM sv_data.approval_process_definition WHERE tenant_id = $1`, [tId]).catch(() => {});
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
