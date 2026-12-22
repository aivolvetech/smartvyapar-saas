import test from 'node:test';
import assert from 'node:assert/strict';
import { canTenantAdmin } from '../packages/authorization/dist/index.js';
import { DEFAULT_BRANDING, resolveBranding } from '../packages/shared-types/dist/index.js';
import { withTenantScope } from '../packages/database/dist/index.js';
import { AllExceptionsFilter } from '../apps/api/dist/common/http-exception.filter.js';
import { HealthController } from '../apps/api/dist/health/health.controller.js';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { DatabaseService } from '../apps/api/dist/database/database.service.js';
import { parseEnv } from '../apps/api/dist/config/env.js';

test('tenant admin actions require aal2 MFA and OWNER/ADMIN role', () => {
  const membership = {
    tenantId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    active: true,
    role: 'ADMIN'
  };

  assert.equal(
    canTenantAdmin(
      { id: membership.userId, aal: 'aal1' },
      membership,
      membership.tenantId
    ),
    false
  );
  assert.equal(
    canTenantAdmin(
      { id: membership.userId, aal: 'aal2' },
      { ...membership, role: 'OPERATOR' },
      membership.tenantId
    ),
    false
  );
  assert.equal(
    canTenantAdmin(
      { id: membership.userId, aal: 'aal2' },
      membership,
      '33333333-3333-4333-8333-333333333333'
    ),
    false
  );
  assert.equal(
    canTenantAdmin(
      { id: membership.userId, aal: 'aal2' },
      membership,
      membership.tenantId
    ),
    true
  );
});

test('branding defaults and overrides resolve cleanly', () => {
  const resolved = resolveBranding({ productName: '  ' });
  assert.equal(resolved.productName, DEFAULT_BRANDING.productName);
  assert.equal(resolved.companyName, 'AIVOLVE Tech');
  assert.equal(resolved.tagline, 'A Product of AIVOLVE Tech');

  const custom = resolveBranding({ productName: 'Custom RDMS' });
  assert.equal(custom.productName, 'Custom RDMS');
  assert.equal(custom.companyName, 'AIVOLVE Tech');
});

test('withTenantScope rejects non-UUID userId or tenantId before touching pool', async () => {
  const fakePool = {
    connect: () => {
      throw new Error('Should not connect with invalid UUID');
    }
  };
  await assert.rejects(
    () => withTenantScope(fakePool, 'not-a-uuid', null, async () => 'ok'),
    /Invalid userId/
  );
  await assert.rejects(
    () =>
      withTenantScope(
        fakePool,
        '22222222-2222-4222-8222-222222222222',
        'bad-tenant',
        async () => 'ok'
      ),
    /Invalid tenantId/
  );
});

test('global exception filter sanitizes unexpected internal errors', () => {
  const filter = new AllExceptionsFilter();
  let capturedStatus = 0;
  let capturedBody = null;
  const logs = [];
  filter.logger.error = message => logs.push(message);
  const mockHost = {
    switchToHttp: () => ({
      getResponse: () => ({
        req: { route: { path: '/v1/tenants/:tenantId/sales/documents' } },
        status: (code) => {
          capturedStatus = code;
          return {
            json: (body) => {
              capturedBody = body;
            }
          };
        }
      })
    })
  };

  filter.catch(Object.assign(new Error('sensitive postgres connection string leak'), { code: '42P01', detail: 'private data' }), mockHost);
  assert.equal(capturedStatus, 500);
  assert.deepEqual(capturedBody, { statusCode: 500, message: 'Internal server error' });
  assert.deepEqual(logs, ['Internal request failure: route=/v1/tenants/:tenantId/sales/documents code=42P01']);
  filter.catch(Object.assign(new Error('another secret'), { code: 'secret-token' }), mockHost);
  assert.match(logs[1], /code=UNKNOWN$/);
  assert.doesNotMatch(logs.join(' '), /private data|connection string|secret-token|another secret/);
});

test('readiness endpoint returns HTTP 503 when auth or database is unconfigured', async () => {
  const env = parseEnv({ NODE_ENV: 'development' });
  const controller = new HealthController(new AuthService(env), new DatabaseService(env));

  const liveness = controller.liveness();
  assert.equal(liveness.status, 'ok');
  assert.equal(liveness.service, 'smartvyapar-rdms-api');

  let statusCode = 0;
  let payload = null;
  const mockRes = {
    status: (code) => {
      statusCode = code;
      return {
        json: (body) => {
          payload = body;
        }
      };
    }
  };

  await controller.readiness(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(payload.status, 'unconfigured');
  assert.equal(payload.databaseConfigured, false);
  assert.equal(payload.authConfigured, false);
});
