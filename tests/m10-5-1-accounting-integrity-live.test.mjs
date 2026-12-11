import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.5.1 purchase-to-sale financial reconciliation has no synthetic balancing lines', { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 }, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const date = new Date().toISOString().slice(0, 10);
    const request = async (prefix, path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}${prefix}${path}`, { method, headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const payload = await response.json();
      assert.ok(response.status >= 200 && response.status < 300, `${path}: ${response.status} ${JSON.stringify(payload)}`);
      return payload;
    };
    await request(`/v1/tenants/${f.tenant}`, '/purchase/direct', { idempotencyKey: 'm1051-purchase', organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, supplierId: f.supplier, documentDate: date, reference: 'M1051 purchase', lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '5' }] });
    const sales = `/v1/tenants/${f.tenant}/sales`;
    await request(sales, `/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
    const input = { organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, customerId: f.customer, documentDate: date, placeOfSupply: '27', lines: [{ productId: f.product, uomId: f.uom, quantity: '3' }] };
    const order = await request(sales, '/documents/ORDER', { ...input, idempotencyKey: 'm1051-order' });
    const detail = (kind, id) => request(sales, `/documents/${kind}/${id}`);
    const action = async (kind, id, name, actor = f.owner) => { const d = await detail(kind, id); return request(sales, `/documents/${kind}/${id}/actions/${name}`, { version: d.version, reason: 'M10.5.1 reconciliation' }, actor); };
    await action('ORDER', order.id, 'SUBMIT');
    await action('ORDER', order.id, 'APPROVE', f.approver);
    await action('ORDER', order.id, 'CONFIRM');
    const line = (await detail('ORDER', order.id)).lines[0];
    await request(sales, `/orders/${order.id}/reservations`, { idempotencyKey: 'm1051-reserve', documentDate: date, lines: [{ sourceLineId: line.id, quantity: '3' }] });
    const invoice = await request(sales, `/documents/${order.id}/derive/INVOICE`, { idempotencyKey: 'm1051-invoice', documentDate: date, lines: [{ sourceLineId: line.id, quantity: '3' }] });
    const invoiceDetail = await detail('INVOICE', invoice.id);
    await request(sales, `/documents/INVOICE/${invoice.id}/post`, { version: invoiceDetail.version, payments: [] });
    const init = await request(`/v1/tenants/${f.tenant}/accounting`, '/initialize', { organizationId: f.organization });
    const processed = await request(`/v1/tenants/${f.tenant}/accounting`, '/events/process', { limit: 100 });
    assert.ok(processed.processed >= 3, `expected purchase, sale and inventory events: ${JSON.stringify(processed)}`);
    const journals = (await admin.query(`SELECT id,source_event_id FROM sv_data.journal_entry WHERE tenant_id=$1 AND status='POSTED' AND source_event_id IS NOT NULL`, [f.tenant])).rows;
    const events = (await admin.query(`SELECT count(*)::int AS count FROM sv_data.accounting_event_processing WHERE tenant_id=$1 AND status='PROCESSED'`, [f.tenant])).rows[0].count;
    assert.equal(journals.length, events);
    const balance = (await admin.query(`SELECT coalesce(sum(debit),0)::numeric = coalesce(sum(credit),0)::numeric AS balanced FROM sv_data.journal_entry_line l JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id WHERE l.tenant_id=$1 AND j.status='POSTED'`, [f.tenant])).rows[0].balanced;
    assert.equal(balance, true);
    const synthetic = (await admin.query(`SELECT count(*)::int AS count FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND description='Event balancing adjustment'`, [f.tenant])).rows[0].count;
    assert.equal(synthetic, 0);
    const pnl = await request(`/v1/tenants/${f.tenant}/accounting`, `/reports/profit-and-loss?bookId=${init.book.id}`);
    assert.ok(pnl.some((row) => row.code === '4000'));
    const tb = await request(`/v1/tenants/${f.tenant}/accounting`, `/reports/trial-balance?bookId=${init.book.id}`);
    assert.equal(tb.find((row) => row.code === '2010').balance, '0.0000', 'fully invoiced goods must clear GRNI');
    assert.equal(tb.find((row) => row.code === '1200').balance, '35.0000', 'purchase and sale must reconcile inventory GL to 7 units at cost 5');
    const sheet = await request(`/v1/tenants/${f.tenant}/accounting`, `/reports/balance-sheet?bookId=${init.book.id}`);
    assert.ok(sheet.some((row) => row.code === 'CURRENT_PROFIT'));
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
