import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';

// This runner deliberately refuses hosted databases. Provision with setup-local-qa.mjs.
const db = new URL(process.env.ADMIN_DATABASE_URL);
assert.equal(db.hostname, '127.0.0.1');
assert.match(db.port, /^55\d{3}$/);
assert.equal(db.pathname, '/smartvyapar_m103_qa');
const apiOrigin = 'http://127.0.0.1:3388';
const clientPort = process.env.SV_QA_CLIENT_PORT ?? '5173';
const adminPort = process.env.SV_QA_ADMIN_PORT ?? '5174';
assert.match(clientPort, /^\d{4,5}$/);
assert.match(adminPort, /^\d{4,5}$/);
const clientOrigin = `http://127.0.0.1:${clientPort}`;
const adminOrigin = `http://127.0.0.1:${adminPort}`;
const evidence = process.env.SCREENSHOT_DIR ?? '/workspace/invitation-evidence';
fs.mkdirSync(evidence, { recursive: true });
const messages = [], results = [], secrets = [], children = [], browserErrors = [];
const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const suffix = randomBytes(5).toString('hex');
const owner = { email: `invitation-owner-${suffix}@qa.invalid`, password: `Owner-${randomBytes(15).toString('hex')}!A1` };
secrets.push(owner.password);
function totp(secret) {
  let bits = '';
  for (const c of secret.toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
async function until(fn, label) {
  for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 250)); }
  throw new Error(`Timed out: ${label}`);
}
function launch(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: 'ignore', detached: true });
  children.push(child);
  return child;
}
async function check(name, fn) {
  await fn(); results.push({ name, status: 'PASS' }); console.info(`PASS ${name}`);
}
async function screenshot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(evidence, `${name}.png`), mask: [page.locator('input[type=password], .note code, details code')], maskColor: '#d9e0e8', fullPage });
}
async function req(context, pathname, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await context.request.fetch(`${apiOrigin}${pathname}`, {
    method, ...(body === undefined ? {} : { data: body }), headers: { Origin: clientOrigin }
  });
  const json = await response.json();
  return { status: response.status(), json };
}
async function signIn(page, email, password) {
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in securely' }).click();
}
async function enroll(page, password, platform = false) {
  if (platform) await page.getByRole('button', { name: 'Security & MFA' }).click();
  await page.getByLabel('Current Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Generate Authenticator Secret' }).click();
  const key = page.locator('.note p').filter({ hasText: 'Manual Setup Key:' }).locator('code');
  await key.waitFor(); const secret = await key.innerText(); secrets.push(secret);
  await screenshot(page, platform ? 'platform-mfa-enrollment' : 'client-mfa-enrollment');
  await page.getByLabel('Six-digit authenticator code').fill(totp(secret));
  await page.getByRole('button', { name: 'Verify Code' }).click();
  return secret;
}
const smtp = net.createServer(socket => {
  socket.write('220 qa-sink.local ESMTP\r\n');
  let buffer = '', inData = false;
  socket.on('data', chunk => {
    buffer += chunk;
    if (inData) {
      if (buffer.includes('\r\n.\r\n')) { messages.push(buffer); buffer = ''; inData = false; socket.write('250 accepted by QA sink\r\n'); }
      return;
    }
    const lines = buffer.split('\r\n'); buffer = lines.pop();
    for (const line of lines) {
      if (line.startsWith('EHLO')) socket.write('250-qa-sink.local\r\n250 OK\r\n');
      else if (/^(MAIL FROM:|RCPT TO:)/.test(line)) socket.write('250 OK\r\n');
      else if (line === 'DATA') { inData = true; socket.write('354 send message\r\n'); }
      else if (line === 'QUIT') { socket.end('221 bye\r\n'); }
    }
  });
});
let auth, browser;
try {
  await new Promise(resolve => smtp.listen(0, '127.0.0.1', resolve));
  const serverEnv = { NODE_ENV: 'test', PORT: '3388', HOST: '127.0.0.1', BETTER_AUTH_URL: apiOrigin, CLIENT_WEB_ORIGIN: clientOrigin, PLATFORM_ADMIN_ORIGIN: adminOrigin, EMAIL_PROVIDER: 'smtp', EMAIL_FROM: 'QA Smart Vyapar <qa@qa.invalid>', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false' };
  launch('node', ['apps/api/dist/main.js'], serverEnv);
  const webEnv = { VITE_API_URL: `${apiOrigin}/v1`, VITE_BETTER_AUTH_URL: apiOrigin };
  launch('npm', ['run', 'dev', '-w', '@sv/client-web', '--', '--port', clientPort, '--strictPort'], webEnv);
  launch('npm', ['run', 'dev', '-w', '@sv/platform-admin', '--', '--port', adminPort, '--strictPort'], webEnv);
  for (const url of [`${apiOrigin}/v1/health/ready`, clientOrigin, adminOrigin]) await until(async () => { try { return (await fetch(url)).ok; } catch { return false; } }, 'QA services');
  auth = createBetterAuthInstance(parseEnv({ ...process.env, ...serverEnv }));
  const adapter = await auth.auth.$context;
  const operatorPass = `Operator-${randomBytes(15).toString('hex')}!A1`; secrets.push(operatorPass);
  const operator = await adapter.internalAdapter.createUser({ email: `operator-${suffix}@qa.invalid`, name: 'Invitation QA Operator', emailVerified: true });
  await adapter.internalAdapter.linkAccount({ userId: operator.id, accountId: operator.id, providerId: 'credential', password: await adapter.password.hash(operatorPass) });
  await pool.query(`INSERT INTO sv_auth."user"(id,email,display_name,status) VALUES($1,$2,'QA Operator','ACTIVE')`, [operator.id, operator.email]);
  await pool.query(`INSERT INTO sv_control.operator(user_id,email,role,active) VALUES($1,$2,'SUPER_ADMIN',true)`, [operator.id, operator.email]);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH ?? '/usr/bin/chromium', headless: true });
  const adminContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const admin = await adminContext.newPage();
  await check('Platform operator password and real TOTP enrollment', async () => {
    await admin.goto(adminOrigin); await signIn(admin, operator.email, operatorPass); await enroll(admin, operatorPass, true);
    await admin.getByRole('button', { name: 'Tenants', exact: true }).click();
    await admin.getByRole('button', { name: '+ Onboard tenant' }).waitFor();
  });
  let onboard;
  await check('Platform onboarding wizard sends the named administrator invitation to SMTP sink', async () => {
    await admin.getByRole('button', { name: '+ Onboard tenant' }).click();
    for (const [label, value] of [['Tenant Name', `Invitation QA ${suffix}`], ['Unique Tenant Code (lowercase-slug)', `inv-${suffix}`], ['Company Legal Name', 'Invitation QA Trading'], ['Contact Person', 'QA Contact'], ['Contact Email', owner.email]]) await admin.getByLabel(label, { exact: true }).fill(value);
    const next = admin.getByRole('button', { name: 'Next', exact: true });
    await next.click(); await next.click(); await next.click(); await next.click(); await next.click();
    await admin.getByLabel('Primary Tenant Administrator Name', { exact: true }).fill('QA Business Owner');
    await admin.getByLabel('Primary Tenant Administrator Email', { exact: true }).fill(owner.email);
    await next.click();
    const response = admin.waitForResponse(r => r.url().endsWith('/platform/tenants/onboard') && r.request().method() === 'POST');
    await admin.getByRole('button', { name: 'Confirm & Provision Tenant' }).click();
    const r = await response; assert.equal(r.status(), 201); onboard = await r.json(); secrets.push(onboard.invitationToken);
    assert.equal(onboard.emailDelivery?.status, 'SENT', JSON.stringify(onboard.emailDelivery));
    await admin.getByText(/Sent via smtp/).waitFor();
    assert.ok(messages.some(m => m.includes('QA Business Owner') && m.includes(onboard.invitationToken)));
    assert.ok(messages.every(m => !m.includes(owner.password)));
    await screenshot(admin, 'platform-invitation-sent');
  });
  await check('Platform resend confirmation rotates the link and reports actual delivery', async () => {
    const oldToken = onboard.invitationToken, before = messages.length;
    admin.once('dialog', dialog => dialog.dismiss());
    await admin.getByRole('button', { name: 'Resend Invitation Email' }).click();
    assert.equal(messages.length, before);
    admin.once('dialog', dialog => dialog.accept());
    const response = admin.waitForResponse(r => r.url().endsWith('/resend') && r.request().method() === 'POST');
    await admin.getByRole('button', { name: 'Resend Invitation Email' }).click();
    assert.equal((await (await response).json()).emailDelivery.status, 'SENT');
    assert.equal(messages.length, before + 1);
    onboard.invitationToken = decodeURIComponent(/\?invite=([A-Za-z0-9_-]+)/.exec(messages.at(-1))[1]);
    secrets.push(onboard.invitationToken);
    assert.equal((await req(adminContext, `/v1/invitations/preview?token=${oldToken}`)).json.valid, false);
  });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  page.on('console', msg => { if (msg.type() === 'error') browserErrors.push(msg.text()); });
  page.on('pageerror', err => browserErrors.push(err.message));
  let ownerSecret;
  await check('Invitation preview survives URL scrubbing and page reload', async () => {
    await page.goto(`${clientOrigin}/?invite=${encodeURIComponent(onboard.invitationToken)}`);
    await page.getByText(owner.email, { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Display Name', { exact: true }).count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot(page, 'activation-mobile');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await page.setViewportSize({ width: 1366, height: 768 });
    assert.ok(!page.url().includes(onboard.invitationToken));
    await screenshot(page, 'activation-desktop');
    await page.reload();
    await page.getByRole('heading', { name: 'Accept Organization Invitation' }).waitFor({ timeout: 5000 });
    await page.getByText(owner.email, { exact: true }).waitFor();
  });
  await check('New-user password creation, invitation consumption and mandatory MFA enrollment', async () => {
    await page.getByLabel('Set Strong Password (min 12 chars, upper/lower/number)').fill('onlylowercasepassword');
    await page.getByRole('button', { name: 'Activate Account & Accept Invitation' }).click();
    await page.getByRole('alert').filter({ hasText: 'Password must be at least 12 characters' }).waitFor();
    assert.equal((await pool.query('SELECT id FROM sv_auth.ba_user WHERE email=$1', [owner.email])).rowCount, 0);
    await page.getByLabel('Set Strong Password (min 12 chars, upper/lower/number)').fill(owner.password);
    await page.getByRole('button', { name: 'Activate Account & Accept Invitation' }).click();
    await page.getByRole('heading', { name: 'Enroll TOTP Authenticator (Mandatory for Tenant Admin)' }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Enroll TOTP Authenticator (Mandatory for Tenant Admin)' }).waitFor();
    assert.equal((await req(context, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 403);
    ownerSecret = await enroll(page, owner.password);
    await page.locator('.rdms-app').waitFor();
    assert.equal((await req(context, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 200);
    const membership = (await pool.query(`SELECT m.role,m.active FROM sv_control.membership m JOIN sv_auth."user" u ON u.id=m.user_id WHERE m.tenant_id=$1 AND u.email=$2`, [onboard.tenantId, owner.email])).rows[0];
    assert.equal(membership.role, 'OWNER'); assert.equal(membership.active, true);
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM sv_control.membership m JOIN sv_auth."user" u ON u.id=m.user_id WHERE m.tenant_id=$1 AND u.email=$2`, [onboard.tenantId, owner.email])).rows[0].count, 1);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('sv.pending-invitation')), null);
    assert.equal((await req(context, '/v1/invitations/accept', { token: onboard.invitationToken, displayName: 'QA Business Owner' })).status, 400);
    await screenshot(page, 'first-login-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await screenshot(page, 'first-login-mobile');
  });
  // Additional adversarial and existing-account scenarios run against real controller endpoints.
  if (process.env.SV_TEST_WEB_CLOSURE === '1') {
    const { verifyWebClosure } = await import('./helpers/web-closure-workflows.mjs');
    await verifyWebClosure({ page, context, adminContext, tenantId: onboard.tenantId, req, check, screenshot, pool, suffix });
  }
  await check('Used invitation is clearly rejected', async () => {
    const anonymous = await browser.newContext(); const p = await anonymous.newPage();
    await p.goto(`${clientOrigin}/?invite=${onboard.invitationToken}`);
    await p.getByText('This invitation has already been accepted.', { exact: true }).first().waitFor();
    await screenshot(p, 'used-invitation'); await anonymous.close();
  });
  const cases = [];
  for (const name of ['expired', 'revoked', 'resend']) {
    const r = await req(context, `/v1/tenants/${onboard.tenantId}/invitations`, { email: `${name}-${suffix}@qa.invalid`, role: 'OPERATOR', recipientName: `QA ${name}` });
    assert.equal(r.status, 201); secrets.push(r.json.token); cases.push({ name, ...r.json });
  }
  await check('Duplicate pending invitation returns 409', async () => {
    const r = await req(context, `/v1/tenants/${onboard.tenantId}/invitations`, { email: `resend-${suffix}@qa.invalid`, role: 'OPERATOR' }); assert.equal(r.status, 409);
  });
  await check('Expired, revoked, malformed and invalid invitations show actionable messages', async () => {
    await pool.query(`UPDATE sv_auth.user_invitation SET expires_at=now()-interval '1 hour' WHERE id=$1`, [cases[0].id]);
    assert.equal((await req(context, `/v1/tenants/${onboard.tenantId}/invitations/${cases[1].id}`, undefined, 'DELETE')).status, 200);
    for (const [token, message] of [[cases[0].token, 'expired'], [cases[1].token, 'revoked'], ['bad', 'invalid'], [randomBytes(32).toString('hex'), 'invalid']]) {
      const anon = await browser.newContext({ viewport: { width: 390, height: 844 } }); const p = await anon.newPage();
      await p.goto(`${clientOrigin}/?invite=${token}`);
      await p.getByText(new RegExp(message, 'i')).first().waitFor({ timeout: 5000 });
      assert.equal(await p.getByRole('button', { name: 'Activate Account & Accept Invitation' }).isDisabled(), true);
      if (message === 'expired') await screenshot(p, 'expired-invitation-mobile');
      await anon.close();
    }
  });
  await check('Resend rotates token, reaches controlled SMTP sink and invalidates old link', async () => {
    const before = messages.length;
    const r = await req(adminContext, `/v1/platform/tenants/${onboard.tenantId}/invitations/${cases[2].id}/resend`, {});
    assert.equal(r.status, 201); assert.equal(r.json.emailDelivery.status, 'SENT'); assert.equal(messages.length, before + 1);
    const r2 = await req(context, `/v1/invitations/preview?token=${cases[2].token}`); assert.equal(r2.json.valid, false);
    const newToken = decodeURIComponent(/\?invite=([A-Za-z0-9_-]+)/.exec(messages.at(-1))[1]); secrets.push(newToken);
    cases[2].rotatedToken = newToken;
    assert.equal((await req(context, '/v1/invitations/accept', { token: newToken, displayName: 'Wrong recipient' })).status, 403);
  });
  await check('Client User Management creates, confirms resend, reports delivery and revokes', async () => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: 'Administration', exact: true }).click();
    await page.getByRole('button', { name: /User Management/ }).first().click();
    const email = `ui-staff-${suffix}@qa.invalid`;
    await page.getByLabel('Recipient name', { exact: true }).fill('QA Staff');
    await page.getByLabel('Work email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send Invite', exact: true }).click();
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: email, exact: true }) });
    await row.getByRole('cell', { name: 'SENT', exact: true }).waitFor();
    page.once('dialog', d => d.accept());
    const resent = page.waitForResponse(r => r.url().endsWith('/resend') && r.request().method() === 'POST');
    await row.getByRole('button', { name: 'Resend', exact: true }).click(); assert.equal((await resent).status(), 201);
    await row.getByRole('button', { name: 'Revoke', exact: true }).waitFor();
    page.once('dialog', d => d.accept());
    await row.getByRole('button', { name: 'Revoke', exact: true }).click();
    await row.getByRole('cell', { name: 'REVOKED', exact: true }).waitFor();
    await screenshot(page, 'client-invitations');
  });
  await check('Platform tenant detail revoke confirms and invalidates the activation link', async () => {
    await admin.getByLabel('Search tenants', { exact: true }).fill(`Invitation QA ${suffix}`);
    await admin.getByRole('row').filter({ hasText: `Invitation QA ${suffix}` }).getByRole('button', { name: 'View details' }).click();
    const row = admin.getByRole('row').filter({ has: admin.getByRole('cell', { name: `resend-${suffix}@qa.invalid`, exact: true }) });
    await row.getByRole('button', { name: 'Revoke', exact: true }).waitFor();
    admin.once('dialog', d => d.dismiss());
    await row.getByRole('button', { name: 'Revoke', exact: true }).click();
    assert.equal((await pool.query('SELECT status FROM sv_auth.user_invitation WHERE id=$1', [cases[2].id])).rows[0].status, 'PENDING');
    admin.once('dialog', d => d.accept());
    await row.getByRole('button', { name: 'Revoke', exact: true }).click();
    await row.getByRole('cell', { name: 'REVOKED', exact: true }).waitFor();
    assert.equal((await req(context, `/v1/invitations/preview?token=${cases[2].rotatedToken}`)).json.status, 'REVOKED');
    await screenshot(admin, 'platform-invitation-revoked');
  });
  await check('Existing-account sign-in and MFA preserve invitation; accept selects the new tenant', async () => {
    const plans = await req(adminContext, '/v1/platform/plans');
    const second = await req(adminContext, '/v1/platform/tenants/onboard', { idempotencyKey: `existing-${suffix}`, tenantName: `Second QA ${suffix}`, tenantCode: `second-${suffix}`, companyName: 'Second QA Company', contactPerson: 'QA Owner', contactEmail: owner.email, planId: plans.json[0].id, seats: 5, expiresAt: '2027-12-31T23:59:59Z', featureCodes: [], initialOrgCode: 'SECOND', initialOrgName: 'Second QA', initialOrgLegalName: 'Second QA Company', adminName: 'QA Business Owner', adminEmail: owner.email });
    assert.equal(second.status, 201); secrets.push(second.json.invitationToken);
    const existingContext = await browser.newContext({ viewport: { width: 390, height: 844 } }); const p = await existingContext.newPage();
    await p.goto(`${clientOrigin}/?invite=${second.json.invitationToken}`);
    await p.getByRole('button', { name: 'Continue to Sign In' }).waitFor();
    await p.getByRole('button', { name: 'Continue to Sign In' }).click();
    await signIn(p, owner.email, owner.password);
    await p.getByRole('heading', { name: 'Complete Two-Factor Sign-In' }).waitFor();
    await p.reload();
    await p.getByRole('heading', { name: 'Complete Two-Factor Sign-In' }).waitFor();
    await p.getByLabel('Six-digit authenticator code').fill(totp(ownerSecret));
    await p.getByRole('button', { name: 'Verify Code' }).click();
    await p.getByRole('button', { name: 'Accept Invitation', exact: true }).click();
    await p.locator('.rdms-app').waitFor();
    assert.ok((await req(existingContext, '/v1/tenants')).json.some(t => t.id === second.json.tenantId));
    await screenshot(p, 'existing-account-mobile'); await existingContext.close();
  });
  await check('Anonymous, non-member and wrong-email acceptance are denied', async () => {
    const anon = await browser.newContext();
    assert.equal((await req(anon, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 401);
    assert.equal((await req(adminContext, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 403);
    const wrong = await req(context, '/v1/invitations/accept', { token: cases[0].token, displayName: 'Wrong recipient' }); assert.ok([400, 403].includes(wrong.status));
    await anon.close();
  });
  await check('Existing account without MFA is guided to enrollment after accepting an ADMIN invitation', async () => {
    const email = `existing-admin-${suffix}@qa.invalid`, password = `Account-${randomBytes(15).toString('hex')}!A1`;
    secrets.push(password);
    const invitation = await req(context, `/v1/tenants/${onboard.tenantId}/invitations`, { email, role: 'ADMIN' });
    assert.equal(invitation.status, 201); secrets.push(invitation.json.token);
    const target = await browser.newContext();
    assert.equal((await req(target, '/v1/invitations/register', { token: invitation.json.token, displayName: 'Existing QA Admin', password })).status, 201);
    const p = await target.newPage(); await p.goto(`${clientOrigin}/?invite=${invitation.json.token}`);
    await p.getByRole('button', { name: 'Continue to Sign In' }).click();
    await signIn(p, email, password);
    await p.getByRole('button', { name: 'Accept Invitation', exact: true }).click();
    await p.getByRole('heading', { name: 'Enroll TOTP Authenticator (Mandatory for Tenant Admin)' }).waitFor();
    assert.equal((await req(target, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 403);
    await enroll(p, password); await p.locator('.rdms-app').waitFor();
    assert.equal((await req(target, `/v1/tenants/${onboard.tenantId}/invitations`)).status, 200);
    await target.close();
  });
  await check('Real 429 preview response preserves activation and shows retry guidance', async () => {
    const anon = await browser.newContext(); let status = 0;
    for (let i = 0; i < 25 && status !== 429; i++) status = (await req(anon, `/v1/invitations/preview?token=${cases[2].token}`)).status;
    assert.equal(status, 429);
    const p = await anon.newPage(); await p.goto(`${clientOrigin}/?invite=${cases[2].token}`);
    await p.getByText('Too many invitation checks. Wait one minute, then choose Check invitation.', { exact: true }).first().waitFor();
    assert.equal(await p.getByRole('button', { name: 'Check invitation', exact: true }).isEnabled(), true);
    await screenshot(p, 'invitation-rate-limit'); await anon.close();
  });
  // Fail on application exceptions or secret-bearing console output; expected HTTP denials are counted separately.
  assert.ok(browserErrors.every(m => !secrets.some(secret => m.includes(secret))), 'Sensitive material in browser console');
  if (process.env.SV_TEST_WEB_CLOSURE === '1') assert.equal(browserErrors.filter(m => /net::ERR_FAILED/.test(m)).length, 1, 'Only the deliberately lost import response may produce a network error');
  const unexpected = browserErrors.filter(m => !/Failed to load resource: the server responded with a status of (400|401|403|409|429)/.test(m) && !(process.env.SV_TEST_WEB_CLOSURE === '1' && /net::ERR_FAILED/.test(m)));
  assert.deepEqual(unexpected, []);
  fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ source: 'PR16 plus frontend corrections', results, passed: results.length, failed: 0, email: 'SMTP sink received actual application messages; external inbox delivery not tested', unexpectedConsoleErrors: unexpected.length }, null, 2));
} catch (error) {
  const failedPage = browser?.contexts()[1]?.pages()[0];
  if (failedPage) await screenshot(failedPage, 'failure-diagnostic').catch(() => {});
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) message = message.replaceAll(secret, '[REDACTED]');
  console.error(message);
  fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ results, failed: 1, error: message }, null, 2));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  for (const child of children) { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }
  await new Promise(resolve => smtp.close(resolve));
  await pool.end(); if (auth?.pool) await auth.pool.end();
}
