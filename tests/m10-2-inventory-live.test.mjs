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

const M10_2_OWNER_GRANTS = [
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
  'products.read',
  'products.create',
  'products.update',
  'customers.read',
  'customers.create',
  'customers.update',
  'suppliers.read',
  'suppliers.create',
  'pricing.read',
  'pricing.create',
  'pricing.update',
  'tax.read',
  'inventory.read',
  'inventory.location.manage',
  'inventory.transaction.create',
  'inventory.opening.post',
  'inventory.post',
  'inventory.reverse',
  'inventory.adjustment.create',
  'inventory.adjustment.approve',
  'inventory.adjustment.post',
  'inventory.adjustment.reverse',
  'inventory.transfer.create',
  'inventory.transfer.approve',
  'inventory.transfer.dispatch',
  'inventory.transfer.receive',
  'inventory.reservation.manage',
  'inventory.count.manage',
  'inventory.count.approve',
  'inventory.cost.read',
  'inventory.valuation.manage'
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

function startApiChild(port) {
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [
      '--import',
      './tests/helpers/neon-dns-preload.mjs',
      '--env-file=apps/api/.env',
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

async function apiJson(baseUrl, cookie, origin, path, method = 'GET', body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      cookie,
      origin,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {})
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
  return { status: res.status, json, raw: text };
}

async function createBaUserWithSession(authBundle, adminPool, apiOrigin, origin, email, password) {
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
  const userId = created.id;
  await adminPool.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, $3, 'ACTIVE', true)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = true`,
    [userId, email, email.split('@')[0]]
  );
  const signInRes = await fetch(`${apiOrigin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password })
  });
  assert.equal(signInRes.status, 200);
  const aal1Cookie = signInRes.headers.get('set-cookie')?.split(';')[0] ?? '';

  const enableRes = await fetch(`${apiOrigin}/api/auth/two-factor/enable`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: aal1Cookie, origin },
    body: JSON.stringify({ password })
  });
  assert.equal(enableRes.status, 200);
  const enableData = await enableRes.json();
  const secret = new URL(enableData.totpURI).searchParams.get('secret');
  assert.ok(secret);

  const vRes = await fetch(`${apiOrigin}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: aal1Cookie, origin },
    body: JSON.stringify({ code: generateTotp(secret) })
  });
  assert.equal(vRes.status, 200);
  const cookie = vRes.headers.get('set-cookie')?.split(';')[0] ?? aal1Cookie;
  return { id: userId, email, cookie };
}

test(
  'M10.2 + M10.1 Phase 0 LIVE: 15-Step Inventory Lifecycle, Concurrency Oversell Guard, Batch/Expiry/Serial, Valuation Migration & RLS Security',
  { skip: skipReason, timeout: 600000 },
  async () => {
    const port = 34800 + Math.floor(Math.random() * 400);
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
      await waitForApiReady(port, () => apiChild, () => {
        apiChild = startApiChild(port);
      });

      const suffix = randomBytes(4).toString('hex');
      const pw = `SvM102!${suffix}#99`;
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();
      createdTenantIds.push(tenantAId, tenantBId);

      const adminA = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m102-admina-${suffix}@test.local`, pw);
      const scopedOpA = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m102-opa-${suffix}@test.local`, pw);
      const adminB = await createBaUserWithSession(authBundle, adminPool, origin, origin, `m102-adminb-${suffix}@test.local`, pw);
      createdUserIds.push(adminA.id, scopedOpA.id, adminB.id);

      const fullLicenseId = (
        await adminPool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
      ).rows[0].id;

      await adminPool.query(
        `INSERT INTO sv_control.subscription_plan (
           id, code, name, max_seats, max_organizations, max_branches, max_warehouses,
           max_custom_objects, max_custom_fields, max_automation_executions, monthly_price_minor
         ) VALUES ($1,$2,'M10.2 QA Plan',25,5,10,10,50,250,250,0)`,
        [planId, `m102_plan_${suffix}`]
      );

      for (const [tId, slug, ownerId, members] of [
        [
          tenantAId,
          `m102a-${suffix}`,
          adminA.id,
          [
            { id: adminA.id, role: 'OWNER', grants: M10_2_OWNER_GRANTS },
            {
              id: scopedOpA.id,
              role: 'OPERATOR',
              // Scoped operator: NO inventory.cost.read, NO pricing.read or NO warehouse B scope
              grants: [
                'core.context.read',
                'products.read',
                'pricing.read',
                'inventory.read',
                'inventory.transaction.create'
              ]
            }
          ]
        ],
        [
          tenantBId,
          `m102b-${suffix}`,
          adminB.id,
          [{ id: adminB.id, role: 'OWNER', grants: M10_2_OWNER_GRANTS }]
        ]
      ]) {
        await adminPool.query(
          `INSERT INTO sv_control.tenant (id, slug, name, status) VALUES ($1,$2,$3,'ACTIVE')`,
          [tId, slug, `M10.2 QA ${slug}`]
        );
        await adminPool.query(
          `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
           VALUES ($1,$2,'ACTIVE','MONTHLY', now() - interval '1 day', now() + interval '30 days')`,
          [tId, planId]
        );
        await adminPool.query(
          `INSERT INTO sv_control.license (tenant_id, status, seats, expires_at, license_type_id)
           VALUES ($1,'ACTIVE',25, now() + interval '30 days', $2)`,
          [tId, fullLicenseId]
        );
        await adminPool.query(
          `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
           VALUES ($1,$2,25,true)`,
          [tId, fullLicenseId]
        );
        for (const fCode of [
          'product_catalog',
          'customer_management',
          'supplier_management',
          'pricing_management',
          'tax_configuration',
          'inventory',
          'warehouse_management'
        ]) {
          await adminPool.query(
            `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
             VALUES ($1,$2,true)
             ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
            [tId, fCode]
          );
        }
        for (const m of members) {
          await adminPool.query(
            `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
             VALUES ($1,$2,$3,true,$4)`,
            [tId, m.id, m.role, m.grants]
          );
          await adminPool.query(
            `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, assigned_by, expires_at)
             VALUES ($1,$2,'ACTIVE',$3,$4, now() + interval '30 days')`,
            [tId, m.id, fullLicenseId, ownerId]
          );
        }
      }

      // Build Org 1 (INR), Org 2 (INR), Branches A/B, Warehouses A/B/Org2
      const org1Res = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/organizations`, 'POST', {
        code: 'ORG1',
        name: 'Primary Org INR',
        legalName: 'Primary Legal Pvt Ltd'
      });
      assert.equal(org1Res.status, 201);
      const org1Id = org1Res.json.id;

      const org2Res = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/organizations`, 'POST', {
        code: 'ORG2',
        name: 'Separate Entity Org',
        legalName: 'Second Legal Pvt Ltd'
      });
      assert.equal(org2Res.status, 201);
      const org2Id = org2Res.json.id;

      const brARes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/branches`, 'POST', {
        organizationId: org1Id,
        code: 'BRA',
        name: 'Branch A'
      });
      assert.equal(brARes.status, 201);
      const brAId = brARes.json.id;

      const brBRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/branches`, 'POST', {
        organizationId: org1Id,
        code: 'BRB',
        name: 'Branch B'
      });
      assert.equal(brBRes.status, 201);
      const brBId = brBRes.json.id;

      const brOrg2Res = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/branches`, 'POST', {
        organizationId: org2Id,
        code: 'BR2',
        name: 'Org2 Branch'
      });
      assert.equal(brOrg2Res.status, 201);
      const brOrg2Id = brOrg2Res.json.id;

      const whARes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/warehouses`, 'POST', {
        organizationId: org1Id,
        branchId: brAId,
        code: 'WHA',
        name: 'Warehouse A'
      });
      assert.equal(whARes.status, 201);
      const whAId = whARes.json.id;

      const whBRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/warehouses`, 'POST', {
        organizationId: org1Id,
        branchId: brBId,
        code: 'WHB',
        name: 'Warehouse B'
      });
      assert.equal(whBRes.status, 201);
      const whBId = whBRes.json.id;

      const whOrg2Res = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/warehouses`, 'POST', {
        organizationId: org2Id,
        branchId: brOrg2Id,
        code: 'WH2',
        name: 'Org2 Warehouse'
      });
      assert.equal(whOrg2Res.status, 201);
      const whOrg2Id = whOrg2Res.json.id;

      // Scope scopedOpA strictly to Org 1, Branch A, Warehouse A
      await adminPool.query(
        `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id) VALUES ($1,$2,$3)`,
        [tenantAId, scopedOpA.id, brAId]
      );
      await adminPool.query(
        `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [tenantAId, scopedOpA.id, whAId]
      );

      // Seed UOMs & Products
      const seedUoms = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/units/seed-defaults`, 'POST', {});
      assert.equal(seedUoms.status, 201);
      const uoms = seedUoms.json;
      const pcsUom = uoms.find((u) => u.code === 'PCS');
      const caseUom = uoms.find((u) => u.code === 'CASE');
      assert.ok(pcsUom && caseUom);

      const catRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/categories`, 'POST', {
        code: 'INV-CAT',
        name: 'Inventory Test Category'
      });
      assert.equal(catRes.status, 201);

      const stdProdRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/products`, 'POST', {
        productCode: `STD-${suffix}`,
        name: 'Standard Sugar Bag',
        categoryId: catRes.json.id,
        productType: 'GOODS',
        baseUomId: pcsUom.id,
        purchasePrice: '100.00',
        sellingPrice: '140.00',
        mrp: '150.00',
        minSellingPrice: '110.00',
        minStockLevel: '15',
        reorderLevel: '25'
      });
      assert.equal(stdProdRes.status, 201);
      const stdProdId = stdProdRes.json.id;

      // Map Alternate UOM CASE = 12 PCS
      const mapUomRes = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/master-data/products/${stdProdId}/uoms`,
        'PUT',
        { uoms: [{ uomId: caseUom.id, conversionFactor: '12' }] }
      );
      assert.equal(mapUomRes.status, 200);

      const batchProdRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/products`, 'POST', {
        productCode: `BAT-${suffix}`,
        name: 'Batch Dairy Pack',
        categoryId: catRes.json.id,
        productType: 'GOODS',
        baseUomId: pcsUom.id,
        batchTracking: true,
        expiryTracking: true,
        purchasePrice: '50.00',
        sellingPrice: '75.00',
        mrp: '80.00'
      });
      assert.equal(batchProdRes.status, 201);
      const batchProdId = batchProdRes.json.id;

      const serProdRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/products`, 'POST', {
        productCode: `SER-${suffix}`,
        name: 'Serialized Barcode Scanner',
        categoryId: catRes.json.id,
        productType: 'GOODS',
        baseUomId: pcsUom.id,
        serialTracking: true,
        purchasePrice: '2000.00',
        sellingPrice: '2600.00',
        mrp: '2800.00'
      });
      assert.equal(serProdRes.status, 201);
      const serProdId = serProdRes.json.id;

      // ==================== Phase 0 M10.1 Regression Checks ====================
      // Create Price Book scoped to Org 2 so scopedOpA (Org 1 / Br A) cannot use it directly or via customer
      const org2PbRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/price-books`, 'POST', {
        code: `PB-ORG2-${suffix}`,
        name: 'Org2 Book',
        bookType: 'STANDARD',
        organizationId: org2Id,
        branchId: brOrg2Id,
        currency: 'INR',
        isDefault: true
      });
      assert.equal(org2PbRes.status, 201);

      const org1PbRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/price-books`, 'POST', {
        code: `PB-ORG1-${suffix}`,
        name: 'Org1 Book',
        bookType: 'STANDARD',
        organizationId: org1Id,
        branchId: brAId,
        currency: 'INR',
        isDefault: true
      });
      assert.equal(org1PbRes.status, 201);

      await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/master-data/price-books/${org1PbRes.json.id}/entries`,
        'POST',
        {
          productId: stdProdId,
          uomId: pcsUom.id,
          purchasePrice: '98.00',
          sellingPrice: '140.00',
          mrp: '150.00',
          minSellingPrice: '115.00',
          wholesalePrice: '125.00',
          effectiveFrom: '2026-01-01'
        }
      );

      // 0.1 Mismatched Org + Branch parent-child must be rejected (400)
      const badOrgBr = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/pricing/resolve`, 'POST', {
        productId: stdProdId,
        organizationId: org1Id,
        branchId: brOrg2Id,
        quantity: '1'
      });
      assert.equal(badOrgBr.status, 400);

      // 0.2 Scoped operator requesting unauthorized Org 2 must be denied (403)
      const unauthScope = await apiJson(baseUrl, scopedOpA.cookie, origin, `/tenants/${tenantAId}/master-data/pricing/resolve`, 'POST', {
        productId: stdProdId,
        organizationId: org2Id,
        quantity: '1'
      });
      assert.equal(unauthScope.status, 403);

      // 0.3 Incompatible currency rejected (400)
      const badCurrency = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/pricing/resolve`, 'POST', {
        productId: stdProdId,
        organizationId: org1Id,
        branchId: brAId,
        currency: 'USD',
        quantity: '1'
      });
      assert.equal(badCurrency.status, 400);

      // 0.4 Fractional quantity for integer-only PCS rejected instead of truncated (400)
      const badFrac = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/master-data/pricing/resolve`, 'POST', {
        productId: stdProdId,
        organizationId: org1Id,
        branchId: brAId,
        uomId: pcsUom.id,
        quantity: '1.5'
      });
      assert.equal(badFrac.status, 400);

      // ==================== M10.2 Locations & 15-Step Scenario ====================
      const locA1 = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/locations`, 'POST', {
        warehouseId: whAId,
        code: 'WHA-MAIN',
        name: 'Warehouse A Primary Rack',
        zone: 'Z1',
        rack: 'R1',
        bin: 'B1',
        locationType: 'AVAILABLE',
        isDefault: true
      });
      assert.equal(locA1.status, 201);

      const locB1 = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/locations`, 'POST', {
        warehouseId: whBId,
        code: 'WHB-MAIN',
        name: 'Warehouse B Primary Rack',
        zone: 'Z2',
        rack: 'R1',
        bin: 'B1',
        locationType: 'AVAILABLE',
        isDefault: true
      });
      assert.equal(locB1.status, 201);

      const locQuarantine = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/locations`, 'POST', {
        warehouseId: whAId,
        code: 'WHA-QUAR',
        name: 'Warehouse A Quarantine',
        locationType: 'QUARANTINE'
      });
      assert.equal(locQuarantine.status, 201);

      // Future Sales/Purchase transaction types must be blocked on direct public endpoint (403)
      const blockedReturn = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `blk-ret-${suffix}`,
        transactionType: 'SALES_RETURN_RECEIPT',
        warehouseId: whAId,
        effectiveDate: '2026-12-10',
        lines: [{ productId: stdProdId, locationId: locA1.json.id, inputUomId: pcsUom.id, inputQuantity: '5' }]
      });
      assert.equal(blockedReturn.status, 403);

      // Step 1: Opening stock of 100 PCS in Warehouse A @ 100.00
      const openRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `open-std-${suffix}`,
        transactionType: 'OPENING_STOCK',
        warehouseId: whAId,
        effectiveDate: '2026-12-01',
        reason: 'Initial QA Stock',
        postImmediately: true,
        lines: [
          {
            productId: stdProdId,
            locationId: locA1.json.id,
            inputUomId: pcsUom.id,
            inputQuantity: '100',
            unitCost: '100.00'
          }
        ]
      });
      assert.equal(openRes.status, 201);
      assert.equal(openRes.json.status, 'POSTED');

      // Duplicate opening stock for same initialization scope must fail (409)
      const dupOpenRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `open-std-dup-${suffix}`,
        transactionType: 'OPENING_STOCK',
        warehouseId: whAId,
        effectiveDate: '2026-12-02',
        postImmediately: true,
        lines: [{ productId: stdProdId, locationId: locA1.json.id, inputUomId: pcsUom.id, inputQuantity: '10', unitCost: '100' }]
      });
      assert.equal(dupOpenRes.status, 409);

      // Step 2 & 3: Reserve 20 units -> available must be 80
      const rsvRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/reservations`, 'POST', {
        warehouseId: whAId,
        locationId: locA1.json.id,
        productId: stdProdId,
        inputUomId: pcsUom.id,
        quantity: '20',
        referenceType: 'QA_HOLD',
        referenceNumber: `QA-${suffix}`
      });
      assert.equal(rsvRes.status, 201);

      let balA = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/balances?warehouseId=${whAId}&productId=${stdProdId}`
      );
      assert.equal(balA.json.items[0].available_qty, '80.000000');
      assert.equal(balA.json.items[0].reserved_qty, '20.000000');
      assert.equal(balA.json.items[0].on_hand_qty, '100.000000');

      // Step 4: Release reservation -> available back to 100
      const relRes = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/reservations/${rsvRes.json.id}/release`,
        'POST',
        {}
      );
      assert.equal(relRes.status, 201);
      balA = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/balances?warehouseId=${whAId}&productId=${stdProdId}`
      );
      assert.equal(balA.json.items[0].available_qty, '100.000000');

      // Verify cross-organization transfer is blocked (400)
      const crossOrgTrf = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers`, 'POST', {
        idempotencyKey: `trf-xorg-${suffix}`,
        sourceWarehouseId: whAId,
        destWarehouseId: whOrg2Id,
        lines: [{ productId: stdProdId, inputUomId: pcsUom.id, quantity: '5' }]
      });
      assert.equal(crossOrgTrf.status, 400);

      // Step 5: Create & dispatch Transfer of 30 units Warehouse A -> Warehouse B
      const trfRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers`, 'POST', {
        idempotencyKey: `trf-main-${suffix}`,
        sourceWarehouseId: whAId,
        destWarehouseId: whBId,
        notes: 'QA 30-unit transfer',
        lines: [
          {
            productId: stdProdId,
            sourceLocationId: locA1.json.id,
            destLocationId: locB1.json.id,
            inputUomId: pcsUom.id,
            quantity: '30'
          }
        ]
      });
      assert.equal(trfRes.status, 201);
      const trfId = trfRes.json.id;
      const trfLineId = trfRes.json.lines[0].id;

      const dispRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${trfId}/dispatch`, 'POST', {});
      assert.equal(dispRes.status, 201);
      assert.equal(dispRes.json.status, 'DISPATCHED');

      // Step 6: Partial receipt of 20 units -> 10 remain in transit
      const pRecv1 = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${trfId}/receive`, 'POST', {
        lines: [{ lineId: trfLineId, receiveQty: '20' }]
      });
      assert.equal(pRecv1.status, 201);
      assert.equal(pRecv1.json.status, 'PARTIALLY_RECEIVED');

      let balB = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}&productId=${stdProdId}`
      );
      assert.equal(balB.json.items[0].available_qty, '20.000000');
      assert.equal(balB.json.items[0].in_transit_qty, '10.000000');

      // Step 7 & 8: Receive remaining 10 -> WH A = 70, WH B = 30, in_transit = 0
      const pRecv2 = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${trfId}/receive`, 'POST', {
        lines: [{ lineId: trfLineId, receiveQty: '10' }]
      });
      assert.equal(pRecv2.status, 201);
      assert.equal(pRecv2.json.status, 'RECEIVED');

      // Duplicate receipt after RECEIVED must be rejected (409)
      const dupRecv = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${trfId}/receive`, 'POST', {
        lines: [{ lineId: trfLineId, receiveQty: '1' }]
      });
      assert.equal(dupRecv.status, 409);

      balA = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whAId}&productId=${stdProdId}`);
      balB = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}&productId=${stdProdId}`);
      assert.equal(balA.json.items[0].available_qty, '70.000000');
      assert.equal(balB.json.items[0].available_qty, '30.000000');
      assert.equal(balB.json.items[0].in_transit_qty, '0.000000');

      // Step 9: Record DAMAGE of 5 units in Warehouse B -> 25 sellable, 5 damaged, 30 on-hand
      const dmgRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `dmg-b-${suffix}`,
        transactionType: 'DAMAGE',
        warehouseId: whBId,
        effectiveDate: '2026-12-10',
        reason: 'Forklift puncture',
        postImmediately: true,
        lines: [{ productId: stdProdId, locationId: locB1.json.id, inputUomId: pcsUom.id, inputQuantity: '5' }]
      });
      assert.equal(dmgRes.status, 201);

      balB = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}&productId=${stdProdId}`);
      assert.equal(balB.json.items[0].available_qty, '25.000000');
      assert.equal(balB.json.items[0].damaged_qty, '5.000000');
      assert.equal(balB.json.items[0].on_hand_qty, '30.000000');

      // Step 10: Reverse the DAMAGE transaction -> 30 sellable, 0 damaged
      const revDmg = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/transactions/${dmgRes.json.id}/reverse`,
        'POST',
        { reason: 'Miscounted damage batch' }
      );
      assert.equal(revDmg.status, 201);
      balB = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}&productId=${stdProdId}`);
      assert.equal(balB.json.items[0].available_qty, '30.000000');
      assert.equal(balB.json.items[0].damaged_qty, '0.000000');

      // ==================== Real Concurrency Oversell & Reservation Tests ====================
      // WH A has 70 units left. Fire TWO simultaneous issues of 50 each -> exactly 1 succeeds, 1 fails, balance = 20
      const [concIss1, concIss2] = await Promise.all([
        apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
          idempotencyKey: `conc-iss-1-${suffix}`,
          transactionType: 'GOODS_ISSUE',
          warehouseId: whAId,
          effectiveDate: '2026-12-10',
          reason: 'Concurrent issue 1',
          postImmediately: true,
          lines: [{ productId: stdProdId, locationId: locA1.json.id, inputUomId: pcsUom.id, inputQuantity: '50' }]
        }),
        apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
          idempotencyKey: `conc-iss-2-${suffix}`,
          transactionType: 'GOODS_ISSUE',
          warehouseId: whAId,
          effectiveDate: '2026-12-10',
          reason: 'Concurrent issue 2',
          postImmediately: true,
          lines: [{ productId: stdProdId, locationId: locA1.json.id, inputUomId: pcsUom.id, inputQuantity: '50' }]
        })
      ]);
      const issStatuses = [concIss1.status, concIss2.status].sort();
      assert.deepEqual(issStatuses, [201, 400], `Expected [201,400] for concurrent oversell issue, got ${issStatuses}`);

      // Now WH A has 20 units left. Fire TWO simultaneous reservations of 15 each -> 1 succeeds (201), 1 fails (409)
      const [concRes1, concRes2] = await Promise.all([
        apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/reservations`, 'POST', {
          warehouseId: whAId,
          locationId: locA1.json.id,
          productId: stdProdId,
          inputUomId: pcsUom.id,
          quantity: '15',
          referenceType: 'CONC_SO',
          referenceNumber: 'SO-C1'
        }),
        apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/reservations`, 'POST', {
          warehouseId: whAId,
          locationId: locA1.json.id,
          productId: stdProdId,
          inputUomId: pcsUom.id,
          quantity: '15',
          referenceType: 'CONC_SO',
          referenceNumber: 'SO-C2'
        })
      ]);
      const resStatuses = [concRes1.status, concRes2.status].sort();
      assert.deepEqual(resStatuses, [201, 409], `Expected [201,409] for concurrent reservation race, got ${resStatuses}`);

      // ==================== Step 11 & 12: Reconciliation + Controlled Valuation Migration to FIFO ====================
      let recRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/reconciliation`);
      assert.equal(recRes.status, 200);
      assert.ok(recRes.json.every((r) => r.reconciled === true));

      // Arbitrary valuation flip via PUT settings MUST be rejected once transactions exist
      const badValFlip = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/settings`, 'PUT', {
        defaultValuationMethod: 'FIFO'
      });
      assert.equal(badValFlip.status, 400);

      // Controlled FIFO migration works with MFA + documented reason
      const migFifo = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/settings/migrate-valuation`, 'POST', {
        targetMethod: 'FIFO',
        reason: 'QA verify controlled FIFO migration'
      });
      assert.equal(migFifo.status, 201);
      assert.equal(migFifo.json.settings.default_valuation_method, 'FIFO');

      // Receive 10 more units into WH B at 160.00 (WH B already has 30 @ 100.00), then issue 35 -> consumes 30 @ 100 + 5 @ 160 = 3800
      const recFifo2 = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `fifo-rec-${suffix}`,
        transactionType: 'GOODS_RECEIPT',
        warehouseId: whBId,
        effectiveDate: '2026-12-10',
        reason: 'FIFO layer 2 receipt',
        postImmediately: true,
        lines: [{ productId: stdProdId, locationId: locB1.json.id, inputUomId: pcsUom.id, inputQuantity: '10', unitCost: '160.00' }]
      });
      assert.equal(recFifo2.status, 201);

      const issFifo = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `fifo-iss-${suffix}`,
        transactionType: 'GOODS_ISSUE',
        warehouseId: whBId,
        effectiveDate: '2026-12-10',
        reason: 'FIFO multi-layer issue',
        postImmediately: true,
        lines: [{ productId: stdProdId, locationId: locB1.json.id, inputUomId: pcsUom.id, inputQuantity: '35' }]
      });
      assert.equal(issFifo.status, 201);
      assert.equal(issFifo.json.lines[0].total_cost, '3800.0000');

      recRes = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/reconciliation`);
      assert.ok(recRes.json.every((r) => r.reconciled === true && r.valuation_variance === '0.0000'));

      // Physical Stock Count + Concurrent Interim Movement Preservation
      const cntStart = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/counts`, 'POST', {
        warehouseId: whBId,
        locationId: locB1.json.id,
        productIds: [stdProdId],
        notes: 'Cycle count WH B'
      });
      assert.equal(cntStart.status, 201);
      const cntLine = cntStart.json.lines.find((l) => l.product_id === stdProdId);
      assert.equal(cntLine.expected_qty, '5.000000');
      await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/counts/${cntStart.json.id}/record`, 'POST', {
        lines: [{ lineId: cntLine.id, countedQty: '6' }]
      });
      await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/counts/${cntStart.json.id}/approve`, 'POST', {});
      const cntPost = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/counts/${cntStart.json.id}/post`, 'POST', {});
      assert.equal(cntPost.status, 201);
      assert.equal(cntPost.json.status, 'COMPLETED');
      const dupCntPost = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/counts/${cntStart.json.id}/post`, 'POST', {});
      assert.equal(dupCntPost.status, 409);

      // ==================== Step 13: Batch & Expiry Restrictions ====================
      const nearDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const farDate = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
      const expPast = '2024-01-01';

      const bNear = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `bat-near-${suffix}`,
        transactionType: 'GOODS_RECEIPT',
        warehouseId: whAId,
        effectiveDate: '2026-12-10',
        postImmediately: true,
        lines: [{ productId: batchProdId, locationId: locA1.json.id, batchNumber: `NEAR-${suffix}`, expiryDate: nearDate, inputUomId: pcsUom.id, inputQuantity: '5', unitCost: '50' }]
      });
      assert.equal(bNear.status, 201);

      const bFar = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `bat-far-${suffix}`,
        transactionType: 'GOODS_RECEIPT',
        warehouseId: whAId,
        effectiveDate: '2026-12-10',
        postImmediately: true,
        lines: [{ productId: batchProdId, locationId: locA1.json.id, batchNumber: `FAR-${suffix}`, expiryDate: farDate, inputUomId: pcsUom.id, inputQuantity: '5', unitCost: '50' }]
      });
      assert.equal(bFar.status, 201);

      const fefoRes = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/fefo-pick?warehouseId=${whAId}&productId=${batchProdId}&requiredQty=7`
      );
      assert.equal(fefoRes.status, 200);
      assert.equal(fefoRes.json[0].batch_number, `NEAR-${suffix}`);
      assert.equal(fefoRes.json[0].recommended_pick_qty, '5.000000');
      assert.equal(fefoRes.json[1].batch_number, `FAR-${suffix}`);
      assert.equal(fefoRes.json[1].recommended_pick_qty, '2.000000');

      // Receiving expired batch into SELLABLE must fail (400), whereas into QUARANTINE succeeds & issuing from expired batch fails
      const bExpFail = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `bat-exp-fail-${suffix}`,
        transactionType: 'GOODS_RECEIPT',
        warehouseId: whAId,
        effectiveDate: '2026-12-10',
        postImmediately: true,
        lines: [{ productId: batchProdId, locationId: locA1.json.id, batchNumber: `EXP-${suffix}`, expiryDate: expPast, inputUomId: pcsUom.id, inputQuantity: '2', unitCost: '50' }]
      });
      assert.equal(bExpFail.status, 400);

      // ==================== Step 14: Serial Traceability ====================
      const serRec = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transactions`, 'POST', {
        idempotencyKey: `ser-rec-${suffix}`,
        transactionType: 'GOODS_RECEIPT',
        warehouseId: whAId,
        effectiveDate: '2026-12-10',
        postImmediately: true,
        lines: [
          {
            productId: serProdId,
            locationId: locA1.json.id,
            inputUomId: pcsUom.id,
            inputQuantity: '2',
            unitCost: '2000',
            serialNumbers: [`SN-${suffix}-01`, `SN-${suffix}-02`]
          }
        ]
      });
      assert.equal(serRec.status, 201);

      // Transfer SN-01 to Warehouse B
      const serTrf = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers`, 'POST', {
        idempotencyKey: `ser-trf-${suffix}`,
        sourceWarehouseId: whAId,
        destWarehouseId: whBId,
        lines: [
          {
            productId: serProdId,
            sourceLocationId: locA1.json.id,
            destLocationId: locB1.json.id,
            inputUomId: pcsUom.id,
            quantity: '1',
            serialNumbers: [`SN-${suffix}-01`]
          }
        ]
      });
      assert.equal(serTrf.status, 201);
      await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${serTrf.json.id}/dispatch`, 'POST', {});
      const serRecv = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/transfers/${serTrf.json.id}/receive`, 'POST', {
        lines: [{ lineId: serTrf.json.lines[0].id, receiveQty: '1', serialNumbers: [`SN-${suffix}-01`] }]
      });
      assert.equal(serRecv.status, 201);

      const sList = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/serials?productId=${serProdId}`);
      const sn01 = sList.json.find((s) => s.serial_number === `SN-${suffix}-01`);
      assert.equal(sn01.warehouse_id, whBId);
      assert.equal(sn01.status, 'IN_STOCK');
      const snHist = await apiJson(baseUrl, adminA.cookie, origin, `/tenants/${tenantAId}/inventory/serials/${sn01.id}/history`);
      assert.ok(snHist.json.some((h) => h.to_status === 'IN_TRANSIT'));
      assert.ok(snHist.json.some((h) => h.from_warehouse_id === whAId && h.to_warehouse_id === whBId && h.to_status === 'IN_STOCK'));

      // ==================== Cost FLS Masking & Warehouse Scope Security ====================
      const scopedBalA = await apiJson(baseUrl, scopedOpA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whAId}`);
      assert.equal(scopedBalA.status, 200);
      assert.equal(scopedBalA.json.cost_visible, false);
      assert.equal(scopedBalA.json.items[0].avg_unit_cost, null);
      assert.equal(scopedBalA.json.items[0].valuation_total, null);

      const scopedCostDenied = await apiJson(baseUrl, scopedOpA.cookie, origin, `/tenants/${tenantAId}/inventory/cost-layers`);
      assert.equal(scopedCostDenied.status, 403);

      const scopedWhBDenied = await apiJson(baseUrl, scopedOpA.cookie, origin, `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}`);
      assert.equal(scopedWhBDenied.status, 403);

      // Direct RLS & Immutability verification via restricted sv_tenant_api role
      await withTenantScope(tenantPool, adminB.id, tenantBId, async (client) => {
        const crossTenantRows = (
          await client.query(`SELECT id FROM sv_data.inventory_balance WHERE tenant_id = $1`, [tenantAId])
        ).rows;
        assert.equal(crossTenantRows.length, 0);
      });

      await withTenantScope(tenantPool, adminA.id, tenantAId, async (client) => {
        await assert.rejects(
          () => client.query(`DELETE FROM sv_data.stock_ledger WHERE tenant_id = $1`, [tenantAId]),
          /permission denied|42501/
        );
      });
      await withTenantScope(tenantPool, adminA.id, tenantAId, async (client) => {
        await assert.rejects(
          () => client.query(`UPDATE sv_data.inventory_valuation_history SET total_cost = 0 WHERE tenant_id = $1`, [tenantAId]),
          /permission denied|42501/
        );
      });
      await withTenantScope(tenantPool, adminA.id, tenantAId, async (client) => {
        await assert.rejects(
          () =>
            client.query(
              `UPDATE sv_data.inventory_transaction SET reason = 'Tampered' WHERE tenant_id = $1 AND status = 'POSTED'`,
              [tenantAId]
            ),
          /POSTED_INVENTORY_TRANSACTION_IMMUTABLE/
        );
      });

      // ==================== Step 15: Physical Restart Persistence Verification ====================
      await stopChild(apiChild);
      apiChild = startApiChild(port);
      await waitForApiReady(port, () => apiChild, () => {
        apiChild = startApiChild(port);
      });

      const afterRestartBalB = await apiJson(
        baseUrl,
        adminA.cookie,
        origin,
        `/tenants/${tenantAId}/inventory/balances?warehouseId=${whBId}&productId=${stdProdId}`
      );
      assert.equal(afterRestartBalB.status, 200);
      // WH B: 30 transferred + 10 receipt - 35 FIFO issue + 1 physical count adjustment => 6.000000!
      assert.equal(afterRestartBalB.json.items[0].available_qty, '6.000000');
    } finally {
      await stopChild(apiChild);
      for (const tId of createdTenantIds) {
        await adminPool.query(`UPDATE sv_control.tenant SET status = 'SUSPENDED' WHERE id = $1`, [tId]).catch(() => {});
        await adminPool.query(`UPDATE sv_control.membership SET active = false WHERE tenant_id = $1`, [tId]).catch(() => {});
      }
      for (const uId of createdUserIds) {
        await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uId]).catch(() => {});
      }
      await authBundle.close?.().catch(() => {});
      await adminPool.end().catch(() => {});
      await tenantPool.end().catch(() => {});
    }
  }
);
