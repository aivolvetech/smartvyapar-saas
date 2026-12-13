import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 dated sales force assignments protect real outlet visit lifecycle', {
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
    const after = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
      'distribution.read','distribution.territory.manage','distribution.route.manage',
      'distribution.salesforce.manage','distribution.visit.read','distribution.visit.manage','distribution.visit.review']::text[]
      WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.outsider.id]]);
    await admin.query(`UPDATE sv_data.customer SET customer_type='RETAILER' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.customer]);
    const call = async (path, body, actor = f.owner) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/distribution${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    };
    const create = async (path, body, actor = f.owner) => {
      const result = await call(path, body, actor);
      assert.ok(result.status >= 200 && result.status < 300, `${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const territory = await create('/territories', { organizationId: f.organization, branchId: f.branch, code: 'VISIT', name: 'Visit Territory' });
    const route = await create('/routes', { territoryId: territory.id, code: 'BEAT', name: 'Weekly Beat' });
    await create('/route-stops', { routeId: route.id, customerId: f.customer, stopSequence: 1 });
    await create('/sales-force/assignments', { territoryId: territory.id, userId: f.outsider.id, assignmentRole: 'REPRESENTATIVE', effectiveFrom: today, reason: 'Assigned to synthetic beat' });
    assert.equal((await call('/sales-force/assignments', { territoryId: territory.id, userId: f.outsider.id, assignmentRole: 'REPRESENTATIVE', effectiveFrom: today, reason: 'Duplicate assignment' })).status, 409);
    assert.equal((await call(`/sales-force/assignments?territoryId=${territory.id}`, undefined, f.outsider)).status, 403);
    const plan = await create('/beat-plans', { routeId: route.id, representativeUserId: f.outsider.id, visitDate: today });
    assert.equal((await call('/beat-plans', { routeId: route.id, representativeUserId: f.outsider.id, visitDate: today })).status, 409);
    const visits = await call(`/beat-plans/${plan.id}/visits`, undefined, f.outsider);
    assert.equal(visits.status, 200);
    assert.equal(visits.body.length, 1);
    const visit = visits.body[0];
    assert.equal((await call(`/outlet-visits/${visit.id}/transition`, { action: 'CHECK_IN', remarks: 'Unauthorized check in' })).status, 403);
    assert.equal((await call(`/outlet-visits/${visit.id}/transition`, { action: 'COMPLETE', productive: true, remarks: 'No real business record' }, f.outsider)).status, 409);
    await create(`/outlet-visits/${visit.id}/transition`, { action: 'CHECK_IN', remarks: 'Arrived at outlet' }, f.outsider);
    assert.equal((await call(`/outlet-visits/${visit.id}/transition`, { action: 'COMPLETE', productive: true, remarks: 'No real business record' }, f.outsider)).status, 400);
    const done = await create(`/outlet-visits/${visit.id}/transition`, { action: 'COMPLETE', productive: false, remarks: 'Outlet closed without sale' }, f.outsider);
    assert.equal(done.status, 'NONPRODUCTIVE');
    assert.ok(done.checked_in_at && done.checked_out_at);
    assert.equal((await call(`/outlet-visits/${visit.id}/review`, { notes: 'Self approval prohibited' }, f.outsider)).status, 403);
    const reviewed = await create(`/outlet-visits/${visit.id}/review`, { notes: 'Verified outlet closure' });
    assert.equal(reviewed.reviewed_by, f.owner.id);
    const history = (await admin.query('SELECT old_status,new_status FROM sv_data.distribution_visit_history WHERE tenant_id=$1 AND visit_id=$2 ORDER BY happened_at', [f.tenant, visit.id])).rows;
    assert.deepEqual(history.map((row) => row.new_status), ['SCHEDULED', 'CHECKED_IN', 'NONPRODUCTIVE', 'NONPRODUCTIVE']);
    const future = await create('/beat-plans', { routeId: route.id, representativeUserId: f.outsider.id, visitDate: tomorrow });
    const [futureVisit] = (await call(`/beat-plans/${future.id}/visits`, undefined, f.outsider)).body;
    assert.equal((await call(`/outlet-visits/${futureVisit.id}/transition`, { action: 'CHECK_IN', remarks: 'Too early' }, f.outsider)).status, 409);
    assert.equal((await call(`/outlet-visits/${futureVisit.id}/transition`, { action: 'MISS', remarks: 'Future visit cannot be missed' }, f.outsider)).status, 409);
    const rescheduled = await create(`/outlet-visits/${futureVisit.id}/transition`, { action: 'RESCHEDULE', remarks: 'Customer requested later visit', rescheduledDate: after }, f.outsider);
    assert.equal(rescheduled.status, 'RESCHEDULED');
    assert.equal(rescheduled.rescheduled_date.slice(0, 10), after);
    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/044_m10_6_1_sales_force_visits.sql')).digest('hex');
    const applied = (await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['044_m10_6_1_sales_force_visits.sql'])).rows[0];
    assert.equal(applied.checksum, checksum);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
