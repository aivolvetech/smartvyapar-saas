import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  summarizeDeviceFromUserAgent,
  validateEnterprisePassword
} from '../apps/api/dist/auth/account-security.service.js';
import { canPlatformAdmin, canTenantAdmin } from '../packages/authorization/dist/index.js';
import { BusinessActionRegistryService } from '../apps/api/dist/onboarding-readiness/business-action-registry.service.js';

const ROOT = process.cwd();

test('Enterprise Account Security unit: strong password & breached credential screening', () => {
  assert.equal(validateEnterprisePassword('Short1!').valid, false);
  assert.equal(validateEnterprisePassword('nouppercase123!').valid, false);
  assert.equal(validateEnterprisePassword('NoDigitPassword!').valid, false);
  assert.equal(validateEnterprisePassword('Admin@123', { minLength: 8 }).valid, false);
  assert.equal(
    validateEnterprisePassword('P@ssw0rd123456', { minLength: 12 }).valid,
    true
  );
  assert.equal(
    validateEnterprisePassword('Suresh@1234567!', { email: 'suresh@example.com' }).valid,
    false
  );
  assert.equal(
    validateEnterprisePassword('Welcome@123', { minLength: 10 }).valid,
    false
  );
  assert.equal(
    validateEnterprisePassword('Vyapar!Enterprise#2026', { email: 'owner@smartvyapar.in' }).valid,
    true
  );
});

test('Enterprise Account Security unit: privacy-conscious device classification & platform isolation', () => {
  const d1 = summarizeDeviceFromUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36'
  );
  const d2 = summarizeDeviceFromUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/135.0'
  );
  assert.equal(d1.label, 'Chrome on Windows');
  assert.equal(d2.label, 'Firefox on macOS');
  assert.notEqual(d1.fingerprintHash, d2.fingerprintHash);

  const op = { userId: 'u-1', active: true, role: 'PLATFORM_ADMIN' };
  assert.equal(canPlatformAdmin({ id: 'u-1', aal: 'aal2', portalScope: 'CLIENT' }, op), false);
  assert.equal(canPlatformAdmin({ id: 'u-1', aal: 'aal2', portalScope: 'PLATFORM' }, op), true);
  assert.equal(
    canTenantAdmin({ id: 'u-1', aal: 'aal1', portalScope: 'CLIENT' }, { tenantId: 't1', userId: 'u-1', active: true, role: 'OWNER' }, 't1', { requireMfa: false }),
    true
  );
});

test('Enterprise Account Security unit: multi-tenant personal MFA preference preserves disabled vs required semantics on AI actions', () => {
  const registry = new BusinessActionRegistryService(
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {}
  );
  const criticalDef = registry.getDefinition('accounting.reverse_journal');
  assert.equal(criticalDef.riskLevel, 'CRITICAL');

  // Risk classification remains CRITICAL, while effective MFA follows DISABLED vs REQUIRED
  assert.equal(
    registry.isActionMfaRequired(
      { tenantMfaPolicy: 'DISABLED', effectiveMfaRequired: false },
      criticalDef
    ),
    false
  );
  assert.equal(
    registry.isActionMfaRequired(
      { tenantMfaPolicy: 'REQUIRED', effectiveMfaRequired: true },
      criticalDef
    ),
    true
  );
});

test('Enterprise Account Security unit: migration 056 defines portalScope, per-tenant user_mfa_preference FORCE RLS, and ATO tables', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'packages/database/migrations/056_p0_portal_isolation_and_account_security.sql'),
    'utf8'
  );
  assert.match(sql, /"portalScope" text NOT NULL DEFAULT 'CLIENT'/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_data\.user_mfa_preference/);
  assert.match(sql, /ALTER TABLE sv_data\.user_mfa_preference FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /sv_control\.user_requires_shared_mfa_elsewhere/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_control\.security_policy_config/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_auth\.login_attempt_throttle/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_auth\.known_user_device/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_auth\.security_alert/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
});
