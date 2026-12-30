import { navigateWorkspace } from './helpers/workspace-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture, startApi, stopApi, baseUrl, localQa } from './helpers/sales-fixture.mjs';

assert.ok(localQa, 'Only the isolated local QA database is permitted');
const out = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/client-portal');
fs.mkdirSync(out, { recursive: true });
function totp(secret) {
  const bits = [...secret.toUpperCase()].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac('sha1', key).update(counter).digest(), offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const api = await startApi();
const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
const db = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
let credentials, browser;
const web = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { cwd: 'apps/client-web', env: { ...process.env, VITE_API_URL: `${baseUrl}/v1`, VITE_BETTER_AUTH_URL: baseUrl, VITE_AUTH_PROVIDER: 'better_auth' }, stdio: 'ignore' });
try {
  const f = await fixture(db, auth, c => { credentials = c; });
  await db.query(
    `INSERT INTO sv_data.product_barcode (tenant_id, product_id, uom_id, barcode, normalized_barcode, is_primary)
     VALUES ($1, $2, $3, '000123', '000123', true)`,
    [f.tenant, f.product, f.uom]
  );
  await db.query(
    `UPDATE sv_data.product SET primary_barcode = '000123' WHERE tenant_id = $1 AND id = $2`,
    [f.tenant, f.product]
  );
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fetch('http://127.0.0.1:5173').then(r => r.ok).catch(() => false)) break;
    if (attempt === 119) throw new Error('Client browser target not ready');
    await new Promise(resolve => setTimeout(resolve, 500));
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
  const capture = async name => {
    for (const [width, height] of [[1366,768],[1920,1080],[390,844]]) {
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: false });
    }
    await page.setViewportSize({ width:1366,height:768 });
  };
  await capture('dashboard');
  await navigateWorkspace(page, 'Products');
  await page.waitForLoadState('networkidle');
  await page.getByPlaceholder('Search products…').fill('QA');
  await page.getByText(/QA product/).first().waitFor();
  await capture('products');
  await navigateWorkspace(page, 'Sales Orders');
  await page.waitForLoadState('networkidle');
  const sales = page.locator('.sales-workspace:visible');
  await sales.getByLabel('Sales warehouse', { exact:true }).selectOption(f.warehouse);
  await sales.getByRole('button', { name: 'New draft', exact:true }).click();
  await sales.getByLabel('Sales customer').selectOption(f.customer);
  await sales.locator('.sales-product-grid button').filter({ hasText:'QA product' }).click();
  await sales.getByLabel('Quantity 1', { exact:true }).fill('2');
  const quote = page.waitForResponse(r => r.url().endsWith('/sales/quote') && r.request().method()==='POST');
  await sales.getByRole('button', { name:'Calculate total', exact:true }).click();
  assert.equal((await quote).status(), 201);
  await sales.getByText('INR 20.0000', { exact:true }).waitFor();
  await capture('sales-order');
  const created = page.waitForResponse(r => r.url().endsWith('/sales/documents/ORDER') && r.request().method()==='POST');
  await sales.getByRole('button', { name:'Save draft', exact:true }).click();
  const response = await created; assert.equal(response.status(),201); const { id } = await response.json();
  const detail = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/ORDER/${id}`, { headers: { Cookie:f.owner.cookie } });
  assert.equal(detail.status,200); const doc=await detail.json();
  assert.equal(doc.status,'DRAFT'); assert.equal(Number(doc.total),20); assert.equal(Number(doc.lines[0].quantity),2);
  await capture('saved-order');
  await sales.getByRole('button', { name: 'New draft', exact: true }).click();
  const barcode = sales.getByLabel('Search products / barcode', { exact: true });
  await sales.locator('.sales-product-grid button').filter({ hasText: 'QA product' }).waitFor();
  let incorrectProductAdditions = 0;
  for (let index = 0; index < 100; index++) {
    const unknown = `UNKNOWN-QA-${String(index).padStart(3, '0')}`;
    await barcode.fill(unknown);
    const lookup = page.waitForResponse(r => r.url().includes(`/products/barcode/${unknown}`));
    await barcode.press('Enter');
    assert.equal((await lookup).status(), 404);
    await sales.getByRole('status').filter({ hasText: `Product not found for barcode ${unknown}` }).waitFor();
    if (await sales.locator('.sales-entry fieldset').count()) incorrectProductAdditions++;
  }
  assert.equal(incorrectProductAdditions, 0, '100 unknown immediate-Enter scans must not add a product');
  await capture('unknown-barcode-no-line');
  await barcode.fill('000123');
  const knownLookup = page.waitForResponse(r => r.url().includes('/products/barcode/000123'));
  await barcode.press('Enter');
  assert.equal((await knownLookup).status(), 200);
  await sales.locator('.sales-entry fieldset legend').filter({ hasText: 'QA product' }).waitFor();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 1);
  await barcode.fill('UNKNOWN-AFTER-VALID');
  const laterLookup = page.waitForResponse(r => r.url().includes('/products/barcode/UNKNOWN-AFTER-VALID'));
  await barcode.press('Enter');
  assert.equal((await laterLookup).status(), 404);
  await sales.getByRole('status').filter({ hasText: 'Product not found for barcode UNKNOWN-AFTER-VALID' }).waitFor();
  assert.equal(await sales.locator('.sales-entry fieldset').count(), 1);
  await capture('known-then-unknown-barcode');
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({ authenticatedLogin:true, totpMfa:true, isolatedQaTenant:true, orderStatus:doc.status, orderTotal:doc.total, quantity:doc.lines[0].quantity, scanRaceIterations:100, incorrectProductAdditions, knownBarcodeAdded:true, unknownAfterKnownDidNotAdd:true, errors },null,2));
  console.info('PASS: real sign-in + TOTP, disposable QA order, and 100 authenticated unknown-barcode scans with zero incorrect additions');
} finally {
  await browser?.close(); web.kill(); await db.end(); await auth.pool?.end(); await stopApi(api);
}
