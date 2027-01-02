import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { navigateWorkspace } from './helpers/workspace-navigation.mjs';

const before = process.argv.includes('--before');
const baseline = '91e685e891eb72eec3bd91871485c3c2f2207b8c';
const output = 'docs/qa/evidence/premium-v3';
mkdirSync(output, { recursive: true });
const baselineSource = {
  name: 'immutable-baseline-components',
  enforce: 'pre',
  transform(code, id) {
    if (!before) return;
    const path = id.replaceAll('\\', '/').split('?')[0];
    const marker = '/apps/client-web/src/';
    if (path.includes(marker) && !path.endsWith('.css'))
      return {
        code: execFileSync(
          'git',
          ['show', `${baseline}:apps/client-web/src/${path.split(marker)[1]}`],
          { encoding: 'utf8' }
        ),
        map: null
      };
    if (path.endsWith('/tests/fixtures/premium-v3.tsx'))
      return {
        code: code.replace(/^import .*?(enterprise\.css|premium-v3\.css).*?;$/gm, ''),
        map: null
      };
  }
};
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  publicDir: 'apps/client-web/public',
  plugins: [baselineSource, react()],
  server: { host: '127.0.0.1', port: 5193, strictPort: true }
});
const report = {
  type: 'Real React components with intercepted synthetic APIs; not authenticated PostgreSQL acceptance',
  baseline,
  phase: before ? 'before' : 'after',
  checks: [],
  errors: [],
  requests: [],
  screenshots: []
};
let browser;
try {
  await server.listen();
  const executablePath =
    process.env.CHROMIUM_EXECUTABLE_PATH ||
    [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    ].find(existsSync);
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => report.errors.push(e.message));
  const preferences = { theme: 'light', density: 'comfortable', open_tabs_json: [] };
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const body = request.postDataJSON();
    report.requests.push({
      pathname,
      search: new URL(request.url()).search,
      method: request.method(),
      body
    });
    let data = [];
    if (pathname.endsWith('/organizations'))
      data = [{ id: 'org-1', code: 'QA', name: 'Synthetic QA organization', active: true }];
    else if (pathname.endsWith('/branches'))
      data = [
        {
          id: 'branch-1',
          organization_id: 'org-1',
          code: 'QA-B',
          name: 'Synthetic branch',
          active: true
        }
      ];
    else if (pathname.endsWith('/warehouses'))
      data = [
        {
          id: 'warehouse-1',
          branch_id: 'branch-1',
          organization_id: 'org-1',
          code: 'QA-W',
          name: 'Synthetic warehouse',
          active: true
        }
      ];
    else if (pathname.endsWith('/branding'))
      data = { primary_color: '#665084', default_theme: 'light', default_density: 'comfortable' };
    else if (pathname.endsWith('/preferences')) {
      if (body?.openTabsJson) preferences.open_tabs_json = body.openTabsJson;
      if (body?.theme) preferences.theme = body.theme;
      if (body?.density) preferences.density = body.density;
      data = preferences;
    } else if (pathname.endsWith('/inventory/dashboard'))
      data = {
        settings: {
          allow_negative_stock: false,
          enforce_financial_year_opening: true,
          default_reservation_expiry_hours: 72,
          near_expiry_alert_days: 30,
          default_valuation_method: 'FIFO'
        },
        summary: {},
        low_stock_alerts: [],
        expiry_alerts: [],
        cost_visible: false
      };
    else if (pathname.endsWith('/inventory/balances')) data = { items: [], total: 0 };
    else if (pathname.endsWith('/customers')) {
      const url = new URL(request.url());
      data =
        !before && url.searchParams.get('customerType') === 'RETAILER'
          ? {
              items: [
                {
                  id: 'retailer-1',
                  customer_code: 'RET-001',
                  name: 'Synthetic Retailer',
                  customer_type: 'RETAILER',
                  credit_period_days: 30,
                  payment_terms: 'Net 30',
                  credit_limit: '50000.0000',
                  active: true
                }
              ],
              total: 1,
              hasMore: false
            }
          : { items: [], total: 0, hasMore: false };
    } else if (pathname.includes('/sales/customers/') && pathname.endsWith('/exposure'))
      data = { amount: '0.0000' };
    else if (pathname.endsWith('/sales/retailer-filters'))
      data = { territories: [], routes: [], beatPlans: [], salesReps: [], outletTypes: [] };
    else if (
      pathname.endsWith('/products') ||
      pathname.endsWith('/suppliers') ||
      pathname.includes('/sales/documents') ||
      pathname.includes('/sales/templates') ||
      pathname.includes('/purchase/documents') ||
      pathname.includes('/purchase/templates') ||
      pathname.includes('/purchase/schemes')
    )
      data = { items: [], total: 0, hasMore: false };
    else if (pathname.includes('/metadata/')) data = null;
    await route.fulfill({ json: data });
  });
  await page.goto('http://127.0.0.1:5193/tests/fixtures/premium-v3.html');
  await page.locator('.rdms-sidebar').waitFor();
  await page.waitForLoadState('networkidle');
  const capture = async (
    name,
    widths = [
      [1920, 1080],
      [1440, 900],
      [1366, 768],
      [768, 1024],
      [390, 844]
    ]
  ) => {
    for (const [width, height] of widths) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      const path = `${output}/${report.phase}-${name}-${width}.png`;
      await page.screenshot({ path, fullPage: true });
      report.screenshots.push(path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      report.checks.push({ screen: name, viewport: width, pageOverflow: overflow });
      if (overflow)
        report.checks.push({
          overflowElements: await page.evaluate(() =>
            [...document.querySelectorAll('body *')]
              .filter(
                (el) =>
                  el.getBoundingClientRect().right > innerWidth + 1 &&
                  getComputedStyle(el).position !== 'fixed'
              )
              .slice(0, 20)
              .map((el) => ({
                tag: el.tagName,
                class: el.className,
                style: el.getAttribute('style'),
                width: el.getBoundingClientRect().width,
                right: el.getBoundingClientRect().right
              }))
          )
        });
      if (!before) assert.equal(overflow, false, `${name}: page overflow at ${width}`);
    }
  };
  await capture('dashboard');
  const representative = [
    ['Products', 'products'],
    ['Sales Orders', 'sales'],
    ['Purchase Orders', 'purchase'],
    ['Stock Overview', 'inventory'],
    ['Accounting Dashboard', 'accounting']
  ];
  for (const [label, name] of representative) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await navigateWorkspace(page, label);
    await page.waitForLoadState('networkidle');
    await capture(name, [
      [1440, 900],
      [768, 1024],
      [390, 844]
    ]);
    await page.setViewportSize({ width: 1440, height: 900 });
    if (name === 'products') {
      await page.getByRole('button', { name: '+ New Product', exact: true }).click();
      await capture('product-form', [
        [1440, 900],
        [768, 1024],
        [390, 844]
      ]);
      await page
        .getByRole('region', { name: 'Product Form', exact: true })
        .getByRole('button', { name: 'Cancel', exact: true })
        .click();
    }
    if (name === 'sales') {
      await page
        .locator('.sales-workspace:visible')
        .getByRole('button', { name: 'New draft', exact: true })
        .click();
      if (!before) {
        await page.locator('.sales-retailer-selection').waitFor();
        await capture('sales-retailer-selection', [
          [1440, 900],
          [768, 1024],
          [390, 844]
        ]);
        await page
          .locator('.sales-retailer-selection')
          .getByRole('button', { name: 'View / Select', exact: true })
          .click();
        await page.locator('.sales-retailer-profile').waitFor();
        await page
          .locator('.sales-retailer-profile')
          .getByRole('button', { name: 'Create Sales Order', exact: true })
          .click();
      }
      await page.locator('.sales-entry').waitFor();
      await page.waitForLoadState('networkidle');
      await capture('sales-entry', [
        [1440, 900],
        [768, 1024],
        [390, 844]
      ]);
    }
    if (name === 'purchase') {
      await page.getByRole('button', { name: 'New purchase order', exact: true }).click();
      await page.getByRole('heading', { name: 'New purchase order', exact: true }).waitFor();
      await page.waitForLoadState('networkidle');
      await capture('purchase-entry', [
        [1440, 900],
        [768, 1024],
        [390, 844]
      ]);
      await page.getByRole('button', { name: 'Close form', exact: true }).click();
    }
  }
  const representativeRequests = [...report.requests];
  if (!before) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const setup = page.getByRole('button', { name: 'Open Setup', exact: true });
    await setup.focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.getByRole('menu', { name: 'Open Setup' }).count(), 1);
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('role')),
      'menuitem'
    );
    await page.keyboard.press('End');
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Branding & Theme Settings'
    );
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Setup Home');
    await page.keyboard.press('Escape');
    assert.equal(await setup.evaluate((el) => el === document.activeElement), true);
    await setup.click();
    await page.locator('h1').first().click();
    assert.equal(await page.getByRole('menu', { name: 'Open Setup' }).count(), 0);
    report.checks.push({
      scenario: 'Setup menu Arrow/Home/End/Escape/outside click',
      passed: true
    });
    assert.ok((await page.getByRole('tab').count()) <= 4);
    await page.getByRole('button', { name: 'More workspace tabs' }).click();
    await page.getByRole('menuitem', { name: 'Stock Overview', exact: true }).click();
    assert.equal(
      await page
        .getByRole('tab', { name: 'Stock Overview', exact: true })
        .getAttribute('aria-selected'),
      'true'
    );
    assert.ok(
      await page.getByRole('tabpanel', { name: 'Sales Orders', includeHidden: true }).count()
    );
    await page.getByRole('button', { name: 'Pin Stock Overview', exact: true }).click();
    await page.getByRole('button', { name: 'More workspace tabs' }).click();
    await page.getByRole('menuitem', { name: 'Close All', exact: true }).click();
    assert.equal(await page.getByRole('tab').count(), 2);
    await page.reload();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByRole('tab').count(), 2);
    report.checks.push({
      scenario: 'Overflow active visibility, mounted panels, pin and Close All',
      passed: true
    });
    await navigateWorkspace(page, 'Products');
    await page.getByRole('button', { name: '+ New Product', exact: true }).click();
    const form = page.getByRole('region', { name: 'Product Form', exact: true });
    await form.getByLabel('Product Name *', { exact: true }).fill('Unsaved synthetic product');
    await navigateWorkspace(page, 'Brands');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'More workspace tabs' }).click();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('menuitem', { name: 'Close Products', exact: true }).click();
    await page.getByRole('button', { name: 'More workspace tabs' }).click();
    await page.getByRole('menuitem', { name: 'Products (unsaved)', exact: true }).click();
    assert.equal(
      await form.getByLabel('Product Name *', { exact: true }).inputValue(),
      'Unsaved synthetic product'
    );
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Close Products', exact: true }).click();
    assert.equal(
      await page.getByRole('tabpanel', { name: 'Products', includeHidden: true }).count(),
      0
    );
    report.checks.push({
      scenario:
        'Dirty product survives overflow; dismiss/accept close guard and stored tabs reload',
      passed: true
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Workspace context', exact: true }).click();
    for (const name of ['Organization', 'Branch', 'Warehouse'])
      assert.equal(await page.getByRole('combobox', { name, exact: true }).isVisible(), true);
    await page.getByRole('combobox', { name: 'Branch', exact: true }).selectOption('branch-1');
    await page
      .getByRole('combobox', { name: 'Warehouse', exact: true })
      .selectOption('warehouse-1');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click();
    assert.equal(await page.getByRole('dialog', { name: 'RDMS navigation' }).count(), 1);
    assert.equal(await page.locator('.rdms-main').evaluate((el) => el.inert), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.rdms-main').evaluate((el) => el.inert), false);
    assert.equal(await page.getByRole('button', { name: 'Toggle navigation', exact: true }).evaluate(el => el === document.activeElement), true);
    report.checks.push({
      scenario: 'Mobile context selectors and modal navigation Escape/focus/inert',
      passed: true
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
    await page.getByRole('button', { name: 'Use classic workspace', exact: true }).click();
    assert.equal(await page.locator('.rdms-app.rdms-dark.rdms-classic').count(), 1);
    await capture('classic-dark', [
      [1440, 900],
      [390, 844]
    ]);
    await page.goto('http://127.0.0.1:5193/tests/fixtures/premium-v3.html?member');
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByRole('button', { name: 'Open Setup', exact: true }).count(), 0);
    await page.getByRole('textbox', { name: 'Global search', exact: true }).fill('Client Setup');
    assert.equal(await page.locator('.rdms-search-results button').count(), 0);
    report.checks.push({
      scenario: 'Member has no administrative gear/search destination',
      passed: true
    });
    const baselineRequests = JSON.parse(
      readFileSync(`${output}/before-results.json`, 'utf8')
    ).requests;
    const readKeys = (requests) =>
      [
        ...new Set(
          requests
            .filter((request) => request.method === 'GET')
            .map((request) => request.pathname + request.search)
        )
      ].sort();
    const actualGets = readKeys(representativeRequests);
    const baselineGets = readKeys(baselineRequests);
    const intentionalPoTemplateEndpoint = '/v1/tenants/synthetic/purchase/templates?status=ACTIVE&limit=100';
    const intentionalSalesRetailerEndpoints = [
      '/v1/tenants/synthetic/sales/retailer-filters',
      '/v1/tenants/synthetic/master-data/customers?customerType=RETAILER&activeOnly=true&limit=20&offset=0',
      '/v1/tenants/synthetic/sales/customers/retailer-1/exposure?warehouseId=warehouse-1',
      '/v1/tenants/synthetic/sales/templates?status=ACTIVE&customerId=retailer-1&warehouseId=warehouse-1&limit=100'
    ];
    for (const endpoint of [intentionalPoTemplateEndpoint, ...intentionalSalesRetailerEndpoints]) {
      assert.ok(
        actualGets.includes(endpoint),
        `Expected intentional endpoint ${endpoint}`
      );
    }
    const intentionalConsolidatedGets = new Set([
      intentionalPoTemplateEndpoint,
      ...intentionalSalesRetailerEndpoints
    ]);
    assert.deepEqual(
      actualGets.filter((u) => !intentionalConsolidatedGets.has(u)),
      baselineGets
    );
    report.checks.push({
      scenario: 'Representative baseline and V3 GET endpoint inventory matches',
      passed: true
    });
  }
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = String(error);
  throw error;
} finally {
  writeFileSync(`${output}/${report.phase}-results.json`, JSON.stringify(report, null, 2));
  await browser?.close();
  await server.close();
}
