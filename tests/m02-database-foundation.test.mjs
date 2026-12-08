import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  allocateDocumentNumber,
  assertValidMonetaryDecimal,
  executeIdempotent
} from '../packages/database/dist/index.js';
import { assertDevelopmentSeedingAllowed } from '../scripts/seed-dev.mjs';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';

test('assertValidMonetaryDecimal accepts exact decimal strings and rejects floats', () => {
  assert.equal(assertValidMonetaryDecimal('1250.50'), '1250.50');
  assert.equal(assertValidMonetaryDecimal('-42.125'), '-42.125');
  assert.throws(() => assertValidMonetaryDecimal(1250.5), /Invalid monetary decimal/);
  assert.throws(() => assertValidMonetaryDecimal('12.3456789'), /Invalid monetary decimal/);
  assert.throws(() => assertValidMonetaryDecimal('NaN'), /Invalid monetary decimal/);
});

test('assertDevelopmentSeedingAllowed blocks production and unflagged execution', () => {
  assert.throws(
    () => assertDevelopmentSeedingAllowed({ NODE_ENV: 'production', ALLOW_DEV_SEED: 'true' }),
    /NODE_ENV=production/
  );
  assert.throws(
    () => assertDevelopmentSeedingAllowed({ NODE_ENV: 'development' }),
    /ALLOW_DEV_SEED=true/
  );
  assert.doesNotThrow(() =>
    assertDevelopmentSeedingAllowed({
      NODE_ENV: 'development',
      ALLOW_DEV_SEED: 'true',
      MIGRATION_DATABASE_URL: 'postgresql://sv_migrator:pw@127.0.0.1:5432/db'
    })
  );
});

test('Better Auth provider selection and production HTTPS check work cleanly', () => {
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'production',
      AUTH_PROVIDER: 'better_auth',
      BETTER_AUTH_URL: 'http://127.0.0.1:3100',
      TENANT_DATABASE_URL: 'postgresql://sv_tenant_api:a@h:5432/db',
      PLATFORM_DATABASE_URL: 'postgresql://sv_platform_api:b@h:5432/db'
    })
  );

  const env = parseEnv({
    NODE_ENV: 'development',
    AUTH_PROVIDER: 'better_auth',
    BETTER_AUTH_URL: 'http://127.0.0.1:3100'
  });
  const service = new AuthService(env);
  assert.equal(service.providerName, 'better_auth');
  assert.equal(service.isConfigured, true);
});

test('executeIdempotent replays completed responses and rejects mismatched requestHash', async () => {
  const store = new Map();
  const mockClient = {
    async query(sql, params) {
      if (sql.includes('FROM sv_data.idempotency_record')) {
        const row = store.get(`${params[0]}:${params[1]}`);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('INSERT INTO sv_data.idempotency_record')) {
        store.set(`${params[0]}:${params[1]}`, {
          request_hash: params[3],
          status: 'IN_PROGRESS',
          response_status: null,
          response_body: null
        });
        return { rows: [] };
      }
      if (sql.includes('UPDATE sv_data.idempotency_record')) {
        const existing = store.get(`${params[0]}:${params[1]}`);
        existing.status = 'COMPLETED';
        existing.response_status = params[2];
        existing.response_body = JSON.parse(params[3]);
        return { rows: [] };
      }
      throw new Error('Unexpected SQL');
    }
  };

  const first = await executeIdempotent(
    mockClient,
    { tenantId: 't1', idempotencyKey: 'key-12345678', operation: 'POST_INVOICE', requestHash: 'hash-a' },
    async () => ({ statusCode: 201, body: { invoiceNo: 'INV-1' } })
  );
  assert.equal(first.replayed, false);
  assert.deepEqual(first.body, { invoiceNo: 'INV-1' });

  const replay = await executeIdempotent(
    mockClient,
    { tenantId: 't1', idempotencyKey: 'key-12345678', operation: 'POST_INVOICE', requestHash: 'hash-a' },
    async () => {
      throw new Error('Should not re-execute');
    }
  );
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.body, { invoiceNo: 'INV-1' });

  await assert.rejects(
    () =>
      executeIdempotent(
        mockClient,
        { tenantId: 't1', idempotencyKey: 'key-12345678', operation: 'POST_INVOICE', requestHash: 'hash-b' },
        async () => ({ statusCode: 201, body: {} })
      ),
    /different request payload/
  );
});

test('allocateDocumentNumber formats prefix and zero-padded sequence', async () => {
  const mockClient = {
    async query() {
      return { rows: [{ prefix: 'DEL-INV-', allocated: '42', padding: 6 }] };
    }
  };
  const docNo = await allocateDocumentNumber(mockClient, {
    tenantId: 't1',
    organizationId: 'o1',
    branchId: 'b1',
    documentType: 'SALES_INVOICE'
  });
  assert.equal(docNo, 'DEL-INV-000042');
});

test('M02 SQL migration enforces RLS, non-plaintext secret_ref, and sv_data isolation', () => {
  const sql = fs.readFileSync('packages/database/migrations/002_m02_enterprise_foundation.sql', 'utf8');
  assert.match(sql, /REVOKE ALL ON SCHEMA sv_data FROM sv_platform_api/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /secret_ref text NOT NULL CHECK/);
});
