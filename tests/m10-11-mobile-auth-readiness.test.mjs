import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { parseEnv } from '../apps/api/dist/config/env.js';

test('AuthService accepts opaque Better Auth bearer session tokens for native mobile clients', async () => {
  const env = parseEnv({
    NODE_ENV: 'test',
    PORT: '3100',
    HOST: '127.0.0.1',
    AUTH_PROVIDER: 'better_auth',
    BETTER_AUTH_URL: 'http://127.0.0.1:3100'
  });

  let seenToken = null;
  const mockProvider = {
    providerName: 'better_auth',
    isConfigured: true,
    async verifyBearerToken(token) {
      seenToken = token;
      return {
        id: '30000000-0000-4000-8000-000000000001',
        email: 'mobile-user@acme.in',
        aal: 'aal2',
        provider: 'better_auth'
      };
    }
  };

  const authService = new AuthService(env, mockProvider);
  const identity = await authService.verifyRequest({
    headers: {
      authorization: 'Bearer opaque_better_auth_session_token_1234567890'
    }
  });

  assert.equal(seenToken, 'opaque_better_auth_session_token_1234567890');
  assert.equal(identity.authMethod, 'bearer');
  assert.equal(identity.aal, 'aal2');

  // Signed Better Auth set-auth-token values contain base64/URL-encoded characters (+, /, =, %)
  const signedToken = 'sessionId1234567890.hmacSignature+With/Slash%3D';
  const signedIdentity = await authService.verifyRequest({
    headers: {
      authorization: `Bearer ${signedToken}`
    }
  });
  assert.equal(seenToken, signedToken);
  assert.equal(signedIdentity.authMethod, 'bearer');
});

test('AuthService still enforces 3-part JWT format for OIDC bearer tokens and rejects short tokens', async () => {
  const env = parseEnv({
    NODE_ENV: 'test',
    PORT: '3100',
    HOST: '127.0.0.1',
    AUTH_PROVIDER: 'better_auth',
    BETTER_AUTH_URL: 'http://127.0.0.1:3100'
  });

  const mockOidc = {
    providerName: 'oidc',
    isConfigured: true,
    async verifyBearerToken() {
      throw new Error('should not be called');
    }
  };
  const oidcSvc = new AuthService(env, mockOidc);
  await assert.rejects(() =>
    oidcSvc.verifyRequest({
      headers: { authorization: 'Bearer opaque_non_jwt_token_1234567890' }
    })
  );

  const mockBa = {
    providerName: 'better_auth',
    isConfigured: true,
    async verifyBearerToken() {
      throw new Error('should not be called');
    }
  };
  const baSvc = new AuthService(env, mockBa);
  await assert.rejects(() =>
    baSvc.verifyRequest({
      headers: { authorization: 'Bearer short_tok' }
    })
  );
});
