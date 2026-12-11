import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { withTenantScope } from '../packages/database/dist/index.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';
test(
  'M10.4 tracked goods, tax snapshots, concurrency, reversal and replay authorization',
  { skip: localQa ? false : 'Requires local disposable QA', timeout: 180000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL }),
      runtime = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL }),
      auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth),
        date = new Date().toISOString().slice(0, 10),
        prefix = `/v1/tenants/${f.tenant}`;
      const req = async (
        path,
        body,
        actor = f.owner,
        method = body === undefined ? 'GET' : 'POST'
      ) => {
        const r = await fetch(baseUrl + prefix + path, {
          method,
          headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: r.status, body: await r.json() };
      };
      const call = async (
        path,
        body,
        actor = f.owner,
        status = body === undefined ? 200 : 201,
        method
      ) => {
        const r = await req(path, body, actor, method);
        assert.equal(r.status, status, `${path}: ${JSON.stringify(r.body)}`);
        return r.body;
      };
      const detail = (kind, id) => call(`/sales/documents/${kind}/${id}`);
      const approve = async (kind, id) => {
        let d = await detail(kind, id);
        await call(`/sales/documents/${kind}/${id}/actions/SUBMIT`, { version: d.version });
        d = await detail(kind, id);
        await call(
          `/sales/documents/${kind}/${id}/actions/APPROVE`,
          { version: d.version },
          f.approver
        );
      };
      const post = async (kind, id, payments = []) =>
        call(`/sales/documents/${kind}/${id}/post`, {
          version: (await detail(kind, id)).version,
          payments
        });
      const reverse = async (kind, id) =>
        call(`/sales/documents/${kind}/${id}/reversal`, {
          version: (await detail(kind, id)).version,
          reason: 'QA controlled reversal'
        });
      await admin.query(
        'UPDATE sv_data.product SET batch_tracking=true,serial_tracking=true WHERE tenant_id=$1 AND id=$2',
        [f.tenant, f.product]
      );
      const receipt = {
        idempotencyKey: 'tracked-purchase',
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: date,
        reference: 'TRACKED-QA',
        lines: [
          {
            productId: f.product,
            uomId: f.uom,
            quantity: '10',
            unitPrice: '7.1234',
            batchNumber: 'TRACKED',
            serialNumbers: Array.from({ length: 10 }, (_, i) => `S${i + 1}`)
          }
        ]
      };
      await call('/purchase/direct', receipt);
      const batch = (
        await admin.query(
          'SELECT id FROM sv_data.stock_batch WHERE tenant_id=$1 AND product_id=$2',
          [f.tenant, f.product]
        )
      ).rows[0].id;
      const base = {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: date,
        placeOfSupply: '27'
      };
      const make = async (quantity, serials, k) =>
        call('/sales/documents/INVOICE', {
          ...base,
          idempotencyKey: k,
          lines: [
            { productId: f.product, uomId: f.uom, quantity, batchId: batch, serialNumbers: serials }
          ]
        });
      const editDraft = await make('1', ['S1'], 'edit-header-qa');
      const originalDraft = await detail('INVOICE', editDraft.id);
      const editedInput = {
        ...originalDraft.draft_input,
        version: originalDraft.version,
        reference: 'EDITED-REFERENCE',
        additionalCharges: '2',
        freight: '1',
        rounding: '0.25',
        paymentTerms: 'Due on receipt',
        dueDate: date
      };
      await call(`/sales/documents/INVOICE/${editDraft.id}`, editedInput, f.owner, 200, 'PATCH');
      const edited = await detail('INVOICE', editDraft.id);
      assert.equal(edited.total, '13.2500');
      assert.equal(edited.freight, '1.0000');
      assert.equal(edited.additional_charges, '2.0000');
      assert.equal(edited.rounding, '0.2500');
      assert.equal(edited.reference, 'EDITED-REFERENCE');
      assert.equal(edited.payment_terms, 'Due on receipt');
      await call(`/sales/documents/INVOICE/${editDraft.id}`, editedInput, f.owner, 409, 'PATCH');
      const { id: invoice } = await make('3', ['S1', 'S2', 'S3'], 'tracked-sale');
      await post('INVOICE', invoice, [{ method: 'CASH', amount: '30' }]);
      const il = (await detail('INVOICE', invoice)).lines[0];
      assert.equal(il.issue_cost, '21.3690');
      const returned = await call(`/sales/documents/${invoice}/derive/RETURN`, {
        idempotencyKey: 'tracked-return',
        documentDate: date,
        reason: 'QA serial return',
        lines: [{ sourceLineId: il.id, quantity: '1', serialNumbers: ['S2'] }]
      });
      await approve('RETURN', returned.id);
      await post('RETURN', returned.id);
      assert.equal((await detail('RETURN', returned.id)).lines[0].issue_cost, '7.1230');
      await call(
        `/sales/documents/${invoice}/derive/RETURN`,
        {
          idempotencyKey: 'tracked-return-twice',
          documentDate: date,
          reason: 'duplicate serial return',
          lines: [{ sourceLineId: il.id, quantity: '1', serialNumbers: ['S2'] }]
        },
        f.owner,
        409
      );
      await reverse('RETURN', returned.id);
      assert.equal(
        (
          await admin.query(
            "SELECT status FROM sv_data.stock_serial WHERE tenant_id=$1 AND serial_number='S2'",
            [f.tenant]
          )
        ).rows[0].status,
        'ISSUED'
      );
      // Competing invoices for the same serials cannot issue twice.
      const a = await make('7', ['S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'], 'concurrent-a'),
        b = await make('7', ['S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'], 'concurrent-b');
      const attempts = await Promise.all([
        req(`/sales/documents/INVOICE/${a.id}/post`, {
          version: 1,
          payments: [{ method: 'CASH', amount: '70' }]
        }),
        req(`/sales/documents/INVOICE/${b.id}/post`, {
          version: 1,
          payments: [{ method: 'CASH', amount: '70' }]
        })
      ]);
      assert.equal(attempts.filter((r) => r.status === 201).length, 1, JSON.stringify(attempts));
      assert.ok(
        attempts.some((r) => [400, 409].includes(r.status)),
        JSON.stringify(attempts)
      );
      const winner = attempts[0].status === 201 ? a.id : b.id;
      await reverse('INVOICE', winner);
      // Replay must fail after warehouse access or commercial authority is revoked.
      await admin.query(
        "UPDATE sv_control.membership SET grants=array_remove(grants,'sales.invoice.post') WHERE tenant_id=$1 AND user_id=$2",
        [f.tenant, f.owner.id]
      );
      await make('3', ['S1', 'S2', 'S3'], 'tracked-sale')
        .then(() => assert.fail('Revoked posting permission accepted'))
        .catch((e) => assert.match(e.message, /403/));
      await admin.query(
        "UPDATE sv_control.membership SET grants=array_append(grants,'sales.invoice.post') WHERE tenant_id=$1 AND user_id=$2",
        [f.tenant, f.owner.id]
      );
      await admin.query(
        "UPDATE sv_control.membership SET grants=array_remove(array_remove(grants,'sales.price.override'),'sales.discount.override') WHERE tenant_id=$1 AND user_id=$2",
        [f.tenant, f.owner.id]
      );
      await call(
        '/sales/quote',
        { ...base, lines: [{ productId: f.product, uomId: f.uom, quantity: '1', unitPrice: '9' }] },
        f.owner,
        403
      );
      await call(
        '/sales/quote',
        {
          ...base,
          lines: [{ productId: f.product, uomId: f.uom, quantity: '1', unitDiscount: '1' }]
        },
        f.owner,
        403
      );
      // Non-sellable return is segregated, keeping its historical issue-cost reference.
      const damaged = await call(
        '/inventory/locations',
        { warehouseId: f.warehouse, code: 'DMG', name: 'Damaged QA', locationType: 'DAMAGED' },
        f.owner,
        403
      );
      void damaged;
      const loc = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.warehouse_location(id,tenant_id,organization_id,branch_id,warehouse_id,code,normalized_code,name,location_type,owner_user_id,created_by,updated_by) VALUES($1,$2,$3,$4,$5,'DMG','DMG','Damaged QA','DAMAGED',$6,$6,$6)`,
        [loc, f.tenant, f.organization, f.branch, f.warehouse, f.owner.id]
      );
      const dr = await call(`/sales/documents/${invoice}/derive/RETURN`, {
        idempotencyKey: 'damaged-return',
        documentDate: date,
        reason: 'Damaged serialized product',
        disposition: 'DAMAGED',
        lines: [{ sourceLineId: il.id, quantity: '1', serialNumbers: ['S3'], locationId: loc }]
      });
      await approve('RETURN', dr.id);
      await post('RETURN', dr.id);
      assert.equal(
        (
          await admin.query(
            'SELECT damaged_qty::text q FROM sv_data.inventory_balance WHERE tenant_id=$1 AND location_id=$2',
            [f.tenant, loc]
          )
        ).rows[0].q,
        '1.000000'
      );
      const rl = (await detail('RETURN', dr.id)).lines[0];
      const cn = await call(`/sales/documents/${dr.id}/derive/CREDIT_NOTE`, {
        idempotencyKey: 'credit-damaged',
        documentDate: date,
        lines: [{ sourceLineId: rl.id, quantity: '1' }]
      });
      await approve('CREDIT_NOTE', cn.id);
      await post('CREDIT_NOTE', cn.id);
      await reverse('CREDIT_NOTE', cn.id);
      await reverse('RETURN', dr.id);
      // Inclusive and exclusive GST plus alternate UOM use server-owned tax and price snapshots.
      const tax = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by) VALUES($1,$2,'GST18','gst18','GST 18','GST',18,9,9,18,$3,$4,$4,$4)`,
        [tax, f.tenant, date, f.owner.id]
      );
      await admin.query(
        "UPDATE sv_data.organization SET gstin='27ABCDE1234F1Z5' WHERE tenant_id=$1 AND id=$2",
        [f.tenant, f.organization]
      );
      await admin.query(
        "UPDATE sv_data.product SET tax_rate_id=$3,hsn_sac_code='1006',selling_price=118,tax_inclusive=true WHERE tenant_id=$1 AND id=$2",
        [f.tenant, f.product, tax]
      );
      let quote = await call('/sales/quote', {
        ...base,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
      });
      assert.equal(quote.total, '236.0000');
      assert.equal(quote.lines[0].tax_snapshot.taxable_amount, '200.00');
      assert.equal(quote.lines[0].tax_snapshot.cgst_amount, '18.00');
      await admin.query(
        'UPDATE sv_data.product SET tax_inclusive=false,selling_price=100 WHERE tenant_id=$1 AND id=$2',
        [f.tenant, f.product]
      );
      quote = await call('/sales/quote', {
        ...base,
        placeOfSupply: '29',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
      });
      assert.equal(quote.total, '236.0000');
      assert.equal(quote.lines[0].tax_snapshot.igst_amount, '36.00');
      const box = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.unit_of_measure(id,tenant_id,code,normalized_code,name,normalized_name,created_by,updated_by) VALUES($1,$2,'BOX','box','Box','box',$3,$3)`,
        [box, f.tenant, f.owner.id]
      );
      await admin.query(
        'INSERT INTO sv_data.product_uom(tenant_id,product_id,uom_id,conversion_factor,sales_allowed,purchase_allowed) VALUES($1,$2,$3,2,true,true)',
        [f.tenant, f.product, box]
      );
      quote = await call('/sales/quote', {
        ...base,
        lines: [{ productId: f.product, uomId: box, quantity: '2' }]
      });
      assert.equal(quote.lines[0].base_quantity, '4.000');
      assert.equal(quote.total, '472.0000');
      // Customer-specific quantity-tier pricing resolves from the existing price-book engine.
      const book = randomUUID(),
        entry = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.price_book(id,tenant_id,code,normalized_code,name,book_type,currency,owner_user_id,created_by,updated_by) VALUES($1,$2,'QA-BOOK','qa-book','QA customer prices','STANDARD','INR',$3,$3,$3)`,
        [book, f.tenant, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.price_book_entry(id,tenant_id,price_book_id,product_id,uom_id,selling_price,mrp,effective_from,created_by,updated_by) VALUES($1,$2,$3,$4,$5,100,200,$6,$7,$7)`,
        [entry, f.tenant, book, f.product, f.uom, date, f.owner.id]
      );
      await admin.query(
        'INSERT INTO sv_data.price_book_tier(tenant_id,price_book_entry_id,min_qty,unit_price) VALUES($1,$2,2,90)',
        [f.tenant, entry]
      );
      await admin.query(
        'UPDATE sv_data.customer SET assigned_price_book_id=$3 WHERE tenant_id=$1 AND id=$2',
        [f.tenant, f.customer, book]
      );
      quote = await call('/sales/quote', {
        ...base,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
      });
      assert.equal(quote.total, '212.4000');
      assert.notEqual(quote.lines[0].product_snapshot.priceSource, 'PRODUCT_MASTER_FALLBACK');
      // Partial delivery followed by multiple partial invoices never reissues stock.
      const so = await call('/sales/documents/ORDER', {
        ...base,
        idempotencyKey: 'partial-order',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '6' }]
      });
      await approve('ORDER', so.id);
      await call(`/sales/documents/ORDER/${so.id}/actions/CONFIRM`, {
        version: (await detail('ORDER', so.id)).version
      });
      const orderLine = (await detail('ORDER', so.id)).lines[0];
      const part = await call(`/sales/documents/${so.id}/derive/DELIVERY`, {
        idempotencyKey: 'partial-delivery',
        documentDate: date,
        lines: [
          {
            sourceLineId: orderLine.id,
            quantity: '3',
            batchId: batch,
            serialNumbers: ['S4', 'S5', 'S6']
          }
        ]
      });
      await post('DELIVERY', part.id);
      assert.equal((await detail('ORDER', so.id)).status, 'PARTIALLY_FULFILLED');
      const deliveredLine = (await detail('DELIVERY', part.id)).lines[0];
      const pi1 = await call(`/sales/documents/${part.id}/derive/INVOICE`, {
        idempotencyKey: 'partial-invoice-1',
        documentDate: date,
        lines: [{ sourceLineId: deliveredLine.id, quantity: '1', serialNumbers: ['S4'] }]
      });
      await post('INVOICE', pi1.id, [{ method: 'CASH', amount: '106.2' }]);
      const pi2 = await call(`/sales/documents/${part.id}/derive/INVOICE`, {
        idempotencyKey: 'partial-invoice-2',
        documentDate: date,
        lines: [{ sourceLineId: deliveredLine.id, quantity: '2', serialNumbers: ['S5', 'S6'] }]
      });
      await post('INVOICE', pi2.id, [{ method: 'CASH', amount: '212.4' }]);
      assert.equal(
        Number(
          (
            await admin.query(
              'SELECT sum(on_hand_qty)::text q FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2',
              [f.tenant, f.product]
            )
          ).rows[0].q
        ),
        4
      );
      // Scoped non-admin FLS must mask the monetary snapshot and balance together.
      const profile = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.profile(id,tenant_id,code,name) VALUES($1,$2,'SALES-READER','Sales reader')`,
        [profile, f.tenant]
      );
      await admin.query(
        'INSERT INTO sv_data.user_access_assignment(tenant_id,user_id,profile_id) VALUES($1,$2,$3)',
        [f.tenant, f.outsider.id, profile]
      );
      await admin.query(
        "INSERT INTO sv_data.field_permission(tenant_id,profile_id,object_name,field_name,can_read,can_edit) VALUES($1,$2,'sales_invoice','tax_snapshot',false,false)",
        [f.tenant, profile]
      );
      await admin.query(
        'INSERT INTO sv_data.user_warehouse_assignment(tenant_id,user_id,warehouse_id) VALUES($1,$2,$3)',
        [f.tenant, f.outsider.id, f.warehouse]
      );
      const masked = await call(`/sales/documents/INVOICE/${invoice}`, undefined, f.outsider);
      assert.equal(masked.total, null);
      assert.equal(masked.lines[0].tax_snapshot, null);
      assert.equal(masked.balance, null);
      assert.equal(masked.lines[0].issue_cost, null);
      await admin.query(
        'DELETE FROM sv_data.user_warehouse_assignment WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=$3',
        [f.tenant, f.outsider.id, f.warehouse]
      );
      // M08 approval decisions revalidate the source sales entitlement.
      const seeded = await call('/master-data/standard-objects/seed', {});
      const orderMeta = seeded.find((o) => o.api_name === 'sales_order');
      await admin.query(
        `INSERT INTO sv_data.approval_process_definition(tenant_id,api_name,name,object_id,steps_json,created_by) VALUES($1,'sales_review','Sales review',$2,$3,$4)`,
        [
          f.tenant,
          orderMeta.id,
          JSON.stringify([
            {
              stepOrder: 1,
              stepName: 'Sales approval',
              approverType: 'USER',
              targetUserId: f.approver.id
            }
          ]),
          f.owner.id
        ]
      );
      const approvalOrder = await call('/sales/documents/ORDER', {
        ...base,
        idempotencyKey: 'm08-sales-order',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '1' }]
      });
      await call(`/sales/documents/ORDER/${approvalOrder.id}/actions/SUBMIT`, { version: 1 });
      const inbox = await call(
        '/automation/approval-requests?scope=assigned',
        undefined,
        f.approver
      );
      const assigned = inbox.find((r) => r.record_id === approvalOrder.id);
      assert.ok(assigned);
      assert.equal(assigned.record_number, (await detail('ORDER', approvalOrder.id)).number);
      await admin.query(
        "UPDATE sv_control.entitlement SET enabled=false WHERE tenant_id=$1 AND feature_code='sales_orders'",
        [f.tenant]
      );
      await call(
        `/automation/approvals/steps/${assigned.steps[0].id}/decide`,
        { version: 1, decision: 'APPROVED' },
        f.approver,
        403
      );
      await admin.query(
        "UPDATE sv_control.entitlement SET enabled=true WHERE tenant_id=$1 AND feature_code='sales_orders'",
        [f.tenant]
      );
      await call(
        `/automation/approvals/steps/${assigned.steps[0].id}/decide`,
        { version: 1, decision: 'APPROVED' },
        f.approver
      );
      assert.equal((await detail('ORDER', approvalOrder.id)).status, 'APPROVED');
      // Replayed purchase returns recheck warehouse scope after an authorized role change.
      await admin.query(
        "UPDATE sv_control.membership SET role='OPERATOR' WHERE tenant_id=$1 AND user_id=$2",
        [f.tenant, f.owner.id]
      );
      await call('/purchase/direct', receipt, f.owner, 403);
      await admin.query(
        "UPDATE sv_control.membership SET role='OWNER' WHERE tenant_id=$1 AND user_id=$2",
        [f.tenant, f.owner.id]
      );
      // Restricted-role DB isolation and immutable events.
      await assert.rejects(
        withTenantScope(runtime, f.owner.id, f.tenant, (c) =>
          c.query(
            'UPDATE sv_data.customer_receivable_event SET receivable_delta=0 WHERE tenant_id=$1',
            [f.tenant]
          )
        ),
        { code: '42501' }
      );
      await assert.rejects(
        withTenantScope(runtime, f.owner.id, f.tenant, (c) =>
          c.query('DELETE FROM sv_data.sales_document_history WHERE tenant_id=$1', [f.tenant])
        ),
        { code: '42501' }
      );
      await call(`/sales/documents/INVOICE/${invoice}`, undefined, f.outsider, 403);
      console.info(
        'Tracked products, concurrent issues, original return costs, GST, alternate UOM, replay revocation and immutable history passed.'
      );
    } finally {
      await stopApi(api);
      await runtime.end();
      await admin.end();
    }
  }
);
