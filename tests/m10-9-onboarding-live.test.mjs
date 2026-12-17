import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

const hasAdminDb = Boolean(process.env.ADMIN_DATABASE_URL && !process.env.ADMIN_DATABASE_URL.includes('PASSWORD'));
const skipReason = hasAdminDb ? false : 'BLOCKED: disposable PostgreSQL ADMIN_DATABASE_URL is not configured';

test('live PostgreSQL: M10.9 migration checksum and operation table security', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    const file = '051_m10_9_onboarding_readiness.sql';
    const row = (await pool.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', [file])).rows[0];
    assert.ok(row, `${file} was not recorded`);
    const expected = crypto.createHash('sha256').update(fs.readFileSync(`packages/database/migrations/${file}`)).digest('hex');
    assert.equal(row.checksum, expected);
    const table = (await pool.query(`
      SELECT c.relforcerowsecurity,
             EXISTS (SELECT 1 FROM pg_constraint x WHERE x.conrelid=c.oid AND x.contype='u' AND pg_get_constraintdef(x.oid) LIKE '%operation_type%idempotency_key%') AS has_idempotency
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='sv_data' AND c.relname='onboarding_operation'`)).rows[0];
    assert.equal(table.relforcerowsecurity, true);
    assert.equal(table.has_idempotency, true);
  } finally {
    await pool.end();
  }
});

test('live PostgreSQL: onboarding operation tenant RLS has no cross-tenant visibility', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    const policies = (await pool.query(`SELECT polname FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='sv_data' AND c.relname='onboarding_operation'`)).rows.map((r) => r.polname);
    assert.deepEqual(new Set(policies), new Set(['tenant_isolation', 'definer_all']));
  } finally {
    await pool.end();
  }
});

test('live API: onboarding readiness, bootstrap replay and CSV dry-run/commit', { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 }, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    await admin.query(`UPDATE sv_control.membership SET grants = ARRAY(SELECT DISTINCT unnest(grants || ARRAY['admin.organization','products.create'])) WHERE tenant_id=$1 AND user_id=$2`, [f.tenant, f.owner.id]);
    const call = async (path, body, headers = {}, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Cookie: f.owner.cookie, Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const payload = await response.json();
      return { response, payload };
    };

    const readiness = await call(`/v1/tenants/${f.tenant}/onboarding/readiness`);
    assert.equal(readiness.response.status, 200, JSON.stringify(readiness.payload));
    assert.equal(readiness.payload.status, 'ACTION_REQUIRED');
    assert.ok(readiness.payload.checks.some((check) => check.code === 'COMPANY_PROFILE'));

    const bootstrapBody = {
      organization: { code: 'ONBOARD', name: 'Onboarding Org', legalName: 'Onboarding Org Pvt Ltd' },
      branch: { code: 'HQ2', name: 'Onboarding Branch' },
      warehouse: { code: 'MAIN2', name: 'Onboarding Warehouse' },
      financialYear: { code: 'FY-ONBOARD', startsOn: '2026-04-01', endsOn: '2027-03-31' },
      initializeAccounting: true
    };
    const bootstrapKey = `m109-bootstrap-${f.tenant}`;
    const boot = await call(`/v1/tenants/${f.tenant}/onboarding/bootstrap`, bootstrapBody, { 'Idempotency-Key': bootstrapKey });
    assert.ok([200, 201].includes(boot.response.status), JSON.stringify(boot.payload));
    assert.equal(boot.payload.status, 'SUCCEEDED');
    const replay = await call(`/v1/tenants/${f.tenant}/onboarding/bootstrap`, bootstrapBody, { 'Idempotency-Key': bootstrapKey });
    assert.ok([200, 201].includes(replay.response.status), JSON.stringify(replay.payload));
    assert.equal(replay.payload.replayed, true);
    assert.equal(replay.payload.operationId, boot.payload.operationId);

    const invalidCsv = Buffer.from('product_code,name,base_uom_id\nBAD,,not-a-uuid\n').toString('base64');
    const invalid = await call(`/v1/tenants/${f.tenant}/onboarding/imports/products/dry-run`, { sourceName: 'invalid.csv', contentBase64: invalidCsv }, { 'Idempotency-Key': `m109-invalid-${f.tenant}` });
    assert.ok([200, 201].includes(invalid.response.status), JSON.stringify(invalid.payload));
    assert.equal(invalid.payload.status, 'FAILED');
    assert.ok(invalid.payload.errors.length > 0);

    const validCsv = Buffer.from(`product_code,name,base_uom_id\nIMP-${f.tenant.slice(0, 6)},Imported product,${f.uom}\n`).toString('base64');
    const dry = await call(`/v1/tenants/${f.tenant}/onboarding/imports/products/dry-run`, { sourceName: 'products.csv', contentBase64: validCsv, options: { organizationId: f.organization, branchId: f.branch } }, { 'Idempotency-Key': `m109-dry-${f.tenant}` });
    assert.ok([200, 201].includes(dry.response.status), JSON.stringify(dry.payload));
    assert.equal(dry.payload.status, 'SUCCEEDED');
    const mismatchCsv = Buffer.from(`product_code,name,base_uom_id\nIMP-${f.tenant.slice(0, 6)},Changed,${f.uom}\n`).toString('base64');
    const mismatch = await call(`/v1/tenants/${f.tenant}/onboarding/imports/products/commit`, { sourceName: 'products.csv', contentBase64: mismatchCsv, dryRunOperationId: dry.payload.operationId, options: { organizationId: f.organization, branchId: f.branch } }, { 'Idempotency-Key': `m109-commit-mismatch-${f.tenant}` });
    assert.equal(mismatch.response.status, 409, JSON.stringify(mismatch.payload));

    const committed = await call(`/v1/tenants/${f.tenant}/onboarding/imports/products/commit`, { sourceName: 'products.csv', contentBase64: validCsv, dryRunOperationId: dry.payload.operationId, options: { organizationId: f.organization, branchId: f.branch } }, { 'Idempotency-Key': `m109-commit-${f.tenant}` });
    assert.ok([200, 201].includes(committed.response.status), JSON.stringify(committed.payload));
    assert.equal(committed.payload.status, 'SUCCEEDED');
    assert.equal(committed.payload.result.createdCount, 1);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
