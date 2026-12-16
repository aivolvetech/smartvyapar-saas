import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 hierarchy uses scoped masters, dated assignments and immutable history', {
  skip: localQa ? false : 'Requires disposable local QA database', timeout: 120_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY['distribution.hierarchy.read','distribution.hierarchy.manage']::text[]
      WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.outsider.id]]);
    const distributor = randomUUID();
    await admin.query(`INSERT INTO sv_data.customer(id,tenant_id,customer_code,normalized_code,name,normalized_name,customer_type,organization_id,branch_id,owner_user_id,created_by,updated_by)
      VALUES($1,$2,'D-1','d-1','Test Distributor','test distributor','DISTRIBUTOR',$3,$4,$5,$5,$5)`,
      [distributor, f.tenant, f.organization, f.branch, f.owner.id]);
    const call = async (path, body, actor = f.owner) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/distribution${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    };
    const create = async (path, body) => {
      const result = await call(path, body);
      assert.ok(result.status >= 200 && result.status < 300, `${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const company = await create('/hierarchy/levels', { organizationId: f.organization, code: 'COMPANY', position: 1, active: true });
    const distributorLevel = await create('/hierarchy/levels', { organizationId: f.organization, code: 'DISTRIBUTOR', position: 2, active: true });
    const retailerLevel = await create('/hierarchy/levels', { organizationId: f.organization, code: 'RETAILER', position: 3, active: true });
    assert.equal((await call(`/hierarchy/levels?organizationId=${f.organization}`)).body.length, 3);
    const root = await create('/hierarchy/nodes', { organizationId: f.organization, branchId: f.branch, levelId: company.id, code: 'CO', name: 'Company', effectiveFrom: today });
    const middle = await create('/hierarchy/nodes', { organizationId: f.organization, branchId: f.branch, levelId: distributorLevel.id, customerId: distributor, code: 'D1', name: 'Distributor', effectiveFrom: today });
    const leaf = await create('/hierarchy/nodes', { organizationId: f.organization, branchId: f.branch, levelId: retailerLevel.id, customerId: f.customer, code: 'R1', name: 'Retailer', effectiveFrom: today });
    assert.equal((await call('/hierarchy/nodes', { organizationId: f.organization, branchId: f.branch, levelId: retailerLevel.id, customerId: f.customer, code: 'R2', name: 'Duplicate', effectiveFrom: today })).status, 409);
    await admin.query('UPDATE sv_data.user_branch_assignment SET active=false WHERE tenant_id=$1 AND user_id=$2', [f.tenant, f.outsider.id]);
    assert.equal((await call('/hierarchy/nodes', { organizationId: f.organization, branchId: f.branch, levelId: retailerLevel.id, customerId: f.customer, code: 'R3', name: 'Future', effectiveFrom: today }, f.outsider)).status, 403);
    await create(`/hierarchy/nodes/${root.id}/assignments`, { effectiveFrom: today, reason: 'Company root assignment' });
    await create(`/hierarchy/nodes/${middle.id}/assignments`, { parentNodeId: root.id, warehouseId: f.warehouse, effectiveFrom: today, reason: 'Distributor warehouse assignment' });
    await create(`/hierarchy/nodes/${leaf.id}/assignments`, { parentNodeId: middle.id, effectiveFrom: today, reason: 'Retailer onboarding' });
    await create(`/hierarchy/nodes/${leaf.id}/assignments`, { parentNodeId: middle.id, effectiveFrom: tomorrow, reason: 'Future territory review' });
    assert.equal((await call(`/hierarchy/nodes/${leaf.id}/assignments`)).body.length, 2);
    assert.equal((await call(`/hierarchy/nodes/${root.id}/assignments`, { parentNodeId: leaf.id, effectiveFrom: tomorrow, reason: 'Invalid cycle' })).status, 400);
    assert.equal((await call(`/hierarchy/nodes/${middle.id}/assignments`, { parentNodeId: root.id, warehouseId: f.secondWarehouse, effectiveFrom: today, reason: 'Duplicate date' })).status, 409);
    await create(`/hierarchy/nodes/${middle.id}/products`, { productId: f.product, effectiveFrom: today });
    assert.equal((await call(`/hierarchy/nodes/${middle.id}/products`, { productId: f.product, effectiveFrom: today })).status, 409);
    await create(`/hierarchy/nodes/${leaf.id}/status`, { status: 'SUSPENDED', reason: 'Temporary onboarding hold' });
    const history = (await admin.query('SELECT old_status,new_status FROM sv_data.distribution_hierarchy_status_history WHERE tenant_id=$1 AND node_id=$2 ORDER BY changed_at', [f.tenant, leaf.id])).rows;
    assert.equal(history.length, 2);
    assert.equal(history[1].new_status, 'SUSPENDED');
    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/043_m10_6_1_distribution_hierarchy.sql')).digest('hex');
    const applied = (await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['043_m10_6_1_distribution_hierarchy.sql'])).rows[0];
    assert.equal(applied.checksum, checksum);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
