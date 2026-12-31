import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiClient, ApiClientError } from '../packages/api-client/dist/index.js';
import { createBetterAuthAdapter } from '../packages/auth-client/dist/better-auth-adapter.js';
import { checkDatabaseConnectivity, isTransientDatabaseConnectionError } from '../packages/database/dist/index.js';

async function withMockFetch(mockImpl, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockImpl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('auth-client: classifies TypeError("Failed to fetch") without blind credential retry', async () => {
  let fetchCount = 0;
  await withMockFetch(async () => {
    fetchCount++;
    throw new TypeError('Failed to fetch');
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test');
    await assert.rejects(
      () => auth.signInWithPassword('user@example.com', 'Secret123!'),
      (err) => {
        assert.match(err.message, /starting up or temporarily unreachable/i);
        assert.doesNotMatch(err.message, /Fetch Error/i);
        return true;
      }
    );
  });
  assert.equal(fetchCount, 1, 'signInWithPassword must never blindly retry credentials');
});

test('auth-client: classifies HTTP 502/503/504 and AbortError as startup/reachability errors without retry', async () => {
  for (const status of [502, 503, 504]) {
    let fetchCount = 0;
    await withMockFetch(async () => {
      fetchCount++;
      return new Response(JSON.stringify({ message: 'Bad Gateway' }), {
        status,
        headers: { 'content-type': 'application/json' }
      });
    }, async () => {
      const auth = createBetterAuthAdapter('https://api.example.test');
      await assert.rejects(
        () => auth.signInWithPassword('user@example.com', 'Secret123!'),
        (err) => /starting up or temporarily unreachable/i.test(err.message)
      );
    });
    assert.equal(fetchCount, 1, `HTTP ${status} must not retry sign-in`);
  }

  let abortFetchCount = 0;
  await withMockFetch(async () => {
    abortFetchCount++;
    const abortErr = new Error('The operation was aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test');
    await assert.rejects(
      () => auth.signInWithPassword('user@example.com', 'Secret123!'),
      (err) => /starting up or temporarily unreachable/i.test(err.message)
    );
  });
  assert.equal(abortFetchCount, 1, 'AbortError must not retry sign-in');
});

test('auth-client: preserves 401, 403, and 429 error semantics without retry', async () => {
  let c401 = 0;
  await withMockFetch(async () => {
    c401++;
    return new Response(JSON.stringify({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid' }), {
      status: 401,
      headers: { 'content-type': 'application/json' }
    });
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test');
    await assert.rejects(
      () => auth.signInWithPassword('user@example.com', 'wrong'),
      /Check credentials or email verification/i
    );
  });
  assert.equal(c401, 1);

  let c403 = 0;
  await withMockFetch(async () => {
    c403++;
    return new Response(JSON.stringify({ message: 'Platform operator access required.' }), {
      status: 403,
      headers: { 'content-type': 'application/json' }
    });
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test', '/api/platform-auth');
    await assert.rejects(
      () => auth.signInWithPassword('client@example.com', 'Secret123!'),
      /Platform operator access required/i
    );
  });
  assert.equal(c403, 1);

  let c429 = 0;
  await withMockFetch(async () => {
    c429++;
    return new Response(JSON.stringify({ message: 'Rate limited' }), {
      status: 429,
      headers: { 'content-type': 'application/json' }
    });
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test');
    await assert.rejects(
      () => auth.signInWithPassword('user@example.com', 'Secret123!'),
      /Too many sign-in attempts/i
    );
  });
  assert.equal(c429, 1);
});

test('auth-client: enrollTotp, verifyTotp, and requestPasswordReset surface transport failures cleanly', async () => {
  await withMockFetch(async () => {
    throw new TypeError('Failed to fetch');
  }, async () => {
    const auth = createBetterAuthAdapter('https://api.example.test');
    await assert.rejects(
      () => auth.enrollTotp('Secret123!'),
      /starting up or temporarily unreachable/i
    );
    await assert.rejects(
      () => auth.verifyTotp('totp', '123456'),
      /starting up or temporarily unreachable/i
    );
    await assert.rejects(
      () => auth.requestPasswordReset('user@example.com', 'https://app.example.test/reset'),
      /starting up or temporarily unreachable/i
    );
  });
});

test('api-client: getReadiness handles 200 ready and 503/network errors cleanly', async () => {
  await withMockFetch(async (url) => {
    assert.match(String(url), /\/v1\/health\/ready$/);
    return new Response(JSON.stringify({ status: 'ready', service: 'smartvyapar-api', database: 'up' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }, async () => {
    const api = createApiClient({ baseUrl: 'https://api.example.test/v1', getAccessToken: async () => null });
    const res = await api.getReadiness();
    assert.equal(res.status, 'ready');
    assert.equal(res.database, 'up');
  });

  await withMockFetch(async () => {
    throw new TypeError('Failed to fetch');
  }, async () => {
    const api = createApiClient({ baseUrl: 'https://api.example.test/v1', getAccessToken: async () => null });
    await assert.rejects(
      () => api.getReadiness(),
      (err) => err instanceof ApiClientError && err.status === 503
    );
  });
});

test('database: isTransientDatabaseConnectionError and checkDatabaseConnectivity single-retry behavior', async () => {
  assert.equal(isTransientDatabaseConnectionError({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
  assert.equal(isTransientDatabaseConnectionError({ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }), true);
  assert.equal(isTransientDatabaseConnectionError({ code: '57P01', message: 'terminating connection' }), true);
  assert.equal(isTransientDatabaseConnectionError(new Error('Connection terminated unexpectedly')), true);
  assert.equal(isTransientDatabaseConnectionError({ code: '23505', message: 'duplicate key value' }), false);

  let transientCalls = 0;
  const transientPool = {
    async query() {
      transientCalls++;
      if (transientCalls === 1) {
        const err = new Error('read ECONNRESET');
        err.code = 'ECONNRESET';
        throw err;
      }
      return { rows: [{ '?column?': 1 }] };
    }
  };
  assert.equal(await checkDatabaseConnectivity(transientPool), true);
  assert.equal(transientCalls, 2);

  let nonTransientCalls = 0;
  const fatalPool = {
    async query() {
      nonTransientCalls++;
      const err = new Error('permission denied');
      err.code = '42501';
      throw err;
    }
  };
  assert.equal(await checkDatabaseConnectivity(fatalPool), false);
  assert.equal(nonTransientCalls, 1);
});
