import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.5.1 exact purchase, sale, return, settlement and GST reconciliation', { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 }, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const today = new Date().toISOString().slice(0, 10);
    const taxId = randomUUID();
    await admin.query(`INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
      VALUES($1,$2,'GST18','gst18','Illustrative GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`, [taxId, f.tenant, f.owner.id]);
    await admin.query("UPDATE sv_data.product SET tax_rate_id=$3,selling_price=150,hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2", [f.tenant, f.product, taxId]);
    await admin.query("UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2", [f.tenant, f.organization]);
    await admin.query("UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2", [f.tenant, f.supplier]);
    await admin.query("UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2", [f.tenant, f.customer]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY['accounting.voucher.create','accounting.voucher.post','accounting.journal.approve','accounting.allocation.create']::text[] WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.approver.id]]);
    const request = async (module, path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
        method,
        headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const data = await response.json();
      assert.ok(response.ok, `${module}${path}: ${response.status} ${JSON.stringify(data)}`);
      return data;
    };
    const accounting = (path, body) => request('/accounting', path, body);
    await request('/purchase', '/direct', {
      idempotencyKey: 'exact-purchase', organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse,
      supplierId: f.supplier, documentDate: today, reference: 'Exact QA purchase', lines: [{ productId: f.product, uomId: f.uom, quantity: '100', unitPrice: '100' }]
    });
    const setup = await accounting('/initialize', { organizationId: f.organization });
    const account = (code) => setup.accounts.find((row) => row.code === code).id;
    const periodId = setup.periods.find((row) => row.status === 'OPEN').id;
    const voucher = async (voucherType, lines, partyType, partyId) => {
      const created = await request('/accounting', '/vouchers', {
        bookId: setup.book.id, organizationId: f.organization, branchId: f.branch, periodId, voucherType,
        voucherDate: today, partyType, partyId, lines
      }, f.owner);
      await request('/accounting', `/vouchers/${created.voucherId}/approve`, {}, f.approver);
      return request('/accounting', `/vouchers/${created.voucherId}/post`, {}, f.approver);
    };
    await voucher('OPENING_BALANCE', [{ accountId: account('1000'), debit: '10000' }, { accountId: account('3000'), credit: '10000' }]);
    await voucher('PAYMENT', [{ accountId: account('2000'), debit: '5000', partyType: 'SUPPLIER', partyId: f.supplier }, { accountId: account('1000'), credit: '5000' }], 'SUPPLIER', f.supplier);
    const sales = (path, body, actor) => request('/sales', path, body, actor);
    await request('/sales', `/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
    const detail = (kind, id) => sales(`/documents/${kind}/${id}`);
    const action = async (kind, id, name, actor) => sales(`/documents/${kind}/${id}/actions/${name}`, { version: (await detail(kind,id)).version, reason: 'Exact accounting QA' }, actor);
    const order = await sales('/documents/ORDER', {
      idempotencyKey: 'exact-order', organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse,
      customerId: f.customer, documentDate: today, placeOfSupply: '27', lines: [{ productId: f.product, uomId: f.uom, quantity: '30' }]
    });
    await action('ORDER', order.id, 'SUBMIT');
    await action('ORDER', order.id, 'APPROVE', f.approver);
    await action('ORDER', order.id, 'CONFIRM');
    const orderLine = (await detail('ORDER', order.id)).lines[0];
    const invoice = await sales(`/documents/${order.id}/derive/INVOICE`, { idempotencyKey: 'exact-invoice', documentDate: today, lines: [{ sourceLineId: orderLine.id, quantity: '30' }] });
    await sales(`/documents/INVOICE/${invoice.id}/post`, { version: (await detail('INVOICE', invoice.id)).version, payments: [] });
    await voucher('RECEIPT', [{ accountId: account('1000'), debit: '2000' }, { accountId: account('1100'), credit: '2000', partyType: 'CUSTOMER', partyId: f.customer }], 'CUSTOMER', f.customer);
    const invoiceLine = (await detail('INVOICE', invoice.id)).lines[0];
    const returned = await sales(`/documents/${invoice.id}/derive/RETURN`, { idempotencyKey: 'exact-return', documentDate: today, reason: 'Exact QA return', lines: [{ sourceLineId: invoiceLine.id, quantity: '5' }] });
    await action('RETURN', returned.id, 'SUBMIT');
    await action('RETURN', returned.id, 'APPROVE', f.approver);
    await sales(`/documents/RETURN/${returned.id}/post`, { version: (await detail('RETURN', returned.id)).version });
    const returnLine = (await detail('RETURN', returned.id)).lines[0];
    const credit = await sales(`/documents/${returned.id}/derive/CREDIT_NOTE`, { idempotencyKey: 'exact-credit', documentDate: today, lines: [{ sourceLineId: returnLine.id, quantity: '5' }] });
    await action('CREDIT_NOTE', credit.id, 'SUBMIT');
    await action('CREDIT_NOTE', credit.id, 'APPROVE', f.approver);
    await sales(`/documents/CREDIT_NOTE/${credit.id}/post`, { version: (await detail('CREDIT_NOTE', credit.id)).version });
    const result = await accounting('/events/process', { limit: 100 });
    assert.equal(result.results.filter((row) => row.status === 'FAILED').length, 0, JSON.stringify(result));
    const open = (await admin.query('SELECT id,document_type,document_id,original_amount::text FROM sv_data.accounting_open_item WHERE tenant_id=$1', [f.tenant])).rows;
    const item = (type, id) => open.find((row) => row.document_type === type && row.document_id === id);
    const invoiceItem = item('INVOICE_POSTED', invoice.id);
    const creditItem = item('CREDIT_NOTE_POSTED', credit.id);
    const receiptItem = open.find((row) => row.document_type === 'RECEIPT');
    const payableItem = open.find((row) => row.document_type === 'INVOICE_POSTED' && row.document_id !== invoice.id);
    const paymentItem = open.find((row) => row.document_type === 'PAYMENT');
    assert.equal(creditItem.original_amount, '885.0000');
    await accounting('/allocations', { sourceOpenItemId: paymentItem.id, targetOpenItemId: payableItem.id, amount: '5000', reason: 'Supplier settlement' });
    await accounting('/allocations', { sourceOpenItemId: receiptItem.id, targetOpenItemId: invoiceItem.id, amount: '2000', reason: 'Customer settlement' });
    await accounting('/allocations', { sourceOpenItemId: creditItem.id, targetOpenItemId: invoiceItem.id, amount: '885', reason: 'Credit note settlement' });
    const balance = await accounting(`/reports/trial-balance?bookId=${setup.book.id}`);
    const at = (code) => balance.find((row) => row.code === code).balance;
    assert.equal(at('2000'), '-6800.0000');
    assert.equal(at('1100'), '2425.0000');
    assert.equal(at('1200'), '7500.0000');
    assert.equal(at('2010'), '0.0000');
    assert.equal(at('4000'), '-3750.0000');
    assert.equal(at('5000'), '2500.0000');
    assert.equal(Number(at('4000')) * -1 - Number(at('5000')), 1250);
    const subledger = (await admin.query(`SELECT i.party_type,coalesce(sum(CASE WHEN l.debit>0 THEN i.original_amount-i.allocated_amount ELSE -(i.original_amount-i.allocated_amount) END),0)::text AS net
      FROM sv_data.accounting_open_item i JOIN sv_data.journal_entry_line l ON l.tenant_id=i.tenant_id AND l.id=i.journal_line_id
      WHERE i.tenant_id=$1 GROUP BY i.party_type`, [f.tenant])).rows;
    assert.equal(subledger.find((row) => row.party_type === 'CUSTOMER').net, '2425.0000');
    assert.equal(subledger.find((row) => row.party_type === 'SUPPLIER').net, '-6800.0000');
    const totals = (await admin.query(`SELECT sum(l.debit)::text debit,sum(l.credit)::text credit FROM sv_data.journal_entry_line l
      JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
      WHERE l.tenant_id=$1 AND j.status IN ('POSTED','REVERSED')`, [f.tenant])).rows[0];
    assert.equal(totals.debit, totals.credit);
    const stock = (await admin.query('SELECT sum(on_hand_qty)::text quantity,sum(valuation_total)::text valuation FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2', [f.tenant, f.product])).rows[0];
    assert.equal(stock.quantity, '75.000000');
    assert.equal(stock.valuation, '7500.0000');
    const sheet = await accounting(`/reports/balance-sheet?bookId=${setup.book.id}`);
    assert.equal(sheet.reduce((sum,row) => sum + Number(row.balance), 0), 0);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
