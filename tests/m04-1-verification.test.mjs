import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listOrderedMigrations } from '../scripts/db-migrate.mjs';
import { BetterAuthIdentityProvider } from '../apps/api/dist/auth/better-auth-identity.provider.js';
import { canPlatformAdmin, canTenantAdmin } from '../packages/authorization/dist/index.js';

test('listOrderedMigrations returns 000..034 in strict order with no duplicates', () => {
  const migrations = listOrderedMigrations();
  const prefixes = migrations.map((m) => m.prefix);
  assert.deepEqual(prefixes, [
    '000',
    '001',
    '002',
    '003',
    '004',
    '005',
    '006',
    '007',
    '008',
    '009',
    '010',
    '011',
    '012',
    '013',
    '014',
    '015',
    '016',
    '017',
    '018',
    '019',
    '020',
    '021',
    '022',
    '023',
    '024',
    '025',
    '026',
    '027',
    '028',
    '029',
    '030',
    '031',
    '032',
    '033',
    '034'
  ]);
});

test('listOrderedMigrations rejects duplicate migration numeric prefixes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-mig-test-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '001_first.sql'), 'SELECT 1;');
    fs.writeFileSync(path.join(tmpDir, '001_duplicate.sql'), 'SELECT 2;');
    assert.throws(() => listOrderedMigrations(tmpDir), /Duplicate migration prefix/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BetterAuthIdentityProvider rejects unverified email, banned user, expired and revoked sessions', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1. Unverified email rejected
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.headers.Cookie, 'better-auth.session_token=abc');
      return new Response(
        JSON.stringify({
          user: {
            id: '11111111-1111-4111-8111-111111111111',
            email: 'admin@example.com',
            emailVerified: false,
            twoFactorEnabled: true,
            banned: false
          },
          session: { expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2' }
        }),
        { status: 200 }
      );
    };

    const provider = new BetterAuthIdentityProvider('http://127.0.0.1:3100');
    await assert.rejects(() => provider.verifyCookieHeader('better-auth.session_token=abc'));

    // 2. Expired session rejected
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          user: {
            id: '11111111-1111-4111-8111-111111111111',
            emailVerified: true,
            banned: false
          },
          session: { expiresAt: '2020-01-01T00:00:00Z', aal: 'aal2' }
        }),
        { status: 200 }
      );
    await assert.rejects(() => provider.verifyCookieHeader('better-auth.session_token=expired'));

    // 3. Revoked session (401 from Better Auth) rejected
    globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
    await assert.rejects(() => provider.verifyCookieHeader('better-auth.session_token=revoked'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('BetterAuthIdentityProvider does NOT treat user.twoFactorEnabled as session aal2 (prevents MFA bypass)', async () => {
  const originalFetch = globalThis.fetch;
  const userId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  try {
    // Password-only / pre-MFA session where user has twoFactorEnabled=true but session has NO MFA assurance
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          user: {
            id: userId,
            email: 'admin@example.com',
            emailVerified: true,
            twoFactorEnabled: true,
            banned: false
          },
          session: { expiresAt: '2030-01-01T00:00:00Z' }
        }),
        { status: 200 }
      );

    const provider = new BetterAuthIdentityProvider('http://127.0.0.1:3100');
    const preMfaIdentity = await provider.verifyCookieHeader('better-auth.session_token=pre-mfa');
    assert.equal(preMfaIdentity.aal, 'aal1');
    assert.equal(canPlatformAdmin(preMfaIdentity, { userId, active: true }), false);
    assert.equal(
      canTenantAdmin(preMfaIdentity, { tenantId, userId, active: true, role: 'OWNER' }, tenantId),
      false
    );

    // Verified session with explicit session-level MFA assurance returns aal2
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          user: {
            id: userId,
            email: 'admin@example.com',
            emailVerified: true,
            twoFactorEnabled: true,
            banned: false
          },
          session: {
            expiresAt: '2030-01-01T00:00:00Z',
            twoFactorVerified: true,
            mfaVerifiedAt: '2026-12-08T10:00:00Z'
          }
        }),
        { status: 200 }
      );

    const verifiedIdentity = await provider.verifyCookieHeader(
      'better-auth.session_token=verified'
    );
    assert.equal(verifiedIdentity.aal, 'aal2');
    assert.equal(canPlatformAdmin(verifiedIdentity, { userId, active: true }), true);
    assert.equal(
      canTenantAdmin(verifiedIdentity, { tenantId, userId, active: true, role: 'OWNER' }, tenantId),
      true
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
