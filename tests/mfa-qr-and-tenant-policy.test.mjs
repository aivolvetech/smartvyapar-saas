import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import QRCode from 'qrcode';

test('MfaPanel generates local data URL QR code from otpauth:// URI without external QR services', async () => {
  const totpUri =
    'otpauth://totp/Smart%20Vyapar:admin@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Smart%20Vyapar';
  const dataUrl = await QRCode.toDataURL(totpUri, {
    width: 196,
    margin: 1,
    errorCorrectionLevel: 'M'
  });
  assert.ok(dataUrl.startsWith('data:image/png;base64,'));

  const uiSource = fs.readFileSync('packages/ui/src/index.tsx', 'utf8');
  assert.match(uiSource, /import QRCode from 'qrcode'/);
  assert.match(uiSource, /QRCode\.toDataURL\(totpUri/);
  assert.doesNotMatch(uiSource, /qrserver\.com|chart\.googleapis\.com/i);
});

test('Migration 052 is additive on sv_control.tenant_settings and preserves historical migrations', () => {
  const sql = fs.readFileSync(
    'packages/database/migrations/052_m11_1_tenant_mfa_policy.sql',
    'utf8'
  );
  assert.match(sql, /ALTER TABLE sv_control\.tenant_settings/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS mfa_required_for_all boolean/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS mfa_policy_updated_at timestamptz/i);
});

test('Platform API supports default-ON onboarding MFA policy and platform toggle without touching sv_data', () => {
  const platformCtrl = fs.readFileSync('apps/api/src/platform/platform.controller.ts', 'utf8');
  assert.match(platformCtrl, /@Patch\('tenants\/:id\/mfa-policy'\)/);
  assert.match(platformCtrl, /verifyPlatformOperator\(client, identity, \['SUPER_ADMIN', 'PLATFORM_ADMIN'\]\)/);
  assert.match(platformCtrl, /TENANT_MFA_POLICY_UPDATED/);
  assert.doesNotMatch(platformCtrl, /sv_data\./);

  const govCtrl = fs.readFileSync(
    'apps/api/src/platform/platform-governance.controller.ts',
    'utf8'
  );
  assert.match(govCtrl, /mfaRequiredForAll:\s*z\.boolean\(\)\.default\(true\)/);

  const guard = fs.readFileSync('apps/api/src/common/tenant-guard.helper.ts', 'utf8');
  assert.match(guard, /export function resolveEffectiveMfaRequiredForAll/);
  assert.match(guard, /Tenant administrator MFA \(aal2\) required/);
});
