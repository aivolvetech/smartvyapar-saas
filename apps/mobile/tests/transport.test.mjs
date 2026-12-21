import assert from 'node:assert/strict';
import test from 'node:test';
import { createMobileTransport, validateApiOrigin } from '../src/transport.ts';
import { visibleModules } from '../src/access.ts';
import { entryRoute } from '../src/routing.ts';

test('auth entry routes never redirect to themselves or enter a protected workspace before verification', () => {
  assert.equal(entryRoute('loading'), null);
  assert.equal(entryRoute('sign-in'), '/sign-in');
  assert.equal(entryRoute('challenge'), '/mfa');
  assert.equal(entryRoute('enroll'), '/mfa');
  assert.equal(entryRoute('select'), '/select-workspace');
  assert.equal(entryRoute('ready'), '/(workspace)/home');
  assert.equal(entryRoute('unknown'), '/sign-in');
  for (const step of ['sign-in', 'challenge', 'enroll', 'select', 'ready'])
    assert.notEqual(entryRoute(step), '/');
});

test('release connections require HTTPS and never accept credential-bearing or query-bearing URLs', () => {
  assert.equal(
    validateApiOrigin('https://staging-api.example.test', false),
    'https://staging-api.example.test'
  );
  for (const value of [
    'http://127.0.0.1:3100',
    'http://api.example.test',
    'https://user:password@example.test',
    'https://example.test/v1',
    'https://example.test/?token=sensitive',
    'https://example.test/#secret'
  ])
    assert.throws(() => validateApiOrigin(value, false));
  assert.equal(validateApiOrigin('http://10.0.2.2:3100', true), 'http://10.0.2.2:3100');
  assert.throws(() => validateApiOrigin('http://arbitrary-lan.example.test', true));
  assert.equal(validateApiOrigin('', false), '');
});

test('native requests send opaque Better Auth bearer tokens and restrictive MOBILE channel without cookies', async () => {
  let call;
  const request = createMobileTransport({
    origin: 'https://api.example.test',
    getToken: async () => 'opaque-session-fixture',
    onUnauthorized: async () => {},
    fetcher: async (url, init) => {
      call = { url, init };
      return Response.json([{ id: 'authorized-tenant' }]);
    }
  });
  assert.deepEqual(await request('/v1/tenants'), [{ id: 'authorized-tenant' }]);
  assert.equal(call.init.headers.Authorization, 'Bearer opaque-session-fixture');
  assert.equal(call.init.headers['X-SV-Client-Channel'], 'MOBILE');
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.redirect, 'error');
});

test('public invitation previews never forward session material', async () => {
  let tokenReads = 0;
  const request = createMobileTransport({
    origin: 'https://api.example.test',
    getToken: async () => {
      tokenReads++;
      return 'session';
    },
    onUnauthorized: async () => {},
    fetcher: async (_url, init) => {
      assert.equal(init.headers.Authorization, undefined);
      return Response.json({ valid: false });
    }
  });
  await request('/v1/invitations/preview?token=synthetic-fixture', undefined, true);
  assert.equal(tokenReads, 0);
});

test('expired sessions clear credentials and authorization failures never leak response details or tokens', async () => {
  let expired = 0;
  for (const status of [401, 403, 409, 429, 500]) {
    const request = createMobileTransport({
      origin: 'https://api.example.test',
      getToken: async () => 'private-fixture',
      onUnauthorized: async () => {
        expired++;
      },
      fetcher: async () => Response.json({ message: 'private-token database-detail' }, { status })
    });
    await assert.rejects(
      () => request('/v1/tenants'),
      (error) =>
        error.status === status &&
        !error.message.includes('private') &&
        !error.message.includes('database')
    );
  }
  assert.equal(expired, 1);
});

test('mutations are sent once and never auto-retried after an uncertain result', async () => {
  let count = 0;
  const request = createMobileTransport({
    origin: 'https://api.example.test',
    getToken: async () => 'session',
    onUnauthorized: async () => {},
    fetcher: async () => {
      count++;
      throw new TypeError('Network failure at /v1/invitations/accept?token=private-invitation');
    }
  });
  await assert.rejects(
    () => request('/v1/invitations/accept', { token: 'synthetic-fixture' }),
    (error) => !error.message.includes('private-invitation') && /connection/i.test(error.message)
  );
  assert.equal(count, 1);
});

test('API paths cannot redirect credentials to another origin or traverse outside v1', async () => {
  const request = createMobileTransport({
    origin: 'https://api.example.test',
    getToken: async () => {
      throw new Error('must not read credentials');
    },
    onUnauthorized: async () => {}
  });
  for (const path of [
    'https://other.example.test/v1/tenants',
    '//other.example.test',
    '/v1/../api/auth'
  ])
    await assert.rejects(() => request(path), /Invalid API path/);
});

test('module navigation needs both existing feature codes and permission grants, including empty grants', () => {
  const context = {
    features: ['sales_orders', 'purchase_orders', 'inventory', 'accounting', 'distribution_orders'],
    grants: ['sales.read', 'inventory.read']
  };
  assert.deepEqual(
    visibleModules(context).map((module) => module.key),
    ['sales', 'inventory']
  );
  assert.deepEqual(visibleModules({ ...context, grants: [] }), []);
  assert.deepEqual(visibleModules({ ...context, features: [] }), []);
});
