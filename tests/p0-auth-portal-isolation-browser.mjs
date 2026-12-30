import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstances } from '../apps/api/dist/auth/better-auth.server.js';

const apiOrigin = process.env.API_ORIGIN ?? 'http://127.0.0.1:3398';
const clientOrigin = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const adminOrigin = process.env.PLATFORM_URL ?? 'http://127.0.0.1:5174';

function totp(secret) {
  let bits = '';
  for (const c of secret.toUpperCase()) {
    const idx = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function until(fn, label) {
  for (let i = 0; i < 80; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const children = [];
const secrets = [];
const userIds = [];
const tenantIds = [];
const browserErrors = [];

function launch(cmd, args, env = {}) {
  const child = spawn(cmd, args, {
    env: { ...process.env, ...env },
    stdio: 'ignore',
    shell: process.platform === 'win32' && cmd === 'npm'
  });
  children.push(child);
  return child;
}

let bundles;
let browser;
try {
  const serverEnv = {
    NODE_ENV: 'test',
    PORT: new URL(apiOrigin).port || '3398',
    HOST: '127.0.0.1',
    BETTER_AUTH_URL: apiOrigin,
    CLIENT_WEB_ORIGIN: clientOrigin,
    PLATFORM_ADMIN_ORIGIN: adminOrigin
  };
  const webEnv = {
    VITE_API_URL: `${apiOrigin}/v1`,
    VITE_BETTER_AUTH_URL: apiOrigin,
    VITE_AUTH_PROVIDER: 'better_auth'
  };
  launch('node', ['apps/api/dist/main.js'], serverEnv);
  children.push(
    spawn(
      process.execPath,
      ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
      { cwd: 'apps/client-web', env: { ...process.env, ...webEnv }, stdio: 'ignore' }
    )
  );
  children.push(
    spawn(
      process.execPath,
      ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5174', '--strictPort'],
      { cwd: 'apps/platform-admin', env: { ...process.env, ...webEnv }, stdio: 'ignore' }
    )
  );

  for (const url of [`${apiOrigin}/v1/health/ready`, clientOrigin, adminOrigin]) {
    await until(async () => {
      try {
        return (await fetch(url)).ok;
      } catch {
        return false;
      }
    }, url);
  }

  bundles = createBetterAuthInstances(parseEnv({ ...process.env, ...serverEnv }));
  assert.ok(bundles);
  const baCtx = await bundles.clientAuth.$context;

  const suffix = randomBytes(4).toString('hex');
  const clientEmail = `p0-ui-client-${suffix}@qa.invalid`;
  const clientPass = `Client-${randomBytes(12).toString('hex')}!A1`;
  const opEmail = `p0-ui-op-${suffix}@qa.invalid`;
  const opPass = `Operator-${randomBytes(12).toString('hex')}!A1`;
  const dualEmail = `p0-ui-dual-${suffix}@qa.invalid`;
  const dualPass = `Dual-${randomBytes(12).toString('hex')}!A1`;
  secrets.push(clientPass, opPass, dualPass);

  async function createAccount(email, password, name) {
    const u = await baCtx.internalAdapter.createUser({ email, name, emailVerified: true });
    userIds.push(u.id);
    await baCtx.internalAdapter.linkAccount({
      userId: u.id,
      accountId: u.id,
      providerId: 'credential',
      password: await baCtx.password.hash(password)
    });
    await pool.query(
      `INSERT INTO sv_auth."user"(id, email, display_name, status) VALUES ($1, lower($2), $3, 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE'`,
      [u.id, email, name]
    );
    return u;
  }

  const clientUser = await createAccount(clientEmail, clientPass, 'UI Client Only');
  const opUser = await createAccount(opEmail, opPass, 'UI Operator');
  const dualUser = await createAccount(dualEmail, dualPass, 'UI Dual Role');

  await pool.query(
    `INSERT INTO sv_control.operator(user_id, email, role, active) VALUES
     ($1, lower($2), 'SUPER_ADMIN', true),
     ($3, lower($4), 'PLATFORM_ADMIN', true)`,
    [opUser.id, opEmail, dualUser.id, dualEmail]
  );

  // Give client & dual users an active tenant membership so Client Portal loads workspaces
  const tRes = await pool.query(
    `INSERT INTO sv_control.tenant (name, slug, status)
     VALUES ($1, $2, 'ACTIVE') RETURNING id`,
    [`P0 Browser Tenant ${suffix}`, `p0-br-${suffix}`]
  );
  const tenantId = tRes.rows[0].id;
  tenantIds.push(tenantId);

  const planRow = (await pool.query(`SELECT id FROM sv_control.subscription_plan LIMIT 1`)).rows[0];
  const ltRow = (
    await pool.query(`SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`)
  ).rows[0];
  await pool.query(
    `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
     VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now(), now() + interval '90 days')`,
    [tenantId, planRow.id]
  );
  await pool.query(
    `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
     VALUES ($1, 'ACTIVE', 10, $2, now() + interval '90 days')`,
    [tenantId, ltRow.id]
  );
  await pool.query(
    `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
     VALUES ($1, $2, 10, true)`,
    [tenantId, ltRow.id]
  );
  await pool.query(
    `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants) VALUES
     ($1, $2, true, 'OPERATOR', ARRAY['core.context.read','core.preference.write']),
     ($1, $3, true, 'OWNER', ARRAY['core.context.read','core.preference.write','admin.organization'])`,
    [tenantId, clientUser.id, dualUser.id]
  );
  await pool.query(
    `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by) VALUES
     ($1, $2, 'ACTIVE', $4, now() + interval '90 days', $3),
     ($1, $3, 'ACTIVE', $4, now() + interval '90 days', $3)`,
    [tenantId, clientUser.id, dualUser.id, ltRow.id]
  );

  const execPath = process.env.CHROMIUM_EXECUTABLE_PATH || chromium.executablePath();
  browser = await chromium.launch({ executablePath: execPath, headless: true });

  // 1. Client credentials on Platform Admin -> DENIED, no dashboard shell, no Verified operator, no MFA setup
  const clientCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const adminPage = await clientCtx.newPage();
  adminPage.on('console', (m) => {
    if (m.type() === 'error') browserErrors.push(m.text());
  });
  await adminPage.goto(adminOrigin);
  await adminPage.getByLabel('Email', { exact: true }).fill(clientEmail);
  await adminPage.getByLabel('Password', { exact: true }).fill(clientPass);
  await adminPage.getByRole('button', { name: 'Sign in securely' }).click();
  await adminPage.getByRole('alert').waitFor({ timeout: 10000 });
  assert.equal(await adminPage.getByText(/Verified operator/i).count(), 0);
  assert.equal(await adminPage.getByRole('button', { name: 'Security & MFA' }).count(), 0);
  assert.equal(await adminPage.getByRole('heading', { name: 'Control plane snapshot' }).count(), 0);
  console.info('PASS Client credentials rejected on Platform Admin UI without shell or Verified operator');

  // 2. Client logs into Client Portal cleanly, then visits Platform Admin in same browser context -> still rejected
  const clientPage = await clientCtx.newPage();
  await clientPage.goto(clientOrigin);
  await clientPage.getByLabel('Email', { exact: true }).fill(clientEmail);
  await clientPage.getByLabel('Password', { exact: true }).fill(clientPass);
  await clientPage.getByRole('button', { name: 'Sign in securely' }).click();
  await clientPage.getByText(`P0 Browser Tenant ${suffix}`).waitFor({ timeout: 10000 });

  await adminPage.goto(adminOrigin);
  await adminPage.getByRole('button', { name: 'Sign in securely' }).waitFor({ timeout: 10000 });
  assert.equal(await adminPage.getByText(/Verified operator/i).count(), 0);
  assert.equal(await adminPage.getByRole('heading', { name: 'Control plane snapshot' }).count(), 0);
  console.info('PASS Client Portal session isolated from Platform Admin UI in same browser');
  await clientCtx.close();

  // 3. Authorized operator: pre-MFA blocked from dashboard & Verified operator; post-MFA succeeds
  const opCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const opPage = await opCtx.newPage();
  await opPage.goto(adminOrigin);
  await opPage.getByLabel('Email', { exact: true }).fill(opEmail);
  await opPage.getByLabel('Password', { exact: true }).fill(opPass);
  await opPage.getByRole('button', { name: 'Sign in securely' }).click();

  await opPage.getByRole('heading', { name: /Complete MFA \(aal2\)/i }).waitFor({ timeout: 10000 });
  assert.equal(await opPage.getByText(/Verified operator/i).count(), 0);
  assert.equal(await opPage.getByRole('heading', { name: 'Control plane snapshot' }).count(), 0);

  await opPage.getByRole('button', { name: 'Security & MFA' }).click();
  await opPage.getByLabel('Current Password', { exact: true }).fill(opPass);
  await opPage.getByRole('button', { name: 'Generate Authenticator Secret' }).click();
  const keyLoc = opPage.locator('.note p').filter({ hasText: 'Manual Setup Key:' }).locator('code');
  await keyLoc.waitFor();
  const opSecret = await keyLoc.innerText();
  secrets.push(opSecret);
  await opPage.getByLabel('Six-digit authenticator code').fill(totp(opSecret));
  await opPage.getByRole('button', { name: 'Verify Code' }).click();

  await opPage.getByText(/Verified operator · SUPER_ADMIN/i).waitFor({ timeout: 10000 });
  await opPage.getByRole('heading', { name: 'Control plane snapshot' }).waitFor({ timeout: 10000 });
  console.info('PASS Operator pre-MFA workspace gated; post-MFA renders Verified operator & telemetry');
  await opCtx.close();

  // 4. Dual-role user maintains independent Client & Platform sessions in the same browser context
  const dualCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const dualClientPage = await dualCtx.newPage();
  await dualClientPage.goto(clientOrigin);
  await dualClientPage.getByLabel('Email', { exact: true }).fill(dualEmail);
  await dualClientPage.getByLabel('Password', { exact: true }).fill(dualPass);
  await dualClientPage.getByRole('button', { name: 'Sign in securely' }).click();
  await dualClientPage.getByText(`P0 Browser Tenant ${suffix}`).waitFor({ timeout: 10000 });

  const dualAdminPage = await dualCtx.newPage();
  await dualAdminPage.goto(adminOrigin);
  // Client session must NOT auto-sign into Platform Admin
  await dualAdminPage.getByRole('button', { name: 'Sign in securely' }).waitFor({ timeout: 10000 });
  await dualAdminPage.getByLabel('Email', { exact: true }).fill(dualEmail);
  await dualAdminPage.getByLabel('Password', { exact: true }).fill(dualPass);
  await dualAdminPage.getByRole('button', { name: 'Sign in securely' }).click();
  await dualAdminPage.getByRole('button', { name: 'Security & MFA' }).click();
  await dualAdminPage.getByLabel('Current Password', { exact: true }).fill(dualPass);
  await dualAdminPage.getByRole('button', { name: 'Generate Authenticator Secret' }).click();
  const dualKeyLoc = dualAdminPage.locator('.note p').filter({ hasText: 'Manual Setup Key:' }).locator('code');
  await dualKeyLoc.waitFor();
  const dualSecret = await dualKeyLoc.innerText();
  secrets.push(dualSecret);
  await dualAdminPage.getByLabel('Six-digit authenticator code').fill(totp(dualSecret));
  await dualAdminPage.getByRole('button', { name: 'Verify Code' }).click();
  await dualAdminPage.getByText(/Verified operator · PLATFORM_ADMIN/i).waitFor({ timeout: 10000 });

  // Signing out of Platform Admin keeps Client Portal intact
  await dualAdminPage.getByRole('button', { name: 'Sign out' }).first().click();
  await dualAdminPage.getByRole('button', { name: 'Sign in securely' }).waitFor({ timeout: 10000 });
  await dualClientPage.reload();
  await dualClientPage.getByText(`P0 Browser Tenant ${suffix}`).waitFor({ timeout: 10000 });
  console.info('PASS Dual-role account operates Client & Platform portals independently');
  await dualCtx.close();

  assert.ok(browserErrors.every((m) => !secrets.some((s) => m.includes(s))));
} finally {
  if (browser) await browser.close();
  for (const child of children) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  for (const tId of tenantIds) {
    await pool.query(`DELETE FROM sv_control.license_assignment WHERE tenant_id = $1`, [tId]).catch(() => {});
    await pool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [tId]).catch(() => {});
    await pool.query(`DELETE FROM sv_control.tenant_license_allocation WHERE tenant_id = $1`, [tId]).catch(() => {});
    await pool.query(`DELETE FROM sv_control.license WHERE tenant_id = $1`, [tId]).catch(() => {});
    await pool.query(`DELETE FROM sv_control.subscription WHERE tenant_id = $1`, [tId]).catch(() => {});
    await pool.query(`DELETE FROM sv_control.tenant WHERE id = $1`, [tId]).catch(() => {});
  }
  if (userIds.length > 0) {
    await pool.query(`DELETE FROM sv_control.operator WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
    await pool.query(`DELETE FROM sv_auth.ba_user WHERE id = ANY($1::uuid[])`, [userIds]).catch(() => {});
  }
  await pool.end();
  if (bundles?.pool) await bundles.pool.end();
}
