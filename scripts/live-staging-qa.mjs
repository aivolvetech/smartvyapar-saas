import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';

const DEFAULT_CLIENT_URL = process.env.STAGING_CLIENT_URL ?? 'https://staging.aivolvetech.in';
const DEFAULT_ADMIN_URL = process.env.STAGING_ADMIN_URL ?? 'https://staging-admin.aivolvetech.in';
const DEFAULT_API_URL = process.env.STAGING_API_URL ?? 'https://staging-api.aivolvetech.in';
const ARTIFACT_DIR = path.resolve(
  process.env.STAGING_QA_SCREENSHOT_DIR ?? 'docs/qa/live-staging-regression/antigravity/screenshots'
);

const args = new Set(process.argv.slice(2));
const MODE_PROBE_ONLY = args.has('--probe-only') || !args.has('--full');

function loadExternalEnvIfPresent() {
  const defaultExternalPath = path.join(os.homedir(), '.smartvyapar-staging-qa.env');
  const envFile = process.env.STAGING_QA_ENV_FILE || defaultExternalPath;
  if (!fs.existsSync(envFile)) {
    return { loaded: false, path: envFile };
  }
  // Security guardrail: refuse loading env files inside the git repository
  const resolvedEnv = path.resolve(envFile);
  const resolvedRepo = path.resolve(process.cwd());
  if (resolvedEnv.startsWith(resolvedRepo + path.sep)) {
    throw new Error(`Refusing to load credential file inside repository: ${resolvedEnv}`);
  }
  const lines = fs.readFileSync(resolvedEnv, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
  return { loaded: true, path: resolvedEnv };
}

function resolveChromiumPath() {
  if (process.env.CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.CHROMIUM_EXECUTABLE_PATH;
  }
  const windowsCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const candidate of windowsCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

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
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function quantile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[idx]);
}

async function runUnauthenticatedProbes() {
  const healthSamples = [];
  let readinessPayload = null;

  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    const res = await fetch(`${DEFAULT_API_URL}/v1/health/ready`);
    const elapsed = performance.now() - start;
    healthSamples.push(elapsed);
    assert.equal(res.status, 200, `Expected HTTP 200 from /v1/health/ready, got ${res.status}`);
    readinessPayload = await res.json();
    assert.equal(readinessPayload.status, 'ready');
    assert.equal(readinessPayload.databaseConfigured, true);
    assert.equal(readinessPayload.authConfigured, true);
  }
  healthSamples.sort((a, b) => a - b);

  // Verify CORS allowlist and evil-origin rejection
  const allowedCors = await fetch(`${DEFAULT_API_URL}/v1/health/ready`, {
    method: 'OPTIONS',
    headers: {
      Origin: DEFAULT_CLIENT_URL,
      'Access-Control-Request-Method': 'GET'
    }
  });
  const blockedCors = await fetch(`${DEFAULT_API_URL}/v1/health/ready`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil-attacker.example.com',
      'Access-Control-Request-Method': 'GET'
    }
  });

  // Verify unauthenticated protection probes
  const protectedEndpoints = [
    '/v1/platform/dashboard',
    '/v1/account/security/sessions',
    '/v1/tenants/00000000-0000-0000-0000-000000000000/context',
    '/v1/tenants/00000000-0000-0000-0000-000000000000/onboarding/readiness',
    '/v1/tenants/00000000-0000-0000-0000-000000000000/m11/wizard',
    '/v1/tenants/00000000-0000-0000-0000-000000000000/accounting/reports/trial-balance'
  ];
  const endpointStatuses = [];
  for (const endpoint of protectedEndpoints) {
    const res = await fetch(`${DEFAULT_API_URL}${endpoint}`);
    endpointStatuses.push({ endpoint, status: res.status });
  }

  return {
    readiness: readinessPayload,
    latencyMs: {
      min: Math.round(healthSamples[0]),
      p50: quantile(healthSamples, 50),
      p95: quantile(healthSamples, 95),
      max: Math.round(healthSamples[healthSamples.length - 1])
    },
    cors: {
      clientOriginAcao: allowedCors.headers.get('access-control-allow-origin'),
      evilOriginAcao: blockedCors.headers.get('access-control-allow-origin')
    },
    endpointStatuses
  };
}

async function capturePublicPortalBaseline(browser) {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const viewports = [
    { name: 'desktop-1440', width: 1440, height: 900 },
    { name: 'tablet-768', width: 768, height: 1024 },
    { name: 'mobile-390', width: 390, height: 844 }
  ];
  const targets = [
    { id: 'client-portal', url: DEFAULT_CLIENT_URL },
    { id: 'platform-admin', url: DEFAULT_ADMIN_URL }
  ];

  const report = [];
  for (const target of targets) {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('requestfailed', (req) => {
        failedRequests.push(`${req.method()} ${req.url()}: ${req.failure()?.errorText ?? 'failed'}`);
      });

      const start = performance.now();
      const response = await page.goto(target.url, { waitUntil: 'networkidle', timeout: 45000 });
      const loadMs = Math.round(performance.now() - start);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2
      );
      await page.waitForSelector('input[name="email"]', { timeout: 15000 });
      const screenshotPath = path.join(ARTIFACT_DIR, `staging-${target.id}-${vp.name}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true });

      assert.equal(response?.status(), 200);
      assert.equal(overflow, false, `Horizontal overflow detected on ${target.id} (${vp.name})`);
      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(failedRequests, []);

      report.push({
        target: target.id,
        viewport: vp.name,
        status: response?.status() ?? 0,
        loadMs,
        overflow
      });
      await context.close();
    }
  }
  return report;
}

async function runAuthenticatedPlatformSmoke(browser, runId) {
  const platformEmail = process.env.STAGING_PLATFORM_EMAIL?.trim();
  const platformPassword = process.env.STAGING_PLATFORM_PASSWORD;
  const platformTotpSecret = process.env.STAGING_PLATFORM_TOTP_SECRET?.trim();
  const fmcgAdminEmail = process.env.STAGING_QA_ADMIN_EMAIL_FMCG?.trim();
  const retailAdminEmail = process.env.STAGING_QA_ADMIN_EMAIL_RETAIL?.trim();

  if (!platformEmail || !platformPassword || !platformTotpSecret) {
    console.error(
      'BLOCKED (--full): Missing required staging Platform Admin credentials in external env file.'
    );
    console.error(
      'Expected STAGING_PLATFORM_EMAIL, STAGING_PLATFORM_PASSWORD, and STAGING_PLATFORM_TOTP_SECRET outside git.'
    );
    process.exitCode = 2;
    return null;
  }

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console:${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror:${err.message}`));

  await page.goto(DEFAULT_ADMIN_URL, { waitUntil: 'networkidle', timeout: 45000 });
  await page.fill('input[name="email"]', platformEmail);
  await page.fill('input[name="password"]', platformPassword);
  await page.click('button[type="submit"]');

  await page.waitForSelector('input[placeholder="000000"]', { timeout: 30000 });
  await page.fill('input[placeholder="000000"]', generateTotp(platformTotpSecret));
  await page.getByRole('button', { name: /Verify/i }).click();
  await page.waitForSelector('.nav-group-toggle', { timeout: 30000 });

  await page.screenshot({
    path: path.join(ARTIFACT_DIR, `staging-auth-platform-dashboard-${runId}.png`),
    fullPage: true
  });

  const result = {
    runId,
    authenticatedAdminEmailDomain: platformEmail.split('@')[1] ?? 'redacted',
    tenantsProvisioned: [],
    browserErrors: errors
  };

  if (fmcgAdminEmail && retailAdminEmail) {
    const tenantsToCreate = [
      {
        tenantCode: `qa-antigravity-fmcg-${runId}`,
        tenantName: `QA-ANTIGRAVITY-FMCG-${runId}`,
        companyName: `QA Antigravity FMCG Distributors ${runId} Pvt Ltd`,
        adminEmail: fmcgAdminEmail,
        orgCode: 'FMCG_HQ'
      },
      {
        tenantCode: `qa-antigravity-retail-${runId}`,
        tenantName: `QA-ANTIGRAVITY-RETAIL-${runId}`,
        companyName: `QA Antigravity Retail Stores ${runId} LLP`,
        adminEmail: retailAdminEmail,
        orgCode: 'RET_HQ'
      }
    ];

    for (const tenant of tenantsToCreate) {
      await page.getByRole('button', { name: '+ Onboard tenant' }).click();
      await page.locator('label:has-text("Tenant Name") input').fill(tenant.tenantName);
      await page.locator('label:has-text("Unique Tenant Code") input').fill(tenant.tenantCode);
      await page.locator('label:has-text("Company Legal Name") input').fill(tenant.companyName);
      await page.locator('label:has-text("Contact Person") input').fill('QA Automated Director');
      await page.locator('label:has-text("Contact Email") input').fill(tenant.adminEmail);
      await page.getByRole('button', { name: /Next/i }).click();
      await page.getByRole('button', { name: /Next/i }).click();
      await page.getByRole('button', { name: /Next/i }).click();
      await page.getByRole('button', { name: /Next/i }).click();
      await page.locator('label:has-text("Organization Code") input').fill(tenant.orgCode);
      await page.getByRole('button', { name: /Next/i }).click();
      await page.getByRole('button', { name: /Next/i }).click();
      await page.getByRole('button', { name: /Provision Tenant/i }).click();
      await page.waitForSelector('text=provisioned cleanly', { timeout: 30000 });
      result.tenantsProvisioned.push(tenant.tenantCode);
      await page.screenshot({
        path: path.join(ARTIFACT_DIR, `staging-auth-onboard-${tenant.tenantCode}.png`),
        fullPage: true
      });
    }
  }

  await context.close();
  return result;
}

async function main() {
  const envState = loadExternalEnvIfPresent();
  const runId = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 12);
  const probeSummary = await runUnauthenticatedProbes();

  const browser = await chromium.launch({
    headless: true,
    executablePath: resolveChromiumPath()
  });

  try {
    const portalSummary = await capturePublicPortalBaseline(browser);
    let authenticatedSummary = null;
    if (!MODE_PROBE_ONLY) {
      authenticatedSummary = await runAuthenticatedPlatformSmoke(browser, runId);
    }

    const summary = {
      mode: MODE_PROBE_ONLY ? 'probe-only' : 'full',
      externalEnvLoaded: envState.loaded,
      runId,
      probeSummary,
      portalSummary,
      authenticatedSummary
    };
    console.info(JSON.stringify(summary, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
