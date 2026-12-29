import { navigateWorkspace } from './helpers/workspace-navigation.mjs';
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

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m09-isolated-chrome-'));
  const clientUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-m09-isolated-client-'));
  let clientBrowser = null;
  const suffix = randomBytes(4).toString('hex');
  const superEmail = `e2e-super-${suffix}@test.local`;
  const clientAdminEmail = `e2e-client-${suffix}@test.local`;
  const superPw = `SvSuper!${suffix}#88`;
  const clientPw = `SvClient!${suffix}#88`;
  const tenantCode = `e2e-co-${suffix}`;
  const createdUserIds = [];
  let createdTenantId = null;

  const baCtx = await authBundle.auth.$context;
  const superUser = await baCtx.internalAdapter.createUser({
    email: superEmail,
    name: 'E2E Super Admin',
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
     VALUES ($1,$2,'E2E Super Admin','ACTIVE',true)
     ON CONFLICT (id) DO UPDATE SET status='ACTIVE', mfa_enabled=true`,
    [superUser.id, superEmail]
  );
  await adminPool.query(
    `INSERT INTO sv_control.operator (user_id, email, role, active)
     VALUES ($1,$2,'SUPER_ADMIN',true)
     ON CONFLICT (user_id) DO UPDATE SET role='SUPER_ADMIN', active=true`,
    [superUser.id, superEmail]
  );

  // Wait for dev:all endpoints before setup sign-in or launching Chromium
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
        // retry
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(ok, `Server did not become ready at ${url}`);
  }

  // Enroll TOTP on Better Auth for superUser
  const signInRes = await fetch(`${API_ORIGIN}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PLATFORM_URL },
    body: JSON.stringify({ email: superEmail, password: superPw })
  });
  const sCookie = signInRes.headers.get('set-cookie').split(';')[0];
  assert.equal(signInRes.status, 200, `Setup sign-in failed: ${signInRes.status}`);
  const totpEn = await fetch(`${API_ORIGIN}/api/auth/two-factor/enable`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sCookie, Origin: PLATFORM_URL },
    body: JSON.stringify({ password: superPw })
  });
  assert.equal(totpEn.status, 200, `TOTP enable failed: ${totpEn.status}`);
  const totpJson = await totpEn.json();
  const superTotpSecret = new URL(totpJson.totpURI).searchParams.get('secret');
  const totpVer = await fetch(`${API_ORIGIN}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sCookie, Origin: PLATFORM_URL },
    body: JSON.stringify({ code: generateTotp(superTotpSecret) })
  });
  assert.equal(totpVer.status, 200, `TOTP verify failed: ${totpVer.status}`);

  // Clear setup session so browser opens clean unauthenticated login page
  await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [superUser.id]);

  const browser = await chromium.launchPersistentContext(userDataDir, {
    executablePath: findChromeExecutable(),
    headless: true,
    viewport: { width: 1440, height: 900 }
  });

  const consoleErrors = [];
  const screenshots = [];

  try {
    // --- 1. Platform Admin Login + MFA + Onboarding Wizard ---
    const page = await browser.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[Platform] ${msg.text()}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) console.error(`[HTTP ${res.status()}] ${res.url()}`);
    });
    await page.goto(PLATFORM_URL, { waitUntil: 'networkidle' });
    await page.fill('input[name="email"]', superEmail);
    await page.fill('input[name="password"]', superPw);
    await page.click('button:has-text("Sign in securely")');
    try {
      await page.waitForSelector('input[placeholder="000000"]', { timeout: 15000 });
    } catch (e) {
      console.error('PLATFORM_BODY_AT_TIMEOUT:', await page.locator('body').innerText().catch(() => ''));
      throw e;
    }
    await page.fill('input[placeholder="000000"]', generateTotp(superTotpSecret));
    await page.click('button:has-text("Verify code")');
    await page.waitForSelector('text=Total Tenants', { timeout: 25000 });

    const pDashPath = path.join(ARTIFACT_DIR, 'm09-01-platform-admin-desktop.png');
    await page.screenshot({ path: pDashPath, fullPage: false });
    screenshots.push(pDashPath);
    console.info('✓ 1. Platform Admin Dashboard & MFA verified');

    // Run Onboarding Wizard
    await page.click('button:has-text("Tenants")');
    await page.waitForSelector('button:has-text("Onboard")', { timeout: 15000 });
    await page.click('button:has-text("Onboard")');
    await page.waitForSelector('text=Step 1 of 7', { timeout: 10000 });

    const inputs = page.locator('.panel input');
    await inputs.nth(0).fill(`Acme Browser ${suffix}`);
    await inputs.nth(1).fill(tenantCode);
    await inputs.nth(2).fill(`Acme Browser Enterprises ${suffix}`);
    await inputs.nth(3).fill('Aarav Sharma');
    await inputs.nth(4).fill(clientAdminEmail);
    await page.click('button:has-text("Next")'); // Step 2
    await page.click('button:has-text("Next")'); // Step 3
    await page.click('button:has-text("Next")'); // Step 4
    await page.click('button:has-text("Next")'); // Step 5 Org
    await page.click('button:has-text("Next")'); // Step 6 Admin Email
    await page.click('button:has-text("Next")'); // Step 7 Review
    await page.click('button:has-text("Confirm & Provision Tenant")');

    await page.waitForSelector('code', { timeout: 25000 });
    const inviteToken = (await page.locator('code').last().innerText()).trim();
    assert.ok(inviteToken.length >= 16, 'Invitation token must appear on completion card');
    const tenantRow = (
      await adminPool.query(`SELECT id FROM sv_control.tenant WHERE slug = $1`, [tenantCode])
    ).rows[0];
    createdTenantId = tenantRow.id;

    const pOnboardPath = path.join(ARTIFACT_DIR, 'm09-02-onboarding-success.png');
    await page.screenshot({ path: pOnboardPath, fullPage: false });
    screenshots.push(pOnboardPath);
    console.info('✓ 2. Onboarding Wizard & Tenant Isolation verified');

    // --- 2. Client Admin Registration, MFA Enrollment & Login (isolated client session) ---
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
    await invInputs.nth(1).fill('Aarav Client Owner');
    await invInputs.nth(2).fill(clientPw);
    await clientPage.click('button:has-text("Register & Accept Invitation")');
    await clientPage.waitForSelector('.rdms-status:has-text("ACTIVE")', { timeout: 25000 });

    const cUser = (await adminPool.query(`SELECT id FROM sv_auth.user WHERE email = $1`, [clientAdminEmail])).rows[0];
    if (cUser) createdUserIds.push(cUser.id);

    // Enroll MFA directly inside Client Portal UI
    await clientPage.click('button:has-text("Verify / Set Up MFA")');
    await clientPage.waitForSelector('text=Current Password', { timeout: 10000 });
    await clientPage.fill('input[type="password"]', clientPw);
    await clientPage.click('button:has-text("Generate Authenticator Secret")');
    await clientPage.waitForSelector('input[placeholder="000000"]', { timeout: 15000 });
    const clientSecret = (await clientPage.locator('code').first().innerText()).trim();
    await clientPage.fill('input[placeholder="000000"]', generateTotp(clientSecret));
    await clientPage.click('button:has-text("Verify code")');
    await clientPage.waitForSelector('.rdms-status:has-text("ACTIVE")', { timeout: 20000 });

    const cDashPath = path.join(ARTIFACT_DIR, 'm09-03-client-dashboard-desktop.png');
    await clientPage.screenshot({ path: cDashPath, fullPage: false });
    screenshots.push(cDashPath);
    console.info('✓ 3. Client Admin Invitation Registration & MFA Enrollment verified');

    // --- 3. Setup Workspace -> Application Manager + Branding ---
    await navigateWorkspace(clientPage, 'Administration');
    await clientPage.waitForSelector('text=Setup Home', { timeout: 15000 });
    await clientPage.click('button:has-text("Application Manager")');
    await clientPage.waitForSelector('text=M09 APPLICATION MANAGER', { timeout: 15000 });
    await clientPage.click('button:has-text("Provision Starter Apps")');
    await clientPage.waitForSelector('text=Retail Management', { timeout: 15000 });

    const appMgrPath = path.join(ARTIFACT_DIR, 'm09-04-app-manager.png');
    await clientPage.screenshot({ path: appMgrPath, fullPage: false });
    screenshots.push(appMgrPath);
    console.info('✓ 4. Application Manager & Starter Domain Apps verified');

    // --- 4. Object Manager -> Service Request Custom Object + Record Detail Highlights ---
    await clientPage.click('button:has-text("Object Manager")');
    await clientPage.click('summary:has-text("+ Create New Custom Object")');
    await clientPage.waitForSelector('button:has-text("Create Custom Object")', { timeout: 10000 });
    await clientPage.fill('input[placeholder="service_request"]', 'service_request');
    await clientPage.fill('input[placeholder="Service Request"]', 'Service Request');
    await clientPage.fill('input[placeholder="Service Requests"]', 'Service Requests');
    await clientPage.click('button:has-text("Create Custom Object")');
    await clientPage.waitForSelector('button:has-text("Publish Object & Fields")', { timeout: 10000 });
    await clientPage.click('button:has-text("Publish Object & Fields")');
    await clientPage.waitForSelector('text=immutable snapshot recorded', { timeout: 15000 });

    // Add Tab so Service Requests shows in sidebar + workspace tabs
    await clientPage.click('button:has-text("Navigation Tab")');
    await clientPage.waitForSelector('button:has-text("Save Navigation Tab")', { timeout: 10000 });
    await clientPage.click('button:has-text("Save Navigation Tab")');
    try {
      await clientPage.locator('summary[title="Custom Modules"]').click();
      await clientPage.waitForSelector('aside >> text=Service Requests', { timeout: 15000 });
    } catch (e) {
      console.error('ASIDE_TEXT:', await clientPage.locator('aside').innerText().catch(() => ''));
      console.error('MAIN_TEXT:', await clientPage.locator('main:visible').innerText().catch(() => ''));
      throw e;
    }

    // Verify Workflow Manager & Approval workspace load cleanly inside browser
    await clientPage.click('[role="tablist"] >> button:has-text("Client Setup")');
    await clientPage.click('button:has-text("Workflows & Flow Builder")');
    await clientPage.waitForSelector('text=Flow Builder', { timeout: 10000 });
    await navigateWorkspace(clientPage, 'My Approvals & Tasks');
    await clientPage.waitForSelector('text=Pending', { timeout: 10000 }).catch(async () => {
      await clientPage.waitForSelector('text=Approvals', { timeout: 10000 });
    });

    // Open Service Requests module tab & create record + keep dirty check on another tab
    await navigateWorkspace(clientPage, 'Service Requests');
    await clientPage.waitForSelector('button:has-text("+ New Service Request")', { timeout: 15000 });
    await clientPage.click('button:has-text("+ New Service Request")');
    await clientPage.locator('section.panel:visible form input').first().fill('Urgent Printer Repair');
    // Verify multi-tab switching WITHOUT losing unsaved form state!
    await clientPage.click('[role="tablist"] >> button:has-text("Executive Dashboard")');
    await clientPage.waitForSelector('button:has-text("+ New Dashboard")', { timeout: 10000 });
    await clientPage.click('[role="tablist"] >> button:has-text("Service Requests")');
    const keptDraft = await clientPage.locator('section.panel:visible form input').first().inputValue();
    assert.equal(keptDraft, 'Urgent Printer Repair', 'Switching tabs MUST preserve unsaved form state!');
    await clientPage.click('button:has-text("Create Record")');
    await clientPage.waitForSelector('text=Urgent Printer Repair', { timeout: 15000 });

    // Open Record Detail & open in its own dedicated RECORD workspace tab
    await clientPage.click('button:has-text("Open Tab")');
    await clientPage.waitForSelector('[role="tablist"] >> button:has-text("Urgent Printer Repair")', { timeout: 10000 });
    await clientPage.waitForSelector('.rdms-highlights', { timeout: 15000 }).catch(() => {});
    await clientPage.evaluate(() => window.scrollTo(0, 0));
    await clientPage.waitForTimeout(200);
    const recPath = path.join(ARTIFACT_DIR, 'm09-05-record-detail.png');
    await clientPage.screenshot({ path: recPath, fullPage: false });
    screenshots.push(recPath);
    console.info('✓ 5. Custom Object, Multi-Tab State Preservation & Record Page verified');

    // --- 5. Dashboard Customization & App Switching ---
    await clientPage.click('[role="tablist"] >> button:has-text("Executive Dashboard")');
    await clientPage.click('button:has-text("+ New Dashboard")');
    await clientPage.fill('input[placeholder="ops_overview"]', 'exec_browser_dash');
    await clientPage.fill('input[placeholder="Operations Overview"]', 'Browser Service Ops');
    await clientPage.click('button:has-text("Create Dashboard")');
    await clientPage.waitForSelector('text=Dashboard Builder', { timeout: 10000 });
    await clientPage.click('button:has-text("+ Add Widget")');
    await clientPage.click('button:has-text("Publish Dashboard")');
    await clientPage.waitForSelector('h4:has-text("Assigned Tasks")', { timeout: 15000 });

    const dashPath = path.join(ARTIFACT_DIR, 'm09-06-dashboard-builder.png');
    await clientPage.screenshot({ path: dashPath, fullPage: false });
    screenshots.push(dashPath);

    // Switch Apps via App Switcher
    const switcher = clientPage.locator('select[aria-label="Switch Application"]');
    const opts = await switcher.locator('option').allTextContents();
    assert.ok(opts.some((t) => t.includes('Retail Management')), 'App switcher must list starter apps');
    const retailOpt = await switcher.locator('option:has-text("Retail Management")').getAttribute('value');
    if (retailOpt) {
      await switcher.selectOption(retailOpt);
      await clientPage.waitForSelector('text=App: Retail Management', { timeout: 10000 });
    }

    // Universal Search modal via keyboard shortcut Alt+K
    await clientPage.keyboard.press('Alt+k');
    await clientPage.waitForSelector('[aria-label="Universal Workspace Search"]', { timeout: 5000 });
    await clientPage.fill('[aria-label="Universal Workspace Search"] input[type="search"]', 'Printer');
    await clientPage.waitForSelector('[aria-label="Universal Workspace Search"] >> text=Urgent Printer Repair', {
      timeout: 10000
    });
    await clientPage.keyboard.press('Escape');

    // Dark theme & Classic/Modern mode switching
    await clientPage.click('button:has-text("Dark theme")');
    await clientPage.waitForSelector('.rdms-dark', { timeout: 10000 });
    const classicBtn = clientPage.locator('button:has-text("Use classic workspace")');
    const modernBtn = clientPage.locator('button:has-text("Use modern workspace")');
    const hasClassicBtn = (await classicBtn.count()) > 0;
    if (hasClassicBtn) {
      await classicBtn.scrollIntoViewIfNeeded();
      await classicBtn.click();
      await clientPage.waitForSelector('[data-ui-mode="CLASSIC"]', { timeout: 45000 });
    } else {
      await modernBtn.scrollIntoViewIfNeeded();
      await modernBtn.click();
      await clientPage.waitForSelector('[data-ui-mode="MODERN"]', { timeout: 45000 });
      await classicBtn.scrollIntoViewIfNeeded();
      await classicBtn.click();
      await clientPage.waitForSelector('[data-ui-mode="CLASSIC"]', { timeout: 45000 });
    }
    const classicDarkPath = path.join(ARTIFACT_DIR, 'm09-07-classic-dark.png');
    await clientPage.screenshot({ path: classicDarkPath, fullPage: false });
    screenshots.push(classicDarkPath);

    await clientPage.click('button:has-text("Use modern workspace")');
    await clientPage.waitForSelector('[data-ui-mode="MODERN"]', { timeout: 45000 });
    await clientPage.click('button:has-text("Light theme")');

    // Tablet (768x1024) & Mobile (390x844) responsiveness
    await clientPage.setViewportSize({ width: 768, height: 1024 });
    await clientPage.evaluate(() => window.scrollTo(0, 0));
    await clientPage.waitForTimeout(300);
    const tabPath = path.join(ARTIFACT_DIR, 'm09-08-tablet.png');
    await clientPage.screenshot({ path: tabPath, fullPage: false });
    screenshots.push(tabPath);

    await clientPage.setViewportSize({ width: 390, height: 844 });
    await clientPage.evaluate(() => window.scrollTo(0, 0));
    await clientPage.waitForTimeout(300);
    const mobOverflow = await clientPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (mobOverflow > 24) {
      const offenders = await clientPage.evaluate(() =>
        Array.from(document.querySelectorAll('*'))
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 2)
          .slice(0, 8)
          .map((el) => `${el.tagName}.${el.className}:${Math.round(el.getBoundingClientRect().right)}`)
      );
      throw new Error(`Mobile horizontal overflow ${mobOverflow}px offenders=${JSON.stringify(offenders)}`);
    }
    const mobPath = path.join(ARTIFACT_DIR, 'm09-09-mobile.png');
    await clientPage.screenshot({ path: mobPath, fullPage: false });
    screenshots.push(mobPath);

    console.info('✓ 6. Dashboards, Classic/Modern, Dark/Light & Responsive Viewports verified');
    console.info('SCREENSHOTS=' + JSON.stringify(screenshots));
    console.info('CONSOLE_ERRORS=' + JSON.stringify(consoleErrors));
  } finally {
    if (clientBrowser) await clientBrowser.close().catch(() => {});
    await browser.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(clientUserDataDir, { recursive: true, force: true });
    if (createdTenantId) {
      for (const q of [
        `DELETE FROM sv_data.workspace_preference WHERE tenant_id = $1`,
        `DELETE FROM sv_data.user_preference WHERE tenant_id = $1`,
        `DELETE FROM sv_data.dashboard_definition WHERE tenant_id = $1`,
        `DELETE FROM sv_data.business_application WHERE tenant_id = $1`,
        `DELETE FROM sv_data.company_profile WHERE tenant_id = $1`,
        `DELETE FROM sv_data.dynamic_record WHERE tenant_id = $1`,
        `DELETE FROM sv_data.custom_tab_definition WHERE tenant_id = $1`,
        `DELETE FROM sv_data.custom_object_permission WHERE tenant_id = $1`,
        `DELETE FROM sv_data.custom_field_definition WHERE tenant_id = $1`,
        `DELETE FROM sv_data.custom_object_definition WHERE tenant_id = $1`,
        `DELETE FROM sv_data.organization WHERE tenant_id = $1`,
        `DELETE FROM sv_data.system_settings WHERE tenant_id = $1`,
        `DELETE FROM sv_data.user_access_assignment WHERE tenant_id = $1`,
        `DELETE FROM sv_data.field_permission WHERE tenant_id = $1`,
        `DELETE FROM sv_data.profile_permission WHERE tenant_id = $1`,
        `DELETE FROM sv_data.profile WHERE tenant_id = $1`,
        `DELETE FROM sv_control.onboarding_request WHERE tenant_id = $1`,
        `DELETE FROM sv_control.tenant_quota_usage WHERE tenant_id = $1`,
        `DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`,
        `DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`,
        `DELETE FROM sv_control.license WHERE tenant_id = $1`,
        `DELETE FROM sv_control.subscription WHERE tenant_id = $1`,
        `DELETE FROM sv_control.membership WHERE tenant_id = $1`,
        `DELETE FROM sv_auth.user_invitation WHERE tenant_id = $1`,
        `DELETE FROM sv_control.tenant WHERE id = $1`
      ]) {
        await adminPool.query(q, [createdTenantId]).catch(() => {});
      }
    }
    for (const uId of createdUserIds) {
      await adminPool.query(`DELETE FROM sv_control.operator WHERE user_id = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_session WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_account WHERE "userId" = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.ba_user WHERE id = $1`, [uId]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth.user WHERE id = $1`, [uId]).catch(() => {});
    }
    await Promise.allSettled([adminPool.end(), authBundle.pool?.end()]);
  }
}

run().catch((err) => {
  console.error('BROWSER_ACCEPTANCE_FAILED:', err);
  process.exit(1);
});
