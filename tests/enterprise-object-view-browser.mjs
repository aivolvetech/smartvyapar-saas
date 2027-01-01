import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture } from './helpers/sales-fixture.mjs';
import { navigateWorkspace } from './helpers/workspace-navigation.mjs';

const clientUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const platformUrl = process.env.PLATFORM_URL ?? 'http://127.0.0.1:5174';
const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3344';
const artifactDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/qa/evidence/enterprise-object-view');
fs.mkdirSync(artifactDir, { recursive: true });

function totpCode(secretBase32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const h = createHmac('sha1', Buffer.from(bytes)).update(b).digest();
  const off = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function cookieObjects(setCookieHeaders, url) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders].filter(Boolean);
  return list.map((raw) => {
    const first = raw.split(';')[0] ?? '';
    const idx = first.indexOf('=');
    return { name: first.slice(0, idx), value: first.slice(idx + 1), url };
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 2,
    `Horizontal overflow at ${label}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
  );
}

const VIEWPORTS = [
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 }
];

const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const authBundle = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: apiUrl }));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined
});

const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];
const httpErrors = [];

try {
  const f = await fixture(admin, authBundle);
  await admin.query(
    `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
     SELECT $1, code, true FROM sv_control.feature_catalog
     ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
    [f.tenant]
  );
  const allPerms = await admin.query(`SELECT code FROM sv_control.permission`);
  await admin.query(
    `UPDATE sv_control.membership SET grants = $2::text[] WHERE tenant_id = $1 AND user_id = $3`,
    [f.tenant, allPerms.rows.map((r) => r.code), f.owner.id]
  );
  await admin.query(
    `INSERT INTO sv_control.ai_tenant_config
       (tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled, provider_mode, max_workflow_steps, daily_action_limit)
     VALUES ($1, true, true, true, true, 'DETERMINISTIC', 10, 500)
     ON CONFLICT (tenant_id) DO UPDATE SET
       ai_enabled=true, bi_enabled=true, action_agent_enabled=true, multi_step_workflow_enabled=true`,
    [f.tenant]
  );
  await admin.query(
    `INSERT INTO sv_data.unit_of_measure (tenant_id, code, normalized_code, name, normalized_name, created_by, updated_by)
     VALUES ($1, 'PCS', 'pcs', 'Pieces', 'pieces', $2, $2)
     ON CONFLICT DO NOTHING`,
    [f.tenant, f.owner.id]
  );

  // Provision an aal2 Platform Admin operator via /api/platform-auth
  const platEmail = `plat-eov-${randomUUID().slice(0, 6)}@sv.local`;
  const platPass = 'PlatEov#2026!';
  const ctx = await authBundle.auth.$context;
  const platUser = await ctx.internalAdapter.createUser({ email: platEmail, name: 'Platform EOV Admin', emailVerified: true });
  await ctx.internalAdapter.linkAccount({
    userId: platUser.id,
    providerId: 'credential',
    accountId: platUser.id,
    password: await ctx.password.hash(platPass)
  });
  await admin.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, 'Platform EOV Admin', 'ACTIVE', true)
     ON CONFLICT (id) DO UPDATE SET status='ACTIVE', mfa_enabled=true`,
    [platUser.id, platEmail]
  );
  await admin.query(
    `INSERT INTO sv_control.operator (user_id, email, role, active)
     VALUES ($1, $2, 'PLATFORM_ADMIN', true)
     ON CONFLICT (user_id) DO UPDATE SET role='PLATFORM_ADMIN', active=true`,
    [platUser.id, platEmail]
  );

  const pSignRes = await fetch(`${apiUrl}/api/platform-auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: platformUrl },
    body: JSON.stringify({ email: platEmail, password: platPass })
  });
  assert.equal(pSignRes.status, 200);
  const pCookie1 = pSignRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const pEnRes = await fetch(`${apiUrl}/api/platform-auth/two-factor/enable`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: pCookie1, origin: platformUrl },
    body: JSON.stringify({ password: platPass })
  });
  assert.equal(pEnRes.status, 200);
  const pEnData = await pEnRes.json();
  const pSecret = new URL(pEnData.totpURI).searchParams.get('secret');
  const pVerRes = await fetch(`${apiUrl}/api/platform-auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: pCookie1, origin: platformUrl },
    body: JSON.stringify({ code: totpCode(pSecret) })
  });
  assert.equal(pVerRes.status, 200);
  const platCookies = cookieObjects(pVerRes.headers.getSetCookie(), apiUrl);

  // ==================== 1. CLIENT PORTAL ACCEPTANCE ====================
  const clientCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await clientCtx.addCookies(cookieObjects([f.owner.cookie], apiUrl));
  const cPage = await clientCtx.newPage();
  cPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`client:${m.text()}`); });
  cPage.on('pageerror', (e) => pageErrors.push(`client:${e.message}`));
  cPage.on('response', (r) => {
    if (r.status() >= 500) serverErrors.push(`client:${r.status()} ${r.url()}`);
    else if (r.status() >= 400) httpErrors.push(`client:${r.status()} ${r.url()}`);
  });

  await cPage.goto(clientUrl, { waitUntil: 'networkidle' });
  const wsBtn = cPage.locator('.workspace-picker-list button').first();
  if (await wsBtn.count()) {
    await Promise.all([
      cPage.waitForResponse((r) => r.url().includes('/context') && r.ok()),
      wsBtn.click()
    ]);
  }
  await cPage.waitForSelector('.rdms-nav-heading');

  // Verify single-expand sidebar accordion in Client Portal
  const mastersBtn = cPage.getByRole('button', { name: 'Masters', exact: true });
  const salesBtn = cPage.getByRole('button', { name: 'Sales', exact: true });
  await mastersBtn.click();
  assert.equal(await mastersBtn.getAttribute('aria-expanded'), 'true');
  await salesBtn.click();
  assert.equal(await salesBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(await mastersBtn.getAttribute('aria-expanded'), 'false');
  await salesBtn.click();
  assert.equal(await salesBtn.getAttribute('aria-expanded'), 'false');

  // Navigate to key Universal Object Views & Security Center
  for (const label of ['Products', 'Customers', 'Suppliers', 'Sales Orders', 'Purchase Orders', 'Stock Ledger']) {
    await navigateWorkspace(cPage, label);
    await cPage.waitForLoadState('networkidle');
  }
  await navigateWorkspace(cPage, 'Products');
  await cPage.locator('table:visible').first().waitFor();
  const prodRow = cPage.locator('table:visible tbody tr button').first();
  if (await prodRow.count()) {
    await prodRow.click();
    await cPage.locator('.object-record-fields:visible').first().waitFor();
  }
  await cPage.screenshot({ path: path.join(artifactDir, 'client-products-1440.png'), fullPage: true });

  // Verify tri-state MFA UI inside Setup -> Security Center
  await cPage.getByRole('button', { name: 'Open Setup', exact: true }).click();
  await cPage.getByRole('menuitem', { name: /Security Center/i }).click();
  await cPage.waitForSelector('section[aria-label="My Security"]');
  const secText = await cPage.locator('section[aria-label="My Security"]').textContent();
  assert.ok(secText && /REQUIRED|OPTIONAL|DISABLED/.test(secText), 'Tri-state policy label missing in Security Center');
  await cPage.screenshot({ path: path.join(artifactDir, 'client-security-mfa-1440.png'), fullPage: true });

  // Verify Compact Vyapar AI Drawer + Unified Vyapar AI Workspace against live PostgreSQL API
  await cPage.getByRole('button', { name: 'Open Vyapar AI Assistant' }).click();
  await cPage.locator('aside[aria-label="Vyapar AI Assistant"]').waitFor({ state: 'visible' });
  await cPage.getByLabel('Your question').fill('How do I start using Smart Vyapar?');
  await cPage.getByRole('button', { name: 'Ask Vyapar AI', exact: true }).click();
  await cPage.getByText('Built-in guidance', { exact: false }).first().waitFor();
  await assertNoHorizontalOverflow(cPage, 'client-ai-drawer-1440');

  await cPage.getByRole('button', { name: 'Expand workspace', exact: true }).click();
  await cPage.getByLabel('Message Vyapar AI').waitFor({ state: 'visible' });

  // Live Guidance / Clarification -> clickable BI follow-up
  await cPage.getByLabel('Message Vyapar AI').fill('Show summary');
  await cPage.getByRole('button', { name: 'Send', exact: true }).click();
  await cPage.getByRole('button', { name: 'Show this month sales summary', exact: true }).first().waitFor();
  await Promise.all([
    cPage.waitForResponse((r) => r.url().includes('/m11/vyapar-ai/ask') && r.ok()),
    cPage.getByRole('button', { name: 'Show this month sales summary', exact: true }).first().click()
  ]);
  await cPage.locator('.vyapar-ai-answer .vyapar-ai-kpis').first().waitFor({ state: 'visible' });

  // Live Action Preview + Confirmation
  await cPage.getByLabel('Message Vyapar AI').fill('Create product QA AI Biscuit price 45');
  await cPage.getByRole('button', { name: 'Send', exact: true }).click();
  await cPage.getByRole('button', { name: 'Confirm and execute', exact: true }).last().click();
  await cPage.getByText('Executed successfully', { exact: false }).first().waitFor();

  // Live Multi-Step Workflow Preview + Confirmation
  await cPage.getByLabel('Message Vyapar AI').fill('Create customer QA WF Buyer and then create product QA WF Item price 55');
  await cPage.getByRole('button', { name: 'Send', exact: true }).click();
  await cPage.getByRole('button', { name: 'Confirm workflow', exact: true }).last().click();
  await cPage.getByText('Workflow completed', { exact: false }).first().waitFor();
  await cPage.screenshot({ path: path.join(artifactDir, 'client-unified-ai-1440.png'), fullPage: true });
  await cPage.locator('div[aria-label="Vyapar AI workspace"]').getByRole('button', { name: 'Close', exact: true }).click();

  // Verify shared ObjectListView row actions & RecordDetail across multiple modules (Customers, Products) without column overlap
  for (const modLabel of ['Customers', 'Products']) {
    await navigateWorkspace(cPage, modLabel);
    await cPage.waitForLoadState('networkidle');
    await cPage.locator('table:visible').first().waitFor();
    const rowActionCell = cPage.locator('table:visible tbody tr td .object-row-actions').first();
    if (await rowActionCell.count()) {
      const overlap = await cPage.evaluate(() => {
        const div = document.querySelector('table tbody tr td .object-row-actions');
        const td = div?.closest('td');
        const prevTd = td?.previousElementSibling;
        if (!div || !prevTd) return false;
        return div.getBoundingClientRect().left < prevTd.getBoundingClientRect().right - 1;
      });
      assert.equal(overlap, false, `${modLabel} .object-row-actions overlaps adjacent column`);
      await rowActionCell.getByRole('button', { name: 'Open', exact: true }).click();
      await cPage.locator('.object-record-fields:visible').first().waitFor();
    }
  }
  await navigateWorkspace(cPage, 'Products');
  await cPage.waitForLoadState('networkidle');
  for (const vp of VIEWPORTS) {
    await cPage.setViewportSize({ width: vp.width, height: vp.height });
    await assertNoHorizontalOverflow(cPage, `client-products-${vp.name}`);
    await cPage.screenshot({ path: path.join(artifactDir, `client-${vp.name}.png`), fullPage: false });
  }
  await clientCtx.close();

  // ==================== 2. PLATFORM ADMIN ACCEPTANCE ====================
  const platCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await platCtx.addCookies(platCookies);
  const pPage = await platCtx.newPage();
  pPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`platform:${m.text()}`); });
  pPage.on('pageerror', (e) => pageErrors.push(`platform:${e.message}`));
  pPage.on('response', (r) => {
    if (r.status() >= 500) serverErrors.push(`platform:${r.status()} ${r.url()}`);
    else if (r.status() >= 400) httpErrors.push(`platform:${r.status()} ${r.url()}`);
  });

  await pPage.goto(platformUrl, { waitUntil: 'networkidle' });
  await pPage.waitForSelector('.nav-group-toggle');

  // Verify single-expand sidebar accordion in Platform Admin
  const platWorkspaceBtn = pPage.locator('.nav-group-toggle', { hasText: 'Workspace' });
  const platCommercialBtn = pPage.locator('.nav-group-toggle', { hasText: 'Commercial' });
  await platCommercialBtn.click();
  assert.equal(await platCommercialBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(await platWorkspaceBtn.getAttribute('aria-expanded'), 'false');

  // Open Tenants ObjectListView + open Tenant RecordDetail
  await platWorkspaceBtn.click();
  await pPage.getByRole('button', { name: /Tenants/i }).first().click();
  await pPage.locator('table:visible').first().waitFor();
  const firstRowBtn = pPage.locator('table:visible tbody tr td button').first();
  if (await firstRowBtn.count()) {
    await firstRowBtn.click();
    await pPage.locator('.object-record-fields:visible, .record-detail:visible').first().waitFor();
  }
  await pPage.screenshot({ path: path.join(artifactDir, 'platform-tenant-detail-1440.png'), fullPage: true });

  // Verify all 6 viewports on Platform Admin
  for (const vp of VIEWPORTS) {
    await pPage.setViewportSize({ width: vp.width, height: vp.height });
    await assertNoHorizontalOverflow(pPage, `platform-${vp.name}`);
    await pPage.screenshot({ path: path.join(artifactDir, `platform-${vp.name}.png`), fullPage: false });
  }
  await platCtx.close();

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(serverErrors, [], `HTTP 5xx errors: ${serverErrors.join('; ')}`);
  assert.deepEqual(httpErrors, [], `HTTP 4xx errors: ${httpErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
  console.info('Enterprise Object View & 6-viewport browser acceptance passed cleanly!');
} finally {
  await browser.close();
  await admin.end();
}
