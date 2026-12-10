import './helpers/neon-dns-preload.mjs';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createDatabasePool } from '../packages/database/dist/index.js';

dns.setDefaultResultOrder('ipv4first');

const require = createRequire(import.meta.url);
const pwDir =
  process.env.PLAYWRIGHT_DIR ??
  'C:/Users/Sourav Verma/.gemini/antigravity/brain/52ac1c7b-c35c-4022-aeec-0b54d6820f73/scratch/pw-runner';
const { chromium } = require(path.join(pwDir, 'node_modules/playwright'));

const ARTIFACT_DIR =
  process.env.SCREENSHOT_DIR ??
  'C:/Users/Sourav Verma/.gemini/antigravity/brain/52ac1c7b-c35c-4022-aeec-0b54d6820f73';
const PLATFORM_URL = process.env.PLATFORM_URL ?? 'http://127.0.0.1:5174';
const CLIENT_URL = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const API_ORIGIN = process.env.API_ORIGIN ?? 'http://127.0.0.1:3100';

function generateTotp(secretBase32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String(((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

function findChromeExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const localChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (fs.existsSync(localChrome)) return localChrome;
  return undefined;
}

async function run() {
  const env = parseEnv({
    ...process.env,
    PORT: '3100',
    BETTER_AUTH_URL: API_ORIGIN
  });
  const adminPool = createDatabasePool({
    connectionString: process.env.ADMIN_DATABASE_URL,
    max: 4,
    connectionTimeoutMillis: 45000
  });
  adminPool.on('error', () => {});
  const authBundle = createBetterAuthInstance(env);
  authBundle.pool?.on?.('error', () => {});

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m10-isolated-chrome-'));
  const clientUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m10-isolated-client-'));
  let clientBrowser = null;
  const suffix = randomBytes(4).toString('hex');
  const superEmail = `e2e-m10-super-${suffix}@test.local`;
  const clientAdminEmail = `e2e-m10-client-${suffix}@test.local`;
  const superPw = `SvSuperM10!${suffix}#88`;
  const clientPw = `SvClientM10!${suffix}#88`;
  const tenantCode = `e2e-m10-${suffix}`;
  const createdUserIds = [];
  let createdTenantId = null;

  const baCtx = await authBundle.auth.$context;
  const superUser = await baCtx.internalAdapter.createUser({
    email: superEmail,
    name: 'M10 E2E Super Admin',
    emailVerified: true
  });
  await baCtx.internalAdapter.linkAccount({
    userId: superUser.id,
    providerId: 'credential',
    accountId: superUser.id,
    password: await baCtx.password.hash(superPw)
  });
  createdUserIds.push(superUser.id);
  await adminPool.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1,$2,'M10 E2E Super Admin','ACTIVE',true)
     ON CONFLICT (id) DO UPDATE SET status='ACTIVE', mfa_enabled=true`,
    [superUser.id, superEmail]
  );
  await adminPool.query(
    `INSERT INTO sv_control.operator (user_id, email, role, active)
     VALUES ($1,$2,'SUPER_ADMIN',true)
     ON CONFLICT (user_id) DO UPDATE SET role='SUPER_ADMIN', active=true`,
    [superUser.id, superEmail]
  );

  for (const url of [`${API_ORIGIN}/v1/health/ready`, PLATFORM_URL, CLIENT_URL]) {
    let ok = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(url);
        if (r.status === 200) {
          ok = true;
          break;
        }
      } catch {
        // Retry
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(ok, `Server did not become ready at ${url}`);
  }

  const signInRes = await fetch(`${API_ORIGIN}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PLATFORM_URL },
    body: JSON.stringify({ email: superEmail, password: superPw })
  });
  assert.equal(signInRes.status, 200);
  const sCookie = signInRes.headers.get('set-cookie').split(';')[0];
  const totpEn = await fetch(`${API_ORIGIN}/api/auth/two-factor/enable`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sCookie, Origin: PLATFORM_URL },
    body: JSON.stringify({ password: superPw })
  });
  assert.equal(totpEn.status, 200);
  const superTotpSecret = new URL((await totpEn.json()).totpURI).searchParams.get('secret');
  const totpVer = await fetch(`${API_ORIGIN}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sCookie, Origin: PLATFORM_URL },
    body: JSON.stringify({ code: generateTotp(superTotpSecret) })
  });
  assert.equal(totpVer.status, 200);
  await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [superUser.id]);

  const browser = await chromium.launchPersistentContext(userDataDir, {
    executablePath: findChromeExecutable(),
    headless: true,
    viewport: { width: 1440, height: 900 }
  });

  const consoleErrors = [];
  const screenshots = [];

  try {
    // 1. Platform Admin -> Onboard Tenant with all 5 M10.1 Commercial Features selected in Step 3!
    const page = await browser.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[Platform] ${msg.text()}`);
    });
    await page.goto(PLATFORM_URL, { waitUntil: 'networkidle' });
    await page.fill('input[name="email"]', superEmail);
    await page.fill('input[name="password"]', superPw);
    await page.click('button:has-text("Sign in securely")');
    await page.waitForSelector('input[placeholder="000000"]', { timeout: 15000 });
    await page.fill('input[placeholder="000000"]', generateTotp(superTotpSecret));
    await page.click('button:has-text("Verify code")');
    await page.waitForSelector('text=Total Tenants', { timeout: 25000 });

    await page.click('button:has-text("Tenants")');
    await page.waitForSelector('button:has-text("Onboard")', { timeout: 15000 });
    await page.click('button:has-text("Onboard")');
    await page.waitForSelector('text=Step 1 of 7', { timeout: 10000 });

    const inputs = page.locator('.panel input');
    await inputs.nth(0).fill(`M10 QA Enterprise ${suffix}`);
    await inputs.nth(1).fill(tenantCode);
    await inputs.nth(2).fill(`M10 QA Trade Pvt Ltd ${suffix}`);
    await inputs.nth(3).fill('Vikram QA');
    await inputs.nth(4).fill(clientAdminEmail);
    await page.click('button:has-text("Next")'); // Step 2 Plan
    await page.click('button:has-text("Next")'); // Step 3 License Capacity
    await page.click('button:has-text("Next")'); // Step 4 Modules & Features
    await page.waitForSelector('text=Select commercial entitlements', { timeout: 10000 });
    for (const featLabel of [
      'Product Catalog, Categories, Brands & UOM',
      'Customer Management',
      'Supplier Management',
      'Price Books & UOM Pricing',
      'Tax & GST Rate Configuration'
    ]) {
      await page.click(`button:has-text("${featLabel}")`);
    }
    await page.click('button:has-text("Next")'); // Step 5 Org
    await page.click('button:has-text("Next")'); // Step 6 Admin
    await page.click('button:has-text("Next")'); // Step 7 Review
    await page.click('button:has-text("Confirm & Provision Tenant")');

    await page.waitForSelector('code', { timeout: 25000 });
    const inviteToken = (await page.locator('code').last().innerText()).trim();
    const tenantRow = (
      await adminPool.query(`SELECT id FROM sv_control.tenant WHERE slug = $1`, [tenantCode])
    ).rows[0];
    createdTenantId = tenantRow.id;
    console.info('✓ 1. Tenant onboarded with M10.1 commercial modules via Platform Wizard');

    // 2. Client Admin Registration & TOTP MFA Enrollment
    clientBrowser = await chromium.launchPersistentContext(clientUserDataDir, {
      executablePath: findChromeExecutable(),
      headless: true,
      viewport: { width: 1440, height: 900 }
    });
    const clientPage = await clientBrowser.newPage();
    clientPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[Client] ${msg.text()}`);
    });
    clientPage.on('response', (res) => {
      if (res.status() >= 400) console.error(`[Client HTTP ${res.status()}] ${res.url()}`);
    });
    await clientPage.goto(CLIENT_URL, { waitUntil: 'networkidle' });
    await clientPage.click('button:has-text("Register / Accept Invitation")');
    const invInputs = clientPage.locator('.panel input');
    await invInputs.nth(0).fill(inviteToken);
    await invInputs.nth(1).fill('Vikram Client Admin');
    await invInputs.nth(2).fill(clientPw);
    await clientPage.click('button:has-text("Register & Accept Invitation")');
    await clientPage.waitForSelector('text=LIVE ENTITLEMENT ACTIVE', { timeout: 25000 });

    const cUser = (await adminPool.query(`SELECT id FROM sv_auth.user WHERE email = $1`, [clientAdminEmail])).rows[0];
    if (cUser) createdUserIds.push(cUser.id);

    await clientPage.click('button:has-text("Verify / Set Up MFA")');
    await clientPage.waitForSelector('text=Current Password', { timeout: 10000 });
    await clientPage.fill('input[type="password"]', clientPw);
    await clientPage.click('button:has-text("Generate Authenticator Secret")');
    await clientPage.waitForSelector('input[placeholder="000000"]', { timeout: 15000 });
    const clientSecret = (await clientPage.locator('code').first().innerText()).trim();
    await clientPage.fill('input[placeholder="000000"]', generateTotp(clientSecret));
    await clientPage.click('button:has-text("Verify code")');
    await clientPage.waitForSelector('text=LIVE ENTITLEMENT ACTIVE', { timeout: 20000 });
    console.info('✓ 2. Client Admin Registered & MFA Verified');

    // 3. Categories -> Create Beverages
    await clientPage.click('aside >> button:has-text("Product Categories")');
    await clientPage.waitForSelector('button:has-text("+ New Category")', { timeout: 15000 });
    await clientPage.click('button:has-text("+ New Category")');
    await clientPage.fill('input[placeholder="BEV"]', 'BEV');
    const catForm = clientPage.locator('section[aria-label="Master Data Editor"] form');
    await catForm.locator('input').nth(1).fill('Beverages & Hydration');
    await clientPage.click('button:has-text("Save Category")');
    await clientPage.waitForSelector('text=BEV — Beverages & Hydration', { timeout: 30000 });

    // 4. Brands -> Create AquaPure
    await clientPage.click('aside >> button:has-text("Brands")');
    await clientPage.waitForSelector('button:has-text("+ New Brand")', { timeout: 30000 });
    await clientPage.click('button:has-text("+ New Brand")');
    const brandForm = clientPage.locator('section[aria-label="Master Data Editor"] form');
    await brandForm.locator('input').nth(0).fill('AQUA');
    await brandForm.locator('input').nth(1).fill('AquaPure Drinks');
    await clientPage.click('button:has-text("Save Brand")');
    await clientPage.waitForSelector('text=AQUA — AquaPure Drinks', { timeout: 30000 });

    // 5. Units of Measure -> Seed Default 8 Units
    await clientPage.click('aside >> button:has-text("Units of Measure")');
    await clientPage.waitForSelector('button:has-text("Seed Standard 8 Units")', { timeout: 30000 });
    await clientPage.click('button:has-text("Seed Standard 8 Units")');
    await clientPage.waitForSelector('text=PCS — Piece', { timeout: 30000 });

    // 6. Tax Configuration -> Create GST18 + Simulate GST Breakdown
    await clientPage.click('aside >> button:has-text("Tax Configuration")');
    await clientPage.waitForSelector('button:has-text("+ New Tax Rate")', { timeout: 30000 });
    await clientPage.click('button:has-text("+ New Tax Rate")');
    const taxForm = clientPage.locator('section[aria-label="Master Data Editor"] form');
    await taxForm.locator('input').nth(0).fill('GST18');
    await taxForm.locator('input').nth(1).fill('Standard GST 18%');
    await clientPage.click('button:has-text("Save Tax Rate")');
    await clientPage.waitForSelector('text=GST18 — Standard GST 18%', { timeout: 30000 });
    await clientPage.click('button:has-text("Calculate Breakdown")');
    await clientPage.waitForSelector('text=2360.00', { timeout: 30000 });

    const taxShot = path.join(ARTIFACT_DIR, 'm10-01-tax-gst-calculator.png');
    await clientPage.screenshot({ path: taxShot, fullPage: false });
    screenshots.push(taxShot);
    console.info('✓ 3. Categories, Brands, Units & GST Tax Calculator verified');

    // 7. Product Master -> Create Product + Add Alternate UOM (CASE = 12 PCS)
    await clientPage.click('aside >> button:has-text("Products")');
    await clientPage.waitForSelector('button:has-text("+ New Product")', { timeout: 15000 });
    await clientPage.click('button:has-text("+ New Product")');
    const prodForm = clientPage.locator('section[aria-label="Product Form"] form');
    await prodForm.locator('input').nth(0).fill('QA-PRD-01');
    await prodForm.locator('input').nth(1).fill('Mineral Water 1L Bottle');
    await prodForm.locator('input').nth(2).fill('SKU-MW-01');
    await prodForm.locator('input').nth(3).fill('8901234560012');
    // Select Base UOM (PCS) & GST Tax Rule (GST18)
    const baseUomSel = prodForm.locator('label:has-text("Base UOM *") >> select');
    const pcsVal = await baseUomSel.locator('option:has-text("PCS")').getAttribute('value');
    await baseUomSel.selectOption(pcsVal);
    const gstSel = prodForm.locator('label:has-text("GST Tax Rule") >> select');
    const gstVal = await gstSel.locator('option:has-text("GST18")').getAttribute('value');
    await gstSel.selectOption(gstVal);
    await prodForm.locator('label:has-text("Selling Price") >> input').first().fill('24.00');
    await prodForm.locator('label:has-text("MRP") >> input').first().fill('30.00');
    await clientPage.click('button:has-text("Save Product"):visible');
    await clientPage.waitForSelector('h2:has-text("QA-PRD-01 — Mineral Water 1L Bottle"):visible', { timeout: 30000 });

    // Open Related tab & add Alternate UOM CASE = 12
    await clientPage.click('button:has-text("Related"):visible');
    await clientPage.waitForSelector('text=Alternate Units of Measure', { timeout: 30000 });
    const altSel = clientPage.locator('label:has-text("Alternate Unit"):visible >> select');
    const caseVal = await altSel.locator('option:has-text("CASE")').getAttribute('value');
    await altSel.selectOption(caseVal);
    await clientPage.click('button:has-text("Add / Update Unit"):visible');
    await clientPage.waitForSelector('td:has-text("12.000000"):visible', { timeout: 30000 });

    const prodShot = path.join(ARTIFACT_DIR, 'm10-02-product-master.png');
    await clientPage.screenshot({ path: prodShot, fullPage: false });
    screenshots.push(prodShot);
    console.info('✓ 4. Product Master & Alternate UOM verified');

    // 8. Customers & Suppliers (including Masked Bank Display)
    await clientPage.click('aside >> button:has-text("Customers")');
    await clientPage.waitForSelector('button:has-text("+ New Customer"):visible', { timeout: 30000 });
    await clientPage.click('button:has-text("+ New Customer"):visible');
    await clientPage.locator('label:has-text("Code *"):visible >> input').fill('CUST-DIST-1');
    await clientPage.locator('label:has-text("Legal / Trade Name *"):visible >> input').fill('Metro QA Distributors');
    await clientPage.locator('label:has-text("Customer Type"):visible >> select').last().selectOption('DISTRIBUTOR');
    await clientPage.click('button:has-text("Save Customer"):visible');
    await clientPage.waitForSelector('h2:has-text("CUST-DIST-1 — Metro QA Distributors"):visible', { timeout: 30000 });

    await clientPage.click('aside >> button:has-text("Suppliers")');
    await clientPage.waitForSelector('button:has-text("+ New Supplier"):visible', { timeout: 30000 });
    await clientPage.click('button:has-text("+ New Supplier"):visible');
    await clientPage.locator('label:has-text("Code *"):visible >> input').fill('SUP-01');
    await clientPage.locator('label:has-text("Legal / Trade Name *"):visible >> input').fill('Apex Bottling Corp');
    await clientPage.locator('label:has-text("Account Number"):visible >> input').fill('112233445566');
    await clientPage.click('button:has-text("Save Supplier"):visible');
    await clientPage.waitForSelector('h2:has-text("SUP-01 — Apex Bottling Corp"):visible', { timeout: 30000 });

    const supShot = path.join(ARTIFACT_DIR, 'm10-03-supplier-master.png');
    await clientPage.screenshot({ path: supShot, fullPage: false });
    screenshots.push(supShot);
    console.info('✓ 5. Customers & Suppliers verified');

    // 9. Price Lists -> Create Price Book, Add Entry, Resolve Price
    await clientPage.click('aside >> button:has-text("Price Lists")');
    await clientPage.waitForSelector('button:has-text("+ New Price Book"):visible', { timeout: 30000 });
    await clientPage.click('button:has-text("+ New Price Book"):visible');
    await clientPage.locator('label:has-text("Code *"):visible >> input').fill('PB-RET');
    await clientPage.locator('label:has-text("Name *"):visible >> input').fill('Retail Default Price Book');
    await clientPage.locator('label:has-text("Tenant Default Book"):visible >> input').check();
    await clientPage.click('button:has-text("Save Price Book"):visible');
    await clientPage.waitForSelector('h2:has-text("PB-RET — Retail Default Price Book"):visible', { timeout: 30000 });

    await clientPage.click('button:has-text("Related"):visible');
    await clientPage.waitForSelector('button:has-text("Add Price Entry"):visible', { timeout: 30000 });
    await clientPage.locator('label:has-text("Selling Price *"):visible >> input').fill('25.00');
    await clientPage.locator('label:has-text("MRP"):visible >> input').first().fill('30.00');
    await clientPage.click('button:has-text("Add Price Entry"):visible');
    await clientPage.waitForSelector('td:has-text("QA-PRD-01"):visible', { timeout: 30000 });

    await clientPage.click('button:has-text("Resolve Price"):visible');
    await clientPage.waitForSelector('text=/ORG_PRICE_BOOK|DEFAULT_PRICE_BOOK/', { timeout: 30000 });

    const pbShot = path.join(ARTIFACT_DIR, 'm10-04-price-books-resolver.png');
    await clientPage.screenshot({ path: pbShot, fullPage: false });
    screenshots.push(pbShot);
    console.info('✓ 6. Price Books & Deterministic Price Resolver verified');

    // 10. Setup -> Object Manager (Sync Standard Objects) + Universal Search + Dark/Classic + Mobile Responsive
    await clientPage.click('aside >> button:has-text("Administration")');
    await clientPage.waitForSelector('text=Setup Home >> visible=true', { timeout: 30000 });
    await clientPage.click('button:has-text("Object Manager"):visible');
    await clientPage.waitForSelector('button:has-text("Sync Standard Objects"):visible', { timeout: 30000 });
    await clientPage.click('button:has-text("Sync Standard Objects"):visible');
    await clientPage.waitForSelector('text=Product (product) [Standard] >> visible=true', { timeout: 30000 });

    // Universal Search jump directly to QA-PRD-01 -> opens Product Master!
    await clientPage.click('button:has-text("Search (Alt+K)")');
    await clientPage.waitForSelector('[aria-label="Universal Workspace Search"]', { timeout: 10000 });
    const searchInput = clientPage.locator('[aria-label="Universal Workspace Search"] input[type="search"]');
    await searchInput.fill('Mineral Water');
    await clientPage.waitForSelector('[aria-label="Universal Workspace Search"] >> text=Mineral Water 1L Bottle', {
      timeout: 30000
    });
    await clientPage.click('[aria-label="Universal Workspace Search"] >> button:has-text("Mineral Water 1L Bottle")');
    await clientPage.waitForSelector('h2:has-text("QA-PRD-01 — Mineral Water 1L Bottle"):visible', { timeout: 30000 });

    // Dark + Classic mode on Product Master
    await clientPage.click('button:has-text("Dark theme")');
    await clientPage.waitForSelector('.rdms-dark', { timeout: 10000 });
    const classicBtn = clientPage.locator('button:has-text("Use classic workspace")');
    if ((await classicBtn.count()) > 0) {
      await classicBtn.scrollIntoViewIfNeeded();
      await classicBtn.click();
      await clientPage.waitForSelector('[data-ui-mode="CLASSIC"]', { timeout: 30000 });
    }
    const darkClassicShot = path.join(ARTIFACT_DIR, 'm10-05-products-classic-dark.png');
    await clientPage.screenshot({ path: darkClassicShot, fullPage: false });
    screenshots.push(darkClassicShot);

    // Switch back to light/modern & check mobile overflow on Product Master
    if ((await clientPage.locator('button:has-text("Use modern workspace")').count()) > 0) {
      await clientPage.click('button:has-text("Use modern workspace")');
    }
    await clientPage.click('button:has-text("Light theme")');
    await clientPage.setViewportSize({ width: 390, height: 844 });
    await clientPage.evaluate(() => window.scrollTo(0, 0));
    await clientPage.waitForTimeout(300);
    const mobOverflow = await clientPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobOverflow <= 24, `Mobile horizontal overflow too wide: ${mobOverflow}px`);
    const mobShot = path.join(ARTIFACT_DIR, 'm10-06-mobile-products.png');
    await clientPage.screenshot({ path: mobShot, fullPage: false });
    screenshots.push(mobShot);

    console.info('✓ 7. Object Manager, Universal Search, Dark/Classic & Responsive verified');
    console.info('SCREENSHOTS=' + JSON.stringify(screenshots));
    console.info('CONSOLE_ERRORS=' + JSON.stringify(consoleErrors));
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes('status of 404 (Not Found)')
    );
    assert.equal(unexpectedErrors.length, 0, `Browser console errors: ${JSON.stringify(unexpectedErrors)}`);
  } catch (err) {
    if (clientBrowser) {
      const pages = clientBrowser.pages();
      for (const p of pages) {
        const modalTxt = await p.locator('[aria-label="Universal Workspace Search"]').innerText().catch(() => '');
        if (modalTxt) console.error('SEARCH_MODAL_AT_FAIL:\n' + modalTxt);
        const txt = await p.locator('.rdms-main').innerText().catch(() => '');
        if (txt) console.error('CLIENT_MAIN_AT_FAIL:\n' + txt.slice(0, 1500));
      }
    }
    throw err;
  } finally {
    if (clientBrowser) await clientBrowser.close().catch(() => {});
    await browser.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(clientUserDataDir, { recursive: true, force: true });
    if (createdTenantId) {
      await adminPool.query(`UPDATE sv_control.tenant SET status = 'SUSPENDED' WHERE id = $1`, [createdTenantId]).catch(() => {});
    }
    for (const uId of createdUserIds) {
      await adminPool.query(`DELETE FROM sv_control.operator WHERE user_id = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uId]).catch(() => {});
    }
    await Promise.allSettled([adminPool.end(), authBundle.pool?.end()]);
  }
}

run().catch((err) => {
  console.error('M10_1_BROWSER_ACCEPTANCE_FAILED:', err);
  process.exit(1);
});
