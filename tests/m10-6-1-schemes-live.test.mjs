import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 approved schemes apply exact discounts and deduct actual free goods', {
  skip: localQa ? false : 'Requires disposable local QA database', timeout: 180_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const date = new Date().toISOString().slice(0, 10);
    const nextMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const taxId = randomUUID();
    await admin.query(`INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
      VALUES($1,$2,'GST18','gst18','Illustrative GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`, [taxId, f.tenant, f.owner.id]);
    await admin.query(`UPDATE sv_data.product SET tax_rate_id=$3,selling_price=150,purchase_price=100,hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.product, taxId]);
    await admin.query(`UPDATE sv_data.unit_of_measure SET decimal_allowed=true,decimal_places=6 WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.uom]);
    await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.organization]);
    await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.supplier]);
    await admin.query(`UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.customer]);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
      'distribution.read','distribution.report.read','distribution.scheme.read','distribution.scheme.manage','distribution.scheme.approve','distribution.scheme.activate',
      'distribution.order.create','distribution.order.approve','distribution.order.dispatch']::text[]
      WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.approver.id]]);
    const call = async (module, path, body, actor = f.owner, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
        method, headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    };
    const request = async (module, path, body, actor = f.owner, method) => {
      const result = await call(module, path, body, actor, method);
      assert.ok(result.status >= 200 && result.status < 300, `${module}${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const stock = async () => (await admin.query(`SELECT coalesce(sum(on_hand_qty),0)::text quantity FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2`, [f.tenant, f.product])).rows[0].quantity;
    await request('/purchase', '/direct', { idempotencyKey: 'm1061-scheme-stock-10', organizationId: f.organization, branchId: f.branch,
      warehouseId: f.warehouse, supplierId: f.supplier, documentDate: date, reference: 'Synthetic scheme stock',
      lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '100' }] });
    await request('/sales', `/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, f.owner, 'PUT');
    const common = { organizationId: f.organization, branchId: f.branch, productId: f.product, startsOn: date, endsOn: nextMonth,
      channel: 'SECONDARY', priority: 10, exclusive: true, stackable: false };
    const percent = await request('/distribution', '/schemes', { ...common, code: 'TEN-PERCENT', name: 'Ten percent', schemeType: 'PERCENT', discountPercent: '10', budgetAmount: '30.0000' });
    assert.equal((await call('/distribution', `/schemes/${percent.id}/transition`, { action: 'APPROVE', reason: 'Skipped submission' }, f.approver)).status, 409);
    await request('/distribution', `/schemes/${percent.id}/transition`, { action: 'SUBMIT', reason: 'Ready for approval' });
    assert.equal((await call('/distribution', `/schemes/${percent.id}/transition`, { action: 'APPROVE', reason: 'Self approval' })).status, 403);
    await request('/distribution', `/schemes/${percent.id}/transition`, { action: 'APPROVE', reason: 'Approved campaign', }, f.approver);
    await request('/distribution', `/schemes/${percent.id}/transition`, { action: 'ACTIVATE', reason: 'Campaign launch' }, f.approver);
    const orderInput = { organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse, retailerId: f.customer,
      lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }] };
    const preview = await request('/distribution', '/orders/preview', orderInput);
    assert.equal(preview.total, '318.6000');
    assert.deepEqual(preview.appliedSchemes.map((scheme) => scheme.code), ['TEN-PERCENT']);
    assert.equal((await call('/distribution', '/orders/preview', orderInput, f.outsider)).status, 403,
      'A user without distribution order permission cannot preview commercial prices');
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, percent.id])).rows[0].reserved_benefit, '0.0000', 'Preview must not reserve campaign budget');
    assert.equal((await admin.query('SELECT count(*)::int n FROM sv_data.distribution_order WHERE tenant_id=$1', [f.tenant])).rows[0].n, 0, 'Preview must not create an order');
    const discounted = await request('/distribution', '/orders', orderInput);
    assert.equal(discounted.total, '318.6000');
    const appliedPercent = (await admin.query('SELECT monetary_benefit::text,snapshot_json FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND order_id=$2', [f.tenant, discounted.id])).rows;
    assert.equal(appliedPercent.length, 1);
    assert.equal(appliedPercent[0].monetary_benefit, '30.0000');
    assert.equal(appliedPercent[0].snapshot_json.priceBeforeDiscount, '150.0000');
    const exhausted = await request('/distribution', '/orders', { ...orderInput, lines: [{ ...orderInput.lines[0], quantity: '1' }] });
    assert.equal(exhausted.total, '177.0000');
    assert.equal((await admin.query('SELECT 1 FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND order_id=$2', [f.tenant, exhausted.id])).rowCount, 0);
    await request('/distribution', `/orders/${discounted.id}/CANCEL`, {});
    const budgetEvents = (await admin.query('SELECT delta_amount::text FROM sv_data.distribution_scheme_budget_event WHERE tenant_id=$1 AND order_id=$2 ORDER BY happened_at', [f.tenant, discounted.id])).rows;
    assert.deepEqual(budgetEvents.map((row) => row.delta_amount), ['30.0000', '-30.0000']);
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, percent.id])).rows[0].reserved_benefit, '0.0000');
    const afterRelease = await request('/distribution', '/orders', { ...orderInput, lines: [{ ...orderInput.lines[0], quantity: '1' }] });
    assert.equal(afterRelease.total, '159.3000');
    await request('/distribution', `/schemes/${percent.id}/transition`, { action: 'EXPIRE', reason: 'Campaign budget exhausted' }, f.approver);
    const free = await request('/distribution', '/schemes', { ...common, code: 'BUY2GET1', name: 'Buy two get one', schemeType: 'BUY_X_GET_Y',
      buyQuantity: '2', freeQuantity: '1', freeProductId: f.product, discountPercent: '0', budgetAmount: '150' });
    await request('/distribution', `/schemes/${free.id}/transition`, { action: 'SUBMIT', reason: 'Ready for approval' });
    await request('/distribution', `/schemes/${free.id}/transition`, { action: 'APPROVE', reason: 'Approved free goods' }, f.approver);
    await request('/distribution', `/schemes/${free.id}/transition`, { action: 'ACTIVATE', reason: 'Free goods launch' }, f.approver);
    const freePreview = await request('/distribution', '/orders/preview', orderInput);
    assert.equal(freePreview.total, '354.0000');
    assert.deepEqual(freePreview.appliedSchemes.map((scheme) => [scheme.code, scheme.freeQuantity]), [['BUY2GET1', '1.000000']]);
    const freeOrder = await request('/distribution', '/orders', orderInput);
    assert.equal(freeOrder.total, '354.0000');
    const orderLines = (await admin.query('SELECT quantity::text,unit_price::text FROM sv_data.distribution_order_line WHERE tenant_id=$1 AND order_id=$2 ORDER BY line_number', [f.tenant, freeOrder.id])).rows;
    assert.equal(orderLines.length, 2);
    assert.equal(orderLines[1].quantity, '1.000000');
    assert.equal(orderLines[1].unit_price, '0.0000');
    await request('/distribution', `/orders/${freeOrder.id}/SUBMIT`, {});
    await request('/distribution', `/orders/${freeOrder.id}/APPROVE`, {}, f.approver);
    await request('/distribution', `/orders/${freeOrder.id}/DISPATCH`, {}, f.approver);
    const fulfilled = await request('/distribution', `/orders/${freeOrder.id}/FULFILL`, {}, f.approver);
    assert.equal(fulfilled.status, 'FULFILLED');
    assert.equal(await stock(), '7.000000', 'Free goods must be issued through the inventory transaction boundary');
    const invoiceLines = (await admin.query('SELECT quantity::text,unit_price::text,issue_cost::text FROM sv_data.sales_document_line WHERE tenant_id=$1 AND document_id=$2 ORDER BY line_number', [f.tenant, fulfilled.invoice_document_id])).rows;
    assert.equal(invoiceLines.length, 2);
    assert.equal(invoiceLines[1].unit_price, '0.0000');
    assert.deepEqual(invoiceLines.map((line) => line.issue_cost), ['200.0000', '100.0000'], 'Free goods must carry their actual inventory cost');
    await request('/distribution', `/schemes/${free.id}/transition`, { action: 'EXPIRE', reason: 'Free campaign ended' }, f.approver);
    const slab = await request('/distribution', '/schemes', { ...common, code: 'QTY-SLAB', name: 'Fractional quantity slab', schemeType: 'QUANTITY_SLAB',
      minQuantity: '1.500000', discountPercent: '5.0000' });
    await request('/distribution', `/schemes/${slab.id}/transition`, { action: 'SUBMIT', reason: 'Submit fractional slab' });
    await request('/distribution', `/schemes/${slab.id}/transition`, { action: 'APPROVE', reason: 'Approve fractional slab' }, f.approver);
    await request('/distribution', `/schemes/${slab.id}/transition`, { action: 'ACTIVATE', reason: 'Activate fractional slab' }, f.approver);
    const other = await request('/distribution', '/schemes', { ...common, code: 'LOW-PRIORITY', name: 'Lower priority stackable', schemeType: 'PERCENT',
      priority: 20, exclusive: false, stackable: true, discountPercent: '2.0000' });
    await request('/distribution', `/schemes/${other.id}/transition`, { action: 'SUBMIT', reason: 'Submit secondary scheme' });
    await request('/distribution', `/schemes/${other.id}/transition`, { action: 'APPROVE', reason: 'Approve secondary scheme' }, f.approver);
    await request('/distribution', `/schemes/${other.id}/transition`, { action: 'ACTIVATE', reason: 'Activate secondary scheme' }, f.approver);
    const belowThreshold = await request('/distribution', '/orders', { ...orderInput, lines: [{ ...orderInput.lines[0], quantity: '1.250000' }] });
    assert.equal(belowThreshold.total, '216.8300');
    const fractional = await request('/distribution', '/orders', { ...orderInput, lines: [{ ...orderInput.lines[0], quantity: '1.500000' }] });
    assert.equal(fractional.total, '252.2300');
    const fractionalApplications = (await admin.query('SELECT scheme_id,monetary_benefit::text FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND order_id=$2', [f.tenant, fractional.id])).rows;
    assert.deepEqual(fractionalApplications, [{ scheme_id: slab.id, monetary_benefit: '11.2500' }], 'Exclusive quantity slab must suppress lower-priority stacking');
    await request('/distribution', `/schemes/${slab.id}/transition`, { action: 'EXPIRE', reason: 'Fractional slab ended' }, f.approver);
    await request('/distribution', `/schemes/${other.id}/transition`, { action: 'EXPIRE', reason: 'Secondary scheme ended' }, f.approver);
    const afterExpiry = await request('/distribution', '/orders', { ...orderInput, lines: [{ ...orderInput.lines[0], quantity: '1.500000' }] });
    assert.equal(afterExpiry.total, '265.5000');
    assert.equal((await admin.query('SELECT 1 FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND order_id=$2', [f.tenant, afterExpiry.id])).rowCount, 0);

    // Primary-channel scheme verification (Sales ORDER/quote to DISTRIBUTOR customer)
    const distributorId = randomUUID();
    await admin.query(`INSERT INTO sv_data.customer(id,tenant_id,organization_id,branch_id,customer_code,normalized_code,name,normalized_name,customer_type,gstin,credit_limit,credit_period_days,active,archived,owner_user_id,created_by,updated_by)
      VALUES($1,$2,$3,$4,'DIST-PRIMARY','dist-primary','Primary Distributor','primary distributor','DISTRIBUTOR','27AAPFU0939F1ZV',100000,30,true,false,$5,$5,$5)`,
      [distributorId, f.tenant, f.organization, f.branch, f.owner.id]);
    const primaryScheme = await request('/distribution', '/schemes', {
      ...common, channel: 'PRIMARY', distributorId, code: 'PRIMARY-10', name: 'Primary Ten Percent', schemeType: 'PERCENT', discountPercent: '10', budgetAmount: '30.0000'
    });
    await request('/distribution', `/schemes/${primaryScheme.id}/transition`, { action: 'SUBMIT', reason: 'Submit primary scheme' });
    await request('/distribution', `/schemes/${primaryScheme.id}/transition`, { action: 'APPROVE', reason: 'Approve primary scheme' }, f.approver);
    await request('/distribution', `/schemes/${primaryScheme.id}/transition`, { action: 'ACTIVATE', reason: 'Activate primary scheme' }, f.approver);
    const primarySaleInput = {
      organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse,
      customerId: distributorId, documentDate: date, placeOfSupply: '27',
      lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
    };
    const primaryQuote = await request('/sales', '/quote', primarySaleInput);
    assert.equal(primaryQuote.total, '318.6000');
    assert.deepEqual(primaryQuote.appliedSchemes.map((s) => s.code), ['PRIMARY-10']);
    assert.equal((await call('/sales', '/quote', primarySaleInput, f.outsider)).status, 403, 'Unauthorized user cannot preview primary sales quote');
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, primaryScheme.id])).rows[0].reserved_benefit, '0.0000');
    const primaryOrder = await request('/sales', '/documents/ORDER', { ...primarySaleInput, idempotencyKey: 'm1061-primary-order-1' });
    const primaryReplay = await request('/sales', '/documents/ORDER', { ...primarySaleInput, idempotencyKey: 'm1061-primary-order-1' });
    assert.equal(primaryReplay.id, primaryOrder.id, 'Idempotent replay must return same primary order without double-reserving');
    const primaryOrderRow = (await admin.query('SELECT total::text,version FROM sv_data.sales_document WHERE tenant_id=$1 AND id=$2', [f.tenant, primaryOrder.id])).rows[0];
    assert.equal(primaryOrderRow.total, '318.6000');
    assert.equal((await admin.query('SELECT monetary_benefit::text FROM sv_data.distribution_applied_scheme WHERE tenant_id=$1 AND sales_document_id=$2', [f.tenant, primaryOrder.id])).rows[0].monetary_benefit, '30.0000');
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, primaryScheme.id])).rows[0].reserved_benefit, '30.0000');
    const utilization = await request('/distribution', `/reports?kind=SCHEME_UTILIZATION&from=${date}&to=${date}`);
    const utilRow = utilization.rows.find((r) => r.code === 'PRIMARY-10');
    assert.ok(utilRow && utilRow.applications === 1 && utilRow.applied_benefit === '30.0000');
    await request('/sales', `/documents/ORDER/${primaryOrder.id}/actions/CANCEL`, { version: primaryOrderRow.version, reason: 'Cancel primary order' });
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, primaryScheme.id])).rows[0].reserved_benefit, '0.0000');
    const primaryBudgetEvents = (await admin.query('SELECT delta_amount::text FROM sv_data.distribution_scheme_budget_event WHERE tenant_id=$1 AND sales_document_id=$2 ORDER BY happened_at', [f.tenant, primaryOrder.id])).rows;
    assert.deepEqual(primaryBudgetEvents.map((row) => row.delta_amount), ['30.0000', '-30.0000']);
    await request('/distribution', `/schemes/${primaryScheme.id}/transition`, { action: 'EXPIRE', reason: 'Primary campaign ended' }, f.approver);

    // BOTH-channel scheme applies to both primary DISTRIBUTOR sales and secondary RETAILER distribution orders
    const bothScheme = await request('/distribution', '/schemes', {
      ...common, channel: 'BOTH', code: 'BOTH-10', name: 'Both Channels Ten Percent', schemeType: 'PERCENT', discountPercent: '10', budgetAmount: '60.0000'
    });
    await request('/distribution', `/schemes/${bothScheme.id}/transition`, { action: 'SUBMIT', reason: 'Submit both-channel scheme' });
    await request('/distribution', `/schemes/${bothScheme.id}/transition`, { action: 'APPROVE', reason: 'Approve both-channel scheme' }, f.approver);
    await request('/distribution', `/schemes/${bothScheme.id}/transition`, { action: 'ACTIVATE', reason: 'Activate both-channel scheme' }, f.approver);
    const bothPrimaryOrder = await request('/sales', '/documents/ORDER', { ...primarySaleInput, idempotencyKey: 'm1061-both-primary-1' });
    assert.equal((await admin.query('SELECT total::text FROM sv_data.sales_document WHERE tenant_id=$1 AND id=$2', [f.tenant, bothPrimaryOrder.id])).rows[0].total, '318.6000');
    const bothSecondaryOrder = await request('/distribution', '/orders', orderInput);
    assert.equal(bothSecondaryOrder.total, '318.6000');
    assert.equal((await admin.query('SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2', [f.tenant, bothScheme.id])).rows[0].reserved_benefit, '60.0000');
    await request('/distribution', `/schemes/${bothScheme.id}/transition`, { action: 'EXPIRE', reason: 'Both-channel campaign ended' }, f.approver);

    const primarySchemeChecksum = createHash('sha256').update(readFileSync('packages/database/migrations/050_m10_6_1_primary_channel_schemes.sql')).digest('hex');
    assert.equal((await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['050_m10_6_1_primary_channel_schemes.sql'])).rows[0].checksum, primarySchemeChecksum);

    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/045_m10_6_1_distribution_schemes.sql')).digest('hex');
    const applied = (await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['045_m10_6_1_distribution_schemes.sql'])).rows[0];
    assert.equal(applied.checksum, checksum);
    const budgetChecksum = createHash('sha256').update(readFileSync('packages/database/migrations/046_m10_6_1_scheme_budget_history.sql')).digest('hex');
    assert.equal((await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['046_m10_6_1_scheme_budget_history.sql'])).rows[0].checksum, budgetChecksum);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
