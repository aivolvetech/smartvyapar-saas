import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test(
  'Financial & Inventory Exact Reconciliation LIVE (10-Step INR Scenario via AI + Accounting + Inventory)',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 240_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth);
      const today = new Date().toISOString().slice(0, 10);

      // Enable all features + AI action agent
      await admin.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         SELECT $1, code, true FROM sv_control.feature_catalog
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.ai_tenant_config
           (tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled, provider_mode)
         VALUES ($1, true, true, true, true, 'DETERMINISTIC')
         ON CONFLICT (tenant_id) DO UPDATE SET ai_enabled=true, bi_enabled=true, action_agent_enabled=true, multi_step_workflow_enabled=true`,
        [f.tenant]
      );
      await admin.query(
        `UPDATE sv_control.membership
         SET grants = grants || ARRAY[
           'accounting.voucher.create','accounting.voucher.post','accounting.journal.approve','accounting.allocation.create',
           'accounting.books.manage','accounting.vouchers.create','ai.action.use',
           'purchase.orders.create','purchase.orders.update','purchase.receipts.post','purchase.invoices.post',
           'sales.orders.create','sales.order.edit','sales.invoices.create','sales.invoices.post','sales.return','sales.credit.issue'
         ]::text[]
         WHERE tenant_id = $1 AND user_id = ANY($2::uuid[])`,
        [f.tenant, [f.owner.id, f.approver.id]]
      );

      // Configure 18% GST and INR 150 selling price on QA product
      const taxId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.tax_rate
           (id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
         VALUES ($1,$2,'GST18','gst18','GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`,
        [taxId, f.tenant, f.owner.id]
      );
      await admin.query(
        `UPDATE sv_data.product SET tax_rate_id=$3, selling_price=150, hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`,
        [f.tenant, f.product, taxId]
      );
      await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.organization]);
      await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.supplier]);
      await admin.query(`UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.customer]);

      const request = async (module, path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
        const res = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
          method,
          headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await res.json();
        assert.ok(res.ok, `${module}${path}: ${res.status} ${JSON.stringify(data)}`);
        return data;
      };
      const aiRun = async (actionId, rawInput, actor = f.owner) => {
        const prev = await request('/m11/vyapar-ai', '/actions/preview', {
          actionId,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          rawInput
        }, actor);
        assert.equal(prev.plan.status, 'CONFIRMATION_REQUIRED', `${actionId} preview failed: ${JSON.stringify(prev)}`);
        const exec = await request('/m11/vyapar-ai', `/actions/${prev.plan.id}/confirm`, {
          confirmationToken: prev.plan.confirmationToken,
          payloadHash: prev.plan.payloadHash,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse
        }, actor);
        assert.equal(exec.status, 'SUCCEEDED', `${actionId} confirm failed: ${JSON.stringify(exec)}`);
        return exec.result.data;
      };

      // Step 2: Initialize accounting books via AI action
      const acctInit = await aiRun('accounting.initialize_books', { organizationId: f.organization });
      const setup = await request('/accounting', '/initialize', { organizationId: f.organization });
      assert.equal(acctInit.book.id, setup.book.id);
      const account = (code) => setup.accounts.find((r) => r.code === code).id;
      const periodId = setup.periods.find((r) => r.status === 'OPEN').id;

      // Opening cash ₹10,000 for supplier settlement (zero stock/AR/AP initial balances)
      const postVoucher = async (voucherType, lines, partyType, partyId) => {
        const v = await request('/accounting', '/vouchers', {
          bookId: setup.book.id,
          organizationId: f.organization,
          branchId: f.branch,
          periodId,
          voucherType,
          voucherDate: today,
          partyType,
          partyId,
          lines
        });
        await request('/accounting', `/vouchers/${v.voucherId}/approve`, {}, f.approver);
        return request('/accounting', `/vouchers/${v.voucherId}/post`, {}, f.approver);
      };
      await postVoucher('OPENING_BALANCE', [
        { accountId: account('1000'), debit: '10000' },
        { accountId: account('3000'), credit: '10000' }
      ]);

      // Steps 4 & 5: Purchase 100 units @ ₹100 + 18% GST on credit via AI Purchase Order -> Receive -> Post Invoice
      const po = await aiRun('purchase.create_order', {
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '100', unitPrice: '100' }]
      });
      await aiRun('purchase.transition_order', { orderId: po.orderId, action: 'SUBMIT' });
      await aiRun('purchase.transition_order', { orderId: po.orderId, action: 'APPROVE' }, f.approver);
      await aiRun('purchase.transition_order', { orderId: po.orderId, action: 'CONFIRM' });
      const grn = await aiRun('purchase.receive_goods', { orderId: po.orderId, documentDate: today, reference: 'RECON-GRN' });
      const pinv = await aiRun('purchase.create_invoice', {
        orderId: po.orderId,
        receiptId: grn.receiptId,
        documentDate: today,
        reference: 'RECON-PINV',
        draft: false
      });
      assert.ok(pinv.invoiceId);

      // Step 10 (Supplier payment ₹5,000)
      await postVoucher(
        'PAYMENT',
        [
          { accountId: account('2000'), debit: '5000', partyType: 'SUPPLIER', partyId: f.supplier },
          { accountId: account('1000'), credit: '5000' }
        ],
        'SUPPLIER',
        f.supplier
      );

      // Steps 6 & 7: Sell 30 units @ ₹150 + 18% GST on credit and post Sales Invoice
      await request('/sales', `/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
      const so = await aiRun('sales.create_order', {
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '30', unitPrice: '150' }]
      });
      await aiRun('sales.transition_document', { documentId: so.documentId, action: 'SUBMIT' });
      await aiRun('sales.transition_document', { documentId: so.documentId, action: 'APPROVE' }, f.approver);
      await aiRun('sales.transition_document', { documentId: so.documentId, action: 'CONFIRM' });

      const soDetail = await request('/sales', `/documents/ORDER/${so.documentId}`);
      const sinv = await request('/sales', `/documents/${so.documentId}/derive/INVOICE`, {
        idempotencyKey: 'recon-sinv-1',
        documentDate: today,
        lines: [{ sourceLineId: soDetail.lines[0].id, quantity: '30' }]
      });
      const sinvDetail = await request('/sales', `/documents/INVOICE/${sinv.id}`);
      await request('/sales', `/documents/INVOICE/${sinv.id}/post`, { version: sinvDetail.version, payments: [] });

      // Step 8: Return 5 resalable units and issue credit note (plus approve/post)
      const sinvPosted = await request('/sales', `/documents/INVOICE/${sinv.id}`);
      const sret = await aiRun('sales.create_return', {
        invoiceId: sinv.id,
        documentDate: today,
        disposition: 'SELLABLE',
        lines: [{ sourceLineId: sinvPosted.lines[0].id, quantity: '5' }]
      });
      await aiRun('sales.transition_document', { documentId: sret.returnId, action: 'SUBMIT' });
      await aiRun('sales.transition_document', { documentId: sret.returnId, action: 'APPROVE' }, f.approver);
      const sretDetail = await request('/sales', `/documents/RETURN/${sret.returnId}`);
      await request('/sales', `/documents/RETURN/${sret.returnId}/post`, { version: sretDetail.version });

      const scn = await aiRun('sales.create_credit_note', {
        returnId: sret.returnId,
        documentDate: today,
        postImmediately: false
      });
      await aiRun('sales.transition_document', { documentId: scn.creditNoteId, action: 'SUBMIT' });
      await aiRun('sales.transition_document', { documentId: scn.creditNoteId, action: 'APPROVE' }, f.approver);
      const scnDetail = await request('/sales', `/documents/CREDIT_NOTE/${scn.creditNoteId}`);
      await request('/sales', `/documents/CREDIT_NOTE/${scn.creditNoteId}/post`, { version: scnDetail.version });

      // Step 9: Receive ₹2,000 from customer
      await postVoucher(
        'RECEIPT',
        [
          { accountId: account('1000'), debit: '2000' },
          { accountId: account('1100'), credit: '2000', partyType: 'CUSTOMER', partyId: f.customer }
        ],
        'CUSTOMER',
        f.customer
      );

      // Process accounting events & settle open items
      const proc = await request('/accounting', '/events/process', { limit: 100 });
      assert.equal(proc.results.filter((r) => r.status === 'FAILED').length, 0, JSON.stringify(proc));

      const open = (await admin.query(
        'SELECT id, document_type, document_id, original_amount::text FROM sv_data.accounting_open_item WHERE tenant_id=$1',
        [f.tenant]
      )).rows;
      const invoiceItem = open.find((r) => r.document_type === 'INVOICE_POSTED' && r.document_id === sinv.id);
      const creditItem = open.find((r) => r.document_type === 'CREDIT_NOTE_POSTED' && r.document_id === scn.creditNoteId);
      const receiptItem = open.find((r) => r.document_type === 'RECEIPT');
      const payableItem = open.find((r) => r.document_type === 'INVOICE_POSTED' && r.document_id !== sinv.id);
      const paymentItem = open.find((r) => r.document_type === 'PAYMENT');

      await request('/accounting', '/allocations', { sourceOpenItemId: paymentItem.id, targetOpenItemId: payableItem.id, amount: '5000', reason: 'Supplier payment' });
      await request('/accounting', '/allocations', { sourceOpenItemId: receiptItem.id, targetOpenItemId: invoiceItem.id, amount: '2000', reason: 'Customer payment' });
      await request('/accounting', '/allocations', { sourceOpenItemId: creditItem.id, targetOpenItemId: invoiceItem.id, amount: '885', reason: 'Sales credit note' });

      // Assert all 9 required financial & inventory metrics + balanced journals directly from persisted DB/reports
      const balance = await request('/accounting', `/reports/trial-balance?bookId=${setup.book.id}`);
      const at = (code) => balance.find((r) => r.code === code)?.balance;

      assert.equal(at('1200'), '7500.0000', 'Inventory valuation must be 7500');
      assert.equal(at('1100'), '2425.0000', 'Accounts Receivable must be 2425');
      assert.equal(at('2000'), '-6800.0000', 'Accounts Payable must be 6800');
      assert.equal(at('4000'), '-3750.0000', 'Net Sales Revenue must be 3750');
      assert.equal(at('5000'), '2500.0000', 'COGS must be 2500');
      assert.equal(Number(at('4000')) * -1 - Number(at('5000')), 1250, 'Gross profit must be 1250');
      assert.equal(at('2100'), '-675.0000', 'Output GST must be 675');
      assert.equal(at('1300'), '1800.0000', 'Input GST must be 1800');

      const stock = (await admin.query(
        'SELECT sum(on_hand_qty)::text quantity, sum(valuation_total)::text valuation FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2',
        [f.tenant, f.product]
      )).rows[0];
      assert.equal(stock.quantity, '75.000000');
      assert.equal(stock.valuation, '7500.0000');

      const journalTotals = (await admin.query(
        `SELECT sum(l.debit)::text debit, sum(l.credit)::text credit
         FROM sv_data.journal_entry_line l
         JOIN sv_data.journal_entry j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
         WHERE l.tenant_id = $1 AND j.status IN ('POSTED', 'REVERSED')`,
        [f.tenant]
      )).rows[0];
      assert.equal(journalTotals.debit, journalTotals.credit);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
