import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import {
  ONBOARDING_WIZARD_STEPS,
  INTERACTIVE_TOURS
} from '../apps/api/dist/onboarding-readiness/guidance-registry.js';
import { buildXlsxBuffer } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';

const evidence = process.env.M11_EVIDENCE_DIR ?? 'docs/qa/evidence/m11-premium';
mkdirSync(evidence, { recursive: true });
const baseline = 'tests/fixtures/m11-before.generated.tsx';
writeFileSync(
  baseline,
  execFileSync('git', [
    'show',
    'fc25c12bc270d1a2a8bafe9322328afca928d780:apps/client-web/src/components/SmartImportCenter.tsx'
  ])
);
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5191, strictPort: true }
});
let browser;
const report = {
  status: 'running',
  type: 'Synthetic API component acceptance; not live PostgreSQL or authenticated application E2E',
  checks: [],
  consoleErrors: [],
  failedRequests: [],
  screenshots: []
};
try {
  await server.listen();
  const installed = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  ].find(existsSync);
  browser = await chromium.launch({
    headless: true,
    ...(installed ? { executablePath: installed } : {})
  });
  const page = await browser.newPage();
  let navigating = false;
  page.on('pageerror', (error) => report.consoleErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') report.consoleErrors.push(message.text());
  });
  page.on('requestfailed', (request) => {
    const error = request.failure()?.errorText;
    report.failedRequests.push({
      url: request.url(),
      method: request.method(),
      error,
      // A browser may cancel a read when the test deliberately replaces the
      // document. Record it; still fail writes and every unexpected failure.
      expectedNavigationCancellation:
        navigating &&
        request.method() === 'GET' &&
        new URL(request.url()).pathname.endsWith('/m11/wizard') &&
        error === 'net::ERR_ABORTED'
    });
  });
  page.on('dialog', (dialog) => dialog.accept());
  const calls = [];
  let dependencyFixed = false;
  let commitAttempts = 0;
  let skip = [];
  let businessType = 'DISTRIBUTOR';
  let currentStep = 'products';
  let completedExercises = [];
  let denyHistory = false;
  const history = [];
  const success = {
    jobId: 'job-1',
    mode: 'VALIDATE',
    totalRows: 1,
    validCount: 1,
    errorCount: 0,
    createdCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    errors: [],
    missingDependencies: { units: [], categories: [], brands: [], taxRates: [] }
  };
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    const path = new URL(request.url()).pathname;
    calls.push({ path, method: request.method(), body });
    let value;
    let status = 200;
    if (path.endsWith('/wizard')) {
      if (body) {
        businessType = body.businessType ?? businessType;
        currentStep = body.currentStepKey ?? currentStep;
        if (body.skipStepKey) skip.push(body.skipStepKey);
      }
      value = {
        businessType,
        currentStepKey: currentStep,
        completionPercent: 42,
        overallReady: false,
        steps: ONBOARDING_WIZARD_STEPS.map((step) => ({
          ...step,
          status: skip.includes(step.key) ? 'SKIPPED' : 'PENDING'
        }))
      };
    } else if (path.includes('/templates/'))
      value = {
        filename: 'blank.csv',
        content: 'product_code,name,base_uom_code',
        mimeType: 'text/csv'
      };
    else if (path.endsWith('/preview'))
      value = {
        headers: [
          body.sourceFormat === 'XLSX' ? 'Product Code' : 'product_code',
          'name',
          'base_uom_code'
        ],
        sheetNames: body.sourceFormat === 'XLSX' ? ['Catalog', 'Other'] : [],
        selectedSheet: body.sourceFormat === 'XLSX' ? (body.sheetName ?? 'Catalog') : null,
        totalRows: 1,
        mappingSuggestions: ['product_code', 'name', 'base_uom_code'].map((header) => ({
          sourceHeader:
            body.sourceFormat === 'XLSX' && header === 'product_code' ? 'Product Code' : header,
          targetField: header,
          confidence: 1,
          requiresConfirmation: body.sourceFormat === 'XLSX' && header === 'name'
        })),
        sampleRows: [
          {
            rowNumber: 2,
            values: { product_code: '00123', name: 'Synthetic Rice', base_uom_code: 'BOX' }
          }
        ]
      };
    else if (path.endsWith('/resolve-dependencies')) {
      dependencyFixed = true;
      value = { units: ['unit-1'] };
    } else if (path.endsWith('/execute')) {
      if (body.mode === 'COMMIT') {
        commitAttempts++;
        if (commitAttempts === 1) {
          status = 503;
          value = { message: 'Synthetic uncertain response' };
        } else {
          value = { ...success, mode: 'COMMIT', createdCount: 1 };
          history.push({
            id: 'job-1',
            mode: 'COMMIT',
            status: 'COMPLETED',
            file_name: 'customer.csv',
            total_rows: 1,
            valid_count: 1,
            created_count: 1,
            updated_count: 0,
            skipped_count: 0
          });
        }
      } else
        value = dependencyFixed
          ? success
          : {
              ...success,
              validCount: 0,
              errorCount: 1,
              errors: [
                {
                  rowNumber: 2,
                  field: 'base_uom_code',
                  message: 'Missing BOX',
                  suggestedCorrection: 'Create or choose an existing unit.'
                }
              ],
              missingDependencies: { ...success.missingDependencies, units: ['BOX'] }
            };
    } else if (path.endsWith('/history')) {
      if (denyHistory) {
        status = 403;
        value = { message: 'Synthetic permission denied' };
      } else value = history;
    } else if (path.includes('/history/'))
      value = { ...history[0], error_count: 0, errors_json: [] };
    else if (path.endsWith('/tours'))
      value = Object.entries(INTERACTIVE_TOURS).map(([key, tour]) => ({ key, ...tour }));
    else if (path.endsWith('/help')) value = [];
    else if (path.endsWith('/ask')) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      value = {
        providerMode: 'DETERMINISTIC',
        answer: 'Synthetic built-in guidance',
        steps: ['Review setup'],
        navigationLinks: [{ label: 'Setup company', route: 'setup-company' }]
      };
    } else if (path.includes('/practice')) {
      if (path.endsWith('/exercise')) completedExercises.push(body.exerciseKey);
      if (path.endsWith('/reset')) completedExercises = [];
      value = {
        completed_exercises_json: completedExercises,
        demo_dataset_json: {
          products: [{ code: 'DEMO001', name: 'Demo Biscuit', price: '20.00' }],
          customers: [{ name: 'Demo Customer' }],
          suppliers: [{ name: 'Demo Supplier' }],
          warehouse: { name: 'Demo Warehouse' },
          exercises: ['create_purchase_order', 'create_sales_invoice']
        }
      };
    } else if (path.endsWith('/ai-config'))
      value = {
        ai_enabled: false,
        provider_mode: 'DETERMINISTIC',
        monthly_request_quota: 500,
        daily_rate_limit: 60,
        retention_days: 30,
        requests_this_month: 0,
        estimated_cost_usd: '0.0000'
      };
    else throw new Error(`Unexpected API: ${path}`);
    await route.fulfill({ status, json: value });
  });
  const url = 'http://127.0.0.1:5191/tests/fixtures/m11-premium.html';
  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 }
  ];
  for (const before of [true, false])
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      navigating = true;
      try {
        await page.goto(`${url}${before ? '?before' : ''}`);
      } finally {
        navigating = false;
      }
      await page.waitForLoadState('networkidle');
      await page
        .getByRole('heading', {
          name: before
            ? 'Unified CSV & Excel (.xlsx) Data Import'
            : 'Bring your business data into Smart Vyapar'
        })
        .waitFor();
      const file = `${before ? 'before' : 'after'}-${viewport.width}x${viewport.height}.png`;
      await page.screenshot({ path: `${evidence}/${file}`, fullPage: true });
      report.screenshots.push(file);
      if (!before)
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          'No horizontal page overflow'
        );
    }
  const commit = page.getByRole('button', { name: 'Confirm and import', exact: true });
  assert.equal(await commit.isDisabled(), true);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Blank template CSV', exact: true }).click();
  await downloadEvent;
  assert.equal(await commit.isDisabled(), true);
  assert.equal((await page.getByText('No upload', { exact: false }).count()) > 0, true);
  report.checks.push('Template download leaves customer upload empty; unvalidated commit disabled');
  await page.locator('input[type=file]').setInputFiles({
    name: 'customer.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: buildXlsxBuffer('Catalog', [
      ['Product Code', 'name', 'base_uom_code'],
      ['00123', 'Synthetic Rice', 'BOX']
    ])
  });
  await page.getByLabel('Worksheet').waitFor();
  assert.equal(
    await page.getByRole('cell', { name: '00123', exact: true }).first().isVisible(),
    true
  );
  assert.equal(
    await page.getByRole('button', { name: 'Validate current data' }).isDisabled(),
    true
  );
  assert.equal(
    await page
      .getByLabel('Destination for name', { exact: true })
      .locator('option[value="product_code"]')
      .isDisabled(),
    true
  );
  await page.getByLabel('Worksheet').selectOption('Other');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('select')].some((select) => select.value === 'Other')
  );
  report.checks.push(
    'XLSX upload uses safe base64 path, worksheet preview reloads, ambiguous mapping blocks validation and duplicate destination is disabled'
  );
  await page.locator('input[type=file]').setInputFiles({
    name: 'customer.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('product_code,name,base_uom_code\n00123,Synthetic Rice,BOX')
  });
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.getByLabel('Destination for product_code').waitFor();
    const file = `mapping-${viewport.width}x${viewport.height}.png`;
    await page.screenshot({ path: `${evidence}/${file}`, fullPage: true });
    report.screenshots.push(file);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Mapped table scrolls without horizontal page overflow'
    );
  }
  await page.getByRole('button', { name: 'Validate current data' }).click();
  await page.getByText('Missing units: BOX', { exact: false }).waitFor();
  assert.equal(await commit.isDisabled(), true);
  await page.getByLabel('I approve creating this COUNT unit').check();
  await page.getByRole('button', { name: 'Create this record' }).click();
  await page.getByRole('button', { name: 'Validate current data' }).click();
  await page.getByText('1 total · 1 valid · 0 invalid.', { exact: false }).waitFor();
  await page.getByLabel('Destination for name', { exact: true }).selectOption('');
  assert.equal(await commit.isDisabled(), true);
  await page.getByLabel('Destination for name', { exact: true }).selectOption('name');
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'name', exact: true }) })
    .getByRole('checkbox')
    .check();
  await page.getByRole('button', { name: 'Validate current data' }).click();
  await page.getByText('1 total · 1 valid · 0 invalid.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Change scope' }).click();
  assert.equal(await commit.isDisabled(), true);
  await page.getByRole('button', { name: 'Validate current data' }).click();
  await page.getByText('1 total · 1 valid · 0 invalid.', { exact: false }).waitFor();
  await page.getByLabel('When a code already exists').selectOption('SKIP_EXISTING');
  assert.equal(await commit.isDisabled(), true);
  await page.getByRole('button', { name: 'Validate current data' }).click();
  await page.getByText('1 total · 1 valid · 0 invalid.', { exact: false }).waitFor();
  await page.getByLabel('I reviewed this file', { exact: false }).check();
  await commit.click();
  const retryButton = page.getByRole('button', { name: 'Retry same confirmed import' });
  await retryButton.waitFor();
  assert.equal(await page.getByText('Saved:', { exact: false }).count(), 0);
  await retryButton.click();
  await page.getByText(/^Saved: 1 created/).waitFor();
  const commits = calls.filter(
    (call) => call.path.endsWith('/execute') && call.body?.mode === 'COMMIT'
  );
  assert.equal(commits.length, 2);
  assert.equal(commits[0].body.idempotencyKey, commits[1].body.idempotencyKey);
  assert.deepEqual(commits[0].body, commits[1].body);
  report.checks.push(
    'Dependency creation requires individual confirmation and revalidation; scope/policy invalidate validation; uncertain retry uses identical payload/key and no false success'
  );
  await page.getByRole('button', { name: 'View job' }).click();
  await page.getByRole('region', { name: 'Import job details' }).waitFor();
  denyHistory = true;
  await page.getByRole('button', { name: 'Refresh history' }).click();
  await page.getByText('Synthetic permission denied').waitFor();
  denyHistory = false;
  await page.getByLabel('Data to import').selectOption('PRICE_BOOK');
  await page.getByText('Backend persistence must be completed', { exact: false }).waitFor();
  report.checks.push(
    'Job detail retrieval, permission-denied history state and incomplete-persistence unavailable state'
  );
  async function saveWizard(interact) {
    const isWizard = (response) => new URL(response.url()).pathname.endsWith('/m11/wizard');
    // waitForLoadState can resolve immediately while an event-triggered request
    // has not started yet. Observe both responses before initiating each edit.
    const saved = page.waitForResponse(
      (response) => isWizard(response) && response.request().method() === 'PATCH' && response.ok()
    );
    const refreshed = page.waitForResponse(
      (response) => isWizard(response) && response.request().method() === 'GET' && response.ok()
    );
    await interact();
    await (await saved).finished();
    await (await refreshed).finished();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[aria-label="Getting started wizard"]')
          ?.getAttribute('aria-busy') === 'false'
    );
  }
  await saveWizard(() => page.getByLabel('Business type').selectOption('WHOLESALER'));
  await saveWizard(() => page.getByLabel('Setup steps').selectOption('categories'));
  await saveWizard(() => page.getByRole('button', { name: 'Skip optional step' }).click());
  await page.waitForLoadState('networkidle');
  navigating = true;
  try {
    await page.reload();
  } finally {
    navigating = false;
  }
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Business type').waitFor();
  assert.equal(await page.getByLabel('Business type').inputValue(), 'WHOLESALER');
  report.checks.push(
    'Server business type and resume state reloaded; optional skipping uses supported PATCH'
  );
  await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
  await page.getByRole('button', { name: 'Which master data should I import first?' }).dblclick();
  await page.getByText('Synthetic built-in guidance').waitFor();
  assert.equal(calls.filter((call) => call.path.endsWith('/ask')).length, 1);
  await page.getByRole('button', { name: 'Setup company', exact: true }).click();
  await page.getByText('Current route: setup-company').waitFor();
  await page.getByRole('button', { name: 'Tours', exact: true }).click();
  await page.getByText('First Login & Workspace Tour').waitFor();
  await page.locator('.m11-tour-row').first().getByRole('button', { name: 'Start' }).click();
  await page.locator('.m11-tour-target').waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByText('This area is unavailable', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Exit tour' }).click();
  report.checks.push(
    'Assistant prevents overlapping requests, uses server provider mode, navigates supplied route; tours highlight real targets and recover from missing targets'
  );
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await page.getByLabel('Practice exercise').selectOption('create_purchase_order');
  await page.getByLabel('I completed this conceptual exercise', { exact: false }).check();
  await page.getByRole('button', { name: 'Save practice completion' }).click();
  await page.getByText('1 / 2 exercises saved', { exact: false }).waitFor();
  const practiceWrites = calls.filter(
    (call) => call.method === 'POST' && call.path.includes('/practice')
  );
  assert.equal(practiceWrites.length, 1);
  assert.equal(practiceWrites[0].path.endsWith('/practice/exercise'), true);
  await page.keyboard.press('Escape');
  await page
    .getByRole('complementary', { name: 'Vyapar AI Assistant' })
    .waitFor({ state: 'hidden' });
  assert.equal(
    await page
      .getByRole('button', { name: 'Open assistant', exact: true })
      .evaluate((node) => node === document.activeElement),
    true
  );
  report.checks.push(
    'Practice saves conceptual completion only through practice API; Escape collapses and restores focus'
  );
  const unexpectedErrors = report.consoleErrors.filter(
    (text) => !text.includes('503 (Service Unavailable)') && !text.includes('403 (Forbidden)')
  );
  assert.deepEqual(unexpectedErrors, []);
  assert.deepEqual(
    report.failedRequests.filter((request) => !request.expectedNavigationCancellation),
    []
  );
  report.status = 'passed';
  console.info(JSON.stringify(report, null, 2));
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  writeFileSync(`${evidence}/results.json`, JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  await server.close();
  rmSync(baseline, { force: true });
}
