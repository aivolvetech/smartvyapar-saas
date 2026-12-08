import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from '../apps/api/dist/config/env.js';

test('unconfigured development mode reports auth/database unconfigured safely', () => {
  const env = parseEnv({ NODE_ENV: 'development' });
  assert.equal(env.authConfigured, false);
  assert.equal(env.databaseConfigured, false);
  assert.equal(env.PORT, 3000);
});

test('placeholder Supabase URL is treated as unconfigured', () => {
  const env = parseEnv({
    NODE_ENV: 'development',
    SUPABASE_URL: 'https://YOUR-PROJECT.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'YOUR_PUBLIC_KEY'
  });
  assert.equal(env.authConfigured, false);
});

test('non-HTTPS SUPABASE_URL is rejected', () => {
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'development',
      SUPABASE_URL: 'http://example.supabase.co'
    })
  );
});

test('identical tenant and platform database URLs are rejected', () => {
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'development',
      TENANT_DATABASE_URL: 'postgresql://same:pw@localhost:5432/db',
      PLATFORM_DATABASE_URL: 'postgresql://same:pw@localhost:5432/db'
    })
  );
});

test('production mode fails closed when auth or database is missing', () => {
  assert.throws(() => parseEnv({ NODE_ENV: 'production' }));
});
