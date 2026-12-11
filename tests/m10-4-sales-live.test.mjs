import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { withTenantScope } from '../packages/database/dist/index.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';
import { verifySalesBrowser } from './helpers/sales-browser-qa.mjs';
test(
  'M10.4 local PostgreSQL purchase-to-sale-to-return and credit reconciliation',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const runtime = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth),
        date = new Date().toISOString().slice(0, 10);
      const prefix = `/v1/tenants/${f.tenant}/sales`;
      const network = async (
        path,
        body,
        actor = f.owner,
        method = body === undefined ? 'GET' : 'POST'
      ) => {
        const res = await fetch(baseUrl + prefix + path, {
          method,
          headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: res.status, body: await res.json() };
      };
      const call = async (
        path,
        body,
        actor = f.owner,
        expected = body === undefined ? 200 : 201,
        method
      ) => {
        const r = await network(path, body, actor, method);
        assert.equal(r.status, expected, `${path}: ${JSON.stringify(r.body)}`);
        return r.body;
      };
      const stock = async () => {
        const r = (
          await admin.query(
            'SELECT coalesce(sum(on_hand_qty),0)::text physical,coalesce(sum(available_qty),0)::text available,coalesce(sum(valuation_total),0)::text value FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2',
            [f.tenant, f.product]
          )
        ).rows[0];
        return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
      };
      const purchase = await fetch(baseUrl + `/v1/tenants/${f.tenant}/purchase/direct`, {
        method: 'POST',
        headers: { Cookie: f.owner.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'm104-purchase-100',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          supplierId: f.supplier,
          documentDate: date,
          reference: 'M104 initial purchase',
          lines: [{ productId: f.product, uomId: f.uom, quantity: '100', unitPrice: '5' }]
        })
      });
      assert.equal(purchase.status, 201, JSON.stringify(await purchase.json()));
      assert.deepEqual(await stock(), { physical: 100, available: 100, value: 500 });
      await call(
        `/credit-policy/${f.organization}`,
        { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true },
        f.owner,
        200,
        'PUT'
      );
      const input = {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: date,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '30' }]
      };
      const { id: order } = await call('/documents/ORDER', {
        ...input,
        idempotencyKey: 'm104-order-30'
      });
      const detail = (kind, id) => call(`/documents/${kind}/${id}`);
      const act = async (kind, id, action, actor = f.owner) => {
        const d = await detail(kind, id);
        return call(
          `/documents/${kind}/${id}/actions/${action}`,
          { version: d.version, reason: 'QA controlled transition' },
          actor
        );
      };
      await act('ORDER', order, 'SUBMIT');
      await act('ORDER', order, 'APPROVE', f.approver);
      await act('ORDER', order, 'CONFIRM');
      const ol = (await detail('ORDER', order)).lines[0];
      const derived = (sourceLineId, quantity, k) => ({
        idempotencyKey: k,
        documentDate: date,
        lines: [{ sourceLineId, quantity }]
      });
      await call(`/orders/${order}/reservations`, derived(ol.id, '30', 'm104-reserve-30'));
      assert.deepEqual(await stock(), { physical: 100, available: 70, value: 500 });
      const reservation = (
        await admin.query(
          'SELECT reservation_id FROM sv_data.sales_reservation WHERE tenant_id=$1 AND line_id=$2',
          [f.tenant, ol.id]
        )
      ).rows[0].reservation_id;
      const di = derived(ol.id, '30', 'm104-deliver-30');
      di.lines[0].reservationId = reservation;
      const { id: delivery } = await call(`/documents/${order}/derive/DELIVERY`, di);
      await call(`/documents/DELIVERY/${delivery}/post`, { version: 1 });
      assert.deepEqual(await stock(), { physical: 70, available: 70, value: 350 });
      const dl = (await detail('DELIVERY', delivery)).lines[0];
      const { id: invoice } = await call(
        `/documents/${delivery}/derive/INVOICE`,
        derived(dl.id, '30', 'm104-invoice-30')
      );
      await call(`/documents/INVOICE/${invoice}/post`, { version: 1 });
      assert.deepEqual(await stock(), { physical: 70, available: 70, value: 350 });
      const { id: register } = await call('/pos/registers', {
        warehouseId: f.warehouse,
        name: 'QA register',
        cashierId: f.owner.id
      });
      const { id: session } = await call('/pos/sessions', {
        registerId: register,
        openingCash: '50'
      });
      const cart = {
        ...input,
        sessionId: session,
        idempotencyKey: 'm104-checkout-10',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10' }],
        payments: [
          { method: 'CASH', amount: '60', tendered: '70' },
          { method: 'UPI', amount: '40', reference: 'QA unverified UPI' }
        ]
      };
      const results = await Promise.all([
        network('/pos/checkout', cart),
        network('/pos/checkout', cart)
      ]);
      assert.deepEqual(
        results.map((r) => r.status),
        [201, 201],
        JSON.stringify(results)
      );
      assert.equal(results[0].body.id, results[1].body.id);
      assert.deepEqual(await stock(), { physical: 60, available: 60, value: 300 });
      const il = (await detail('INVOICE', invoice)).lines[0];
      const { id: returned } = await call(`/documents/${invoice}/derive/RETURN`, {
        ...derived(il.id, '5', 'm104-return-5'),
        reason: 'QA eligible return'
      });
      await act('RETURN', returned, 'SUBMIT');
      await act('RETURN', returned, 'APPROVE', f.approver);
      await call(`/documents/RETURN/${returned}/post`, {
        version: (await detail('RETURN', returned)).version
      });
      assert.deepEqual(await stock(), { physical: 65, available: 65, value: 325 });
      const rl = (await detail('RETURN', returned)).lines[0];
      const { id: credit } = await call(
        `/documents/${returned}/derive/CREDIT_NOTE`,
        derived(rl.id, '5', 'm104-credit-5')
      );
      await act('CREDIT_NOTE', credit, 'SUBMIT');
      await act('CREDIT_NOTE', credit, 'APPROVE', f.approver);
      await call(`/documents/CREDIT_NOTE/${credit}/post`, {
        version: (await detail('CREDIT_NOTE', credit)).version
      });
      await call(`/credits/${credit}/allocations`, {
        invoiceId: invoice,
        amount: '20',
        idempotencyKey: 'm104-allocate-20'
      });
      assert.equal((await detail('CREDIT_NOTE', credit)).balance.remaining, '30.0000');
      await call(
        `/credits/${credit}/allocations`,
        { invoiceId: invoice, amount: '31', idempotencyKey: 'm104-allocate-excess' },
        f.owner,
        409
      );
      await call(
        `/documents/${invoice}/derive/RETURN`,
        { ...derived(il.id, '26', 'm104-return-excess'), reason: 'QA excess return' },
        f.owner,
        409
      );
      const beforeAlloc = (await call(`/credits/${credit}/allocations`)).map((a) => a.id);
      const allocateRace = await Promise.all(
        ['a', 'b'].map((k) =>
          network(`/credits/${credit}/allocations`, {
            invoiceId: invoice,
            amount: '20',
            idempotencyKey: `credit-race-${k}`
          })
        )
      );
      assert.deepEqual(
        allocateRace.map((r) => r.status).sort(),
        [201, 409],
        JSON.stringify(allocateRace)
      );
      assert.equal((await detail('CREDIT_NOTE', credit)).balance.remaining, '10.0000');
      const allocation = (await call(`/credits/${credit}/allocations`)).find(
        (a) => !beforeAlloc.includes(a.id)
      );
      await call(`/allocations/${allocation.id}/reversal`, {
        reason: 'QA restore available credit'
      });
      assert.equal((await detail('CREDIT_NOTE', credit)).balance.remaining, '30.0000');

      await call(`/documents/INVOICE/${invoice}`, undefined, f.outsider, 403);
      const current = await detail('INVOICE', invoice);
      assert.equal(current.total, '300.0000');
      const events = (
        await admin.query(
          'SELECT sum(receivable_delta)::text ar,sum(inventory_value_delta)::text inventory FROM sv_data.customer_receivable_event WHERE tenant_id=$1',
          [f.tenant]
        )
      ).rows[0];
      assert.equal(Number(events.ar), 290);
      assert.equal(Number(events.inventory), -175);
      const sum = await call(`/pos/sessions/${session}`);
      assert.equal(sum.expected_cash, '110.0000');
      await call(`/pos/sessions/${session}/close`, { version: sum.version, declaredCash: '110' });
      await stopApi(api);
      api = await startApi();
      assert.equal((await detail('CREDIT_NOTE', credit)).balance.remaining, '30.0000');
      assert.deepEqual(await stock(), { physical: 65, available: 65, value: 325 });
      await withTenantScope(runtime, f.outsider.id, f.otherTenant, async (c) => {
        assert.equal(
          (await c.query('SELECT id FROM sv_data.sales_document WHERE id=$1', [invoice])).rowCount,
          0
        );
      });
      if (process.env.RUN_SALES_BROWSER === 'true') await verifySalesBrowser({ baseUrl, f, stock });
      console.info(
        'M10.4 lifecycle passed: 100 → 70 reserved available → 70 physical → 60 → 65; credit remaining 30.'
      );
    } finally {
      await stopApi(api);
      await runtime.end();
      await admin.end();
    }
  }
);
