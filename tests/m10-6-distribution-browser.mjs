import { navigateWorkspace } from './helpers/workspace-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture } from './helpers/sales-fixture.mjs';

const clientUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const apiOrigin = process.env.API_ORIGIN ?? 'http://127.0.0.1:3344';
const apiBaseUrl = process.env.API_URL ?? `${apiOrigin}/v1`;
const artifactDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/m10-6/browser');
fs.mkdirSync(artifactDir, { recursive: true });

const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: apiOrigin }));
let synthetic;
let fixtureError;
for (let attempt = 0; attempt < 4; attempt += 1) {
  try {
    synthetic = await fixture(admin, auth);
    fixtureError = undefined;
    break;
  } catch (error) {
    fixtureError = error;
    if (attempt === 3) break;
    await sleep(2000 * (attempt + 1));
  }
}
if (!synthetic) throw fixtureError;
const tenantId = synthetic.tenant;
const { organization: organizationId, branch: branchId, warehouse: warehouseId, customer: customerId, product: productId, uom: uomId } = synthetic;
const date = new Date().toISOString().slice(0, 10);

await admin.query(
  `INSERT INTO sv_data.tax_rate(id,tenant_id,tax_code,normalized_code,name,tax_type,rate_percent,cgst_percent,sgst_percent,igst_percent,effective_from,owner_user_id,created_by,updated_by)
   VALUES($1,$2,'GST18','gst18','Illustrative GST 18%','GST',18,9,9,18,current_date-1,$3,$3,$3)`,
  [randomUUID(), tenantId, synthetic.owner.id]
);
const tax = await admin.query(`SELECT id FROM sv_data.tax_rate WHERE tenant_id=$1 AND tax_code='GST18'`, [tenantId]);
await admin.query(`UPDATE sv_data.product SET tax_rate_id=$3,selling_price=150,purchase_price=100,hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`, [tenantId, productId, tax.rows[0].id]);
await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [tenantId, organizationId]);
await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [tenantId, synthetic.supplier]);
await admin.query(`UPDATE sv_data.customer SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [tenantId, customerId]);
await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true) ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [tenantId]);
await admin.query(
  `UPDATE sv_control.membership SET grants=grants || ARRAY[
    'distribution.read','distribution.report.read','distribution.order.create','distribution.order.approve','distribution.order.dispatch',
    'distribution.collection.create','distribution.collection.reverse','accounting.voucher.create','accounting.voucher.post',
    'accounting.journal.approve','accounting.allocation.create','accounting.read'
  ]::text[] WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`,
  [tenantId, [synthetic.owner.id, synthetic.approver.id]]
);

const apiJson = async (cookie, route, method = 'GET', body) => {
  const response = await fetch(`${apiBaseUrl}${route}`, {
    method,
    headers: { Cookie: cookie, Origin: clientUrl, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${route} failed (${response.status}): ${JSON.stringify(payload)}`);
  return payload;
};
const cookie = (value) => { const [name, ...rest] = value.split('='); return { name, value: rest.join('='), url: clientUrl }; };
const workspaceReady = async (page) => {
  const prefsLoaded = page
    .waitForResponse((r) => r.url().includes('/workspace/preferences') && r.request().method() === 'GET', { timeout: 10000 })
    .catch(() => null);
  const orgsLoaded = page
    .waitForResponse((r) => r.url().includes('/organizations') && r.request().method() === 'GET', { timeout: 10000 })
    .catch(() => null);
  await page.goto(clientUrl, { waitUntil: 'networkidle' });
  const picker = page.locator('.workspace-picker-list button').first();
  if (await picker.count()) await picker.click();
  await page.locator('.rdms-app').waitFor();
  await Promise.all([prefsLoaded, orgsLoaded]);
  await page.waitForLoadState('networkidle');
};
const distribution = (page) => page.locator('[data-testid="distribution-workspace"]:visible').last();
const waitFor = async (read, predicate, label) => {
  for (let attempt = 0; attempt < 30; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
};
const waitForVoucherStatus = (voucherId, status) => waitFor(
  async () => (await admin.query('SELECT status FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2', [tenantId, voucherId])).rows[0]?.status,
  (value) => value === status,
  `voucher ${status.toLowerCase()}`
);
const request = async (cookieValue, module, route, body, method = body === undefined ? 'GET' : 'POST') => apiJson(cookieValue, `/tenants/${tenantId}${module}${route}`, method, body);

await request(synthetic.owner.cookie, '/purchase', '/direct', {
  idempotencyKey: 'm106-browser-purchase-100', organizationId, branchId, warehouseId, supplierId: synthetic.supplier,
  documentDate: date, reference: 'M10.6 browser opening stock', lines: [{ productId, uomId, quantity: '100', unitPrice: '100' }]
});
await request(synthetic.owner.cookie, '/sales', `/credit-policy/${organizationId}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true }, 'PUT');
await request(synthetic.owner.cookie, '/accounting', '/initialize', { organizationId });

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
try {
  const owner = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await owner.addCookies([cookie(synthetic.owner.cookie)]);
  const page = await owner.newPage();
  await workspaceReady(page);
  await navigateWorkspace(page, 'Distribution Dashboard');
  await distribution(page).getByRole('heading', { name: 'Distribution Dashboard', exact: true }).waitFor();
  await page.screenshot({ path: path.join(artifactDir, 'distribution-dashboard-desktop.png'), fullPage: true });

  await navigateWorkspace(page, 'Secondary Sales Orders');
  const orderPanel = distribution(page);
  await orderPanel.getByLabel('Organization').selectOption(organizationId);
  await orderPanel.getByLabel('Branch').selectOption(branchId);
  await orderPanel.getByLabel('Retailer').selectOption(customerId);
  await orderPanel.getByLabel('Warehouse').selectOption(warehouseId);
  await orderPanel.getByLabel('Product').selectOption(productId);
  await orderPanel.getByLabel('Sales UOM').selectOption(uomId);
  await orderPanel.getByPlaceholder('Quantity').fill('30');
  await orderPanel.getByRole('button', { name: 'Capture order', exact: true }).click();
  let orders = await waitFor(() => request(synthetic.owner.cookie, '/distribution', '/orders'), (rows) => rows.some((row) => row.status === 'DRAFT' && row.retailer_id === customerId), 'browser order creation');
  const order = orders.find((row) => row.status === 'DRAFT' && row.retailer_id === customerId);
  assert.ok(order, 'browser order was not persisted');
  assert.equal(order.total, '5310.0000');
  await orderPanel.getByRole('button', { name: 'Submit', exact: true }).click();
  await waitFor(() => request(synthetic.owner.cookie, '/distribution', '/orders'), (rows) => rows.some((row) => row.id === order.id && row.status === 'SUBMITTED'), 'order submission');

  const approver = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await approver.addCookies([cookie(synthetic.approver.cookie)]);
  const approvalPage = await approver.newPage();
  await workspaceReady(approvalPage);
  await navigateWorkspace(approvalPage, 'Secondary Sales Orders');
  const approvalPanel = distribution(approvalPage);
  await approvalPanel.waitFor();
  await approvalPage.waitForLoadState('networkidle');
  await approvalPanel.getByRole('button', { name: 'Approve', exact: true }).click();
  await waitFor(() => request(synthetic.approver.cookie, '/distribution', '/orders'), (rows) => rows.some((row) => row.id === order.id && row.status === 'APPROVED'), 'order approval');
  await approvalPanel.getByRole('button', { name: 'Ready for dispatch', exact: true }).click();
  await waitFor(() => request(synthetic.approver.cookie, '/distribution', '/orders'), (rows) => rows.some((row) => row.id === order.id && row.status === 'DISPATCH_READY'), 'order dispatch');
  await approvalPanel.getByRole('button', { name: 'Fulfill', exact: true }).click();
  const fulfilledRows = await waitFor(() => request(synthetic.approver.cookie, '/distribution', '/orders'), (rows) => rows.filter((row) => row.id === order.id && row.status === 'FULFILLED').length > 0, 'order fulfilment');
  const fulfilled = fulfilledRows[0];
  console.info('Browser fulfilled order:', JSON.stringify(fulfilled));
  assert.ok(fulfilled.invoice_document_id && fulfilled.delivery_document_id, 'fulfilment did not create sales documents');
  await approvalPage.screenshot({ path: path.join(artifactDir, 'distribution-orders-mobile-dark.png'), fullPage: true });

  await navigateWorkspace(page, 'Collections');
  const collectionPanel = distribution(page);
  await collectionPanel.getByLabel('Organization').selectOption(organizationId);
  await collectionPanel.getByLabel('Branch').selectOption(branchId);
  await collectionPanel.getByLabel('Retailer').selectOption(customerId);
  await collectionPanel.getByPlaceholder('Collection amount').fill('2000.0000');
  await collectionPanel.getByRole('button', { name: 'Create cash receipt voucher', exact: true }).click();
  let collections = await waitFor(() => request(synthetic.owner.cookie, '/distribution', '/collections'), (rows) => rows.some((row) => row.status === 'PENDING_ACCOUNTING' && row.retailer_id === customerId), 'browser collection creation');
  const collection = collections.find((row) => row.status === 'PENDING_ACCOUNTING' && row.retailer_id === customerId);
  assert.ok(collection, 'browser collection was not persisted as pending accounting');
  await navigateWorkspace(approvalPage, 'Collections');
  const collectionApprovalPanel = distribution(approvalPage);
  await collectionApprovalPanel.getByRole('button', { name: 'Approve voucher', exact: true }).click();
  await waitForVoucherStatus(collection.accounting_voucher_id, 'APPROVED');
  await collectionApprovalPanel.getByRole('button', { name: 'Post voucher', exact: true }).click();
  await waitForVoucherStatus(collection.accounting_voucher_id, 'POSTED');
  collections = await waitFor(() => request(synthetic.approver.cookie, '/distribution', '/collections'), (rows) => rows.filter((row) => row.id === collection.id && row.status === 'POSTED').length > 0, 'collection posting');
  let allocated = false;
  for (let attempt = 0; attempt < 4 && !allocated; attempt += 1) {
    await request(synthetic.approver.cookie, '/accounting', '/events/process', { limit: 200 });
    try {
      await request(synthetic.approver.cookie, '/distribution', `/collections/${collection.id}/allocate`, { invoiceId: fulfilled.invoice_document_id, amount: '2000.0000' });
      allocated = true;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Process the sales invoice accounting event')) throw error;
      await sleep(500 * (attempt + 1));
    }
  }
  assert.ok(allocated, 'sales invoice accounting event did not become allocatable');
  collections = await request(synthetic.approver.cookie, '/distribution', '/collections');
  const posted = collections.find((row) => row.id === collection.id);
  assert.equal(posted.amount, '2000.0000');
  assert.ok(posted.accounting_allocation_id, 'collection did not allocate the invoice open item');
  await approvalPage.screenshot({ path: path.join(artifactDir, 'distribution-collection-posted.png'), fullPage: true });

  const invoice = await request(synthetic.approver.cookie, '/sales', `/documents/INVOICE/${fulfilled.invoice_document_id}`);
  const returned = await request(synthetic.approver.cookie, '/distribution', `/orders/${order.id}/return`, { documentDate: date, idempotencyKey: 'm106-browser-return-5', reason: 'M10.6 browser return', lines: [{ sourceLineId: invoice.lines[0].id, quantity: '5' }] });
  await request(synthetic.owner.cookie, '/distribution', `/orders/${order.id}/return/complete`, {});
  await request(synthetic.approver.cookie, '/distribution', `/orders/${order.id}/return/complete`, {});
  assert.ok(returned.return_document_id, 'return document was not created');
  const stock = (await admin.query(`SELECT coalesce(sum(on_hand_qty),0)::text quantity,coalesce(sum(valuation_total),0)::text value FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2`, [tenantId, productId])).rows[0];
  assert.equal(stock.quantity, '75.000000');
  assert.equal(stock.value, '7500.0000');
  console.info(`Distribution browser fixture tenant: ${tenantId}`);
} finally {
  await browser.close();
  await admin.end();
}
