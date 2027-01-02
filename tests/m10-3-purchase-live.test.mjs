import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { withTenantScope } from '../packages/database/dist/index.js';
import { verifyPurchaseBrowser } from './helpers/purchase-browser-qa.mjs';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';

const keys = [
  'ADMIN_DATABASE_URL',
  'AUTH_DATABASE_URL',
  'TENANT_DATABASE_URL',
  'PLATFORM_DATABASE_URL',
  'WORKER_DATABASE_URL'
];
const localQa = keys.every((key) => {
  if (!process.env[key]) return false;
  const { hostname, pathname } = new URL(process.env[key]);
  return ['127.0.0.1', 'localhost'].includes(hostname) && pathname === '/smartvyapar_m103_qa';
});
const baseUrl = 'http://127.0.0.1:3343';
const origin = 'http://127.0.0.1:5173';
const features = [
  'purchase_orders',
  'purchase_invoices',
  'purchase_returns',
  'inventory',
  'warehouse_management',
  'product_catalog',
  'supplier_management'
];
const grants = [
  'core.context.read',
  'core.preference.write',
  'admin.company',
  'admin.organization',
  'purchase.settings.manage',
  'purchase.read',
  'purchase.cost.read',
  'purchase.order.create',
  'purchase.order.edit',
  'purchase.order.approve',
  'purchase.receipt.post',
  'purchase.invoice.post',
  'purchase.return.post',
  'purchase.debit_note.create',
  'purchase.reverse',
  'purchase.cancel',
  'products.read',
  'suppliers.read',
  'inventory.read',
  'inventory.transaction.create',
  'inventory.post',
  'inventory.reverse',
  'inventory.cost.read'
];

async function startApi() {
  const api = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, PORT: '3343', BETTER_AUTH_URL: baseUrl },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  for (let attempt = 0; attempt < 75 && api.exitCode === null; attempt++) {
    if (
      await fetch(baseUrl + '/v1/health/ready')
        .then((r) => r.ok)
        .catch(() => false)
    )
      return api;
    await sleep(100);
  }
  api.kill();
  throw new Error('Purchase QA API failed readiness');
}

async function stopApi(api) {
  if (api && api.exitCode === null) {
    const stopped = once(api, 'exit');
    api.kill();
    await stopped;
  }
}

async function fixture(admin, auth) {
  const suffix = randomBytes(5).toString('hex');
  const password = randomBytes(18).toString('base64url');
  const owner = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m103-owner-${suffix}@test.invalid`,
    password
  );
  const approver = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m103-approver-${suffix}@test.invalid`,
    password
  );
  const outsider = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m103-outsider-${suffix}@test.invalid`,
    password
  );
  const tenant = randomUUID();
  const otherTenant = randomUUID();
  const organization = randomUUID();
  const branch = randomUUID();
  const warehouse = randomUUID();
  const secondWarehouse = randomUUID();
  const supplier = randomUUID();
  const product = randomUUID();
  const uom = randomUUID();
  const plan = (
    await admin.query('SELECT id FROM sv_control.subscription_plan ORDER BY max_seats DESC LIMIT 1')
  ).rows[0].id;
  const license = (
    await admin.query("SELECT id FROM sv_control.license_type WHERE code='full_business_user'")
  ).rows[0].id;
  const purchaseFeatures = (
    await admin.query(`SELECT code FROM sv_control.feature_catalog
    WHERE code IN ('purchase_orders','purchase_invoices','purchase_returns') AND implementation_available ORDER BY code`)
  ).rows;
  assert.deepEqual(
    purchaseFeatures.map((row) => row.code),
    ['purchase_invoices', 'purchase_orders', 'purchase_returns']
  );
  for (const [id, slug, users] of [
    [
      tenant,
      `qa-purchase-${suffix}`,
      [
        [owner.id, 'OWNER'],
        [approver.id, 'ADMIN'],
        [outsider.id, 'OPERATOR']
      ]
    ],
    [otherTenant, `qa-foreign-${suffix}`, [[outsider.id, 'OWNER']]]
  ]) {
    await admin.query(
      "INSERT INTO sv_control.tenant (id,slug,name,status) VALUES ($1,$2,$2,'ACTIVE')",
      [id, slug]
    );
    await admin.query(
      `INSERT INTO sv_control.subscription (tenant_id,plan_id,status,billing_cycle,starts_at,ends_at)
      VALUES ($1,$2,'ACTIVE','MONTHLY',now()-interval '1 day',now()+interval '30 days')`,
      [id, plan]
    );
    await admin.query(
      `INSERT INTO sv_control.license (tenant_id,status,seats,expires_at,license_type_id)
      VALUES ($1,'ACTIVE',10,now()+interval '30 days',$2)`,
      [id, license]
    );
    await admin.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id,license_type_id,allocated_seats,active)
      VALUES ($1,$2,10,true)`,
      [id, license]
    );
    for (const feature of features) {
      await admin.query(
        'INSERT INTO sv_control.entitlement (tenant_id,feature_code,enabled) VALUES ($1,$2,true)',
        [id, feature]
      );
    }
    for (const [user, role] of users) {
      await admin.query(
        'INSERT INTO sv_control.membership (tenant_id,user_id,role,active,grants) VALUES ($1,$2,$3,true,$4)',
        [id, user, role, role === 'OPERATOR' ? ['purchase.read'] : grants]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment
        (tenant_id,user_id,status,license_type_id,expires_at,assigned_by) VALUES ($1,$2,'ACTIVE',$3,now()+interval '30 days',$2)`,
        [id, user, license]
      );
    }
  }
  await admin.query(
    `INSERT INTO sv_data.organization (id,tenant_id,code,name,legal_name)
    VALUES ($1,$2,'QA','QA organization','QA organization')`,
    [organization, tenant]
  );
  await admin.query(
    `INSERT INTO sv_data.branch (id,tenant_id,organization_id,code,name)
    VALUES ($1,$2,$3,'QA','QA branch')`,
    [branch, tenant, organization]
  );
  await admin.query(
    `INSERT INTO sv_data.warehouse (id,tenant_id,organization_id,branch_id,code,name)
    VALUES ($1,$3,$4,$5,'QA','QA warehouse'),($2,$3,$4,$5,'QA2','QA secondary warehouse')`,
    [warehouse, secondWarehouse, tenant, organization, branch]
  );
  await admin.query(
    `INSERT INTO sv_data.user_branch_assignment (tenant_id,user_id,branch_id)
    VALUES ($1,$2,$3)`,
    [tenant, outsider.id, branch]
  );
  await admin.query(
    `INSERT INTO sv_data.user_warehouse_assignment (tenant_id,user_id,warehouse_id)
    VALUES ($1,$2,$3)`,
    [tenant, outsider.id, secondWarehouse]
  );
  await admin.query(
    `INSERT INTO sv_data.financial_year (tenant_id,organization_id,code,starts_on,ends_on)
    VALUES ($1,$2,'QA FY',current_date-30,current_date+30)`,
    [tenant, organization]
  );
  await admin.query(
    `INSERT INTO sv_data.supplier (id,tenant_id,supplier_code,normalized_code,name,normalized_name,
    owner_user_id,created_by,updated_by) VALUES ($1,$2,'QA-S','qa-s','QA supplier','qa supplier',$3,$3,$3)`,
    [supplier, tenant, owner.id]
  );
  await admin.query(
    `INSERT INTO sv_data.unit_of_measure (id,tenant_id,code,normalized_code,name,normalized_name,created_by,updated_by)
    VALUES ($1,$2,'EA','ea','Each','each',$3,$3)`,
    [uom, tenant, owner.id]
  );
  await admin.query(
    `INSERT INTO sv_data.product (id,tenant_id,product_code,normalized_code,name,normalized_name,
    base_uom_id,owner_user_id,created_by,updated_by) VALUES ($1,$2,'QA-P','qa-p','QA product','qa product',$3,$4,$4,$4)`,
    [product, tenant, uom, owner.id]
  );
  return {
    tenant,
    tenantName: `qa-purchase-${suffix}`,
    otherTenant,
    owner,
    approver,
    outsider,
    organization,
    branch,
    warehouse,
    supplier,
    product,
    uom
  };
}

test(
  'local PostgreSQL purchase lifecycle, atomic inventory, matching, return limits and isolation',
  {
    skip: localQa ? false : 'Requires the disposable local smartvyapar_m103_qa database',
    timeout: 120_000
  },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const runtime = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth);
      const date = new Date().toISOString().slice(0, 10);
      const prefix = `/v1/tenants/${f.tenant}/purchase`;
      const network = async (path, body, actor = f.owner, endpoint = prefix, method = body === undefined ? 'GET' : 'POST') => {
        const response = await fetch(baseUrl + endpoint + path, {
          method,
          headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
      };
      const call = async (path, body, actor, expected = body === undefined ? 200 : 201) => {
        const response = await network(path, body, actor);
        assert.equal(response.status, expected, JSON.stringify(response.body));
        return response.body;
      };
      const stock = async () =>
        Number(
          (
            await admin.query(
              'SELECT coalesce(sum(on_hand_qty),0)::text AS amount FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2',
              [f.tenant, f.product]
            )
          ).rows[0].amount
        );
      const orderInput = {
        idempotencyKey: 'qa-order-100',
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: date,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '100', unitPrice: '5' }]
      };
      const { id: order } = await call('/orders', orderInput);
      assert.equal((await call('/orders', orderInput)).id, order);
      await call('/orders', { ...orderInput, freight: '1' }, f.owner, 409);
      assert.equal(await stock(), 0);
      await call(`/orders/${order}/actions/SUBMIT`, { version: 1 });
      await call(`/orders/${order}/actions/APPROVE`, { version: 2 }, f.owner, 403);
      await call(`/orders/${order}/actions/APPROVE`, { version: 2 }, f.approver);
      await call(`/orders/${order}/actions/CONFIRM`, { version: 3 });
      const orderLine = (await call(`/documents/ORDER/${order}`)).lines[0].id;
      const receive = (quantity, key) => ({
        idempotencyKey: key,
        documentDate: date,
        reference: key,
        lines: [{ orderLineId: orderLine, quantity }]
      });
      const firstInput = receive('60', 'qa-first-receipt');
      const attempts = await Promise.all([
        network(`/orders/${order}/receipts`, firstInput),
        network(`/orders/${order}/receipts`, receive('60', 'qa-concurrent-excess'))
      ]);
      assert.deepEqual(
        attempts.map(({ status }) => status).sort((a, b) => a - b),
        [201, 409],
        JSON.stringify(attempts)
      );
      const first = attempts.find(({ status }) => status === 201).body.id;
      assert.equal(await stock(), 60);
      const partialOrder = await call(`/documents/ORDER/${order}`);
      assert.equal(partialOrder.status, 'PARTIALLY_RECEIVED');
      assert.equal(partialOrder.lines[0].outstanding_base_quantity, '40.000000');
      const { id: second } = await call(
        `/orders/${order}/receipts`,
        receive('40', 'qa-second-receipt')
      );
      assert.equal(await stock(), 100);
      assert.equal((await call(`/documents/ORDER/${order}`)).status, 'FULLY_RECEIVED');
      const firstDetail = await call(`/documents/RECEIPT/${first}`);
      const secondDetail = await call(`/documents/RECEIPT/${second}`);
      const invoice = {
        idempotencyKey: 'qa-matched-invoice',
        documentDate: date,
        reference: 'Supplier reference test',
        lines: [
          { sourceLineId: firstDetail.lines[0].id, quantity: '60' },
          { sourceLineId: secondDetail.lines[0].id, quantity: '40' }
        ]
      };
      const { id: invoiceId } = await call(`/orders/${order}/invoice-drafts`, invoice);
      assert.equal((await call(`/orders/${order}/invoice-drafts`, invoice)).id, invoiceId);
      assert.equal((await call(`/documents/INVOICE/${invoiceId}`)).status, 'DRAFT');
      assert.equal(await stock(), 100);
      await call(`/invoice-drafts/${invoiceId}/post`, { version: 1 });
      await call(`/invoice-drafts/${invoiceId}/post`, { version: 1 });
      await call(
        `/orders/${order}/invoices`,
        { ...invoice, idempotencyKey: 'qa-overbilled-invoice' },
        f.owner,
        409
      );
      assert.equal(await stock(), 100);
      const returned = {
        idempotencyKey: 'qa-return-ten',
        documentDate: date,
        reference: 'QA return',
        reason: 'Supplier return approved',
        invoiceId,
        lines: [{ receiptLineId: firstDetail.lines[0].id, quantity: '10' }]
      };
      const { id: returnId } = await call(`/receipts/${first}/returns`, returned);
      assert.equal(await stock(), 90);
      await call(
        `/receipts/${first}/returns`,
        {
          ...returned,
          idempotencyKey: 'qa-excess-return',
          lines: [{ receiptLineId: firstDetail.lines[0].id, quantity: '51' }]
        },
        f.owner,
        409
      );
      const { id: debitId } = await call(`/returns/${returnId}/debit-notes`, {
        idempotencyKey: 'qa-buyer-debit-note',
        documentDate: date,
        reference: 'Buyer debit note reference'
      });
      assert.equal((await call(`/documents/DEBIT_NOTE/${debitId}`)).total, '50.0000');
      const events = (
        await admin.query(
          'SELECT payable_delta::text, inventory_value_delta::text FROM sv_data.supplier_payable_event WHERE tenant_id=$1 ORDER BY created_at',
          [f.tenant]
        )
      ).rows;
      assert.deepEqual(events, [
        { payable_delta: '0.0000', inventory_value_delta: '300.0000' },
        { payable_delta: '0.0000', inventory_value_delta: '200.0000' },
        { payable_delta: '500.0000', inventory_value_delta: '0.0000' },
        { payable_delta: '-50.0000', inventory_value_delta: '-50.0000' }
      ]);
      await call(`/documents/ORDER/${order}`, undefined, f.outsider, 403);
      assert.equal(
        (
          await network(
            `/documents/ORDER/${order}`,
            undefined,
            f.outsider,
            `/v1/tenants/${f.otherTenant}/purchase`
          )
        ).status,
        404
      );
      const foreignRows = await withTenantScope(runtime, f.outsider.id, f.otherTenant, (client) =>
        client.query('SELECT id FROM sv_data.purchase_document WHERE tenant_id=$1', [f.tenant])
      );
      assert.equal(foreignRows.rowCount, 0);
      await assert.rejects(
        withTenantScope(runtime, f.owner.id, f.tenant, (client) =>
          client.query(
            "UPDATE sv_data.purchase_document_history SET reason='mutated' WHERE tenant_id=$1 AND document_id=$2",
            [f.tenant, order]
          )
        ),
        { code: '42501' }
      );
      await admin.query(
        `INSERT INTO sv_data.user_warehouse_assignment (tenant_id,user_id,warehouse_id)
        VALUES ($1,$2,$3)`,
        [f.tenant, f.outsider.id, f.warehouse]
      );
      const masked = await call(`/documents/ORDER/${order}`, undefined, f.outsider);
      assert.equal(masked.total, null);
      assert.equal(masked.lines[0].unit_price, null);
      assert.equal(masked.lines[0].tax_snapshot, null);
      const simultaneousReturns = await Promise.all(
        ['a', 'b'].map((tag) =>
          network(`/receipts/${first}/returns`, {
            ...returned,
            idempotencyKey: `qa-concurrent-return-${tag}`,
            lines: [{ receiptLineId: firstDetail.lines[0].id, quantity: '30' }]
          })
        )
      );
      assert.deepEqual(
        simultaneousReturns.map((result) => result.status).sort((a, b) => a - b),
        [201, 409],
        JSON.stringify(simultaneousReturns)
      );
      assert.equal(await stock(), 60);
      const reversed = simultaneousReturns.find((result) => result.status === 201).body.id;
      await call(
        `/documents/RETURN/${reversed}/reversal`,
        { version: 1, reason: 'QA reverse duplicate delivery' },
        f.approver
      );
      assert.equal(await stock(), 90);
      const directInput = {
        ...orderInput,
        idempotencyKey: 'qa-direct-purchase',
        reference: 'Direct supplier invoice',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '5', unitPrice: '5' }]
      };
      await admin.query(
        'UPDATE sv_data.product SET batch_tracking=true, serial_tracking=true WHERE tenant_id=$1 AND id=$2',
        [f.tenant, f.product]
      );
      directInput.lines[0].batchNumber = 'DIRECT-QA-BATCH';
      directInput.lines[0].serialNumbers = ['QA001', 'QA002', 'QA003', 'QA004', 'QA005'];
      const { id: directInvoiceId } = await call('/direct', directInput);
      assert.equal((await call('/direct', directInput)).id, directInvoiceId);
      const directInvoice = await call(`/documents/INVOICE/${directInvoiceId}`);
      assert.equal(directInvoice.order_id, null);
      const directReceipt = await call(`/documents/RECEIPT/${directInvoice.source_document_id}`);
      assert.ok(directReceipt.lines[0].batch_id);
      assert.deepEqual(directReceipt.lines[0].serial_numbers, directInput.lines[0].serialNumbers);
      assert.equal(await stock(), 95);
      const serialReturn = {
        idempotencyKey: 'qa-direct-serial-return',
        documentDate: date,
        reference: 'Direct return',
        reason: 'QA serial return to supplier',
        invoiceId: directInvoiceId,
        lines: [
          { receiptLineId: directReceipt.lines[0].id, quantity: '1', serialNumbers: ['QA003'] }
        ]
      };
      await call(`/receipts/${directReceipt.id}/returns`, serialReturn);
      assert.equal(await stock(), 94);
      const purchaseMetadataId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.custom_object_definition
      (id,tenant_id,api_name,singular_label,plural_label,is_standard,record_name_label,status,active,published_version,created_by,updated_by)
      VALUES ($1,$2,'purchase_order','Purchase Order','Purchase Orders',true,'Document Number','PUBLISHED',true,1,$3,$3)`,
        [purchaseMetadataId, f.tenant, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.approval_process_definition
      (tenant_id,api_name,name,object_id,steps_json,created_by)
      VALUES ($1,'purchase_review','Purchase Review',$2,$3,$4)`,
        [
          f.tenant,
          purchaseMetadataId,
          JSON.stringify([
            {
              stepOrder: 1,
              stepName: 'Finance review',
              approverType: 'USER',
              targetUserId: f.approver.id
            }
          ]),
          f.owner.id
        ]
      );
      const approvalOrder = await call('/orders', {
        ...orderInput,
        idempotencyKey: 'qa-m08-purchase-order'
      });
      await call(`/orders/${approvalOrder.id}/actions/SUBMIT`, { version: 1 });
      await call(`/orders/${approvalOrder.id}/actions/APPROVE`, { version: 2 }, f.approver, 409);
      const inbox = await network(
        '/approval-requests?scope=assigned',
        undefined,
        f.approver,
        `/v1/tenants/${f.tenant}/automation`
      );
      assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
      const assigned = inbox.body.find((request) => request.record_id === approvalOrder.id);
      assert.equal(assigned?.object_api_name, 'purchase_order');
      const m08 = await network(
        `/approvals/steps/${assigned.steps[0].id}/decide`,
        { version: 1, decision: 'APPROVED' },
        f.approver,
        `/v1/tenants/${f.tenant}/automation`
      );
      assert.equal(m08.status, 201, JSON.stringify(m08.body));
      assert.equal((await call(`/documents/ORDER/${approvalOrder.id}`)).status, 'APPROVED');
      await call(`/orders/${approvalOrder.id}/actions/CONFIRM`, { version: 3 });
      const policy = await fetch(baseUrl + prefix + `/organizations/${f.organization}/matching`, {
        method: 'PUT',
        headers: { Cookie: f.approver.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ matching: 'TWO_WAY' })
      });
      assert.equal(policy.status, 200);
      const approvedLine = (await call(`/documents/ORDER/${approvalOrder.id}`)).lines[0].id;
      const twoWay = {
        idempotencyKey: 'qa-two-way-invoice',
        documentDate: date,
        reference: 'QA two-way invoice',
        matching: 'TWO_WAY',
        lines: [{ sourceLineId: approvedLine, quantity: '3' }]
      };
      const twoWayInvoice = await call(`/orders/${approvalOrder.id}/invoices`, twoWay);
      assert.equal(await stock(), 94);
      const restoredPolicy = await fetch(
        baseUrl + prefix + `/organizations/${f.organization}/matching`,
        {
          method: 'PUT',
          headers: {
            Cookie: f.approver.cookie,
            Origin: origin,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ matching: 'THREE_WAY' })
        }
      );
      assert.equal(restoredPolicy.status, 200);
      const twoWayReceipt = await call(`/orders/${approvalOrder.id}/receipts`, {
        idempotencyKey: 'qa-two-way-receipt',
        documentDate: date,
        reference: 'QA two-way delivery',
        lines: [
          {
            orderLineId: approvedLine,
            quantity: '3',
            batchNumber: 'QA-TWO-WAY',
            serialNumbers: ['TW001', 'TW002', 'TW003']
          }
        ]
      });
      const twoWayReceiptLine = (await call(`/documents/RECEIPT/${twoWayReceipt.id}`)).lines[0].id;
      await call(`/receipts/${twoWayReceipt.id}/returns`, {
        idempotencyKey: 'qa-two-way-return',
        documentDate: date,
        reference: 'Two-way return',
        reason: 'Return one tracked unit',
        invoiceId: twoWayInvoice.id,
        lines: [{ receiptLineId: twoWayReceiptLine, quantity: '1', serialNumbers: ['TW002'] }]
      });
      await stopApi(api);
      api = await startApi();
      const persisted = await call(`/documents/INVOICE/${invoiceId}`);
      assert.equal(persisted.order_id, order);
      assert.deepEqual(
        persisted.history.map((entry) => entry.status),
        ['DRAFT', 'POSTED']
      );
      assert.equal(await stock(), 96);
      const visible = await call(`/documents?kind=ORDER&warehouseId=${f.warehouse}`);
      assert.ok(visible.items.some((item) => item.id === order));
      if (process.env.RUN_PURCHASE_BROWSER === 'true') {
        await verifyPurchaseBrowser({
          baseUrl,
          cookie: f.owner.cookie,
          tenantName: f.tenantName,
          orderNumber: (await call(`/documents/ORDER/${order}`)).number,
          invoiceNumber: persisted.number
        });
      }

      // DEF-APP-01 live regression: Company Legal GSTIN must not be silently copied to buying organization,
      // missing organization GSTIN must fail closed with explicit diagnostic, and explicit PATCH/POST organization.gstin unblocks GST purchase.
      const orgNullRes = await admin.query(
        'UPDATE sv_data.organization SET gstin = NULL WHERE tenant_id=$1 AND id=$2',
        [f.tenant, f.organization]
      );
      assert.equal(orgNullRes.rowCount, 1);
      const gstTaxId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
         VALUES($1,$2,'GST18','gst18','GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`,
        [gstTaxId, f.tenant, f.owner.id]
      );
      await admin.query('UPDATE sv_data.product SET tax_rate_id=$3 WHERE tenant_id=$1 AND id=$2', [
        f.tenant,
        f.product,
        gstTaxId
      ]);
      await admin.query(
        "UPDATE sv_data.supplier SET gstin='27AAACR5055K1Z5' WHERE tenant_id=$1 AND id=$2",
        [f.tenant, f.supplier]
      );
      const companyPut = await network(
        '/company-profile',
        { legalName: 'QA Legal Co', displayName: 'QA Legal', gstin: '27AAPFU0939F1ZV' },
        f.owner,
        `/v1/tenants/${f.tenant}`,
        'PUT'
      );
      assert.equal(companyPut.status, 200);
      const missingOrgGstinQuote = await network(
        '/quotes/ORDER',
        {
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          supplierId: f.supplier,
          documentDate: date,
          lines: [{ productId: f.product, uomId: f.uom, quantity: '1', unitPrice: '100' }]
        },
        f.owner,
        `/v1/tenants/${f.tenant}/purchase`
      );
      assert.equal(missingOrgGstinQuote.status, 400);
      assert.match(String(missingOrgGstinQuote.body?.message ?? ''), /GST purchase requires a GSTIN on buying organization/);

      const orgListBefore = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/organizations`, {
        headers: { Cookie: f.owner.cookie }
      });
      assert.equal(orgListBefore.status, 200);
      const orgRowBefore = (await orgListBefore.json()).find((o) => o.id === f.organization);
      assert.equal(orgRowBefore?.gstin, null);

      const badOrgGstin = await network(
        `/organizations/${f.organization}`,
        { gstin: '96AAPFU0939F1ZV' },
        f.owner,
        `/v1/tenants/${f.tenant}`,
        'PATCH'
      );
      assert.equal(badOrgGstin.status, 400);

      const setOrgGstin = await network(
        `/organizations/${f.organization}`,
        { gstin: '27AAPFU0939F1ZV' },
        f.owner,
        `/v1/tenants/${f.tenant}`,
        'PATCH'
      );
      assert.equal(setOrgGstin.status, 200);
      assert.equal(setOrgGstin.body?.gstin, '27AAPFU0939F1ZV');

      const validQuoteAfterOrgGstin = await call('/quotes/ORDER', {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: date,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '1', unitPrice: '100' }]
      });
      assert.ok(Number(validQuoteAfterOrgGstin.total) > 100);
    } finally {
      await stopApi(api);
      await Promise.all([admin.end(), runtime.end(), auth.pool.end()]);
    }
  }
);
