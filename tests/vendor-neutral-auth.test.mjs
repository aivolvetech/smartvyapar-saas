import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { OidcJwtIdentityProvider } from '../apps/api/dist/auth/oidc-identity.provider.js';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createAuthClient } from '../packages/auth-client/dist/index.js';

function signJwt(payload, privateKey, header = { alg: 'RS256', typ: 'JWT', kid: 'key-1' }) {
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
  const signature = sign('sha256', signingInput, privateKey).toString('base64url');
  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' };

const issuer = 'https://auth.example.com';
const audience = 'smartvyapar-rdms-api';
const userId = '11111111-1111-4111-8111-111111111111';

test('OidcJwtIdentityProvider verifies valid RS256 token and extracts aal2 from amr', async () => {
  const provider = new OidcJwtIdentityProvider({
    issuer,
    audience,
    staticJwks: [publicJwk]
  });

  const token = signJwt(
    {
      sub: userId,
      iss: issuer,
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + 300,
      amr: ['pwd', 'totp'],
      email: 'operator@example.com'
    },
    privateKey
  );

  const identity = await provider.verifyBearerToken(token);
  assert.equal(identity.id, userId);
  assert.equal(identity.aal, 'aal2');
  assert.equal(identity.email, 'operator@example.com');
});

test('OidcJwtIdentityProvider rejects expired, tampered, or wrong-issuer tokens', async () => {
  const provider = new OidcJwtIdentityProvider({
    issuer,
    audience,
    staticJwks: [publicJwk]
  });

  const expired = signJwt(
    { sub: userId, iss: issuer, aud: audience, exp: Math.floor(Date.now() / 1000) - 60 },
    privateKey
  );
  await assert.rejects(() => provider.verifyBearerToken(expired));

  const wrongIss = signJwt(
    { sub: userId, iss: 'https://evil.example.com', aud: audience, exp: Math.floor(Date.now() / 1000) + 300 },
    privateKey
  );
  await assert.rejects(() => provider.verifyBearerToken(wrongIss));

  const valid = signJwt(
    { sub: userId, iss: issuer, aud: audience, exp: Math.floor(Date.now() / 1000) + 300 },
    privateKey
  );
  const tampered = valid.slice(0, -4) + 'AAAA';
  await assert.rejects(() => provider.verifyBearerToken(tampered));
});

test('AuthService selects OIDC provider when AUTH_PROVIDER=oidc and rejects HTTP JWKS', () => {
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'development',
      AUTH_PROVIDER: 'oidc',
      OIDC_JWKS_URI: 'http://insecure.example.com/jwks.json'
    })
  );

  const env = parseEnv({
    NODE_ENV: 'development',
    AUTH_PROVIDER: 'oidc',
    OIDC_ISSUER: issuer,
    OIDC_AUDIENCE: audience,
    OIDC_JWKS_URI: 'https://auth.example.com/.well-known/jwks.json'
  });
  assert.equal(env.authConfigured, true);

  const service = new AuthService(env);
  assert.equal(service.providerName, 'oidc');
  assert.equal(service.isConfigured, true);
});

test('createAuthClient fails closed when unconfigured', async () => {
  const client = createAuthClient({
    provider: 'supabase',
    supabaseUrl: 'https://YOUR-PROJECT.supabase.co',
    supabasePublishableKey: 'YOUR_PUBLIC_KEY'
  });

  assert.equal(client.provider, 'unconfigured');
  assert.equal(client.isConfigured, false);
  assert.equal(await client.getAccessToken(), null);
  await assert.rejects(() => client.signInWithPassword('a@b.com', 'secret'));
});
