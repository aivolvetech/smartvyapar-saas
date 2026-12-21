import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture, stopApi, baseUrl, localQa } from './helpers/sales-fixture.mjs';

assert.ok(localQa, 'Use setup-local-qa.mjs; hosted databases are not permitted');
const out = path.resolve(process.env.SCREENSHOT_DIR ?? '/workspace/mobile-foundation-evidence');
fs.mkdirSync(out, { recursive: true });
const origin = 'http://127.0.0.1:8091';
const db = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
const results = [];
const consoleErrors = [];
const privateValues = [];
function redact(value) {
  let text = String(value);
  for (const secret of privateValues) if (secret) text = text.replaceAll(secret, '[REDACTED]');
  return text;
}
let credentials, browser;
function totp(secret) {
  const bits = [...secret]
    .map((character) =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character).toString(2).padStart(5, '0')
    )
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
async function check(name, callback) {
  await callback();
  results.push({ name, status: 'PASS' });
  console.info(`PASS ${name}`);
}
const api = spawn(process.execPath, ['apps/api/dist/main.js'], {
  env: { ...process.env, PORT: new URL(baseUrl).port, BETTER_AUTH_URL: baseUrl },
  stdio: 'ignore'
});
const web = spawn('npm', ['run', 'web', '-w', '@sv/mobile', '--', '--port', '8091'], {
  env: {
    ...process.env,
    EXPO_PUBLIC_API_ORIGIN: baseUrl,
    EXPO_PUBLIC_CLIENT_ORIGIN: 'http://127.0.0.1:5173',
    EXPO_NO_TELEMETRY: '1',
    __UNSAFE_EXPO_HOME_DIRECTORY: process.env.SV_EXPO_QA_HOME ?? '/workspace/.cache/expo',
    CI: '1'
  },
  stdio: 'ignore',
  detached: true
});
try {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (
      await fetch(`${baseUrl}/v1/health/ready`)
        .then((response) => response.ok)
        .catch(() => false)
    )
      break;
    if (api.exitCode !== null || attempt === 119)
      throw new Error('Mobile QA API did not become ready within 30 seconds.');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const f = await fixture(db, auth, (value) => {
    credentials = value;
    privateValues.push(value.password, value.owner.totpSecret);
  });
  for (let attempt = 0; attempt < 180; attempt++) {
    if (
      await fetch(origin)
        .then((response) => response.ok)
        .catch(() => false)
    )
      break;
    if (attempt === 179) throw new Error('Expo web preview did not become ready');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH ?? '/usr/bin/chromium',
    headless: true
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage(),
    exceptions = [];
  page.on('pageerror', (error) => exceptions.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  const capture = async (name) =>
    page.screenshot({
      path: path.join(out, `${name}.png`),
      mask: [
        page.locator('input[type=password]'),
        page.getByLabel('Private authenticator setup key')
      ],
      fullPage: true
    });
  await check('Expo web sign-in and actual Better Auth TOTP challenge', async () => {
    await page.goto(origin);
    await page.getByLabel('Work email', { exact: true }).fill(credentials.owner.email);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await capture('login-390');
    await page.getByRole('button', { name: 'Sign in securely', exact: true }).click();
    await page
      .getByLabel('Six-digit authenticator code', { exact: true })
      .fill(totp(credentials.owner.totpSecret));
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    await page.getByText('Choose your workspace', { exact: true }).waitFor();
  });
  await check('Authorized tenant, organization, branch and warehouse selection', async () => {
    await page.getByRole('button', { name: f.tenantName, exact: true }).click();
    const org = (
      await db.query('SELECT name FROM sv_data.organization WHERE tenant_id=$1 AND id=$2', [
        f.tenant,
        f.organization
      ])
    ).rows[0];
    const branch = (
      await db.query('SELECT name FROM sv_data.branch WHERE tenant_id=$1 AND id=$2', [
        f.tenant,
        f.branch
      ])
    ).rows[0];
    const warehouse = (
      await db.query('SELECT name FROM sv_data.warehouse WHERE tenant_id=$1 AND id=$2', [
        f.tenant,
        f.warehouse
      ])
    ).rows[0];
    await page.getByRole('button', { name: org.name, exact: true }).click();
    await page.getByRole('button', { name: branch.name, exact: true }).click();
    await page.getByRole('button', { name: warehouse.name, exact: true }).click();
    await capture('locations-390');
    await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
    await page.getByText('Your licensed modules', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await capture('workspace-390');
  });
  await check('Sales dashboard reflects persisted warehouse document counts', async () => {
    const response = await context.request.post(
      `${baseUrl}/v1/tenants/${f.tenant}/sales/documents/ORDER`,
      {
        headers: { 'X-SV-Client-Channel': 'MOBILE' },
        data: {
          idempotencyKey: `mobile-dashboard-${Date.now()}`,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          customerId: f.customer,
          documentDate: new Date().toISOString().slice(0, 10),
          placeOfSupply: '27',
          lines: [{ productId: f.product, uomId: f.uom, quantity: '1' }]
        }
      }
    );
    assert.equal(response.status(), 201, JSON.stringify(await response.json()));
    const persisted = await db.query(
      "SELECT count(*)::int count FROM sv_data.sales_document WHERE tenant_id=$1 AND warehouse_id=$2 AND kind='ORDER' AND status='DRAFT'",
      [f.tenant, f.warehouse]
    );
    assert.equal(persisted.rows[0].count, 1);
    await page.getByRole('button', { name: 'Refresh sales activity', exact: true }).click();
    await page.getByText('Orders: draft 1', { exact: true }).waitFor();
    await capture('sales-overview-390');
  });
  await check(
    'Product catalogue searches actual shared products and respects server pagination',
    async () => {
      await page.getByRole('tab', { name: /Products/ }).click();
      await page.getByLabel('Search products', { exact: true }).fill('QA');
      await page.getByRole('button', { name: 'Search catalogue', exact: true }).click();
      const product = (
        await db.query('SELECT name FROM sv_data.product WHERE tenant_id=$1 AND id=$2', [
          f.tenant,
          f.product
        ])
      ).rows[0];
      await page.getByRole('heading', { name: product.name, exact: true }).waitFor();
      assert.equal(
        await page.getByRole('button', { name: 'Next products', exact: true }).isDisabled(),
        true
      );
      await capture('catalogue-390');
      await page.getByRole('tab', { name: /Workspace/ }).click();
    }
  );
  await check('Backend denies another tenant while MOBILE header is present', async () => {
    const result = await context.request.get(`${baseUrl}/v1/tenants/${f.otherTenant}/context`, {
      headers: { 'X-SV-Client-Channel': 'MOBILE' }
    });
    assert.equal(result.status(), 403);
  });
  await check('License/access view, dark mode, connection check and tablet layout', async () => {
    await page.getByRole('tab', { name: /Access/ }).click();
    await page.getByText('Authenticator verified', { exact: false }).waitFor();
    await capture('access-390');
    await page.getByRole('tab', { name: /Settings/ }).click();
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await page.getByRole('button', { name: 'Check connection', exact: true }).click();
    await page.getByText('API is reachable.', { exact: true }).waitFor();
    await capture('settings-dark-390');
    await page.setViewportSize({ width: 768, height: 1024 });
    await capture('settings-dark-tablet');
  });
  await check('Sign-out clears workspace and blocks direct authenticated navigation', async () => {
    await page.getByRole('button', { name: 'Sign out securely', exact: true }).click();
    await page.getByLabel('Work email', { exact: true }).waitFor();
    await page.goto(`${origin}/access`);
    await page.getByLabel('Work email', { exact: true }).waitFor();
    assert.equal((await context.request.get(`${baseUrl}/v1/tenants`)).status(), 401);
  });
  const suffix = randomBytes(5).toString('hex');
  const invitedEmail = `mobile-owner-${suffix}@qa.invalid`,
    invitedPassword = `Mobile-${randomBytes(16).toString('hex')}!A1`;
  privateValues.push(invitedPassword);
  // Dedicated QA operator, authenticated with the fixture's actual password + TOTP flow.
  // Memberships and licenses below are provisioned by the real onboarding service.
  await db.query(
    `INSERT INTO sv_control.operator(user_id,email,role,active) VALUES($1,$2,'SUPER_ADMIN',true)`,
    [f.approver.id, f.approver.email]
  );
  const plansResponse = await context.request.get(`${baseUrl}/v1/platform/plans`, {
    headers: { Cookie: f.approver.cookie }
  });
  assert.equal(plansResponse.status(), 200);
  const plans = await plansResponse.json();
  async function invite(code) {
    const response = await context.request.post(`${baseUrl}/v1/platform/tenants/onboard`, {
      headers: { Cookie: f.approver.cookie, Origin: origin },
      data: {
        idempotencyKey: `mobile-${code}-${suffix}`,
        tenantName: `Mobile QA ${code} ${suffix}`,
        tenantCode: `mobile-${code}-${suffix}`,
        companyName: 'Synthetic Mobile QA Company',
        contactPerson: 'QA Owner',
        contactEmail: invitedEmail,
        adminName: 'QA Mobile Owner',
        adminEmail: invitedEmail,
        planId: plans[0].id,
        seats: 5,
        expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
        featureCodes: [],
        initialOrgCode: 'MOBILE',
        initialOrgName: 'QA Mobile Organization',
        initialOrgLegalName: 'Synthetic Mobile QA Company'
      }
    });
    assert.equal(response.status(), 201);
    const result = await response.json();
    privateValues.push(result.invitationToken);
    return result;
  }
  let invited;
  await check(
    'Mobile invitation survives reload, creates password, accepts membership and enforces real MFA enrollment',
    async () => {
      invited = await invite('first');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${origin}/invitation?token=${encodeURIComponent(invited.invitationToken)}`);
      await page.getByText(invitedEmail, { exact: true }).waitFor();
      await page.waitForFunction(
        () =>
          !new URL(location.href).searchParams.has('token') &&
          !new URL(location.href).searchParams.has('invite'),
        undefined,
        { timeout: 3000 }
      );
      assert.ok(!page.url().includes(invited.invitationToken));
      await page.reload();
      await page.getByText(invitedEmail, { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Display Name', { exact: true }).count(), 0);
      await capture('invitation-390');
      await page.getByLabel('Create password', { exact: true }).fill(invitedPassword);
      await page.getByRole('button', { name: 'Create account and continue', exact: true }).click();
      await page.getByRole('button', { name: 'Review an invitation', exact: true }).click();
      await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
      await page.getByLabel('Current password', { exact: true }).waitFor();
      assert.equal(
        (
          await context.request.get(`${baseUrl}/v1/tenants/${invited.tenantId}/invitations`)
        ).status(),
        403
      );
      await page.getByLabel('Current password', { exact: true }).fill(invitedPassword);
      await page.getByRole('button', { name: 'Set up authenticator', exact: true }).click();
      const key = page.getByLabel('Private authenticator setup key', { exact: true });
      await key.waitFor();
      const secret = await key.innerText();
      privateValues.push(secret);
      await capture('mfa-enrollment-390');
      await page.getByLabel('Six-digit authenticator code', { exact: true }).fill(totp(secret));
      await page.getByRole('button', { name: 'Verify code', exact: true }).click();
      await page.getByRole('button', { name: `Mobile QA first ${suffix}`, exact: true }).click();
      await page.getByRole('button', { name: 'QA Mobile Organization', exact: true }).click();
      await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
      assert.equal(
        (
          await context.request.get(`${baseUrl}/v1/tenants/${invited.tenantId}/invitations`)
        ).status(),
        200
      );
      await capture('first-time-workspace-390');
    }
  );
  await check(
    'Existing mobile account accepts another invitation without resetting password or retaining the old business context',
    async () => {
      const second = await invite('second');
      await page.goto(`${origin}/invitation?token=${encodeURIComponent(second.invitationToken)}`);
      await page.getByRole('button', { name: 'Accept invitation', exact: true }).waitFor();
      assert.equal(await page.getByLabel('Create password', { exact: true }).count(), 0);
      await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
      await page.getByText('Choose your workspace', { exact: true }).waitFor();
      await page.getByRole('button', { name: `Mobile QA second ${suffix}`, exact: true }).click();
      await page.getByRole('button', { name: 'QA Mobile Organization', exact: true }).click();
      await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
      await page.getByText(`Mobile QA second ${suffix}`, { exact: true }).waitFor();
      assert.equal(
        (
          await context.request.get(`${baseUrl}/v1/tenants/${second.tenantId}/context`, {
            headers: { 'X-SV-Client-Channel': 'MOBILE' }
          })
        ).status(),
        200
      );
      await capture('existing-account-workspace-390');
    }
  );
  await check(
    'Native-wire Expo headers complete password, TOTP, Bearer access and logout without browser Origin',
    async () => {
      privateValues.push(f.approver.totpSecret);
      const cookies = new Map();
      const nativeHeaders = () => ({
        'Content-Type': 'application/json',
        'expo-origin': 'smartvyapar://',
        'x-skip-oauth-proxy': 'true',
        ...(cookies.size
          ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') }
          : {})
      });
      // Node fetch adds Sec-Fetch-Mode automatically; React Native does not.
      // Use raw HTTP so this probe actually reproduces the native wire contract.
      const nativeCall = (path, body, headers = nativeHeaders()) =>
        new Promise((resolve, reject) => {
          const payload = body === undefined ? undefined : JSON.stringify(body);
          const req = httpRequest(
            `${baseUrl}${path}`,
            {
              method: payload === undefined ? 'GET' : 'POST',
              headers: {
                ...headers,
                ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) })
              }
            },
            (response) => {
              let text = '';
              response.on('data', (chunk) => {
                text += chunk;
                if (text.length > 1048576)
                  req.destroy(new Error('Unexpected native auth response size'));
              });
              response.on('end', () => {
                try {
                  resolve({
                    status: response.statusCode,
                    json: text ? JSON.parse(text) : {},
                    cookies: response.headers['set-cookie'] ?? [],
                    token: response.headers['set-auth-token']
                  });
                } catch {
                  reject(new Error('Invalid native auth response'));
                }
              });
            }
          );
          req.setTimeout(15000, () => req.destroy(new Error('Native auth request timed out')));
          req.on('error', reject);
          req.end(payload);
        });
      const acceptCookies = (response) => {
        for (const header of response.cookies) {
          const pair = header.split(';')[0],
            equal = pair.indexOf('=');
          cookies.set(pair.slice(0, equal), pair.slice(equal + 1));
        }
      };
      const signedIn = await nativeCall('/api/auth/sign-in/email', {
        email: f.approver.email,
        password: credentials.password
      });
      const nativeSignInBody = signedIn.json;
      assert.equal(
        signedIn.status,
        200,
        `Native password sign-in must accept the official Expo request headers (${String(nativeSignInBody.code ?? 'no error code')})`
      );
      assert.equal(nativeSignInBody.twoFactorRedirect, true);
      acceptCookies(signedIn);
      const verified = await nativeCall('/api/auth/two-factor/verify-totp', {
        code: totp(f.approver.totpSecret)
      });
      assert.equal(
        verified.status,
        200,
        `Native TOTP challenge must complete without a browser Origin (${String(verified.json.code ?? 'no error code')})`
      );
      acceptCookies(verified);
      const token = verified.token;
      assert.ok(token, 'Verified native session must expose a Bearer token');
      privateValues.push(token);
      const scoped = await nativeCall(`/v1/tenants/${f.tenant}/context`, undefined, {
        Authorization: `Bearer ${token}`,
        'X-SV-Client-Channel': 'MOBILE'
      });
      assert.equal(scoped.status, 200);
      const signedOut = await nativeCall('/api/auth/sign-out', {});
      assert.equal(signedOut.status, 200, 'Native sign-out must revoke the server session');
      const revoked = await nativeCall(`/v1/tenants/${f.tenant}/context`, undefined, {
        Authorization: `Bearer ${token}`,
        'X-SV-Client-Channel': 'MOBILE'
      });
      assert.equal(revoked.status, 401);
    }
  );
  assert.deepEqual(exceptions, []);
  assert.deepEqual(consoleErrors, [], 'Mobile preview must have no browser console errors');
  fs.writeFileSync(
    path.join(out, 'results.json'),
    JSON.stringify(
      {
        platform: 'Expo web in Chromium, not an Android/iOS device',
        results,
        passed: results.length,
        failed: 0,
        pageErrors: exceptions.length
      },
      null,
      2
    )
  );
} catch (error) {
  const failedPage = browser?.contexts()[0]?.pages()[0];
  if (failedPage)
    await failedPage
      .screenshot({
        path: path.join(out, 'failure-diagnostic.png'),
        mask: [
          failedPage.locator('input[type=password]'),
          failedPage.getByLabel('Private authenticator setup key')
        ]
      })
      .catch(() => {});
  for (const message of consoleErrors) console.error(redact(message));
  console.error(
    redact(error instanceof Error ? error.message : 'Mobile browser acceptance failed')
  );
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, failed: 1 }, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close();
  try {
    process.kill(-web.pid, 'SIGTERM');
  } catch {
    web.kill();
  }
  await stopApi(api);
  await db.end();
  await auth.pool?.end();
}
