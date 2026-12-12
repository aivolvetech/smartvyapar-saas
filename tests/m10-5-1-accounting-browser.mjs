import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const tenantId = process.env.ACCOUNTING_BROWSER_TENANT_ID;
const ownerCookie = process.env.ACCOUNTING_BROWSER_OWNER_COOKIE;
const approverCookie = process.env.ACCOUNTING_BROWSER_APPROVER_COOKIE;
const artifactDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/m10-5-1/browser');
if (!tenantId || !ownerCookie || !approverCookie) {
  throw new Error(
    'Accounting browser acceptance requires ACCOUNTING_BROWSER_TENANT_ID, ACCOUNTING_BROWSER_OWNER_COOKIE and ACCOUNTING_BROWSER_APPROVER_COOKIE; refusing to skip authenticated workflows.'
  );
}
fs.mkdirSync(artifactDir, { recursive: true });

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
  await page.getByText('Accounting Dashboard', { exact: true }).click();
  await page.getByRole('button', { name: /Initialize book|Reload book/ }).click();
  await page.getByText('Accounting Dashboard', { exact: true }).waitFor();
  await page.screenshot({
    path: path.join(artifactDir, 'accounting-dashboard-desktop.png'),
    fullPage: true
  });

  await page.getByText('Payment Vouchers', { exact: true }).click();
  await page.getByLabel('Accounting period').selectOption({ index: 1 });
  await page.getByLabel('Debit account').selectOption({ index: 1 });
  await page.getByLabel('Credit account').selectOption({ index: 2 });
  await page.getByPlaceholder('Amount').fill('10.0000');
  await page.getByPlaceholder('Narration').fill('Browser accounting voucher');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.getByText('Server-enforced lifecycle', { exact: false }).waitFor();
  await page.screenshot({ path: path.join(artifactDir, 'voucher-created.png'), fullPage: true });

  const approver = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark'
  });
  await approver.addCookies([cookie(approverCookie)]);
  const approvalPage = await approver.newPage();
  await approvalPage.goto(baseUrl, { waitUntil: 'networkidle' });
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
}
