import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6 integrated distribution order, collection and return reconcile authoritative domains', {
  skip: localQa ? false : 'Requires disposable local QA database',
  timeout: 240_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const date = new Date().toISOString().slice(0, 10);
    const taxId = randomUUID();
    await admin.query(
      `INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
       VALUES($1,$2,'GST18','gst18','Illustrative GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`,
      [taxId, f.tenant, f.owner.id]
    );
    await admin.query(
      `UPDATE sv_data.product SET tax_rate_id=$3,selling_price=150,purchase_price=100,hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`,
      [f.tenant, f.product, taxId]
    );
    await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.organization]);
    await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.supplier]);
    await admin.query(`UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.customer]);
    await admin.query(
      `INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
       ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`,
      [f.tenant]
    );
    await admin.query(
      `UPDATE sv_control.membership SET grants=grants || ARRAY[
        'distribution.read','distribution.report.read','distribution.order.create','distribution.order.approve','distribution.order.dispatch',
        'distribution.collection.create','distribution.collection.reverse','accounting.voucher.create','accounting.voucher.post',
        'accounting.journal.approve','accounting.journal.reverse','accounting.allocation.create','accounting.read','accounting.reports.read'
      ]::text[] WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`,
      [f.tenant, [f.owner.id, f.approver.id]]
    );
    const request = async (module, path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
        method,
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const payload = await response.json();
      assert.ok(response.ok, `${module}${path}: ${response.status} ${JSON.stringify(payload)}`);
      return payload;
    };
    const reject = async (module, path, body, status, actor = f.owner) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      assert.equal(response.status, status, `${module}${path}: ${JSON.stringify(await response.json())}`);
    };
    const stock = async () => {
      const row = (await admin.query(
        `SELECT coalesce(sum(on_hand_qty),0)::text quantity,coalesce(sum(valuation_total),0)::text value
         FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2`,
        [f.tenant, f.product]
      )).rows[0];
      return { quantity: Number(row.quantity), value: Number(row.value) };
    };

    await request('/purchase', '/direct', {
      idempotencyKey: 'm106-integrated-purchase-100', organizationId: f.organization, branchId: f.branch,
      warehouseId: f.warehouse, supplierId: f.supplier, documentDate: date, reference: 'M106 initial stock',
      lines: [{ productId: f.product, uomId: f.uom, quantity: '100', unitPrice: '100' }]
    });
    assert.deepEqual(await stock(), { quantity: 100, value: 10000 });
    await request('/sales', `/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
    const order = await request('/distribution', '/orders', {
      organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, retailerId: f.customer,
      lines: [{ productId: f.product, uomId: f.uom, quantity: '30' }]
    });
    assert.equal(order.total, '5310.0000');
    await request('/distribution', `/orders/${order.id}/SUBMIT`, {}, f.owner);
    await reject('/distribution', `/orders/${order.id}/SUBMIT`, {}, 409, f.owner);
    await request('/distribution', `/orders/${order.id}/APPROVE`, {}, f.approver);
    await request('/distribution', `/orders/${order.id}/DISPATCH`, {}, f.approver);
    const fulfilled = await request('/distribution', `/orders/${order.id}/FULFILL`, {}, f.approver);
    assert.equal(fulfilled.status, 'FULFILLED');
    assert.ok(fulfilled.invoice_document_id && fulfilled.delivery_document_id);
    assert.deepEqual(await stock(), { quantity: 70, value: 7000 });

    await request('/accounting', '/initialize', { organizationId: f.organization });
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY['distribution.read','distribution.report.read','distribution.order.create','distribution.collection.create']::text[] WHERE tenant_id=$1 AND user_id=$2`, [f.tenant, f.outsider.id]);
    const scopedDashboard = await request('/distribution', '/dashboard', undefined, f.outsider);
    assert.equal(scopedDashboard.orders.length, 0, 'warehouse-restricted dashboard leaked an order');
    await admin.query('UPDATE sv_data.user_branch_assignment SET active=false WHERE tenant_id=$1 AND user_id=$2', [f.tenant, f.outsider.id]);
    const emptyDashboard = await request('/distribution', '/dashboard', undefined, f.outsider);
    assert.deepEqual(emptyDashboard, { orders: [], collections: [], activeRoutes: 0, decimalScale: 4 });
    await reject('/distribution', '/orders', {
      organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, retailerId: f.customer,
      lines: [{ productId: f.product, uomId: f.uom, quantity: '1' }]
    }, 403, f.outsider);
    await reject('/distribution', '/collections', {
      organizationId: f.organization, branchId: f.branch, retailerId: f.customer,
      amount: '1', method: 'CASH'
    }, 403, f.outsider);
    await admin.query("UPDATE sv_control.entitlement SET enabled=false WHERE tenant_id=$1 AND feature_code='accounting'", [f.tenant]);
    await reject('/distribution', '/collections', {
      organizationId: f.organization, branchId: f.branch, retailerId: f.customer,
      amount: '1', method: 'CASH'
    }, 403);
    await admin.query("UPDATE sv_control.entitlement SET enabled=true WHERE tenant_id=$1 AND feature_code='accounting'", [f.tenant]);
    const unverified = await request('/distribution', '/collections', {
      organizationId: f.organization, branchId: f.branch, retailerId: f.customer,
      amount: '25', method: 'UPI_REFERENCE', reference: 'unverified-demo-reference'
    });
    assert.equal(unverified.status, 'PENDING_ACCOUNTING');
    assert.equal(unverified.accounting_voucher_id, null);
    await reject('/distribution', `/collections/${unverified.id}/post`, {}, 409, f.approver);
    const collection = await request('/distribution', '/collections', {
      organizationId: f.organization, branchId: f.branch, retailerId: f.customer,
      invoiceId: fulfilled.invoice_document_id, amount: '2000', method: 'CASH', reference: 'M106-RECEIPT'
    });
    assert.equal(collection.status, 'PENDING_ACCOUNTING');
    await admin.query(`UPDATE sv_auth.ba_session SET "aal"='aal1',"mfaVerifiedAt"=NULL WHERE "userId"=$1`, [f.approver.id]);
    await reject('/distribution', `/collections/${collection.id}/approve`, {}, 403, f.approver);
    await admin.query(`UPDATE sv_auth.ba_session SET "aal"='aal2',"mfaVerifiedAt"=now() WHERE "userId"=$1`, [f.approver.id]);
    await request('/distribution', `/collections/${collection.id}/approve`, {}, f.approver);
    await admin.query(`UPDATE sv_control.membership SET grants=array_remove(grants,'accounting.journal.post') WHERE tenant_id=$1 AND user_id=$2`, [f.tenant, f.approver.id]);
    await reject('/distribution', `/collections/${collection.id}/post`, {}, 403, f.approver);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY['accounting.journal.post']::text[] WHERE tenant_id=$1 AND user_id=$2`, [f.tenant, f.approver.id]);
    const postedCollection = await request('/distribution', `/collections/${collection.id}/post`, {}, f.approver);
    assert.equal(postedCollection.status, 'POSTED');
    assert.ok(postedCollection.accounting_allocation_id);

    const invoice = await request('/sales', `/documents/INVOICE/${fulfilled.invoice_document_id}`);
    assert.ok(invoice.lines?.[0]?.id, `Invoice lines missing: ${JSON.stringify(invoice)}`);
    const returned = await request('/distribution', `/orders/${order.id}/return`, {
      documentDate: date, idempotencyKey: 'm106-integrated-return-5', reason: 'M10.6 QA return',
      lines: [{ sourceLineId: invoice.lines[0].id, quantity: '5' }]
    }, f.approver);
    await request('/distribution', `/orders/${order.id}/return/complete`, {}, f.owner);
    await request('/distribution', `/orders/${order.id}/return/complete`, {}, f.approver);
    assert.ok(returned.return_document_id);
    const linked = (await request('/distribution', '/orders')).find((row) => row.id === order.id);
    assert.ok(linked?.credit_note_id);
    assert.deepEqual(await stock(), { quantity: 75, value: 7500 });
    await request('/accounting', '/events/process', { limit: 200 });
    const outstandingReport = await request('/distribution', `/reports?kind=OUTSTANDING_COLLECTIONS&from=${date}&to=${date}`);
    assert.equal(outstandingReport.rows.reduce((total, row) => total + Number(row.outstanding), 0), 2425,
      'Distribution outstanding must include invoice, receipt and credit-note directions');

    const gl = (await admin.query(
      `SELECT a.code,a.control_type,coalesce(sum(l.debit),0)::text debit,coalesce(sum(l.credit),0)::text credit
       FROM sv_data.journal_entry_line l JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
       JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
       WHERE l.tenant_id=$1 AND j.status='POSTED' GROUP BY a.code,a.control_type`, [f.tenant]
    )).rows;
    const byControl = (name) => gl.find((row) => row.control_type === name) ?? { debit: '0', credit: '0' };
    const byCode = (code) => gl.find((row) => row.code === code) ?? { debit: '0', credit: '0' };
    const ar = byControl('AR');
    const revenue = byCode('4000');
    const cogs = byCode('5000');
    const outputTax = byControl('TAX_OUTPUT');
    assert.equal(Number(ar.debit) - Number(ar.credit), 2425);
    assert.equal(Number(revenue.credit) - Number(revenue.debit), 3750);
    assert.equal(Number(cogs.debit) - Number(cogs.credit), 2500);
    assert.equal(Number(outputTax.credit) - Number(outputTax.debit), 675);
    const totals = (await admin.query(
      `SELECT coalesce(sum(debit),0)::text debit,coalesce(sum(credit),0)::text credit FROM sv_data.journal_entry_line l
       JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id WHERE l.tenant_id=$1 AND j.status='POSTED'`, [f.tenant]
    )).rows[0];
    assert.equal(totals.debit, totals.credit);

    const extra = await request('/distribution', '/collections', {
      organizationId: f.organization, branchId: f.branch, retailerId: f.customer,
      amount: '1500', method: 'CASH', reference: 'M106-MULTI-ALLOCATION'
    });
    await request('/distribution', `/collections/${extra.id}/approve`, {}, f.approver);
    await request('/distribution', `/collections/${extra.id}/post`, {}, f.approver);
    const first = await request('/distribution', `/collections/${extra.id}/allocate`, { invoiceId: fulfilled.invoice_document_id, amount: '1000' });
    const second = await request('/distribution', `/collections/${extra.id}/allocate`, { invoiceId: fulfilled.invoice_document_id, amount: '500' });
    assert.notEqual(first.id, second.id);
    await request('/distribution', `/collections/${extra.id}/reverse`, { reason: 'Reverse all receipt allocations' });
    const allocationRows = (await admin.query('SELECT id,status FROM sv_data.accounting_allocation WHERE tenant_id=$1 AND id=ANY($2::uuid[])', [f.tenant, [first.id, second.id]])).rows;
    assert.deepEqual(allocationRows.map((row) => row.status), ['REVERSED', 'REVERSED']);
    const reversedVoucher = (await admin.query('SELECT status FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2', [f.tenant, extra.accounting_voucher_id])).rows[0];
    assert.equal(reversedVoucher.status, 'REVERSED');
    const afterReversal = (await admin.query(
      `SELECT a.control_type,coalesce(sum(l.debit-l.credit),0)::text balance FROM sv_data.journal_entry_line l
       JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
       JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
       WHERE l.tenant_id=$1 AND j.status IN ('POSTED','REVERSED') AND a.control_type IN ('AR','CASH') GROUP BY a.control_type`, [f.tenant]
    )).rows;
    assert.equal(Number(afterReversal.find((row) => row.control_type === 'AR')?.balance), 2425);
    assert.equal(Number(afterReversal.find((row) => row.control_type === 'CASH')?.balance), 2000);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
