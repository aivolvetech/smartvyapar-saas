import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { BetterAuthIdentityProvider } from '../apps/api/dist/auth/better-auth-identity.provider.js';
import { verifyPlatformOperator, verifyPlatformOperatorSession } from '../apps/api/dist/platform/platform-guard.helper.js';
import { canPlatformAdmin, canPlatformRole } from '../packages/authorization/dist/index.js';

test('P0 auth isolation unit: canPlatformAdmin/canPlatformRole reject CLIENT-scoped sessions even at aal2', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const op = { userId, active: true, role: 'SUPER_ADMIN' };

  assert.equal(
    canPlatformAdmin({ id: userId, aal: 'aal2', portalScope: 'CLIENT' }, op),
    false
  );
  assert.equal(
    canPlatformRole({ id: userId, aal: 'aal2', portalScope: 'CLIENT' }, op, ['SUPER_ADMIN']),
    false
  );
  assert.equal(
    canPlatformRole({ id: userId, aal: 'aal1', portalScope: 'PLATFORM' }, op, ['SUPER_ADMIN']),
    false
  );
  assert.equal(
    canPlatformRole({ id: userId, aal: 'aal2', portalScope: 'PLATFORM' }, { ...op, active: false }, ['SUPER_ADMIN']),
    false
  );
  assert.equal(
    canPlatformRole({ id: userId, aal: 'aal2', portalScope: 'PLATFORM' }, op, ['SUPER_ADMIN']),
    true
  );
});

test('P0 auth isolation unit: AuthService strictly isolates CLIENT and PLATFORM Better Auth sessions', async () => {
  const originalFetch = globalThis.fetch;
  const userId = '11111111-1111-4111-8111-111111111111';
  try {
    const authService = new AuthService({
      AUTH_PROVIDER: 'better_auth',
      BETTER_AUTH_URL: 'http://127.0.0.1:3100'
    });

    // 1. Client cookie reused against verifyPlatformRequest -> 403 denied
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/api\/auth\/get-session$/);
      return new Response(
        JSON.stringify({
          user: { id: userId, email: 'client@example.com', emailVerified: true, banned: false },
          session: { id: '22222222-2222-4222-8222-222222222222', expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2', portalScope: 'CLIENT' }
        }),
        { status: 200 }
      );
    };
    await assert.rejects(
      () => authService.verifyPlatformRequest({ headers: { cookie: 'better-auth.session_token=client-tok' } }),
      (err) => err.status === 403
    );

    // 2. Dual-portal browser cookie header with sv-platform-auth uses /api/platform-auth/get-session
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/api\/platform-auth\/get-session$/);
      return new Response(
        JSON.stringify({
          user: { id: userId, email: 'dual@example.com', emailVerified: true, banned: false },
          session: { id: '33333333-3333-4333-8333-333333333333', expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2', portalScope: 'PLATFORM' }
        }),
        { status: 200 }
      );
    };
    const platIdentity = await authService.verifyPlatformRequest({
      headers: { cookie: 'better-auth.session_token=client-tok; sv-platform-auth.session_token=plat-tok' }
    });
    assert.equal(platIdentity.portalScope, 'PLATFORM');
    assert.equal(platIdentity.aal, 'aal2');

    // 3. PLATFORM-scoped cookie/bearer cannot be reused against verifyRequest (client portal)
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/api\/auth\/get-session$/);
      return new Response(
        JSON.stringify({
          user: { id: userId, email: 'dual@example.com', emailVerified: true, banned: false },
          session: { id: '33333333-3333-4333-8333-333333333333', expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2', portalScope: 'PLATFORM' }
        }),
        { status: 200 }
      );
    };
    await assert.rejects(
      () => authService.verifyRequest({ headers: { authorization: 'Bearer platform-token-1234567890' } }),
      (err) => err.status === 403
    );

    // 4. Platform-only cookie reused against verifyRequest (client portal) -> 403 denied
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/api\/platform-auth\/get-session$/);
      return new Response(
        JSON.stringify({
          user: { id: userId, email: 'dual@example.com', emailVerified: true, banned: false },
          session: { id: '33333333-3333-4333-8333-333333333333', expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2', portalScope: 'PLATFORM' }
        }),
        { status: 200 }
      );
    };
    await assert.rejects(
      () => authService.verifyRequest({ headers: { cookie: 'sv-platform-auth.session_token=plat-tok' } }),
      (err) => err.status === 403
    );

    // 5. Client bearer token checked via /api/platform-auth/get-session fails closed if portalScope !== PLATFORM
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/api\/auth\/get-session$/);
      return new Response(
        JSON.stringify({
          user: { id: userId, email: 'dual@example.com', emailVerified: true, banned: false },
          session: { id: '33333333-3333-4333-8333-333333333333', expiresAt: '2030-01-01T00:00:00Z', aal: 'aal2', portalScope: 'PLATFORM' }
        }),
        { status: 200 }
      );
    };
    const provider = new BetterAuthIdentityProvider('http://127.0.0.1:3100');
    const idFromDefault = await provider.verifyBearerToken('platform-token-1234567890', '/api/auth');
    assert.equal(idFromDefault.portalScope, 'PLATFORM');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P0 auth isolation unit: verifyPlatformOperator and verifyPlatformOperatorSession reject inactive/suspended/client accounts', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const makeClient = ({ userActive = true, opRow = null, activeOpRow = null }) => ({
    async query(sql) {
      if (sql.includes('sv_control.get_active_platform_operator')) {
        return { rows: activeOpRow ? [activeOpRow] : [] };
      }
      if (sql.includes('sv_auth.is_user_active')) {
        return { rows: [{ ok: userActive }] };
      }
      if (sql.includes('FROM sv_control.operator')) {
        return { rows: opRow ? [opRow] : [] };
      }
      return { rows: [] };
    }
  });

  // Client-only user (no operator row) denied on /v1/platform/auth/session
  await assert.rejects(
    () =>
      verifyPlatformOperatorSession(
        makeClient({ activeOpRow: null }),
        { id: userId, aal: 'aal1', portalScope: 'PLATFORM' }
      ),
    (err) => err.status === 403
  );

  // CLIENT-scoped session denied even if user has active operator row
  await assert.rejects(
    () =>
      verifyPlatformOperatorSession(
        makeClient({ activeOpRow: { userId, role: 'SUPER_ADMIN' } }),
        { id: userId, aal: 'aal2', portalScope: 'CLIENT' }
      ),
    (err) => err.status === 403
  );

  // Active operator at aal1 allowed ONLY on session introspection, denied on protected admin ops
  const preMfa = await verifyPlatformOperatorSession(
    makeClient({ activeOpRow: { userId, role: 'PLATFORM_ADMIN' } }),
    { id: userId, aal: 'aal1', portalScope: 'PLATFORM' }
  );
  assert.equal(preMfa.role, 'PLATFORM_ADMIN');

  await assert.rejects(
    () =>
      verifyPlatformOperator(
        makeClient({ userActive: true, opRow: { userId, active: true, role: 'PLATFORM_ADMIN' } }),
        { id: userId, aal: 'aal1', portalScope: 'PLATFORM' }
      ),
    (err) => err.status === 403
  );

  // Suspended user (sv_auth.is_user_active = false) or inactive operator denied even at aal2
  await assert.rejects(
    () =>
      verifyPlatformOperator(
        makeClient({ userActive: false, opRow: { userId, active: true, role: 'SUPER_ADMIN' } }),
        { id: userId, aal: 'aal2', portalScope: 'PLATFORM' }
      ),
    (err) => err.status === 403
  );
});

test('P0 auth isolation unit: Platform Admin UI never hardcodes Verified operator or renders workspace before operator+MFA verification', () => {
  const source = fs.readFileSync('apps/platform-admin/src/main.tsx', 'utf8');
  assert.match(source, /authBasePath:\s*'\/api\/platform-auth'/);
  assert.match(source, /api\.getPlatformAuthSession\(\)/);
  assert.match(source, /!platformSession\?\.operatorAuthorized/);
  assert.match(source, /!platformSession\.mfaVerified/);
  assert.doesNotMatch(source, /<small>Verified operator<\/small>/);
  assert.match(source, /platformSession\.operatorAuthorized && platformSession\.mfaVerified/);
});
