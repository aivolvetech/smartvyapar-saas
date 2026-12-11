import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
export async function verifySalesBrowser({ baseUrl, f, stock }) {
  const require = createRequire(import.meta.url),
    { chromium } = require(path.join(process.env.PLAYWRIGHT_DIR, 'node_modules/playwright'));
  const screenshots = path.resolve(process.env.SCREENSHOT_DIR);
  mkdirSync(screenshots, { recursive: true });
  const client = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js', '--strictPort'], {
    cwd: 'apps/client-web',
    env: {
      ...process.env,
      VITE_AUTH_PROVIDER: 'better_auth',
      VITE_BETTER_AUTH_URL: baseUrl,
      VITE_API_URL: baseUrl + '/v1'
    },
    stdio: 'ignore'
  });
  let browser;
  try {
    for (let i = 0; i < 80; i++) {
      if (
        await fetch('http://127.0.0.1:5173')
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await delay(100);
    }
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      headless: true
    });
    const errors = [];
    const open = async (actor) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const eq = actor.cookie.indexOf('=');
      await context.addCookies([
        {
          name: actor.cookie.slice(0, eq),
          value: actor.cookie.slice(eq + 1),
          url: 'http://127.0.0.1:5173'
        }
      ]);
      const page = await context.newPage();
      page.on('response', (r) => {
        if (r.status() >= 400) console.info('Browser HTTP', r.status(), new URL(r.url()).pathname);
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('http://127.0.0.1:5173');
      await page.getByRole('button', { name: new RegExp(f.tenantName) }).click({ timeout: 20000 });
      return page;
    };
    const page = await open(f.owner);
    const nav = async (p, name) =>
      p.getByRole('button', { name, exact: true }).first().click({ timeout: 20000 });
    await nav(page, 'Purchase Invoices');
    await page
      .getByLabel('Purchase warehouse', { exact: true })
      .filter({ visible: true })
      .selectOption({ label: 'QA warehouse' });
    await page.getByRole('button', { name: 'Direct purchase', exact: true }).click();
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: 'Post direct purchase' }) });
    await form.getByLabel('Supplier', { exact: true }).selectOption({ label: 'QA supplier' });
    await form.getByLabel('Supplier invoice reference').fill('M104 browser purchase');
    await form.getByLabel('Product', { exact: true }).selectOption({ label: 'QA-P · QA product' });
    await form.getByLabel('Quantity', { exact: true }).fill('2');
    await form.getByLabel('Unit price', { exact: true }).fill('5');
    const purchased = page.waitForResponse(
      (r) => r.url().endsWith('/purchase/direct') && r.request().method() === 'POST'
    );
    await form.getByRole('button', { name: 'Post direct purchase' }).click();
    assert.equal((await purchased).status(), 201);
    assert.equal((await stock()).physical, 67);
    await page.screenshot({ path: path.join(screenshots, 'm10-4-purchase.png') });
    await nav(page, 'POS Billing');
    let workspace = page.locator('.sales-workspace').filter({ visible: true });
    await workspace.getByLabel('Sales warehouse').selectOption({ label: 'QA warehouse' });
    await workspace
      .getByLabel('POS register', { exact: true })
      .selectOption({ label: 'QA register' });
    await workspace.getByLabel('Opening cash').fill('0');
    await workspace.getByRole('button', { name: 'Open session', exact: true }).click();
    await workspace
      .getByLabel('POS active session')
      .locator('option')
      .filter({ hasText: 'QA register' })
      .waitFor({ state: 'attached' });
    await workspace.locator('.sales-product-grid button').filter({ hasText: 'QA product' }).click();
    await workspace.getByLabel('Sales customer').selectOption({ label: 'QA customer' });
    await workspace.getByLabel('Cash amount', { exact: true }).fill('10');
    await workspace.getByLabel('Cash tendered').fill('10');
    await workspace.getByRole('button', { name: 'Calculate total' }).click();
    await workspace.getByText('INR 10.0000', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(screenshots, 'm10-4-pos.png'), fullPage: true });
    const checked = page.waitForResponse((r) => r.url().endsWith('/sales/pos/checkout'));
    await workspace.getByRole('button', { name: 'Confirm checkout' }).click();
    const response = await checked;
    assert.equal(response.status(), 201, await response.text());
    assert.equal((await stock()).physical, 66);
    await workspace.getByRole('button', { name: 'Print preview / PDF' }).click();
    await page.locator('.sales-print-sheet').waitFor();
    for (const paper of ['A4', '80mm', '58mm']) {
      await page.getByLabel('Paper').selectOption(paper);
      const filename = paper === 'A4' ? 'm10-4-invoice-a4.pdf' : `m10-4-receipt-${paper}.pdf`;
      await page.pdf({
        path: path.join(screenshots, filename),
        preferCSSPageSize: true,
        printBackground: true
      });
      assert.match(await page.locator('.sales-print-sheet').innerText(), /Tax invoice/);
      assert.match(await page.locator('.sales-print-sheet').innerText(), /INR 10\.0000/);
    }
    await page.getByRole('button', { name: 'Close preview' }).click();
    await workspace.getByRole('button', { name: 'Create return', exact: true }).click();
    await workspace.getByLabel('Action reason').fill('Browser acceptance return');
    await workspace.getByLabel('QA product quantity').fill('1');
    const returned = page.waitForResponse((r) => r.url().endsWith('/derive/RETURN'));
    await workspace.getByRole('button', { name: 'Save selected quantities' }).click();
    assert.equal((await returned).status(), 201);
    await workspace.getByRole('button', { name: 'SUBMIT', exact: true }).click();
    await workspace.locator('.sales-detail h3').filter({ hasText: 'PENDING_APPROVAL' }).waitFor();
    const number = (await workspace.locator('.sales-detail h3').innerText()).split(' · ')[0];
    const approver = await open(f.approver);
    await nav(approver, 'Sales Returns');
    const aw = approver.locator('.sales-workspace').filter({ visible: true });
    await aw.getByLabel('Sales warehouse').selectOption({ label: 'QA warehouse' });
    await aw.getByRole('button', { name: number, exact: true }).click();
    await aw.getByRole('button', { name: 'APPROVE', exact: true }).click();
    await aw.getByRole('button', { name: 'Post document', exact: true }).click();
    await aw.locator('.sales-detail h3').filter({ hasText: 'POSTED' }).waitFor();
    assert.equal((await stock()).physical, 67);
    await aw.getByRole('button', { name: 'Print preview / PDF' }).click();
    await approver.locator('.sales-print-sheet').waitFor();
    await approver.screenshot({ path: path.join(screenshots, 'm10-4-return-print.png') });
    await approver.pdf({
      path: path.join(screenshots, 'm10-4-return.pdf'),
      format: 'A4',
      printBackground: true
    });
    await approver.getByRole('button', { name: 'Close preview' }).click();
    const apiCall = async (endpoint, body) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${endpoint}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Cookie: f.owner.cookie,
          Origin: 'http://127.0.0.1:5173',
          'Content-Type': 'application/json'
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const payload = await response.json();
      assert.ok(response.ok, `${endpoint}: ${response.status} ${JSON.stringify(payload)}`);
      return payload;
    };
    const long = await apiCall('/sales/documents/INVOICE', {
      idempotencyKey: `browser-long-${crypto.randomUUID()}`,
      organizationId: f.organization,
      branchId: f.branch,
      warehouseId: f.warehouse,
      customerId: f.customer,
      documentDate: new Date().toISOString().slice(0, 10),
      placeOfSupply: '27',
      lines: Array.from({ length: 42 }, () => ({
        productId: f.product,
        uomId: f.uom,
        quantity: '1'
      }))
    });
    const draftLong = await apiCall(`/sales/documents/INVOICE/${long.id}`);
    await apiCall(`/sales/documents/INVOICE/${long.id}/post`, {
      version: draftLong.version,
      payments: [{ method: 'CASH', amount: '420' }]
    });
    const postedLong = await apiCall(`/sales/documents/INVOICE/${long.id}`);
    await nav(page, 'Sales Invoices');
    const invoices = page.locator('.sales-workspace').filter({ visible: true });
    await invoices.getByLabel('Sales warehouse').selectOption({ label: 'QA warehouse' });
    await invoices.getByRole('button', { name: postedLong.number, exact: true }).click();
    await invoices.getByRole('button', { name: 'Print preview / PDF' }).click();
    await page.locator('.sales-print-sheet tr').nth(42).waitFor();
    await page.pdf({
      path: path.join(screenshots, 'm10-4-long-invoice.pdf'),
      preferCSSPageSize: true,
      printBackground: true
    });
    await page.getByRole('button', { name: 'Close preview' }).click();
    await approver.screenshot({
      path: path.join(screenshots, 'm10-4-sales-desktop.png'),
      fullPage: true
    });
    await approver.setViewportSize({ width: 390, height: 844 });
    await approver.getByRole('button', { name: 'Toggle navigation', exact: true }).click();
    await approver.screenshot({
      path: path.join(screenshots, 'm10-4-sales-mobile.png'),
      fullPage: true
    });
    await approver.getByRole('button', { name: 'Use modern workspace' }).click();
    await approver.getByRole('button', { name: 'Dark theme' }).click();
    await approver.screenshot({
      path: path.join(screenshots, 'm10-4-sales-mobile-modern-dark.png'),
      fullPage: true
    });
    await approver.setViewportSize({ width: 1440, height: 1000 });
    await approver.screenshot({
      path: path.join(screenshots, 'm10-4-sales-desktop-modern-dark.png'),
      fullPage: true
    });
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error('Sales browser:', error.message);
    if (browser) {
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const [i, p] of pages.entries()) {
        await p.screenshot({ path: path.join(screenshots, `m10-4-failure-${i}.png`) });
        console.info((await p.locator('body').innerText()).slice(-7000));
      }
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    if (client.exitCode === null) {
      const stopped = once(client, 'exit');
      client.kill();
      await stopped;
    }
  }
}
