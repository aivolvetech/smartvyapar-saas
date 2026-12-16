import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 stock planning creates only an approved purchase order, without postings', {
  skip: localQa ? false : 'Requires disposable local QA database', timeout: 180_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin,auth);
    const date = new Date().toISOString().slice(0,10);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
      'distribution.replenishment.read','distribution.replenishment.manage','distribution.replenishment.approve',
      'distribution.replenishment.convert','purchase.order.create','purchase.cost.read']::text[]
      WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant,[f.owner.id,f.approver.id]]);
    const call = async (path,body,actor=f.owner) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/distribution${path}`, { method:body===undefined?'GET':'POST',
        headers:{Cookie:actor.cookie,Origin:origin,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body) });
      return { status:response.status,body:await response.json() };
    };
    const request = async (path,body,actor=f.owner) => {
      const result = await call(path,body,actor);
      assert.ok(result.status>=200 && result.status<300,`${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const policy = await request('/stock-policies',{organizationId:f.organization,branchId:f.branch,warehouseId:f.warehouse,
      productId:f.product,supplierId:f.supplier,minStock:'2.000000',maxStock:'10.000000',safetyStock:'2.000000',
      reorderLevel:'5.000000',reorderQuantity:'4.000000',supplierLeadDays:3});
    const view = await request(`/stock-policies/${policy.id}`);
    assert.equal(view.availableQuantity,'0.000000');
    assert.equal(view.suggestedQuantity,'10.000000');
    const suggestion = await request(`/stock-policies/${policy.id}/suggest`,{});
    assert.equal(suggestion.quantity,'10.000000');
    assert.equal((await call(`/stock-policies/${policy.id}/suggest`,{})).status,409);
    assert.equal((await call(`/replenishments/${suggestion.id}/action`,{action:'APPROVE',reason:'Self approval'})).status,403);
    await request(`/replenishments/${suggestion.id}/action`,{action:'APPROVE',reason:'Supervisor approved shortage'},f.approver);
    const converted = await request(`/replenishments/${suggestion.id}/action`,{action:'CONVERT',reason:'Create purchase draft'});
    assert.equal(converted.status,'CONVERTED');
    assert.ok(converted.purchase_order_id);
    const order = (await admin.query(`SELECT kind,status,inventory_transaction_id,total::text FROM sv_data.purchase_document
      WHERE tenant_id=$1 AND id=$2`, [f.tenant,converted.purchase_order_id])).rows[0];
    assert.equal(order.kind,'ORDER');
    assert.equal(order.status,'DRAFT');
    assert.equal(order.inventory_transaction_id,null);
    const line = (await admin.query(`SELECT base_quantity::text FROM sv_data.purchase_document_line WHERE tenant_id=$1 AND document_id=$2`,
      [f.tenant,converted.purchase_order_id])).rows[0];
    assert.equal(line.base_quantity,'10.000000');
    assert.equal((await admin.query('SELECT count(*)::int n FROM sv_data.inventory_transaction WHERE tenant_id=$1',[f.tenant])).rows[0].n,0);
    assert.equal((await admin.query('SELECT count(*)::int n FROM sv_data.journal_entry WHERE tenant_id=$1',[f.tenant])).rows[0].n,0);
    assert.equal((await call(`/replenishments/${suggestion.id}/action`,{action:'CONVERT',reason:'Duplicate conversion'})).status,409);
    assert.equal((await call(`/stock-policies/${policy.id}/suggest`,{})).status,409,
      'An outstanding purchase order must suppress another shortage suggestion');
    const purchase = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/purchase/direct`,{method:'POST',headers:{Cookie:f.owner.cookie,Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({idempotencyKey:'m1061-replenish-stock',organizationId:f.organization,branchId:f.branch,warehouseId:f.warehouse,
        supplierId:f.supplier,documentDate:date,reference:'Replenishment check',lines:[{productId:f.product,uomId:f.uom,quantity:'6',unitPrice:'100'}]})});
    assert.ok(purchase.ok,JSON.stringify(await purchase.json()));
    const after = await request(`/stock-policies/${policy.id}`);
    assert.equal(after.availableQuantity,'6.000000');
    assert.equal(after.shortage,false);
    assert.equal((await call(`/stock-policies/${policy.id}/suggest`,{})).status,409);
    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/049_m10_6_1_replenishment.sql')).digest('hex');
    assert.equal((await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1',['049_m10_6_1_replenishment.sql'])).rows[0].checksum,checksum);
  } finally { await stopApi(api); await admin.end(); }
});
