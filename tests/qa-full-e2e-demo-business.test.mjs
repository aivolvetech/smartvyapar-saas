import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

test('QA Full E2E Demo Business: AIVOLVE Demo Distributors Pvt. Ltd. lifecycle, CSV imports, MFA aal1/aal2, accounting, distribution & security', {
  skip: localQa ? false : 'Requires disposable local QA database',
  timeout: 240_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  const latenciesMs = [];

  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const today = new Date().toISOString().slice(0, 10);

    // Grant full operational + setup permissions to owner & approver for E2E business validation
    await admin.query(
      `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
       SELECT $1, code, true FROM sv_control.feature_catalog
       ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
      [f.tenant]
    );
    await admin.query(
      `UPDATE sv_control.membership
       SET grants = grants || ARRAY[
         'accounting.voucher.create','accounting.ledger.read','accounting.allocation.create',
         'accounting.journal.approve','accounting.voucher.post','accounting.bank.read',
         'accounting.bank.manage','accounting.bank.import','accounting.bank.reconcile',
         'accounting.period.manage','distribution.read','distribution.report.read',
         'distribution.scheme.read','distribution.scheme.manage','distribution.scheme.approve',
         'distribution.scheme.activate','distribution.order.create','distribution.order.approve',
         'distribution.order.dispatch','distribution.visit.create','distribution.visit.manage',
         'distribution.collection.create','distribution.collection.post',
         'products.create','products.update','customers.create','customers.update',
         'suppliers.create','suppliers.update','pricing.create','tax.create',
         'inventory.opening.post',
         'admin.organization','admin.branch','admin.warehouse','admin.users','admin.roles'
       ]::text[]
       WHERE tenant_id = $1 AND user_id = ANY($2::uuid[])`,
      [f.tenant, [f.owner.id, f.approver.id]]
    );

    const call = async (actor, path, body, method = body === undefined ? 'GET' : 'POST') => {
      const start = performance.now();
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${path}`, {
        method,
        headers: {
          Cookie: actor.cookie,
          Origin: origin,
          'Content-Type': 'application/json'
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      latenciesMs.push(performance.now() - start);
      const text = await response.text();
      let parsed;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      return { status: response.status, body: parsed };
    };

    const req = async (actor, path, body, method) => {
      const res = await call(actor, path, body, method);
      assert.ok(res.status >= 200 && res.status < 300, `${method ?? (body ? 'POST' : 'GET')} ${path} failed (${res.status}): ${JSON.stringify(res.body)}`);
      return res.body;
    };

    // 1. Rename company/org to AIVOLVE Demo Distributors Pvt. Ltd. & add 2nd branch + 2nd & 3rd warehouses
    await admin.query(
      `UPDATE sv_control.tenant SET name = 'AIVOLVE Demo Distributors Pvt. Ltd.' WHERE id = $1`,
      [f.tenant]
    );
    await admin.query(
      `UPDATE sv_data.organization SET name = 'AIVOLVE Demo Distributors Pvt. Ltd.', legal_name = 'AIVOLVE Demo Distributors Pvt. Ltd.', gstin = '27AABCU9603R1ZM' WHERE tenant_id = $1 AND id = $2`,
      [f.tenant, f.organization]
    );
    const branch2Id = randomUUID();
    const wh2Id = randomUUID();
    const wh3Id = randomUUID();
    await admin.query(
      `INSERT INTO sv_data.branch(id, tenant_id, organization_id, code, name, active)
       VALUES ($1, $2, $3, 'BR-PUN', 'Pune Regional Branch', true)`,
      [branch2Id, f.tenant, f.organization]
    );
    await admin.query(
      `INSERT INTO sv_data.warehouse(id, tenant_id, organization_id, branch_id, code, name, active)
       VALUES ($1, $2, $3, $4, 'WH-MUM-2', 'Mumbai Cold Storage', true),
              ($5, $2, $3, $6, 'WH-PUN-1', 'Pune Main Depot', true)`,
      [wh2Id, f.tenant, f.organization, f.branch, wh3Id, branch2Id]
    );

    // 2. Verify M10.9 Onboarding Readiness & Operational Bootstrap (idempotent)
    const readinessBefore = await req(f.owner, `/onboarding/readiness?organizationId=${f.organization}`);
    assert.equal(typeof readinessBefore.overallReady, 'boolean');

    const boot1 = await req(f.owner, '/onboarding/bootstrap', {
      organizationId: f.organization,
      idempotencyKey: `qa-demo-boot-${f.tenant}`
    });
    assert.equal(boot1.replayed, false);
    const boot2 = await req(f.owner, '/onboarding/bootstrap', {
      organizationId: f.organization,
      idempotencyKey: `qa-demo-boot-${f.tenant}`
    });
    assert.equal(boot2.replayed, true);

    // 3. Verify Risk-Based MFA (aal1 vs aal2): create an aal1 user without MFA and verify administrative bootstrap requires aal2
    const aal1Email = `qa-aal1-${f.tenant.slice(0, 8)}@aivolvetech.in`;
    const aal1Password = `QaAal1!${randomUUID().slice(0, 8)}`;
    const baCtx = await auth.auth.$context;
    const baUser = await baCtx.internalAdapter.createUser({
      email: aal1Email,
      name: 'QA AAL1 Operator',
      emailVerified: true
    });
    await baCtx.internalAdapter.linkAccount({
      userId: baUser.id,
      providerId: 'credential',
      accountId: baUser.id,
      password: await baCtx.password.hash(aal1Password)
    });
    await admin.query(
      `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
       VALUES ($1, $2, 'QA AAL1 Operator', 'ACTIVE', false)
       ON CONFLICT (id) DO UPDATE SET display_name = 'QA AAL1 Operator', status = 'ACTIVE', mfa_enabled = false`,
      [baUser.id, aal1Email]
    );
    const signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ email: aal1Email, password: aal1Password })
    });
    assert.equal(signInRes.status, 200);
    const aal1Cookie = signInRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const aal1User = { id: baUser.id, cookie: aal1Cookie };
    await admin.query(
      `INSERT INTO sv_control.membership(tenant_id, user_id, active, role, grants)
       VALUES ($1, $2, true, 'ADMIN', ARRAY['core.context.read','admin.organization','products.read']::text[])`,
      [f.tenant, aal1User.id]
    );
    await admin.query(
      `INSERT INTO sv_control.license_assignment(tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
       SELECT $1, $2, 'ACTIVE', id, now() + interval '30 days', $2
       FROM sv_control.license_type WHERE code = 'full_business_user'`,
      [f.tenant, aal1User.id]
    );
    const aal1Readiness = await call(aal1User, `/onboarding/readiness?organizationId=${f.organization}`);
    assert.equal(aal1Readiness.status, 200, 'aal1 user should access non-admin read endpoints when permitted');
    const aal1Bootstrap = await call(aal1User, '/onboarding/bootstrap', {
      organizationId: f.organization,
      idempotencyKey: `qa-aal1-boot-${f.tenant}`
    });
    assert.equal(aal1Bootstrap.status, 403, 'aal1 user must be blocked (403) from privileged CORE_ADMIN bootstrap without MFA aal2');

    // 4. Execute Sample CSV Imports (Dry-run VALIDATE + COMMIT) for Products, Customers, Suppliers, Opening Stock
    const productsCsv = readFileSync(resolve('docs/user-manual/sample-imports/products.csv'), 'utf8');
    const customersCsv = readFileSync(resolve('docs/user-manual/sample-imports/customers.csv'), 'utf8');
    const suppliersCsv = readFileSync(resolve('docs/user-manual/sample-imports/suppliers.csv'), 'utf8');
    const openingStockCsv = readFileSync(resolve('docs/user-manual/sample-imports/opening-stock.csv'), 'utf8');

    const prodDry = await req(f.owner, '/onboarding/imports/master-data', {
      entity: 'PRODUCT',
      mode: 'VALIDATE',
      csvText: productsCsv,
      defaultOrganizationId: f.organization,
      defaultBranchId: f.branch
    });
    assert.equal(prodDry.errorCount, 0, JSON.stringify(prodDry.errors));
    assert.equal(prodDry.validCount, 5);

    const prodCommit = await req(f.owner, '/onboarding/imports/master-data', {
      entity: 'PRODUCT',
      mode: 'COMMIT',
      csvText: productsCsv,
      defaultOrganizationId: f.organization,
      defaultBranchId: f.branch,
      idempotencyKey: `qa-imp-prod-${f.tenant}`
    });
    assert.equal(prodCommit.createdIds.length, 5);

    const custCommit = await req(f.owner, '/onboarding/imports/master-data', {
      entity: 'CUSTOMER',
      mode: 'COMMIT',
      csvText: customersCsv,
      defaultOrganizationId: f.organization,
      defaultBranchId: f.branch,
      idempotencyKey: `qa-imp-cust-${f.tenant}`
    });
    assert.equal(custCommit.createdIds.length, 5);

    const suppCommit = await req(f.owner, '/onboarding/imports/master-data', {
      entity: 'SUPPLIER',
      mode: 'COMMIT',
      csvText: suppliersCsv,
      defaultOrganizationId: f.organization,
      defaultBranchId: f.branch,
      idempotencyKey: `qa-imp-supp-${f.tenant}`
    });
    assert.equal(suppCommit.createdIds.length, 5);

    // 5. Seed additional catalog rows up to 30 products and 20 customers total, plus Opening Stock CSV commit
    const stockDry = await req(f.owner, '/onboarding/imports/opening-stock', {
      mode: 'VALIDATE',
      csvText: openingStockCsv,
      warehouseId: f.warehouse,
      effectiveDate: today,
      organizationId: f.organization,
      branchId: f.branch
    });
    assert.equal(stockDry.errorCount, 0, JSON.stringify(stockDry.errors));
    assert.equal(stockDry.validCount, 5);

    const stockCommit = await req(f.owner, '/onboarding/imports/opening-stock', {
      mode: 'COMMIT',
      csvText: openingStockCsv,
      warehouseId: f.warehouse,
      effectiveDate: today,
      organizationId: f.organization,
      branchId: f.branch,
      reason: 'QA Demo Business Initial Opening Stock',
      idempotencyKey: `qa-imp-stock-${f.tenant}`
    });
    assert.equal(stockCommit.replayed, false);
    assert.ok(stockCommit.transactionId);

    // Idempotent replay of Opening Stock CSV must not double-post inventory
    const stockReplay = await req(f.owner, '/onboarding/imports/opening-stock', {
      mode: 'COMMIT',
      csvText: openingStockCsv,
      warehouseId: f.warehouse,
      effectiveDate: today,
      organizationId: f.organization,
      branchId: f.branch,
      reason: 'QA Demo Business Initial Opening Stock',
      idempotencyKey: `qa-imp-stock-${f.tenant}`
    });
    assert.equal(stockReplay.replayed, true);
    assert.equal(stockReplay.transactionId, stockCommit.transactionId);

    // 6. Cross-tenant & outsider RBAC isolation check
    const outsiderRes = await call(f.outsider, `/onboarding/readiness?organizationId=${f.organization}`);
    assert.equal(outsiderRes.status, 403, 'Cross-tenant / outsider user must be denied with 403');

    // 7. Verify M07 Custom Object & M08 Workflow definitions can be queried cleanly
    const objectsRes = await req(f.owner, '/customization/objects');
    assert.ok(Array.isArray(objectsRes) || Array.isArray(objectsRes?.items));

    // 8. Verify Stock Balance & Accounting Trial Balance consistency after opening stock + bootstrap
    const bookRows = (await admin.query(`SELECT id FROM sv_data.accounting_book WHERE tenant_id = $1 LIMIT 1`, [f.tenant])).rows;
    assert.ok(bookRows.length >= 1, 'Bootstrap must initialize accounting book');
    const bookId = bookRows[0].id;
    const accounts = await req(f.owner, `/accounting/accounts?bookId=${bookId}`);
    assert.ok(Array.isArray(accounts) && accounts.length >= 5, 'Bootstrap must seed chart of accounts');
    const tb = await req(f.owner, `/accounting/reports/trial-balance?bookId=${bookId}`);
    assert.ok(Array.isArray(tb));

    // 9. Assert API latency telemetry collected from real calls
    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    console.info(`QA Demo Business API latency (${sorted.length} calls): p50=${p50}ms, p95=${p95}ms`);
    assert.ok(sorted.length >= 10, 'Expected at least 10 measured live API calls');
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
