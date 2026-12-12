import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture } from './helpers/sales-fixture.mjs';

const baseUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const apiBaseUrl = process.env.API_URL ?? 'http://127.0.0.1:3344/v1';
const artifactDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/m10-6/browser');
fs.mkdirSync(artifactDir, { recursive: true });

let tenantId = process.env.DISTRIBUTION_BROWSER_TENANT_ID;
let ownerCookie = process.env.DISTRIBUTION_BROWSER_OWNER_COOKIE;
let approverCookie = process.env.DISTRIBUTION_BROWSER_APPROVER_COOKIE;
let organizationId = process.env.DISTRIBUTION_BROWSER_ORGANIZATION_ID;
let branchId = process.env.DISTRIBUTION_BROWSER_BRANCH_ID;
let warehouseId = process.env.DISTRIBUTION_BROWSER_WAREHOUSE_ID;
let customerId = process.env.DISTRIBUTION_BROWSER_CUSTOMER_ID;
let productId = process.env.DISTRIBUTION_BROWSER_PRODUCT_ID;
let uomId = process.env.DISTRIBUTION_BROWSER_UOM_ID;
let admin;
let synthetic;

if (!tenantId || !ownerCookie || !approverCookie || !organizationId || !branchId || !warehouseId || !customerId || !productId || !uomId) {
  admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: 'http://127.0.0.1:3344' }));
  synthetic = await fixture(admin, auth);
  ({ tenant: tenantId, organization: organizationId, branch: branchId, warehouse: warehouseId, customer: customerId, product: productId, uom: uomId } = {
    tenant: synthetic.tenant,
    organization: synthetic.organization,
    branch: synthetic.branch,
    warehouse: synthetic.warehouse,
    customer: synthetic.customer,
    product: synthetic.product,
    uom: synthetic.uom
  });
  ownerCookie = synthetic.owner.cookie;
  approverCookie = synthetic.approver.cookie;
  await admin.query(
    `INSERT INTO sv_control.entitlement (tenant_id,feature_code,enabled) VALUES ($1,'distribution_management',true)
     ON CONFLICT (tenant_id,feature_code) DO UPDATE SET enabled=true`, [tenantId]
  );
  await admin.query(
    `UPDATE sv_control.membership SET grants = grants || $1::text[] WHERE tenant_id=$2 AND user_id=ANY($3::uuid[])`,
    [[
      'distribution.read', 'distribution.report.read', 'distribution.territory.manage',
      'distribution.route.manage', 'distribution.order.create', 'distribution.order.approve',
      'distribution.order.dispatch', 'distribution.collection.create', 'distribution.collection.reverse'
    ], tenantId, [synthetic.owner.id, synthetic.approver.id]]
  );
}

const apiJson = async (cookie, route, method = 'GET', body) => {
  const response = await fetch(`${apiBaseUrl}${route}`, {
    method,
    headers: { Cookie: cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${route} failed (${response.status}): ${JSON.stringify(payload)}`);
  return payload;
};
const cookie = (value) => { const [name, ...rest] = value.split('='); return { name, value: rest.join('='), url: baseUrl }; };
const workspaceReady = async (page) => {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  const picker = page.locator('.workspace-picker-list button').first();
  if (await picker.count()) await picker.click();
  await page.getByRole('button', { name: 'Distribution Dashboard', exact: true }).waitFor();
};
const distribution = (page) => page.locator('[data-testid="distribution-workspace"]:visible').last();
const waitFor = async (read, predicate, label) => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
try {
  const owner = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await owner.addCookies([cookie(ownerCookie)]);
  const page = await owner.newPage();
  await workspaceReady(page);
  await page.getByRole('button', { name: 'Distribution Dashboard', exact: true }).click();
  await distribution(page).getByRole('heading', { name: 'Distribution Dashboard', exact: true }).waitFor();
  await page.screenshot({ path: path.join(artifactDir, 'distribution-dashboard-desktop.png'), fullPage: true });

  await page.getByRole('button', { name: 'Territories', exact: true }).click();
  await distribution(page).locator('select').nth(0).selectOption(organizationId);
  await distribution(page).locator('select').nth(1).selectOption(branchId);
  await distribution(page).getByPlaceholder('Territory code').fill('QA-TERRITORY');
  await distribution(page).getByPlaceholder('Territory name').fill('QA Territory');
  await distribution(page).getByRole('button', { name: 'Create territory' }).click();
  await page.getByText('Territory created.', { exact: true }).waitFor();
  const territories = await apiJson(ownerCookie, `/tenants/${tenantId}/distribution/territories`);
  const territoryId = territories.find((row) => row.code === 'QA-TERRITORY')?.id;
  assert.ok(territoryId, 'territory was not created by the browser workflow');

  await page.getByRole('button', { name: 'Routes & Beats', exact: true }).click();
  await distribution(page).getByPlaceholder('Territory ID').fill(territoryId);
  await distribution(page).getByPlaceholder('Route code').fill('QA-ROUTE');
  await distribution(page).getByPlaceholder('Route name').fill('QA Route');
  await distribution(page).getByRole('button', { name: 'Create route' }).click();
  await page.getByText('Route created.', { exact: true }).waitFor();
  const routes = await apiJson(ownerCookie, `/tenants/${tenantId}/distribution/routes`);
  const routeId = routes.find((row) => row.code === 'QA-ROUTE')?.id;
  assert.ok(routeId, 'route was not created by the browser workflow');

  await page.getByRole('button', { name: 'Retailer Route Stops', exact: true }).click();
  await distribution(page).getByPlaceholder('Route ID').fill(routeId);
  await distribution(page).getByLabel('Retailer').selectOption(customerId);
  await distribution(page).getByRole('button', { name: 'Add stop' }).click();
  await page.getByText('Retailer stop added.', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Secondary Sales Orders', exact: true }).click();
  await distribution(page).getByLabel('Retailer').selectOption(customerId);
  await distribution(page).getByLabel('Warehouse').selectOption(warehouseId);
  await distribution(page).getByLabel('Product').selectOption(productId);
  await distribution(page).getByPlaceholder('UOM ID').fill(uomId);
  await distribution(page).getByPlaceholder('Quantity').fill('2');
  await distribution(page).getByPlaceholder('Unit price').fill('50.0000');
  await distribution(page).getByPlaceholder('GST rate').fill('18.0000');
  await distribution(page).getByRole('button', { name: 'Capture order' }).click();
  await page.getByText('Distribution order captured.', { exact: true }).waitFor();
  let orders = await apiJson(ownerCookie, `/tenants/${tenantId}/distribution/orders`);
  const order = orders.find((row) => row.retailer_id === customerId && row.status === 'DRAFT');
  assert.equal(order?.subtotal, '100.0000');
  assert.equal(order?.tax_total, '18.0000');
  assert.equal(order?.total, '118.0000');
  await distribution(page).getByRole('button', { name: 'Submit', exact: true }).click();
  await waitFor(
    () => apiJson(ownerCookie, `/tenants/${tenantId}/distribution/orders`),
    (items) => items.some((row) => row.id === order.id && row.status === 'SUBMITTED'),
    'order submission'
  );

  const approver = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await approver.addCookies([cookie(approverCookie)]);
  const approvalPage = await approver.newPage();
  await workspaceReady(approvalPage);
  await approvalPage.getByRole('button', { name: 'Secondary Sales Orders', exact: true }).click();
  await approvalPage.getByRole('button', { name: 'Approve', exact: true }).click();
  await waitFor(
    () => apiJson(approverCookie, `/tenants/${tenantId}/distribution/orders`),
    (items) => items.some((row) => row.id === order.id && row.status === 'APPROVED'),
    'order approval'
  );
  await approvalPage.getByRole('button', { name: 'Ready for dispatch', exact: true }).click();
  await waitFor(
    () => apiJson(approverCookie, `/tenants/${tenantId}/distribution/orders`),
    (items) => items.some((row) => row.id === order.id && row.status === 'DISPATCH_READY'),
    'order dispatch'
  );
  await approvalPage.getByRole('button', { name: 'Fulfill', exact: true }).click();
  await waitFor(
    () => apiJson(approverCookie, `/tenants/${tenantId}/distribution/orders`),
    (items) => items.some((row) => row.id === order.id && row.status === 'FULFILLED'),
    'order fulfilment'
  );
  await approvalPage.screenshot({ path: path.join(artifactDir, 'distribution-orders-mobile-dark.png'), fullPage: true });

  await page.getByRole('button', { name: 'Collections', exact: true }).click();
  await distribution(page).getByLabel('Organization').selectOption(organizationId);
  await distribution(page).getByLabel('Branch').selectOption(branchId);
  await distribution(page).getByLabel('Retailer').selectOption(customerId);
  await distribution(page).getByPlaceholder('Collection amount').fill('25.1250');
  await distribution(page).getByRole('button', { name: 'Record collection' }).click();
  await page.getByText('Collection recorded.', { exact: true }).waitFor();
  let collections = await apiJson(ownerCookie, `/tenants/${tenantId}/distribution/collections`);
  const collection = collections.find((row) => row.retailer_id === customerId && row.status === 'POSTED');
  assert.equal(collection?.amount, '25.1250');
  page.once('dialog', (dialog) => dialog.accept('QA browser reversal'));
  await distribution(page).getByRole('button', { name: 'Reverse', exact: true }).click();
  await page.getByText('Collection reversed.', { exact: true }).waitFor();
  collections = await apiJson(ownerCookie, `/tenants/${tenantId}/distribution/collections`);
  assert.equal(collections.find((row) => row.id === collection.id)?.status, 'REVERSED');
  await page.screenshot({ path: path.join(artifactDir, 'distribution-collections-reversed.png'), fullPage: true });
  console.info(`Distribution browser fixture tenant: ${tenantId}`);
} finally {
  await browser.close();
  if (admin) await admin.end();
}
