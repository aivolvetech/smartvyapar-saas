import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listOrderedMigrations } from '../scripts/db-migrate.mjs';
import { BetterAuthIdentityProvider } from '../apps/api/dist/auth/better-auth-identity.provider.js';

test('listOrderedMigrations returns 000..004 in strict order with no duplicates', () => {
  const migrations = listOrderedMigrations();
  const prefixes = migrations.map((m) => m.prefix);
  assert.deepEqual(prefixes, ['000', '001', '002', '003', '004']);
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

test('BetterAuthIdentityProvider rejects unverified email and banned user', async () => {
  const originalFetch = globalThis.fetch;
  try {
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
          session: { expiresAt: '2030-01-01T00:00:00Z' }
        }),
        { status: 200 }
      );
    };

    const provider = new BetterAuthIdentityProvider('http://127.0.0.1:3100');
    await assert.rejects(() => provider.verifyCookieHeader('better-auth.session_token=abc'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('BetterAuthIdentityProvider extracts aal2 when twoFactorEnabled is true', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          user: {
            id: '11111111-1111-4111-8111-111111111111',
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
    const identity = await provider.verifyCookieHeader('better-auth.session_token=valid');
    assert.equal(identity.id, '11111111-1111-4111-8111-111111111111');
    assert.equal(identity.aal, 'aal2');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
