import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const evidence = 'docs/qa/evidence/v3-release-blockers';
mkdirSync(evidence, { recursive: true });
const base = 'http://127.0.0.1:5196';
const preferences = { theme: 'light', density: 'comfortable', open_tabs_json: [] };
const product = (id, barcode) => ({
  id: `product-${id}`, tenant_id: 'audit', product_code: `QA-${id}`, name: `Synthetic product ${id}`,
  primary_barcode: barcode, barcodes: [{ barcode, active: true }], active: true, archived: false,
  product_type: 'GOODS', base_uom_id: 'uom-1', base_uom_code: 'PCS', default_sales_uom_id: 'uom-1',
  default_purchase_uom_id: 'uom-1', selling_price: '10.0000', purchase_price: '8.0000',
  custom_data_json: {}, product_uoms: []
});
const products = [product(1, '000123'), product(2, '000456')];
const org = { id: 'org-1', code: 'QA', name: 'Synthetic QA organization', active: true };
const branch = { id: 'branch-1', organization_id: 'org-1', code: 'QA-B', name: 'QA branch', active: true };
const warehouse = { id: 'warehouse-1', organization_id: 'org-1', branch_id: 'branch-1', code: 'QA-W', name: 'QA warehouse', active: true };
const results = { baseline: 'e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212', environment: 'Local Chromium with intercepted synthetic APIs; no authenticated tenant or persistence', started: new Date().toISOString(), browser: '', scenarios: [], raceIterations: 0, incorrectAdditions: 0, pageErrors: [] };
const server = await createServer({ configFile: false, root: process.cwd(), publicDir: 'apps/client-web/public', plugins: [react()], server: { host: '127.0.0.1', port: 5196, strictPort: true, hmr: false, watch: { ignored: ['**/docs/qa/evidence/**'] } } });
let browser;
let page;

async function run(name, fn) {
  try { const detail = await fn(); results.scenarios.push({ name, status: 'PASS', ...detail }); }
  catch (error) { results.scenarios.push({ name, status: 'FAIL', error: String(error).slice(0, 600) }); }
}
async function reset(query = '') {
  preferences.open_tabs_json = [];
  await page.goto(`${base}/tests/ux-audit/workspace.html${query}`);
  await page.locator('.rdms-app').waitFor();
  await page.waitForLoadState('networkidle');
}
async function navigate(label) {
  await page.getByRole('textbox', { name: 'Global search', exact: true }).fill(label);
  await page.locator('.rdms-search-results').getByRole('button', { name: label, exact: true }).click();
}
async function sales(label = 'Sales Orders') {
  await reset();
  await navigate(label);
  await page.locator('.sales-workspace:visible').getByRole('button', { name: label === 'POS Billing' ? 'New cart' : 'New draft', exact: true }).click();
  return page.locator('.sales-entry').getByLabel('Search products / barcode', { exact: true });
}
async function scan(input, barcode) {
  await input.fill(barcode);
  const response = page.waitForResponse((r) => r.url().includes(`/barcode/${encodeURIComponent(barcode)}`));
  await input.press('Enter');
  await response;
  await page.waitForTimeout(30);
}
const lineNames = async () => (await page.locator('.sales-entry fieldset legend').allTextContents()).filter((name) => /^\d+\./.test(name));

try {
  await server.listen();
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  results.browser = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base && !url.pathname.startsWith('/v1/')) return route.continue();
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return route.abort();
    const path = url.pathname;
    const body = request.postDataJSON();
    let status = 200;
    let data = [];
    if (path.endsWith('/organizations')) data = [org];
    else if (path.endsWith('/branches')) data = [branch];
    else if (path.endsWith('/warehouses')) data = [warehouse];
    else if (path.endsWith('/branding')) data = { primary_color: '#665084', default_theme: 'light', default_density: 'comfortable' };
    else if (path.endsWith('/preferences')) { if (body?.openTabsJson) preferences.open_tabs_json = body.openTabsJson; data = preferences; }
    else if (path.endsWith('/products') && request.method() === 'GET') { const q = (url.searchParams.get('search') || '').toLowerCase(); const items = products.filter((p) => `${p.name} ${p.product_code} ${p.primary_barcode}`.toLowerCase().includes(q)); data = { items, total: items.length, hasMore: false }; }
    else if (/\/products\/product-[12]$/.test(path)) data = products.find((p) => path.endsWith(p.id));
    else if (path.includes('/barcode/')) {
      const code = decodeURIComponent(path.split('/barcode/')[1] || '');
      if (code === '000123') { await new Promise((r) => setTimeout(r, 70)); data = products[0]; }
      else if (code === '000456') { await new Promise((r) => setTimeout(r, 15)); data = products[1]; }
      else if (code === 'SLOW-VALID') { await new Promise((r) => setTimeout(r, 250)); data = products[0]; }
      else if (code === 'DUPLICATE-MAPPING') { status = 409; data = { message: 'Ambiguous barcode mapping' }; }
      else if (code === 'API-FAILURE') { status = 503; data = { message: 'Synthetic lookup outage' }; }
      else { status = 404; data = { message: `No active product found for barcode ${code}` }; }
    }
    else if (path.endsWith('/customers') && request.method() === 'GET') data = { items: [], total: 0, hasMore: false };
    else if (path.endsWith('/suppliers') && request.method() === 'GET') data = { items: [{ id: 'supplier-1', name: 'Synthetic supplier', supplier_code: 'QA-S' }], total: 1, hasMore: false };
    else if (path.endsWith('/metadata')) data = { object: { id: 'qa-object', api_name: 'product', label: 'Product' }, fields: [], recordTypes: [], layouts: [] };
    else if (path.endsWith('/units')) data = [{ id: 'uom-1', code: 'PCS', name: 'Pieces', active: true, unit_category: 'COUNT', decimal_precision: 0 }];
    else if (path.endsWith('/sales/dashboard')) data = { items: [] };
    else if (path.includes('/sales/documents') || path.includes('/purchase/documents')) data = { items: [], total: 0, hasMore: false };
    else if (path.endsWith('/sales/quote')) { await new Promise((r) => setTimeout(r, 100)); data = { currency: 'INR', total: '10.00', lines: [] }; }
    else if (path.endsWith('/health')) data = { status: 'ok' };
    else if (request.method() !== 'GET') { status = 503; data = { message: 'Synthetic fixture never saves or posts business data' }; }
    else if (/\/workspace\/(apps|dashboards)$|\/customization\/(tabs|objects)$|\/profiles$|\/notifications$|\/approvals|\/tasks|\/users$|\/categories$|\/brands$|\/tax-rates$|\/price-books$|\/locations$|\/batches$/.test(path)) data = [];
    else { status = 403; data = { message: 'Fixture endpoint unavailable' }; }
    await route.fulfill({ status, json: data });
  });
  page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (error) => results.pageErrors.push(error.message));

  await run('100 unknown barcode plus immediate Enter iterations', async () => {
    const input = await sales();
    await page.locator('.sales-product-grid button').first().waitFor();
    for (let i = 0; i < 100; i++) {
      const code = `UNKNOWN-${String(i).padStart(3, '0')}`;
      await scan(input, code);
      results.raceIterations++;
      if ((await lineNames()).length !== 0) results.incorrectAdditions++;
    }
    assert.equal(results.incorrectAdditions, 0);
    await input.fill('UNKNOWN-FINAL');
    await input.press('Enter');
    await page.getByRole('status').filter({ hasText: 'Product not found for barcode UNKNOWN-FINAL' }).waitFor();
    await page.screenshot({ path: `${evidence}/after-unknown-barcode.png` });
    return { iterations: 100, incorrectAdditions: 0 };
  });
  await run('known leading-zero barcode and intentional repeat', async () => {
    const input = await sales();
    await scan(input, '000123');
    assert.equal((await lineNames()).length, 1);
    await input.press('Enter');
    await page.waitForTimeout(120);
    assert.equal((await lineNames()).length, 2);
    return { lines: await lineNames() };
  });
  await run('unknown after valid barcode preserves only valid line', async () => {
    const input = await sales();
    await scan(input, '000123');
    await scan(input, 'UNKNOWN-AFTER-VALID');
    assert.equal((await lineNames()).length, 1);
    return { lines: await lineNames() };
  });
  await run('valid after unknown barcode adds only the valid product', async () => {
    const input = await sales();
    await scan(input, 'UNKNOWN-BEFORE-VALID');
    await scan(input, '000456');
    assert.deepEqual(await lineNames(), ['1. Synthetic product 2']);
    return { lines: await lineNames() };
  });
  await run('out-of-order responses ignore stale first scan', async () => {
    const input = await sales();
    await input.fill('000123');
    const slow = page.waitForResponse((r) => r.url().includes('/barcode/000123'));
    await input.press('Enter');
    await input.fill('000456');
    const fast = page.waitForResponse((r) => r.url().includes('/barcode/000456'));
    await input.press('Enter');
    await fast; await slow; await page.waitForTimeout(30);
    assert.deepEqual(await lineNames(), ['1. Synthetic product 2']);
    return { lines: await lineNames() };
  });
  await run('slow network and repeated Enter while pending add once', async () => {
    const input = await sales();
    await input.fill('SLOW-VALID');
    const response = page.waitForResponse((r) => r.url().includes('/barcode/SLOW-VALID'));
    await input.press('Enter'); await input.press('Enter'); await input.press('Enter');
    await response; await page.waitForTimeout(30);
    assert.equal((await lineNames()).length, 1);
    return { lines: await lineNames() };
  });
  await run('API failure, duplicate mapping and empty input never add', async () => {
    const input = await sales();
    await scan(input, 'API-FAILURE');
    await scan(input, 'DUPLICATE-MAPPING');
    await input.fill(''); await input.press('Enter');
    assert.equal((await lineNames()).length, 0);
    return { lines: 0 };
  });
  await run('manual product selection still works', async () => {
    await sales();
    await page.locator('.sales-product-grid button').first().waitFor();
    await page.locator('.sales-product-grid button').first().click();
    assert.deepEqual(await lineNames(), ['1. Synthetic product 1']);
    return { lines: await lineNames() };
  });
  await run('invoice entry and scanner-style keyboard input preserve line fields', async () => {
    const input = await sales('Sales Invoices');
    await input.focus();
    await page.keyboard.type('000123', { delay: 0 });
    const response = page.waitForResponse((r) => r.url().includes('/barcode/000123'));
    await page.keyboard.press('Enter');
    await response; await page.waitForTimeout(30);
    assert.deepEqual(await lineNames(), ['1. Synthetic product 1']);
    assert.equal(await page.locator('.sales-entry fieldset').first().getByRole('combobox', { name: 'Unit' }).inputValue(), 'uom-1');
    await scan(input, 'UNKNOWN-INVOICE');
    assert.equal((await lineNames()).length, 1);
    return { lines: await lineNames(), inputMethod: 'keyboard events at scanner speed' };
  });
  await run('POS scanner and mobile viewport', async () => {
    await page.setViewportSize({ width: 360, height: 800 });
    const input = await sales('POS Billing');
    await scan(input, 'UNKNOWN-MOBILE');
    assert.equal((await lineNames()).length, 0);
    await scan(input, '000123');
    assert.equal((await lineNames()).length, 1);
    await page.screenshot({ path: `${evidence}/after-mobile-pos.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    return { lines: await lineNames() };
  });
  await run('purchase barcode lookup never uses stale response', async () => {
    await reset(); await navigate('Purchase Orders');
    await page.getByRole('button', { name: 'New purchase order', exact: true }).click();
    const input = page.getByLabel('Scan or enter barcode', { exact: true });
    await input.fill('000123');
    const slow = page.waitForResponse((r) => r.url().includes('/barcode/000123'));
    await input.press('Enter');
    await input.fill('000456');
    const fast = page.waitForResponse((r) => r.url().includes('/barcode/000456'));
    await input.press('Enter');
    await fast; await slow; await page.waitForTimeout(30);
    assert.equal(await page.getByRole('combobox', { name: 'Product', exact: true }).inputValue(), 'product-2');
    return { selected: 'product-2' };
  });
  await run('purchase unknown immediate Enter then valid barcode', async () => {
    await reset(); await navigate('Purchase Orders');
    await page.getByRole('button', { name: 'New purchase order', exact: true }).click();
    const input = page.getByLabel('Scan or enter barcode', { exact: true });
    await scan(input, 'UNKNOWN-PURCHASE');
    assert.equal(await page.getByRole('combobox', { name: 'Product', exact: true }).inputValue(), '');
    await page.getByRole('status').filter({ hasText: 'Product not found for barcode UNKNOWN-PURCHASE' }).waitFor();
    await scan(input, '000456');
    assert.equal(await page.getByRole('combobox', { name: 'Product', exact: true }).inputValue(), 'product-2');
    return { selected: 'product-2' };
  });
  await run('unsaved sales and purchase tabs retain drafts on canceled close', async () => {
    const input = await sales();
    await scan(input, '000123');
    await page.getByLabel('Quantity 1', { exact: true }).fill('7');
    let dialogs = 0;
    let discard = false;
    page.on('dialog', async (dialog) => { dialogs++; if (discard) await dialog.accept(); else await dialog.dismiss(); });
    await page.getByRole('button', { name: 'Close Sales Orders', exact: true }).click();
    assert.equal(await page.locator('.sales-entry').count(), 1);
    assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
    discard = true;
    await page.getByRole('button', { name: 'Close Sales Orders', exact: true }).click();
    discard = false;
    await reset(); await navigate('Purchase Orders');
    await page.getByRole('button', { name: 'New purchase order', exact: true }).click();
    await page.getByLabel('Remarks', { exact: true }).fill('Synthetic unsaved draft');
    await page.getByRole('button', { name: 'Close Purchase Orders', exact: true }).click();
    assert.equal(await page.getByLabel('Remarks', { exact: true }).inputValue(), 'Synthetic unsaved draft');
    discard = true;
    await page.getByRole('button', { name: 'Close Purchase Orders', exact: true }).click();
    page.removeAllListeners('dialog');
    assert.equal(dialogs, 4);
    return { dialogs };
  });
  await run('mobile context and Setup menus stay inside viewport', async () => {
    await reset();
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [label, selector] of [['Workspace context', '.rdms-context-panel'], ['Open Setup', '.enterprise-menu-panel']]) {
        await page.getByRole('button', { name: label, exact: true }).click();
        const bounds = await page.locator(selector).filter({ visible: true }).last().boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, `${label} clipped at ${width}`);
        if (width === 360) await page.screenshot({ path: `${evidence}/after-${label === 'Open Setup' ? 'setup' : 'context'}-360.png` });
        await page.keyboard.press('Escape');
      }
    }
    return { widths: [390, 360] };
  });
  await run('Universal Search contains focus and returns to trigger', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await reset();
    const trigger = page.locator('.rdms-search > button');
    await trigger.focus(); await page.keyboard.press('Alt+k');
    const dialog = page.getByRole('dialog', { name: 'Universal Workspace Search' });
    await dialog.waitFor();
    await page.keyboard.press('Tab'); await page.keyboard.press('Escape');
    assert.equal(await dialog.count(), 0);
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await trigger.click(); await dialog.waitFor();
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true);
    await page.screenshot({ path: `${evidence}/after-universal-search.png` });
    return { focusContained: true, escapeRestored: true };
  });
  await run('document-level quote edits hide and reject stale preview', async () => {
    const input = await sales(); await scan(input, '000123');
    await page.getByRole('button', { name: 'Calculate total', exact: true }).click();
    await page.getByLabel('Document discount', { exact: true }).fill('2');
    await page.waitForTimeout(160);
    assert.equal(await page.locator('.sales-actions strong').innerText(), '');
    await page.getByRole('button', { name: 'Calculate total', exact: true }).click();
    await page.getByText('INR 10.00', { exact: true }).waitFor();
    await page.getByLabel('Freight', { exact: true }).fill('3');
    assert.equal(await page.locator('.sales-actions strong').innerText(), '');
    return { stalePreviewVisible: false };
  });
  await run('pinned Dashboard survives 20-tab pressure', async () => {
    await reset();
    const routes = ['Products', 'Product Categories', 'Brands', 'Units of Measure', 'Customers', 'Suppliers', 'Price Lists', 'Tax Configuration', 'Sales Dashboard', 'Sales Orders', 'Sales Invoices', 'POS Billing', 'Purchase Dashboard', 'Purchase Orders', 'Goods Receipts', 'Purchase Invoices', 'Stock Overview', 'Stock Ledger', 'Stock Adjustments', 'Stock Transfers', 'Warehouse Management', 'Business Reports'];
    for (const label of routes) await navigate(label);
    assert.ok(preferences.open_tabs_json.some((tab) => tab.id === 'mod:dashboard' && tab.pinned));
    assert.ok(preferences.open_tabs_json.length <= 20);
    return { tabs: preferences.open_tabs_json.length, dashboardPinned: true };
  });
  await run('dirty sales draft survives 20-tab pressure', async () => {
    const input = await sales();
    await scan(input, '000123');
    await page.getByLabel('Quantity 1', { exact: true }).fill('9');
    const routes = ['Products', 'Product Categories', 'Brands', 'Units of Measure', 'Customers', 'Suppliers', 'Price Lists', 'Tax Configuration', 'Sales Dashboard', 'Sales Invoices', 'POS Billing', 'Purchase Dashboard', 'Purchase Orders', 'Goods Receipts', 'Purchase Invoices', 'Stock Overview', 'Stock Ledger', 'Stock Adjustments', 'Stock Transfers', 'Warehouse Management', 'Business Reports'];
    for (const label of routes) await navigate(label);
    assert.ok(preferences.open_tabs_json.some((tab) => tab.id === 'mod:sales-orders'));
    assert.ok(preferences.open_tabs_json.some((tab) => tab.id === 'mod:dashboard' && tab.pinned));
    assert.ok(preferences.open_tabs_json.length <= 20);
    return { tabs: preferences.open_tabs_json.length, dirtySalesRetained: true };
  });
  assert.equal(results.pageErrors.length, 0);
} finally {
  results.finished = new Date().toISOString();
  results.status = results.scenarios.every((item) => item.status === 'PASS') && results.pageErrors.length === 0 ? 'PASS' : 'FAIL';
  writeFileSync(`${evidence}/release-results.json`, JSON.stringify(results, null, 2));
  await browser?.close();
  await server.close();
}
console.info(JSON.stringify({ status: results.status, scenarios: results.scenarios.length, failed: results.scenarios.filter((item) => item.status === 'FAIL'), raceIterations: results.raceIterations, incorrectAdditions: results.incorrectAdditions }));
if (results.status !== 'PASS') process.exitCode = 1;
