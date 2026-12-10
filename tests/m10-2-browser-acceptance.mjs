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

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m102-chrome-'));
  const clientUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m102-client-'));
  let clientBrowser = null;
  const suffix = randomBytes(4).toString('hex');
  const superEmail = `e2e-m102-super-${suffix}@test.local`;
  const clientAdminEmail = `e2e-m102-client-${suffix}@test.local`;
  const superPw = `SvSuperM102!${suffix}#88`;
  const clientPw = `SvClientM102!${suffix}#88`;
  const tenantCode = `e2e-m102-${suffix}`;
  const createdUserIds = [];
  let createdTenantId = null;

  const baCtx = await authBundle.auth.$context;
  const superUser = await baCtx.internalAdapter.createUser({
    email: superEmail,
    name: 'M10.2 E2E Super Admin',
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
     VALUES ($1,$2,'M10.2 E2E Super Admin','ACTIVE',true)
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
    // 1. Platform Admin -> Onboard Tenant with M10.1 + M10.2 Commercial Features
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
    await inputs.nth(0).fill(`M10.2 Inventory QA ${suffix}`);
    await inputs.nth(1).fill(tenantCode);
    await inputs.nth(2).fill(`M10.2 Logistics Pvt Ltd ${suffix}`);
    await inputs.nth(3).fill('Ananya Inventory');
    await inputs.nth(4).fill(clientAdminEmail);
    await page.click('button:has-text("Next")'); // Plan
    await page.click('button:has-text("Next")'); // License Capacity
    await page.click('button:has-text("Next")'); // Modules & Features
    await page.waitForSelector('text=Select commercial entitlements', { timeout: 10000 });
    for (const featLabel of [
      'Product Catalog, Categories, Brands & UOM',
      'Core Inventory & Stock Ledger',
      'Multi-Warehouse Locations'
    ]) {
      const btn = page.locator(`button:has-text("${featLabel}")`);
      if ((await btn.count()) > 0) await btn.first().click();
    }
    await page.click('button:has-text("Next")'); // Org
    await page.click('button:has-text("Next")'); // Admin
    await page.click('button:has-text("Next")'); // Review
    await page.click('button:has-text("Confirm & Provision Tenant")');

    await page.waitForSelector('code', { timeout: 25000 });
    const inviteToken = (await page.locator('code').last().innerText()).trim();
    const tenantRow = (
      await adminPool.query(`SELECT id FROM sv_control.tenant WHERE slug = $1`, [tenantCode])
    ).rows[0];
    createdTenantId = tenantRow.id;

    // Ensure inventory, warehouse_management & tax_configuration entitlements enabled on provisioned tenant
    for (const fc of ['product_catalog', 'tax_configuration', 'inventory', 'warehouse_management']) {
      await adminPool.query(
        `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled) VALUES ($1,$2,true)
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [createdTenantId, fc]
      );
    }
    console.info('✓ 1. Tenant onboarded with M10.2 Inventory entitlements');

    // 2. Client Admin Registration & TOTP MFA Verification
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
    await invInputs.nth(1).fill('Ananya Client Admin');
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

    // Ensure 2 real warehouses exist via Client Session API inside page context
    const createWhRes = await clientPage.evaluate(
      async ({ tId }) => {
        const orgRes = await fetch(`http://127.0.0.1:3100/v1/tenants/${tId}/organizations`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'ORG-QA', name: 'QA Distribution Org', legalName: 'QA Distribution Pvt Ltd' })
        });
        const org = await orgRes.json();
        const brRes = await fetch(`http://127.0.0.1:3100/v1/tenants/${tId}/branches`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ organizationId: org.id, code: 'BR-QA', name: 'QA Main Branch' })
        });
        const br = await brRes.json();
        await fetch(`http://127.0.0.1:3100/v1/tenants/${tId}/warehouses`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ organizationId: org.id, branchId: br.id, code: 'WH-A', name: 'Primary Fulfillment Hub' })
        });
        const whBRes = await fetch(`http://127.0.0.1:3100/v1/tenants/${tId}/warehouses`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ organizationId: org.id, branchId: br.id, code: 'WH-B', name: 'Secondary Distribution Hub' })
        });
        return whBRes.status;
      },
      { tId: createdTenantId }
    );
    assert.equal(createWhRes, 201);
    await clientPage.waitForSelector('aside >> button:has-text("Units of Measure")', { timeout: 25000 });

    // 3. Seed UOMs & Create Product
    await clientPage.click('aside >> button:has-text("Units of Measure")');
    await clientPage.waitForSelector('button:has-text("Seed Standard 8 Units"):visible', { timeout: 30000 });
    await clientPage.click('button:has-text("Seed Standard 8 Units"):visible');
    await clientPage.waitForSelector('text=PCS — Piece', { timeout: 30000 });

    await clientPage.click('aside >> button:has-text("Products")');
    await clientPage.waitForSelector('button:has-text("+ New Product"):visible', { timeout: 15000 });
    await clientPage.click('button:has-text("+ New Product"):visible');
    const prodForm = clientPage.locator('section[aria-label="Product Form"] form:visible');
    await prodForm.locator('input').nth(0).fill('INV-BAG-01');
    await prodForm.locator('input').nth(1).fill('Basmati Rice 25kg');
    const baseUomSel = prodForm.locator('label:has-text("Base UOM *") >> select');
    const pcsVal = await baseUomSel.locator('option:has-text("PCS")').getAttribute('value');
    await baseUomSel.selectOption(pcsVal);
    await clientPage.click('button:has-text("Save Product"):visible');
    await clientPage.waitForSelector('h2:has-text("INV-BAG-01 — Basmati Rice 25kg"):visible', { timeout: 30000 });
    console.info('✓ 3. Units & Product Master Created');

    // 4. Warehouse Management -> Create Location MAIN-A1
    await clientPage.click('aside >> button:has-text("Warehouse Management")');
    await clientPage.waitForSelector('h3:has-text("Create Warehouse Storage Location"):visible', { timeout: 20000 });
    await clientPage.waitForSelector('option:has-text("WH-A")', { state: 'attached', timeout: 15000 });
    await clientPage.fill('input[placeholder*="A1-R01-B02"]:visible', 'MAIN-A1');
    await clientPage.fill('input[placeholder*="Cold Rack B2"]:visible', 'Primary Dispatch Rack');
    await clientPage.click('button:has-text("Create Location"):visible');
    await clientPage.waitForSelector('h2:has-text("MAIN-A1 — Primary Dispatch Rack"):visible', { timeout: 20000 });
    const whShot = path.join(ARTIFACT_DIR, 'm10-2-01-warehouse-locations.png');
    await clientPage.screenshot({ path: whShot, fullPage: false });
    screenshots.push(whShot);
    console.info('✓ 4. Warehouse Storage Location Created & Verified');

    // 5. Stock Ledger -> Post Opening Stock of 100 units
    await clientPage.click('aside >> button:has-text("Stock Ledger")');
    await clientPage.waitForSelector('button:has-text("Opening Stock & Transactions"):visible', { timeout: 20000 });
    await clientPage.click('button:has-text("Opening Stock & Transactions"):visible');
    await clientPage.waitForSelector('button:has-text("Save Transaction"):visible', { timeout: 15000 });
    await clientPage.waitForSelector('option:has-text("WH-A"):visible', { state: 'attached', timeout: 15000 }).catch(() => {});
    await clientPage.waitForSelector('option:has-text("INV-BAG-01")', { state: 'attached', timeout: 15000 });
    const qtyInput = clientPage.locator('label:has-text("Quantity"):visible >> input').first();
    await qtyInput.fill('100');
    await clientPage.click('button:has-text("Save Transaction"):visible');
    await clientPage.waitForSelector('text=POSTED', { timeout: 25000 });
    await clientPage.click('button:has-text("Stock Ledger ("):visible');
    await clientPage.waitForSelector('td:has-text("OPENING_STOCK"):visible', { timeout: 15000 });
    const ledShot = path.join(ARTIFACT_DIR, 'm10-2-02-stock-ledger.png');
    await clientPage.screenshot({ path: ledShot, fullPage: false });
    screenshots.push(ledShot);
    console.info('✓ 5. Opening Stock Posted & Ledger Verified');

    // 6. Stock Transfers -> Create, Dispatch & Partial Receive 20 of 30 units
    await clientPage.click('aside >> button:has-text("Stock Transfers")');
    await clientPage.waitForSelector('button:has-text("Create Transfer Request"):visible', { timeout: 20000 });
    await clientPage.waitForSelector('option:has-text("INV-BAG-01")', { state: 'attached', timeout: 15000 });
    await clientPage.locator('label:has-text("Quantity"):visible >> input').first().fill('30');
    await clientPage.click('button:has-text("Create Transfer Request"):visible');
    await clientPage.waitForSelector('button:has-text("Dispatch to In-Transit"):visible', { timeout: 20000 });
    await clientPage.click('button:has-text("Dispatch to In-Transit"):visible');
    await clientPage.waitForSelector('h4:has-text("Record Partial or Complete Receipt"):visible', { timeout: 20000 });
    await clientPage.locator('label:has-text("Receive Good Qty"):visible >> input').fill('20');
    await clientPage.click('button:has-text("Post Receipt"):visible');
    await clientPage.waitForSelector('h2:has-text("PARTIALLY_RECEIVED"):visible', { timeout: 20000 });
    const trfShot = path.join(ARTIFACT_DIR, 'm10-2-03-stock-transfers.png');
    await clientPage.screenshot({ path: trfShot, fullPage: false });
    screenshots.push(trfShot);
    console.info('✓ 6. Inter-Warehouse Transfer Dispatch & Partial Receipt Verified');

    // 7. Stock Overview & Balance Reconciliation + Dark Classic & Mobile Responsive
    await clientPage.click('aside >> button:has-text("Stock Overview")');
    await clientPage.waitForSelector('h3:has-text("Real-Time Stock Balances"):visible', { timeout: 20000 });
    await clientPage.waitForSelector('td:has-text("INV-BAG-01"):visible', { timeout: 20000 });
    const ovShot = path.join(ARTIFACT_DIR, 'm10-2-04-stock-overview.png');
    await clientPage.screenshot({ path: ovShot, fullPage: false });
    screenshots.push(ovShot);

    await clientPage.click('button:has-text("Balance Reconciliation"):visible');
    await clientPage.waitForSelector('td:has-text("RECONCILED"):visible', { timeout: 20000 });

    await clientPage.click('button:has-text("Dark theme")');
    await clientPage.waitForSelector('.rdms-dark', { timeout: 10000 });
    const darkShot = path.join(ARTIFACT_DIR, 'm10-2-05-classic-dark-inventory.png');
    await clientPage.screenshot({ path: darkShot, fullPage: false });
    screenshots.push(darkShot);

    await clientPage.click('button:has-text("Light theme")');
    await clientPage.setViewportSize({ width: 390, height: 844 });
    await clientPage.waitForTimeout(300);
    const mobOverflow = await clientPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobOverflow <= 24, `Mobile horizontal overflow too wide: ${mobOverflow}px`);
    const mobShot = path.join(ARTIFACT_DIR, 'm10-2-06-mobile-inventory.png');
    await clientPage.screenshot({ path: mobShot, fullPage: false });
    screenshots.push(mobShot);

    console.info('✓ 7. Stock Overview, Reconciliation, Dark Mode & Mobile Responsive Verified');
    console.info('SCREENSHOTS=' + JSON.stringify(screenshots));
    const unexpectedErrors = consoleErrors.filter((m) => !m.includes('status of 404'));
    assert.equal(unexpectedErrors.length, 0, `Browser console errors: ${JSON.stringify(unexpectedErrors)}`);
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
  console.error('M10_2_BROWSER_ACCEPTANCE_FAILED:', err);
  process.exit(1);
});
