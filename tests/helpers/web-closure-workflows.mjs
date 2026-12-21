import assert from 'node:assert/strict';

export async function verifyWebClosure({ page, context, adminContext, tenantId, req, check, screenshot, pool, suffix }) {
  const root = `/v1/tenants/${tenantId}`;
  const call = async (path, payload) => {
    const result = await req(context, root + path, payload);
    assert.ok([200, 201].includes(result.status), `${path}: HTTP ${result.status}`);
    return result.json;
  };
  // Enable the implemented modules through the real platform entitlement API, not SQL aliases.
  const catalog = await req(adminContext, '/v1/platform/features');
  assert.equal(catalog.status, 200);
  const enabled = new Set();
  async function enable(code) {
    if (enabled.has(code)) return;
    const feature = catalog.json.find((item) => item.code === code);
    assert.ok(feature, code);
    for (const dependency of feature.depends_on ?? []) await enable(dependency);
    const result = await req(adminContext, `/v1/platform/tenants/${tenantId}/feature`, { code, enabled: true }, 'PATCH');
    assert.equal(result.status, 200, `Enable ${code}`); enabled.add(code);
  }
  for (const code of ['product_catalog', 'customer_management', 'supplier_management', 'inventory', 'accounting']) await enable(code);
  const org = (await call('/organizations'))[0];
  const branch = await call('/branches', { organizationId: org.id, code: 'IMPORT', name: 'QA Import Branch' });
  const otherBranch = await call('/branches', { organizationId: org.id, code: 'SECOND', name: 'QA Second Branch' });
  const warehouse = await call('/warehouses', { organizationId: org.id, branchId: otherBranch.id, code: 'IMPORT_WH', name: 'QA Opening Stock Warehouse' });
  const year = new Date().getUTCFullYear(), month = new Date().getUTCMonth();
  const startYear = month >= 3 ? year : year - 1;
  const fy = await call('/financial-years', { organizationId: org.id, code: `FY${startYear}`, startsOn: `${startYear}-04-01`, endsOn: `${startYear + 1}-03-31` });
  await call('/onboarding/bootstrap', { organizationId: org.id, seedUoms: true, seedStandardObjects: true, seedDefaultTaxRates: true, seedDefaultPriceBook: true, initializeAccounting: true, idempotencyKey: `qa-closure-bootstrap-${suffix}` });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.reload();
  const tenantChoice = page.getByRole('button', { name: new RegExp(`Invitation QA ${suffix}`) });
  await page.locator('.rdms-app').or(tenantChoice).first().waitFor();
  if (await tenantChoice.isVisible()) await tenantChoice.click();
  await page.locator('.rdms-app').waitFor();
  await page.getByRole('button', { name: 'Administration', exact: true }).first().click();
  await page.getByRole('button', { name: /Go-live Readiness/ }).first().click();
  const panel = page.locator('.onboarding-panel:visible');
  await panel.getByRole('heading', { name: 'Get your workspace ready to go live' }).waitFor();
  await panel.getByLabel('Organization', { exact: true }).selectOption(org.id);
  await check('Confirmed operational setup can be run again without duplicate default records', async () => {
    const button = panel.getByRole('button', { name: 'Run operational bootstrap', exact: true });
    const keys = [];
    for (let index = 0; index < 2; index++) {
      page.once('dialog', (dialog) => dialog.accept());
      const response = page.waitForResponse((r) => r.url().endsWith('/onboarding/bootstrap') && r.request().method() === 'POST');
      await button.click(); const result = await response;
      assert.equal(result.status(), 201); keys.push(result.request().postDataJSON().idempotencyKey);
      await page.waitForFunction(() => document.querySelector('.onboarding-panel').getAttribute('aria-busy') === 'false');
      await panel.getByLabel('Operational setup results').waitFor();
    }
    assert.notEqual(keys[0], keys[1]);
    assert.equal((await pool.query('SELECT count(*)::int count FROM sv_data.price_book WHERE tenant_id=$1 AND is_default AND active', [tenantId])).rows[0].count, 1);
  });
  let productCode;
  await check('CSV file selection, server preview, context invalidation and safe retry after lost response', async () => {
    const template = await call('/onboarding/import-templates/PRODUCT');
    productCode = `QA-${suffix.toUpperCase()}`;
    const csv = template.content.replaceAll('PRD-1001', productCode);
    await panel.getByLabel('Choose CSV file', { exact: true }).setInputFiles({ name: 'qa-products.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    const master = panel.locator('section').filter({ has: page.getByRole('heading', { name: 'Import products, customers or suppliers', exact: true }) });
    const validate = master.getByRole('button', { name: 'Validate & preview', exact: true });
    const commit = master.getByRole('button', { name: 'Commit import', exact: true });
    await validate.click(); await commit.waitFor(); await page.waitForFunction(() => !document.querySelector('.onboarding-panel').getAttribute('aria-busy') || document.querySelector('.onboarding-panel').getAttribute('aria-busy') === 'false');
    assert.equal(await commit.isEnabled(), true);
    await panel.getByLabel('Branch', { exact: true }).selectOption(branch.id);
    assert.equal(await commit.isDisabled(), true, 'changing branch requires a fresh preview');
    await validate.click(); await page.waitForFunction(() => document.querySelector('.onboarding-panel').getAttribute('aria-busy') === 'false');
    let firstKey;
    await page.route('**/onboarding/imports/master-data', async (route) => {
      const body = route.request().postDataJSON();
      if (body.mode !== 'COMMIT' || firstKey) return route.continue();
      firstKey = body.idempotencyKey;
      const completed = await route.fetch(); assert.equal(completed.status(), 201);
      await route.abort('failed'); // Server committed; only the browser response is lost.
    });
    page.once('dialog', (dialog) => dialog.accept());
    await commit.click();
    await page.getByRole('alert').filter({ hasText: /fetch|network/i }).first().waitFor();
    page.once('dialog', (dialog) => dialog.accept());
    const response = page.waitForResponse((r) => r.url().endsWith('/onboarding/imports/master-data') && r.request().postDataJSON()?.mode === 'COMMIT');
    await commit.click();
    const replay = await response;
    assert.equal(replay.request().postDataJSON().idempotencyKey, firstKey);
    assert.equal((await replay.json()).replayed, true);
    await page.unroute('**/onboarding/imports/master-data');
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM sv_data.product WHERE tenant_id=$1 AND product_code=$2', [tenantId, productCode])).rows[0].count, 1);
    await screenshot(page, 'csv-safe-retry-desktop', false);
  });
  await check('Opening stock preview binds to actual warehouse branch, posting date and financial year', async () => {
    const stock = panel.locator('section').filter({ has: page.getByRole('heading', { name: 'Post opening stock', exact: true }) });
    await stock.getByLabel('Warehouse', { exact: true }).selectOption(warehouse.id);
    await stock.getByLabel('Financial year', { exact: true }).selectOption(fy.id);
    const csv = `product_code,location_code,uom_code,quantity,unit_cost,batch_number,manufacturing_date,expiry_date,serial_numbers,notes\n${productCode},,PCS,10,420.1234,,,,,Synthetic QA opening`;
    await stock.getByLabel('Choose opening-stock CSV', { exact: true }).setInputFiles({ name: 'opening.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    const validate = stock.getByRole('button', { name: 'Validate & preview', exact: true }), post = stock.getByRole('button', { name: 'Post opening stock', exact: true });
    await validate.click(); await page.waitForFunction(() => document.querySelector('.onboarding-panel').getAttribute('aria-busy') === 'false');
    assert.equal(await post.isEnabled(), true);
    await stock.getByLabel('Effective date', { exact: true }).fill(`${startYear}-04-02`);
    assert.equal(await post.isDisabled(), true);
    await validate.click(); await page.waitForFunction(() => document.querySelector('.onboarding-panel').getAttribute('aria-busy') === 'false');
    page.once('dialog', (dialog) => dialog.accept());
    const posted = page.waitForResponse((r) => r.url().endsWith('/onboarding/imports/opening-stock') && r.request().postDataJSON()?.mode === 'COMMIT');
    await post.click(); const response = await posted;
    assert.equal(response.status(), 201); assert.equal(response.request().postDataJSON().branchId, otherBranch.id);
    const result = await response.json(); assert.ok(result.transactionId);
    const tx = (await pool.query('SELECT branch_id,warehouse_id,status FROM sv_data.inventory_transaction WHERE tenant_id=$1 AND id=$2', [tenantId, result.transactionId])).rows[0];
    assert.equal(tx.branch_id, otherBranch.id); assert.equal(tx.warehouse_id, warehouse.id); assert.equal(tx.status, 'POSTED');
    const balances = await call(`/inventory/balances?warehouseId=${warehouse.id}`);
    const rows = Array.isArray(balances) ? balances : balances.items;
    const balance = rows.find((row) => row.product_code === productCode);
    assert.ok(balance); assert.match(balance.on_hand_qty, /^10(?:\.0+)?$/);
    assert.match(balance.valuation_total, /^4201\.2340*$/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await screenshot(page, 'opening-stock-mobile', false);
  });
  await check('Report directory searches, filters and opens existing authorized report tabs', async () => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: 'Business Reports', exact: true }).first().click();
    const reports = page.getByRole('region', { name: 'Report directory' });
    await reports.getByLabel('Find a report').fill('trial');
    assert.equal(await reports.getByRole('row').count(), 2);
    await reports.getByRole('button', { name: 'Trial Balance', exact: true }).click();
    await page.getByRole('heading', { name: 'Trial Balance', exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Business Reports', exact: true }).first().click();
    await reports.getByLabel('Find a report').fill('');
    await reports.getByLabel('Category', { exact: true }).selectOption('Cash & bank');
    assert.equal(await reports.getByRole('row').count(), 4);
    for (const [width, height] of [[1366, 768], [1920, 1080], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => { document.querySelector('.rdms-content').scrollTop = 0; });
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2), 'The sidebar must not expand the entire page');
      await screenshot(page, `report-directory-${width}`, false);
    }
  });
  await check('Classic and Modern reports remain usable in dark theme and collapsed desktop/mobile navigation', async () => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
    await page.locator('.rdms-app.rdms-dark').waitFor();
    await page.getByRole('button', { name: 'Use modern workspace', exact: true }).click();
    await page.locator('.rdms-app[data-ui-mode="MODERN"]').waitFor();
    await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click();
    await page.locator('.rdms-sidebar-collapsed').waitFor();
    await screenshot(page, 'reports-modern-dark-collapsed-1366', false);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await screenshot(page, 'reports-modern-dark-390', false);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click();
    await page.getByRole('button', { name: 'Light theme', exact: true }).click();
    await page.getByRole('button', { name: 'Use classic workspace', exact: true }).click();
    await page.locator('.rdms-app[data-ui-mode="CLASSIC"]').waitFor();
  });
  await check('Security Center links to the implemented, API-backed Object Manager', async () => {
    await page.getByRole('button', { name: 'Administration', exact: true }).first().click();
    await page.getByRole('button', { name: /Security Center & Audit/ }).first().click();
    await page.getByRole('button', { name: 'Customization controls', exact: true }).click();
    const loaded = page.waitForResponse((response) => response.url().endsWith('/customization/objects') && response.request().method() === 'GET');
    await page.getByRole('button', { name: 'Open Object Manager', exact: true }).click();
    assert.equal((await loaded).status(), 200);
    await page.getByRole('heading', { name: 'Business Objects & Custom Fields', exact: true }).waitFor();
    await screenshot(page, 'customization-controls-1366', false);
  });
}
