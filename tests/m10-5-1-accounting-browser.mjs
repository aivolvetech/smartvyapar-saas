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
let organizationId = process.env.ACCOUNTING_BROWSER_ORGANIZATION_ID;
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
  organizationId = synthetic.organization;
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
        'accounting.bank.manage',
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

const apiBaseUrl = process.env.API_URL ?? 'http://127.0.0.1:3344/v1';
async function apiJson(cookieValue, route, method = 'GET', body) {
  const response = await fetch(`${apiBaseUrl}${route}`, {
    method,
    headers: {
      Cookie: cookieValue,
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${route} failed (${response.status}): ${JSON.stringify(payload)}`);
  return payload;
}

const cookie = (value) => {
  const [name, ...rest] = value.split('=');
  return { name, value: rest.join('='), url: baseUrl };
};
const openModule = async (targetPage, label) => {
  await targetPage
    .locator('nav[aria-label="Modules"] button')
    .filter({ hasText: label })
    .first()
    .click();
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
  if (await workspace.count()) {
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/context') && response.ok()),
      workspace.click()
    ]);
  }
  await page.getByRole('button', { name: 'Accounting Dashboard', exact: true }).click();
  const initializeButton = page.getByRole('button', { name: /Initialize book|Reload book/ });
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('button')).some(
      (button) => /Initialize book|Reload book/.test(button.textContent ?? '') && !button.disabled
    )
  );
  if (await initializeButton.isVisible().catch(() => false)) await initializeButton.click();
  await page.getByRole('heading', { name: 'Accounting Dashboard', exact: true }).waitFor();
  await page.screenshot({
    path: path.join(artifactDir, 'accounting-dashboard-desktop.png'),
    fullPage: true
  });

  await openModule(page, 'Payment Vouchers');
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
  await accountValue('Debit account', '2000');
  await accountValue('Credit account', '1010');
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
  const ownerBook = await apiJson(
    ownerCookie,
    `/tenants/${tenantId}/accounting/initialize`,
    'POST',
    { organizationId }
  );
  const ownerVouchers = await apiJson(
    ownerCookie,
    `/tenants/${tenantId}/accounting/vouchers?bookId=${ownerBook.book.id}`
  );
  const browserVoucher = ownerVouchers.find(
    (voucher) => voucher.narration === 'Browser accounting voucher' && voucher.status === 'PENDING_APPROVAL'
  );
  if (!browserVoucher?.id) throw new Error('Pending browser voucher was not returned by the API');

  const approver = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark'
  });
  await approver.addCookies([cookie(approverCookie)]);
  const approvalPage = await approver.newPage();
  await approvalPage.goto(baseUrl, { waitUntil: 'networkidle' });
  const approverWorkspace = approvalPage.locator('.workspace-picker-list button').first();
  if (await approverWorkspace.count()) {
    await Promise.all([
      approvalPage.waitForResponse((response) => response.url().includes('/context') && response.ok()),
      approverWorkspace.click()
    ]);
  }
  await approvalPage.getByRole('button', { name: 'Accounting Dashboard', exact: true }).click();
  const approverInitializeButton = approvalPage.getByRole('button', { name: /Initialize book|Reload book/ });
  await approvalPage.waitForFunction(() =>
    Array.from(document.querySelectorAll('button')).some(
      (button) => /Initialize book|Reload book/.test(button.textContent ?? '') && !button.disabled
    )
  );
  if (await approverInitializeButton.isVisible().catch(() => false)) await approverInitializeButton.click();
  await approvalPage.getByRole('heading', { name: 'Accounting Dashboard', exact: true }).waitFor();
  await openModule(approvalPage, 'Pending Approvals');
  const browserVoucherRow = approvalPage.locator('table:visible tbody tr').first();
  await browserVoucherRow.getByRole('button', { name: 'Approve' }).click();
  let approvedVoucher;
  for (let attempt = 0; attempt < 20; attempt++) {
    const vouchers = await apiJson(
      approverCookie,
      `/tenants/${tenantId}/accounting/vouchers?bookId=${ownerBook.book.id}`
    );
    approvedVoucher = vouchers.find((voucher) => voucher.id === browserVoucher.id);
    if (approvedVoucher?.status === 'APPROVED') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (approvedVoucher?.status !== 'APPROVED')
    throw new Error(`Voucher approval did not complete (status=${approvedVoucher?.status ?? 'missing'})`);
  await browserVoucherRow.getByRole('button', { name: 'Post' }).click();
  let postedVoucherStatus;
  for (let attempt = 0; attempt < 20; attempt++) {
    const vouchers = await apiJson(
      approverCookie,
      `/tenants/${tenantId}/accounting/vouchers?bookId=${ownerBook.book.id}`
    );
    postedVoucherStatus = vouchers.find((voucher) => voucher.id === browserVoucher.id);
    if (postedVoucherStatus?.status === 'POSTED') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (postedVoucherStatus?.status !== 'POSTED')
    throw new Error(`Voucher posting did not complete (status=${postedVoucherStatus?.status ?? 'missing'})`);
  const initialized = await apiJson(
    approverCookie,
    `/tenants/${tenantId}/accounting/initialize`,
    'POST',
    { organizationId }
  );
  const bookId = initialized.book.id;
  const bankAccount = initialized.accounts.find((account) => account.code === '1010');
  if (!bankAccount || bankAccount.control_type !== 'BANK')
    throw new Error('Synthetic BANK control account was not initialized');
  const vouchers = await apiJson(
    approverCookie,
    `/tenants/${tenantId}/accounting/vouchers?bookId=${bookId}`
  );
  const postedVoucher = vouchers.find((voucher) => voucher.id === browserVoucher.id && voucher.status === 'POSTED');
  if (!postedVoucher?.journal_id) throw new Error('Posted browser voucher was not returned by the API');
  const postedJournal = await apiJson(
    approverCookie,
    `/tenants/${tenantId}/accounting/journals/${postedVoucher.journal_id}`
  );
  const bankLine = postedJournal.lines?.find((line) => line.account_id === bankAccount.id);
  if (!bankLine || Number(bankLine.credit) !== 10)
    throw new Error('Posted payment did not credit the BANK ledger by INR 10');
  await approvalPage.screenshot({
    path: path.join(artifactDir, 'voucher-approved-posted-dark.png'),
    fullPage: true
  });

  await openModule(approvalPage, 'Bank Accounts');
  await approvalPage.getByLabel('Bank GL account').selectOption(bankAccount.id);
  await approvalPage.getByPlaceholder('Bank name').fill('Synthetic QA Bank');
  await approvalPage.getByPlaceholder('Account name').fill('Synthetic Operating Account');
  await approvalPage.getByPlaceholder('Last 4 digits').fill('4242');
  await approvalPage.getByRole('button', { name: 'Save bank account' }).click();
  await Promise.race([
    approvalPage.getByText('Bank account created.', { exact: true }).waitFor(),
    approvalPage.getByRole('alert').waitFor().then(async () => {
      throw new Error(`Bank account setup failed: ${await approvalPage.getByRole('alert').innerText()}`);
    })
  ]);

  await openModule(approvalPage, 'Bank Statement Import');
  await approvalPage.getByText('Validated CSV import', { exact: false }).waitFor();
  await approvalPage
    .locator('textarea')
    .fill('date,debit,credit,reference,description\n2026-01-01,10,,BROWSER-BANK-1,Payment');
  await approvalPage.getByRole('button', { name: 'Import for review' }).waitFor();
  await approvalPage.getByRole('button', { name: 'Import for review' }).click();
  await Promise.race([
    approvalPage.getByText('Statement imported for review; no journal was created.', { exact: true }).waitFor(),
    approvalPage.getByRole('alert').waitFor().then(async () => {
      throw new Error(`Bank statement import failed: ${await approvalPage.getByRole('alert').innerText()}`);
    })
  ]);

  await openModule(approvalPage, 'Bank Reconciliation');
  await approvalPage.getByText('Match eligible bank transaction', { exact: false }).waitFor();
  const bankTransactionSelect = approvalPage.locator('select[aria-label="Bank transaction"]:visible');
  await approvalPage.waitForFunction(() => {
    return Array.from(document.querySelectorAll('select[aria-label="Bank transaction"]')).some(
      (select) => select.getBoundingClientRect().width > 0 && select.options.length > 1
    );
  });
  await bankTransactionSelect.selectOption({ index: 1 });
  await approvalPage.getByLabel('Eligible posted journal').fill(postedVoucher.journal_id);
  await approvalPage.getByLabel('Reconciliation amount').fill('5');
  await approvalPage.getByRole('button', { name: 'Match transaction' }).click();
  await approvalPage.getByText('Bank transaction reconciled.', { exact: true }).waitFor();
  await bankTransactionSelect.selectOption({ index: 1 });
  await approvalPage.getByLabel('Eligible posted journal').fill(postedVoucher.journal_id);
  await approvalPage.getByLabel('Reconciliation amount').fill('5');
  await approvalPage.getByRole('button', { name: 'Match transaction' }).click();
  await approvalPage.getByText('Bank transaction reconciled.', { exact: true }).waitFor();
  approvalPage.once('dialog', (dialog) => dialog.accept('Browser QA reversal'));
  await approvalPage.getByRole('button', { name: 'Reverse' }).first().click();
  await approvalPage.getByText('Reconciliation reversed.', { exact: true }).waitFor();
  await openModule(approvalPage, 'Financial Periods');
  await approvalPage.getByRole('button', { name: 'Soft close' }).first().waitFor();
  await openModule(approvalPage, 'Profit & Loss');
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
    'Accounting browser acceptance completed: voucher create, separate-user approval/post, posted BANK ledger assertion, populated import, partial/full reconciliation, reversal, period controls, reports, print/export, mobile dark viewport.'
  );
} finally {
  await browser.close();
  await Promise.allSettled([admin?.end(), auth?.pool?.end()]);
}
