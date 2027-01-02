import { navigateWorkspace } from './helpers/workspace-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { buildXlsxBuffer } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';
import { fixture, startApi, stopApi, baseUrl, origin, localQa } from './helpers/sales-fixture.mjs';

assert.ok(localQa, 'Only the isolated local QA database is permitted');
const out = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/sales-order-e2e');
fs.mkdirSync(out, { recursive: true });

function totp(secret) {
  const bits = [...secret.toUpperCase()]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

const VIEWPORTS = [
  [1920, 1080],
  [1440, 900],
  [1366, 768],
  [1280, 800],
  [768, 1024],
  [390, 844]
];

async function verifyLayoutAndCapture(page, name, headerSelector) {
  for (const [width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.evaluate((sel) => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth;
      let headerOverlap = false;
      if (sel) {
        const ths = [...document.querySelectorAll(sel)].filter((el) => el.getBoundingClientRect().width > 0);
        for (let i = 0; i < ths.length - 1; i++) {
          const a = ths[i].getBoundingClientRect();
          const b = ths[i + 1].getBoundingClientRect();
          if (Math.abs(a.top - b.top) < 5 && a.right > b.left + 1) headerOverlap = true;
        }
      }
      const bg = getComputedStyle(document.body).backgroundColor;
      return { overflow, headerOverlap, bg };
    }, headerSelector);
    assert.equal(metrics.overflow, false, `${name} had horizontal overflow at ${width}x${height}`);
    assert.equal(metrics.headerOverlap, false, `${name} had column header overlap at ${width}x${height}`);
    assert.notEqual(metrics.bg, 'rgb(0, 0, 0)', `${name} unexpected dark body background at ${width}`);
    await page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: false });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const api = await startApi();
const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
const db = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
let credentials;
let browser;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-so-e2e-'));
const web = spawn(
  process.execPath,
  ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
  {
    cwd: 'apps/client-web',
    env: {
      ...process.env,
      VITE_API_URL: `${baseUrl}/v1`,
      VITE_BETTER_AUTH_URL: baseUrl,
      VITE_AUTH_PROVIDER: 'better_auth'
    },
    stdio: 'ignore'
  }
);

try {
  const f = await fixture(db, auth, (c) => {
    credentials = c;
  });
  const today = new Date().toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  await db.query(
    `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
     VALUES ($1, 'distribution_management', true)
     ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
    [f.tenant]
  );
  await db.query(
    `UPDATE sv_control.membership
     SET grants = ARRAY(SELECT DISTINCT unnest(grants || ARRAY[
       'sales.template.read','sales.template.create','sales.template.edit','sales.template.delete',
       'distribution.read','distribution.territory.manage','distribution.route.manage',
       'distribution.salesforce.manage','distribution.visit.manage',
       'distribution.scheme.read','distribution.scheme.manage','distribution.scheme.approve','distribution.scheme.activate'
     ]::text[]))
     WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`,
    [f.tenant, [f.owner.id, f.approver.id]]
  );

  const taxId = randomUUID();
  await db.query(
    `INSERT INTO sv_data.tax_rate (id, tenant_id, tax_code, normalized_code, name, tax_type, rate_percent, cgst_percent, sgst_percent, igst_percent, effective_from, owner_user_id, created_by, updated_by)
     VALUES ($1, $2, 'GST18', 'gst18', 'GST 18%', 'GST', 18, 9, 9, 18, current_date - 1, $3, $3, $3)`,
    [taxId, f.tenant, f.owner.id]
  );
  await db.query(
    `UPDATE sv_data.product SET product_code='SO-SKU-1', tax_rate_id=$3, selling_price=50, purchase_price=30, hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`,
    [f.tenant, f.product, taxId]
  );
  const product2 = randomUUID();
  await db.query(
    `INSERT INTO sv_data.product (id, tenant_id, product_code, normalized_code, name, normalized_name, product_type, base_uom_id, tax_rate_id, selling_price, purchase_price, hsn_sac_code, owner_user_id, created_by, updated_by)
     VALUES ($1,$2,'SO-SKU-2','so-sku-2','Secondary Biscuit Pack','secondary biscuit pack','GOODS',$3,$4,100,60,'1905',$5,$5,$5)`,
    [product2, f.tenant, f.uom, taxId, f.owner.id]
  );
  await db.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.organization]);
  await db.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.supplier]);
  await db.query(
    `UPDATE sv_data.customer SET customer_type='RETAILER', outlet_type='KIRANA', gstin='27AAPFU0939F1ZV', credit_limit=100000 WHERE tenant_id=$1 AND id=$2`,
    [f.tenant, f.customer]
  );
  const retailer2Id = randomUUID();
  await db.query(
    `INSERT INTO sv_data.customer (id, tenant_id, organization_id, branch_id, customer_code, normalized_code, name, normalized_name, customer_type, outlet_type, gstin, credit_limit, credit_period_days, active, archived, owner_user_id, created_by, updated_by)
     VALUES ($1,$2,$3,$4,'RET-MT-2','ret-mt-2','Modern Trade Mart','modern trade mart','RETAILER','MODERN_TRADE','27AAPFU0939F1ZV',50000,15,true,false,$5,$5,$5)`,
    [retailer2Id, f.tenant, f.organization, f.branch, f.owner.id]
  );

  const apiCall = async (method, urlPath, body, actor = f.owner) => {
    const res = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${urlPath}`, {
      method,
      headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };

  assert.equal((await apiCall('POST', '/purchase/direct', {
    idempotencyKey: `so-e2e-stock-${Date.now()}`,
    organizationId: f.organization,
    branchId: f.branch,
    warehouseId: f.warehouse,
    supplierId: f.supplier,
    documentDate: today,
    reference: 'E2E Sales Order stock',
    lines: [
      { productId: f.product, uomId: f.uom, quantity: '40', unitPrice: '30' },
      { productId: product2, uomId: f.uom, quantity: '20', unitPrice: '60' }
    ]
  })).status, 201);

  const territoryRes = await apiCall('POST', '/distribution/territories', {
    organizationId: f.organization, branchId: f.branch, code: 'TER-NORTH', name: 'North Zone'
  });
  assert.equal(territoryRes.status, 201);
  const routeRes = await apiCall('POST', '/distribution/routes', {
    territoryId: territoryRes.json.id, code: 'RT-MON-1', name: 'Monday Bazaar Route', dayOfWeek: 1
  });
  assert.equal(routeRes.status, 201);
  await db.query(`UPDATE sv_data.distribution_route SET assigned_user_id=$3 WHERE tenant_id=$1 AND id=$2`, [f.tenant, routeRes.json.id, f.owner.id]);
  assert.equal((await apiCall('POST', '/distribution/route-stops', { routeId: routeRes.json.id, customerId: f.customer, stopSequence: 1 })).status, 201);
  await db.query(
    `INSERT INTO sv_data.distribution_sales_force_assignment (tenant_id, territory_id, user_id, assignment_role, effective_from, reason, created_by)
     VALUES ($1,$2,$3,'REPRESENTATIVE',$4::date,'QA E2E coverage',$3)`,
    [f.tenant, territoryRes.json.id, f.owner.id, today]
  );

  const schemeRes = await apiCall('POST', '/distribution/schemes', {
    organizationId: f.organization, branchId: f.branch, productId: f.product,
    channel: 'SECONDARY', code: 'RET-TEN-PCT', name: 'Retailer 10% Scheme',
    schemeType: 'PERCENT', discountPercent: '10', minQuantity: '5', budgetAmount: '250.0000',
    startsOn: today, endsOn: nextMonth, priority: 10, exclusive: false, stackable: false
  });
  assert.equal(schemeRes.status, 201);
  await apiCall('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'SUBMIT', reason: 'E2E submit' });
  await apiCall('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'APPROVE', reason: 'E2E approve' }, f.approver);
  await apiCall('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'ACTIVATE', reason: 'E2E activate' }, f.approver);

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fetch('http://127.0.0.1:5173').then((r) => r.ok).catch(() => false)) break;
    if (attempt === 119) throw new Error('Client browser target not ready');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  await page.goto('http://127.0.0.1:5173');
  await page.locator('input[name="email"]').fill(credentials.owner.email);
  await page.locator('input[name="password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Sign in securely/i }).click();
  await page.locator('input[placeholder="000000"]').waitFor();
  await page.locator('input[placeholder="000000"]').fill(totp(credentials.owner.totpSecret));
  await page.getByRole('button', { name: /Verify Code/i }).click();
  await page.getByRole('button', { name: new RegExp(f.tenantName) }).click();
  await page.locator('.rdms-app').waitFor();
  await page.waitForLoadState('networkidle');

  await navigateWorkspace(page, 'Sales Orders');
  await page.waitForLoadState('networkidle');
  const sales = page.locator('.sales-workspace:visible');
  await sales.getByLabel('Sales warehouse', { exact: true }).selectOption(f.warehouse);
  await sales.getByRole('button', { name: 'New draft', exact: true }).click();

  const retailerRegion = sales.getByRole('region', { name: 'Select retailer', exact: true });
  await retailerRegion.waitFor();
  await retailerRegion.getByText('2 authorized retailers').waitFor();

  // Keyboard navigation check in retailer toolbar
  await retailerRegion.getByLabel('Search retailer').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'SELECT');

  // Filter by Outlet type, Territory, Route, Sales representative
  await retailerRegion.getByLabel('Outlet type').selectOption('KIRANA');
  await retailerRegion.getByLabel('Territory').selectOption(territoryRes.json.id);
  await retailerRegion.getByLabel('Route').selectOption(routeRes.json.id);
  await retailerRegion.getByLabel('Sales representative').selectOption(f.owner.id);
  await retailerRegion.getByText('1 authorized retailers').waitFor();
  await verifyLayoutAndCapture(page, 'retailer-selection', '.sales-retailer-table-wrap th');

  await retailerRegion.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await retailerRegion.getByText('2 authorized retailers').waitFor();
  await retailerRegion.getByLabel('Search retailer').fill('QA customer');
  await retailerRegion.getByText('1 authorized retailers').waitFor();
  await retailerRegion.getByRole('button', { name: 'View / Select', exact: true }).click();
  const profile = sales.getByRole('complementary', { name: 'Retailer profile', exact: true });
  await profile.waitFor();
  await profile.locator('dd').filter({ hasText: /^0(\.0+)?$/ }).first().waitFor();
  await profile.getByRole('button', { name: 'Create Sales Order', exact: true }).click();

  await sales.locator('.sales-entry').waitFor();

  // Download CSV and Excel templates
  const [csvDownload] = await Promise.all([
    page.waitForEvent('download'),
    sales.getByRole('button', { name: 'Download CSV template', exact: true }).click()
  ]);
  assert.equal(csvDownload.suggestedFilename(), 'sales-order-import-template.csv');

  const [xlsxDownload] = await Promise.all([
    page.waitForEvent('download'),
    sales.getByRole('button', { name: 'Download Excel template', exact: true }).click()
  ]);
  assert.equal(xlsxDownload.suggestedFilename(), 'sales-order-import-template.xlsx');

  // Upload mixed invalid CSV -> verify preview & Cancel -> upload valid CSV -> Merge -> Bulk + Remove -> Replace XLSX
  const badCsvPath = path.join(tempDir, 'mixed-sales.csv');
  fs.writeFileSync(badCsvPath, 'Product Code,Quantity,UOM\nSO-SKU-1,4,EA\nBAD-CODE,2,EA\n');
  const fileInput = sales.locator('.sales-file-button input[type="file"]');
  await fileInput.setInputFiles(badCsvPath);
  const previewBox = sales.getByRole('region', { name: 'Sales import preview', exact: true });
  await previewBox.getByText('1 valid / 2 rows').waitFor();
  await previewBox.locator('[role="alert"]').first().waitFor();
  await previewBox.getByRole('button', { name: 'Cancel', exact: true }).click();
  await previewBox.waitFor({ state: 'detached' });

  await fileInput.setInputFiles(badCsvPath);
  await previewBox.getByRole('button', { name: 'Merge valid rows', exact: true }).click();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 1);

  // Add second line from Bulk Catalogue and verify individual product removal
  await sales.getByRole('tab', { name: 'Bulk catalogue', exact: true }).click();
  await sales.getByLabel('Quantity for Secondary Biscuit Pack').fill('2');
  await sales.getByRole('button', { name: 'Add selected products', exact: true }).click();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 2);
  await sales.locator('.sales-entry fieldset').nth(1).getByRole('button', { name: 'Remove', exact: true }).click();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 1);

  // Replace with valid XLSX (10 units so RET-TEN-PCT scheme is eligible)
  const validXlsxPath = path.join(tempDir, 'valid-sales.xlsx');
  fs.writeFileSync(
    validXlsxPath,
    buildXlsxBuffer('Sales Order', [
      ['Product Code', 'Quantity', 'UOM', 'Selling Rate', 'Discount', 'Scheme Code'],
      ['SO-SKU-1', '10', 'EA', '', '0', 'RET-TEN-PCT']
    ])
  );
  await fileInput.setInputFiles(validXlsxPath);
  await previewBox.getByText('1 valid / 1 rows').waitFor();
  await previewBox.getByRole('button', { name: 'Replace with valid rows', exact: true }).click();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 1);

  // Authoritative quote + Scheme control (Automatic -> No scheme -> Explicit scheme)
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 531.0000', { exact: true }).waitFor();
  await sales.locator('.sales-quote-summary').getByText(/Subtotal 450\.0000 \| Tax 81\.0000 \| Schemes 1/).waitFor();

  const schemeSelect = sales.locator('.sales-entry fieldset').first().getByLabel('Scheme');
  await schemeSelect.selectOption('NONE');
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 590.0000', { exact: true }).waitFor();
  await sales.locator('.sales-quote-summary').getByText(/Subtotal 500\.0000 \| Tax 90\.0000 \| Schemes 0/).waitFor();

  await schemeSelect.selectOption(schemeRes.json.id);
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 531.0000', { exact: true }).waitFor();

  // Persistent Sales Template lifecycle: Create -> Rename -> Clone -> Archive -> Switch Archived -> Restore & Load -> Archive -> Delete
  const selectTpl = sales.getByLabel('Select template');
  const waitTemplateOption = async (text) => {
    const opt = selectTpl.locator('option', { hasText: text }).first();
    await opt.waitFor({ state: 'attached' });
    return await opt.getAttribute('value');
  };

  page.once('dialog', (d) => d.accept('Weekly Kirana E2E'));
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/sales/templates') && r.request().method() === 'POST'),
    sales.getByRole('button', { name: 'Create template', exact: true }).click()
  ]);
  await waitTemplateOption('Weekly Kirana E2E');

  page.once('dialog', (d) => d.accept('Weekly Kirana Renamed'));
  await Promise.all([
    page.waitForResponse((r) => /\/sales\/templates\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === 'PATCH'),
    sales.getByRole('button', { name: 'Rename', exact: true }).click()
  ]);
  await waitTemplateOption('Weekly Kirana Renamed');

  page.once('dialog', (d) => d.accept('Weekly Kirana Clone'));
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/clone') && r.request().method() === 'POST'),
    sales.getByRole('button', { name: 'Clone', exact: true }).click()
  ]);
  await waitTemplateOption('Weekly Kirana Clone');

  page.once('dialog', (d) => d.accept());
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/archive') && r.request().method() === 'POST'),
    sales.getByRole('button', { name: 'Archive', exact: true }).click()
  ]);
  await sales.getByRole('button', { name: 'Archive', exact: true }).waitFor({ state: 'detached' });

  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/sales/templates?status=ARCHIVED') && r.request().method() === 'GET'),
    sales.getByLabel('Template status').selectOption('ARCHIVED')
  ]);
  const archivedOptVal = await waitTemplateOption('Weekly Kirana Renamed');
  await selectTpl.selectOption(archivedOptVal);
  await sales.getByRole('button', { name: 'Restore', exact: true }).waitFor();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/restore') && r.request().method() === 'POST'),
    sales.getByRole('button', { name: 'Restore', exact: true }).click()
  ]);
  const restoredVal = await waitTemplateOption('Weekly Kirana Renamed');

  page.once('dialog', (d) => d.accept());
  await selectTpl.selectOption(restoredVal);
  await sales.getByRole('button', { name: 'Archive', exact: true }).waitFor();

  page.once('dialog', (d) => d.accept());
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/archive') && r.request().method() === 'POST'),
    sales.getByRole('button', { name: 'Archive', exact: true }).click()
  ]);
  await sales.getByRole('button', { name: 'Archive', exact: true }).waitFor({ state: 'detached' });

  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/sales/templates?status=ARCHIVED') && r.request().method() === 'GET'),
    sales.getByLabel('Template status').selectOption('ARCHIVED')
  ]);
  const delOptVal = await waitTemplateOption('Weekly Kirana Renamed');
  await selectTpl.selectOption(delOptVal);
  await sales.getByRole('button', { name: 'Delete', exact: true }).waitFor();
  page.once('dialog', (d) => d.accept());
  await Promise.all([
    page.waitForResponse((r) => /\/sales\/templates\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === 'DELETE'),
    sales.getByRole('button', { name: 'Delete', exact: true }).click()
  ]);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/sales/templates?status=ACTIVE') && r.request().method() === 'GET'),
    sales.getByLabel('Template status').selectOption('ACTIVE')
  ]);

  // Test 1: Save & Resume Draft (without scheme budget lock) -> PATCH 200
  await schemeSelect.selectOption('NONE');
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 590.0000', { exact: true }).waitFor();
  const createPlainDraftRes = page.waitForResponse((r) => r.url().endsWith('/sales/documents/ORDER') && r.request().method() === 'POST');
  await sales.getByRole('button', { name: 'Save draft', exact: true }).click();
  const createdPlainDraft = await createPlainDraftRes;
  assert.equal(createdPlainDraft.status(), 201);
  const { id: plainOrderId } = await createdPlainDraft.json();

  await sales.locator('.sales-record-workspace').waitFor();
  await sales.getByRole('button', { name: 'Edit draft', exact: true }).click();
  const resumedScheme = sales.locator('.sales-entry fieldset').first().getByLabel('Scheme');
  await resumedScheme.locator(`option[value="${schemeRes.json.id}"]`).waitFor({ state: 'attached' });
  assert.equal(await resumedScheme.inputValue(), 'NONE');
  await sales.locator('.sales-entry fieldset').first().getByLabel('Quantity 1', { exact: true }).fill('8');
  const updateOrderRes = page.waitForResponse((r) => r.url().endsWith(`/sales/documents/ORDER/${plainOrderId}`) && r.request().method() === 'PATCH');
  await sales.getByRole('button', { name: 'Save draft', exact: true }).click();
  assert.equal((await updateOrderRes).status(), 200);

  // Test 2: New Retailer Order with Explicit Scheme -> Save Draft -> Final Order Review -> Place & Confirm Order (INR 531.0000)
  await sales.getByRole('button', { name: 'New draft', exact: true }).click();
  await retailerRegion.waitFor();
  await retailerRegion.getByLabel('Search retailer').fill('QA customer');
  await retailerRegion.getByText('1 authorized retailers').waitFor();
  await retailerRegion.getByRole('button', { name: 'View / Select', exact: true }).click();
  await profile.getByRole('button', { name: 'Create Sales Order', exact: true }).click();
  await sales.locator('.sales-entry').waitFor();
  await sales.locator('.sales-file-button input[type="file"]').setInputFiles(validXlsxPath);
  await previewBox.getByText('1 valid / 1 rows').waitFor();
  await previewBox.getByRole('button', { name: 'Replace with valid rows', exact: true }).click();
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 531.0000', { exact: true }).waitFor();
  await sales.locator('.sales-entry fieldset').first().getByLabel('Scheme').selectOption(schemeRes.json.id);
  await sales.getByRole('button', { name: 'Calculate total', exact: true }).click();
  await sales.getByText('INR 531.0000', { exact: true }).waitFor();

  await verifyLayoutAndCapture(page, 'sales-entry', null);
  const createOrderRes = page.waitForResponse((r) => r.url().endsWith('/sales/documents/ORDER') && r.request().method() === 'POST');
  await sales.getByRole('button', { name: 'Save draft', exact: true }).click();
  const createdOrder = await createOrderRes;
  assert.equal(createdOrder.status(), 201);
  const { id: orderId } = await createdOrder.json();

  await sales.locator('.sales-record-workspace').waitFor();

  const submitRes = page.waitForResponse((r) => r.url().includes('/actions/SUBMIT') && r.request().method() === 'POST');
  await sales.getByRole('button', { name: 'SUBMIT', exact: true }).click();
  assert.equal((await submitRes).status(), 201);
  await sales.locator('.sales-record-workspace').getByText('PENDING APPROVAL').waitFor();

  const submittedDetail = await (await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/ORDER/${orderId}`, { headers: { Cookie: f.owner.cookie } })).json();
  assert.equal(submittedDetail.status, 'PENDING_APPROVAL');

  // Maker-Checker Separation of Duties: Sign in as independent approver (f.approver) via real Better Auth + TOTP MFA to approve & confirm
  const approverContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const approverPage = await approverContext.newPage();
  approverPage.on('pageerror', (e) => errors.push(e.message));
  await approverPage.goto('http://127.0.0.1:5173');
  await approverPage.locator('input[name="email"]').fill(f.approver.email);
  await approverPage.locator('input[name="password"]').fill(credentials.password);
  await approverPage.getByRole('button', { name: /Sign in securely/i }).click();
  await approverPage.locator('input[placeholder="000000"]').waitFor();
  await approverPage.locator('input[placeholder="000000"]').fill(totp(f.approver.totpSecret));
  await approverPage.getByRole('button', { name: /Verify Code/i }).click();
  await approverPage.getByRole('button', { name: new RegExp(f.tenantName) }).click();
  await approverPage.locator('.rdms-app').waitFor();
  await approverPage.waitForLoadState('networkidle');

  await navigateWorkspace(approverPage, 'Sales Orders');
  await approverPage.waitForLoadState('networkidle');
  const approverSales = approverPage.locator('.sales-workspace:visible');
  await approverSales.getByLabel('Sales warehouse', { exact: true }).selectOption(f.warehouse);
  await approverSales.getByRole('button', { name: submittedDetail.number, exact: true }).first().click();
  const approverRecord = approverPage.locator('.sales-record-workspace:visible');
  await approverRecord.waitFor();

  const approveRes = approverPage.waitForResponse((r) => r.url().includes('/actions/APPROVE') && r.request().method() === 'POST');
  await approverRecord.getByRole('button', { name: 'APPROVE', exact: true }).click();
  assert.equal((await approveRes).status(), 201);

  await approverRecord.getByRole('button', { name: 'CONFIRM', exact: true }).waitFor();
  const confirmRes = approverPage.waitForResponse((r) => r.url().includes('/actions/CONFIRM') && r.request().method() === 'POST');
  await approverRecord.getByRole('button', { name: 'CONFIRM', exact: true }).click();
  assert.equal((await confirmRes).status(), 201);
  await approverRecord.getByText('CONFIRMED').waitFor();
  await verifyLayoutAndCapture(approverPage, 'order-confirmed', null);
  await approverContext.close();

  const detail = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/ORDER/${orderId}`, { headers: { Cookie: f.owner.cookie } });
  assert.equal(detail.status, 200);
  const doc = await detail.json();
  assert.equal(doc.status, 'CONFIRMED');
  assert.equal(Number(doc.total), 531);

  assert.deepEqual(errors, []);
  fs.writeFileSync(
    path.join(out, 'results.json'),
    JSON.stringify({ passed: true, orderId, status: doc.status, total: doc.total, viewports: VIEWPORTS.map(([w, h]) => `${w}x${h}`), errors }, null, 2)
  );
  console.info('PASS: full Sales Order UI E2E (retailer filters, CSV/XLSX import, templates lifecycle, scheme control, draft resume & order confirmation across 6 viewports)');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
  await browser?.close();
  web.kill();
  await db.end();
  await auth.pool?.end();
  await stopApi(api);
}
