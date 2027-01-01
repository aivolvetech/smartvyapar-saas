import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.5.1 security gate enforces branch scope and voucher separation of duties', { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 }, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    // DEF-BE-01 regression: unauthenticated calls with missing/invalid query params must return 401 BEFORE DTO 400 validation
    for (const anonUrl of [
      `/v1/tenants/${f.tenant}/accounting/reports/trial-balance`,
      `/v1/tenants/${f.tenant}/purchase/documents`,
      `/v1/tenants/${f.tenant}/sales/documents`,
      `/v1/tenants/${f.tenant}/distribution/reports`
    ]) {
      const anonRes = await fetch(`${baseUrl}${anonUrl}`);
      assert.equal(anonRes.status, 401, `Expected 401 before DTO validation on ${anonUrl}, got ${anonRes.status}`);
    }
    const today = new Date().toISOString().slice(0, 10);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY['accounting.read','accounting.voucher.create','accounting.voucher.post','accounting.journal.approve','accounting.reports.read','accounting.ledger.read']::text[] WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.approver.id, f.outsider.id]]);
    const branch2 = randomUUID();
    await admin.query(`INSERT INTO sv_data.branch(id,tenant_id,organization_id,code,name) VALUES($1,$2,$3,'BR2','Restricted branch')`, [branch2, f.tenant, f.organization]);
    const request = async (path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/accounting${path}`, { method, headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await response.json();
      return { response, data };
    };
    const initialized = await request('/initialize', { organizationId: f.organization });
    assert.equal(initialized.response.status, 201);
    const account = (code) => initialized.data.accounts.find((row) => row.code === code).id;
    const periodId = initialized.data.periods.find((row) => row.status === 'OPEN').id;
    const wrongPaymentDirection = await request('/vouchers', {
      bookId: initialized.data.book.id,
      organizationId: f.organization,
      branchId: f.branch,
      periodId,
      voucherType: 'PAYMENT',
      voucherDate: today,
      partyType: 'SUPPLIER',
      partyId: f.supplier,
      lines: [{ accountId: account('1000'), debit: '10' }, { accountId: account('2000'), credit: '10' }]
    });
    assert.equal(wrongPaymentDirection.response.status, 409);
    const wrongReceiptDirection = await request('/vouchers', {
      bookId: initialized.data.book.id,
      organizationId: f.organization,
      branchId: f.branch,
      periodId,
      voucherType: 'RECEIPT',
      voucherDate: today,
      partyType: 'CUSTOMER',
      partyId: f.customer,
      lines: [{ accountId: account('1100'), debit: '10' }, { accountId: account('1000'), credit: '10' }]
    });
    assert.equal(wrongReceiptDirection.response.status, 409);
    const created = await request('/journals', { bookId: initialized.data.book.id, organizationId: f.organization, branchId: branch2, periodId, entryDate: today, lines: [{ accountId: account('4000'), debit: '10' }, { accountId: account('5000'), credit: '10' }] });
    assert.equal(created.response.status, 201);
    const posted = await request(`/journals/${created.data.id}/post`, {}, f.owner);
    assert.equal(posted.response.status, 201);
    const restrictedList = await request(`/journals?bookId=${initialized.data.book.id}`, undefined, f.outsider);
    assert.equal(restrictedList.response.status, 200, JSON.stringify(restrictedList.data));
    assert.equal(restrictedList.data.some((row) => row.id === created.data.id), false);
    const restrictedReport = await request(`/reports/trial-balance?bookId=${initialized.data.book.id}`, undefined, f.outsider);
    assert.equal(restrictedReport.response.status, 200);
    assert.equal(Number(restrictedReport.data.find((row) => row.code === '1000').balance), 0);

    const draft = await request('/journals', { bookId: initialized.data.book.id, organizationId: f.organization, branchId: f.branch, periodId, entryDate: today, lines: [{ accountId: account('4000'), debit: '7' }, { accountId: account('5000'), credit: '7' }] });
    assert.equal(draft.response.status, 201);
    const lockClient = await admin.connect();
    await lockClient.query('BEGIN');
    await lockClient.query('SELECT id FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [f.tenant, periodId]);
    await lockClient.query(`UPDATE sv_data.accounting_period SET status='SOFT_CLOSED' WHERE tenant_id=$1 AND id=$2`, [f.tenant, periodId]);
    const blockedPost = request(`/journals/${draft.data.id}/post`, {}, f.owner);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await lockClient.query('COMMIT');
    lockClient.release();
    const blockedResult = await blockedPost;
    assert.equal(blockedResult.response.status, 409);
    await admin.query(`UPDATE sv_data.accounting_period SET status='OPEN' WHERE tenant_id=$1 AND id=$2`, [f.tenant, periodId]);

    const voucher = await request('/vouchers', { bookId: initialized.data.book.id, organizationId: f.organization, branchId: f.branch, periodId, voucherType: 'OPENING_BALANCE', voucherDate: today, lines: [{ accountId: account('1000'), debit: '20' }, { accountId: account('3000'), credit: '20' }] }, f.owner);
    assert.equal(voucher.response.status, 201);
    assert.equal(voucher.data.status, 'PENDING_APPROVAL');
    const selfApprove = await request(`/vouchers/${voucher.data.voucherId}/approve`, {}, f.owner);
    assert.equal(selfApprove.response.status, 409);
    const approved = await request(`/vouchers/${voucher.data.voucherId}/approve`, {}, f.approver);
    assert.equal(approved.response.status, 201);
    const selfPost = await request(`/vouchers/${voucher.data.voucherId}/post`, {}, f.owner);
    assert.equal(selfPost.response.status, 409);
    const postedVoucher = await request(`/vouchers/${voucher.data.voucherId}/post`, {}, f.approver);
    assert.equal(postedVoucher.response.status, 201);

    // Two payment events for one invoice are processed concurrently. The advisory
    // event lock and durable status must produce one journal per event, never FAILED.
    const salesRequest = async (path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales${path}`, { method, headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await response.json();
      assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(data)}`);
      return data;
    };
    await salesRequest(`/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
    const order = await salesRequest('/documents/ORDER', { idempotencyKey: `gate-order-${randomUUID()}`, organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, customerId: f.customer, documentDate: today, placeOfSupply: '27', lines: [{ productId: f.product, uomId: f.uom, quantity: '1' }] });
    const orderDetail = await salesRequest(`/documents/ORDER/${order.id}`);
    await salesRequest(`/documents/ORDER/${order.id}/actions/SUBMIT`, { version: orderDetail.version, reason: 'Security gate' });
    const pendingOrder = await salesRequest(`/documents/ORDER/${order.id}`);
    await salesRequest(`/documents/ORDER/${order.id}/actions/APPROVE`, { version: pendingOrder.version, reason: 'Security gate' }, f.approver);
    const approvedOrder = await salesRequest(`/documents/ORDER/${order.id}`);
    await salesRequest(`/documents/ORDER/${order.id}/actions/CONFIRM`, { version: approvedOrder.version, reason: 'Security gate' });
    const confirmedOrder = await salesRequest(`/documents/ORDER/${order.id}`);
    const invoice = await salesRequest(`/documents/${order.id}/derive/INVOICE`, { idempotencyKey: `gate-invoice-${randomUUID()}`, documentDate: today, lines: [{ sourceLineId: confirmedOrder.lines[0].id, quantity: '1' }] });
    const paymentEvents = [randomUUID(), randomUUID()];
    for (const [index, eventId] of paymentEvents.entries()) {
      await admin.query(`INSERT INTO sv_data.customer_receivable_event(id,tenant_id,document_id,event_type,business_reference,currency,receivable_delta,payment_delta,payload) VALUES($1,$2,$3,'PAYMENT_CAPTURE',$4,'INR',-1,1,$5::jsonb)`, [eventId, f.tenant, invoice.id, `${invoice.id}:GATE-PAYMENT:${index}`, JSON.stringify({ verification: 'CASH_DECLARED', method: 'CASH' })]);
    }
    const concurrent = await Promise.all([request('/events/process', { limit: 20 }), request('/events/process', { limit: 20 })]);
    assert.equal(concurrent[0].response.status, 201);
    assert.equal(concurrent[1].response.status, 201);
    const processed = (await admin.query(`SELECT source_event_id,status,journal_id FROM sv_data.accounting_event_processing WHERE tenant_id=$1 AND source_event_id=ANY($2::uuid[])`, [f.tenant, paymentEvents])).rows;
    assert.equal(processed.length, 2);
    assert.ok(processed.every((row) => row.status === 'PROCESSED' && row.journal_id), JSON.stringify({ processed, concurrent: concurrent.map((item) => item.data) }));
    const journals = (await admin.query(`SELECT count(*)::int AS count FROM sv_data.journal_entry WHERE tenant_id=$1 AND source_event_id=ANY($2::uuid[])`, [f.tenant, paymentEvents])).rows[0].count;
    assert.equal(journals, 2);
    const unsupportedEvent = randomUUID();
    await admin.query(`INSERT INTO sv_data.customer_receivable_event(id,tenant_id,document_id,event_type,business_reference,currency,payment_delta,payload) VALUES($1,$2,$3,'PAYMENT_CAPTURE',$4,'INR',5,$5::jsonb)`, [unsupportedEvent, f.tenant, invoice.id, `${invoice.id}:GATE-UNVERIFIED`, JSON.stringify({ verification: 'UNVERIFIED_REFERENCE', method: 'UPI' })]);
    const unsupported = await request('/events/process', { limit: 20 });
    assert.equal(unsupported.response.status, 201);
    assert.ok(unsupported.data.results.some((row) => row.sourceEventId === unsupportedEvent && row.status === 'FAILED'));
    const unsupportedJournal = await admin.query(`SELECT count(*)::int AS count FROM sv_data.journal_entry WHERE tenant_id=$1 AND source_event_id=$2`, [f.tenant, unsupportedEvent]);
    assert.equal(unsupportedJournal.rows[0].count, 0);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
