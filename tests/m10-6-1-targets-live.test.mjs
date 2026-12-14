import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 approved sales targets use posted invoices net of returns', {
  skip: localQa ? false : 'Requires disposable local QA database', timeout: 180_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const date = new Date().toISOString().slice(0,10);
    const taxId = randomUUID();
    await admin.query(`INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
      VALUES($1,$2,'GST18','gst18','Illustrative GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`, [taxId,f.tenant,f.owner.id]);
    await admin.query(`UPDATE sv_data.product SET tax_rate_id=$3,selling_price=150,purchase_price=100,hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`, [f.tenant,f.product,taxId]);
    await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant,f.organization]);
    await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant,f.supplier]);
    await admin.query(`UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant,f.customer]);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
      'distribution.target.read','distribution.target.manage','distribution.target.approve','distribution.report.read','distribution.order.create',
      'distribution.order.approve','distribution.order.dispatch']::text[] WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant,[f.owner.id,f.approver.id]]);
    const call = async (module,path,body,actor=f.owner,method=body===undefined?'GET':'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, { method,
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body===undefined?undefined:JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const request = async (module,path,body,actor=f.owner,method) => {
      const result = await call(module,path,body,actor,method);
      assert.ok(result.status>=200 && result.status<300, `${module}${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const targetInput = { organizationId:f.organization,branchId:f.branch,code:'NET-REVENUE',metric:'REVENUE',
      subjectType:'RETAILER',subjectId:f.customer,periodType:'DAILY',startsOn:date,endsOn:date,targetAmount:'300.000000' };
    const target = await request('/distribution','/targets',targetInput);
    assert.equal((await call('/distribution',`/targets/${target.id}/action`,{action:'APPROVE',reason:'Skip submission'},f.approver)).status,409);
    await request('/distribution',`/targets/${target.id}/action`,{action:'SUBMIT',reason:'Ready for approval'});
    assert.equal((await call('/distribution',`/targets/${target.id}/action`,{action:'APPROVE',reason:'Self approval'})).status,403);
    await request('/distribution',`/targets/${target.id}/action`,{action:'APPROVE',reason:'Approved target'},f.approver);
    assert.equal((await request('/distribution',`/targets/${target.id}`)).actual,'0.000000');
    await request('/purchase','/direct',{idempotencyKey:'m1061-target-stock',organizationId:f.organization,branchId:f.branch,
      warehouseId:f.warehouse,supplierId:f.supplier,documentDate:date,reference:'Target opening stock',
      lines:[{productId:f.product,uomId:f.uom,quantity:'10',unitPrice:'100'}]});
    await request('/sales',`/credit-policy/${f.organization}`,{allowCredit:true,blockOverdue:true,acknowledgeSalesDomainOnly:true},f.owner,'PUT');
    const order = await request('/distribution','/orders',{organizationId:f.organization,branchId:f.branch,warehouseId:f.warehouse,
      retailerId:f.customer,lines:[{productId:f.product,uomId:f.uom,quantity:'2'}]});
    await request('/distribution',`/orders/${order.id}/SUBMIT`,{});
    await request('/distribution',`/orders/${order.id}/APPROVE`,{},f.approver);
    await request('/distribution',`/orders/${order.id}/DISPATCH`,{},f.approver);
    const fulfilled = await request('/distribution',`/orders/${order.id}/FULFILL`,{},f.approver);
    assert.equal((await request('/distribution',`/targets/${target.id}`)).actual,'300.000000');
    const invoice = await request('/sales',`/documents/INVOICE/${fulfilled.invoice_document_id}`);
    await request('/distribution',`/orders/${order.id}/return`,{documentDate:date,idempotencyKey:'m1061-target-return',reason:'Target return test',
      lines:[{sourceLineId:invoice.lines[0].id,quantity:'1'}]},f.approver);
    await request('/distribution',`/orders/${order.id}/return/complete`,{},f.owner);
    await request('/distribution',`/orders/${order.id}/return/complete`,{},f.approver);
    const final = await request('/distribution',`/targets/${target.id}`);
    assert.equal(final.actual,'150.000000');
    assert.equal(final.achievementPercent,'50.0000');
    assert.equal(final.remaining,'150.000000');
    const report = await request('/distribution',`/reports?kind=SECONDARY_SALES&from=${date}&to=${date}`);
    assert.equal(report.rows.length,2);
    assert.equal(report.rows.reduce((sum,row)=>sum+Number(row.revenue),0),150);
    const firstPage = await request('/distribution',`/reports?kind=SECONDARY_SALES&from=${date}&to=${date}&limit=1`);
    assert.equal(firstPage.rows.length,1);assert.equal(firstPage.hasMore,true);
    const secondPage = await request('/distribution',`/reports?kind=SECONDARY_SALES&from=${date}&to=${date}&limit=1&offset=1`);
    assert.equal(secondPage.rows.length,1);assert.equal(secondPage.hasMore,false);
    assert.notEqual(firstPage.rows[0].id,secondPage.rows[0].id);
    const performance = await request('/distribution',`/reports?kind=RETAILER_PERFORMANCE&from=${date}&to=${date}`);
    assert.equal(performance.rows[0].revenue,'150.0000');
    const targetReport = await request('/distribution',`/reports?kind=TARGETS_VS_ACHIEVEMENT&from=${date}&to=${date}`);
    assert.equal(targetReport.rows[0].actual,'150.000000');
    const returnsReport = await request('/distribution',`/reports?kind=RETURNS_EXPIRY&from=${date}&to=${date}`);
    assert.equal(returnsReport.rows[0].source_type,'SALES_RETURN');
    const primary = await request('/distribution',`/reports?kind=PRIMARY_SALES&from=${date}&to=${date}`);
    assert.equal(primary.rows.length,0,'Secondary invoices must not double-count as primary sales');
    for (const kind of ['DISTRIBUTOR_PERFORMANCE','TERRITORY_PERFORMANCE','REPRESENTATIVE_PRODUCTIVITY',
      'BEAT_PRODUCTIVITY','OUTLET_COVERAGE','SCHEME_UTILIZATION','CLAIMS_SETTLEMENTS','STOCK_REPLENISHMENT']) {
      const result = await request('/distribution',`/reports?kind=${kind}&from=${date}&to=${date}`);
      assert.ok(Array.isArray(result.rows),kind);
    }
    const invalid = await call('/distribution','/targets',{...targetInput,code:'BAD',metric:'COLLECTION',subjectType:'PRODUCT',subjectId:f.product});
    assert.equal(invalid.status,400);
    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/048_m10_6_1_distribution_targets.sql')).digest('hex');
    assert.equal((await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1',['048_m10_6_1_distribution_targets.sql'])).rows[0].checksum,checksum);
  } finally { await stopApi(api); await admin.end(); }
});
