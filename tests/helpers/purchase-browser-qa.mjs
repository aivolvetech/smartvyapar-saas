import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function verifyPurchaseBrowser({
  baseUrl,
  cookie,
  tenantName,
  orderNumber,
  invoiceNumber
}) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(path.join(process.env.PLAYWRIGHT_DIR, 'node_modules/playwright'));
  const screenshotDir = path.resolve(process.env.SCREENSHOT_DIR);
  mkdirSync(screenshotDir, { recursive: true });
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
    const url = 'http://127.0.0.1:5173';
    let ready = false;
    for (let attempt = 0; attempt < 75 && client.exitCode === null; attempt++) {
      ready = await fetch(url)
        .then((response) => response.ok)
        .catch(() => false);
      if (ready) break;
      await sleep(100);
    }
    assert.ok(ready, 'Client portal should start for purchase browser acceptance');
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      headless: true
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const equal = cookie.indexOf('=');
    await context.addCookies([
      { name: cookie.slice(0, equal), value: cookie.slice(equal + 1), url }
    ]);
    const page = await context.newPage();
    page.on('response', (result) => {
      if (result.status() >= 400)
        console.info('Purchase browser HTTP', result.status(), new URL(result.url()).pathname);
    });
    page.on('pageerror', (error) => console.error('Purchase browser page error:', error.message));
    await page.goto(url);
    await page.getByRole('button', { name: new RegExp(tenantName) }).click({ timeout: 20_000 });
    await page
      .getByRole('button', { name: 'Purchase Orders', exact: true })
      .first()
      .click({ timeout: 25_000 });
    await page
      .getByLabel('Purchase warehouse', { exact: true })
      .filter({ visible: true })
      .selectOption({ label: 'QA warehouse' });
    await page
      .getByRole('row')
      .filter({ hasText: orderNumber })
      .getByRole('button', { name: 'View' })
      .click({ timeout: 15_000 });
    await page.getByText('FULLY RECEIVED', { exact: true }).last().waitFor();
    await page.screenshot({ path: path.join(screenshotDir, 'm10-3-purchase-order.png') });

    await page.getByRole('button', { name: 'Purchase Invoices', exact: true }).first().click();
    await page
      .getByLabel('Purchase warehouse', { exact: true })
      .filter({ visible: true })
      .selectOption({ label: 'QA warehouse' });
    await page
      .getByRole('row')
      .filter({ hasText: invoiceNumber })
      .getByRole('button', { name: 'View' })
      .click();
    await page
      .getByText('INR 500.0000', { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    await page.screenshot({ path: path.join(screenshotDir, 'm10-3-purchase-invoice.png') });

    await page.getByRole('button', { name: 'Purchase Orders', exact: true }).first().click();
    await page
      .getByLabel('Purchase warehouse', { exact: true })
      .filter({ visible: true })
      .selectOption({ label: 'QA warehouse' });
    await page.getByRole('button', { name: 'New purchase order' }).click();
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('heading', { name: 'New purchase order' }) });
    await form.getByLabel('Supplier', { exact: true }).selectOption({ label: 'QA supplier' });
    await form.getByLabel('Product', { exact: true }).selectOption({ label: 'QA-P · QA product' });
    await form.getByLabel('Quantity', { exact: true }).fill('2');
    await form.getByLabel('Unit price', { exact: true }).fill('5');
    await form.getByRole('button', { name: 'Save draft' }).click();
    await page.getByRole('button', { name: 'Submit for approval' }).waitFor();
    await page
      .getByText('INR 10.0000', { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    await page.screenshot({ path: path.join(screenshotDir, 'm10-3-purchase-draft.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(screenshotDir, 'm10-3-purchase-mobile.png') });
  } finally {
    if (browser) await browser.close();
    if (client.exitCode === null) {
      const exited = once(client, 'exit');
      client.kill();
      await exited;
    }
  }
}
