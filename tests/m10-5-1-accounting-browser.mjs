import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture } from './helpers/sales-fixture.mjs';

const baseUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
let tenantId = process.env.ACCOUNTING_BROWSER_TENANT_ID;
let ownerCookie = process.env.ACCOUNTING_BROWSER_OWNER_COOKIE;
let approverCookie = process.env.ACCOUNTING_BROWSER_APPROVER_COOKIE;
const artifactDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/m10-5-1/browser');
fs.mkdirSync(artifactDir, { recursive: true });

// CI creates disposable owner/approver identities when no external cookies are
// supplied. This keeps browser acceptance synthetic and isolated from secrets.
let admin;
let auth;
if (!tenantId || !ownerCookie || !approverCookie) {
  admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  auth = createBetterAuthInstance(
    parseEnv({ ...process.env, BETTER_AUTH_URL: 'http://127.0.0.1:3344' })
  );
  const synthetic = await fixture(admin, auth);
  tenantId = synthetic.tenant;
  ownerCookie = synthetic.owner.cookie;
  approverCookie = synthetic.approver.cookie;
  await admin.query(
    `UPDATE sv_control.membership
     SET grants = grants || $1::text[]
     WHERE tenant_id=$2 AND user_id=ANY($3::uuid[])`,
    [
      [
        'accounting.voucher.create',
        'accounting.journal.approve',
        'accounting.voucher.post',
        'accounting.bank.read',
        'accounting.bank.import',
        'accounting.bank.reconcile',
        'accounting.period.manage'
      ],
      synthetic.tenant,
      [synthetic.owner.id, synthetic.approver.id]
    ]
  );
}
console.info(`Accounting browser fixture tenant: ${tenantId}`);

const cookie = (value) => {
  const [name, ...rest] = value.split('=');
  return { name, value: rest.join('='), url: baseUrl };
};
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined
});
try {
  const owner = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'light'
  });
  await owner.addCookies([cookie(ownerCookie)]);
  const page = await owner.newPage();
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  const workspace = page.locator('.workspace-picker-list button').first();
  if (await workspace.count()) await workspace.click();
  await page.getByRole('button', { name: 'Accounting Dashboard', exact: true }).click();
  await page.getByRole('button', { name: /Initialize book|Reload book/ }).click();
  await page.getByRole('heading', { name: 'Accounting Dashboard', exact: true }).waitFor();
  await page.screenshot({
    path: path.join(artifactDir, 'accounting-dashboard-desktop.png'),
    fullPage: true
  });

  await page.getByText('Payment Vouchers', { exact: true }).click();
  await page.getByLabel('Accounting period').selectOption({ index: 1 });
  await page.getByLabel('Party type').selectOption('SUPPLIER');
  const supplierValue = await page.locator('#accounting-parties option').evaluateAll((options) =>
    options.find((option) => option.textContent?.toLowerCase().includes('supplier'))?.getAttribute('value')
  );
  if (!supplierValue) throw new Error('Synthetic supplier was not available to the voucher form');
  await page.getByLabel('Search customer or supplier').fill(supplierValue);
  const accountValue = async (label, code) => {
    const value = await page
      .getByLabel(label)
      .locator('option')
      .evaluateAll(
        (options, desiredCode) =>
          options
            .find((option) => option.textContent?.trim().startsWith(String(desiredCode)))
            ?.getAttribute('value'),
        code
      );
    if (!value) throw new Error(`Accounting account ${code} was not available`);
    await page.getByLabel(label).selectOption(value);
  };
  await accountValue('Debit account', '1000');
  await accountValue('Credit account', '2000');
  await page.getByPlaceholder('Amount').fill('10.0000');
  await page.getByPlaceholder('Narration').fill('Browser accounting voucher');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await Promise.race([
    page.getByText('Voucher submitted for approval.', { exact: true }).waitFor(),
    page.getByRole('alert').waitFor().then(async () => {
      throw new Error(`Voucher submission failed: ${await page.getByRole('alert').innerText()}`);
    })
  ]);
  await page.screenshot({ path: path.join(artifactDir, 'voucher-created.png'), fullPage: true });

  const approver = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark'
  });
  await approver.addCookies([cookie(approverCookie)]);
  const approvalPage = await approver.newPage();
  await approvalPage.goto(baseUrl, { waitUntil: 'networkidle' });
  const approverWorkspace = approvalPage.locator('.workspace-picker-list button').first();
  if (await approverWorkspace.count()) await approverWorkspace.click();
  await approvalPage.getByText('Pending Approvals', { exact: true }).click();
  await approvalPage.getByRole('button', { name: 'Approve' }).first().click();
  await approvalPage.getByRole('button', { name: 'Post' }).first().click();
  await approvalPage.screenshot({
    path: path.join(artifactDir, 'voucher-approved-posted-dark.png'),
    fullPage: true
  });

  await approvalPage.getByText('Bank Statement Import', { exact: true }).click();
  await approvalPage.getByText('Validated CSV import', { exact: false }).waitFor();
  await approvalPage.getByRole('button', { name: 'Import for review' }).waitFor();
  await approvalPage.getByText('Bank Reconciliation', { exact: true }).click();
  await approvalPage.getByText('Match eligible bank transaction', { exact: false }).waitFor();
  await approvalPage.getByText('Financial Periods', { exact: true }).click();
  await approvalPage.getByRole('button', { name: 'Soft close' }).first().waitFor();
  await approvalPage.getByText('Profit & Loss', { exact: true }).click();
  await approvalPage.getByRole('button', { name: 'Print' }).click();
  await approvalPage.getByRole('button', { name: 'Export CSV' }).click();

  await approvalPage.setViewportSize({ width: 390, height: 844 });
  await approvalPage
    .getByRole('button', { name: /navigation/i })
    .first()
    .click()
    .catch(() => {});
  await approvalPage.screenshot({
    path: path.join(artifactDir, 'accounting-mobile-modern-dark.png'),
    fullPage: true
  });
  await owner.close();
  await approver.close();
  console.info(
    'Accounting browser acceptance completed: voucher create, separate-user approval/post, bank import/reconciliation screens, period controls, reports, print/export, mobile dark viewport.'
  );
} finally {
  await browser.close();
  await Promise.allSettled([admin?.end(), auth?.pool?.end()]);
}
