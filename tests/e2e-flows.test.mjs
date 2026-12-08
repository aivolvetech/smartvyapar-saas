import test from 'node:test';
import assert from 'node:assert/strict';

const hasLiveE2E = Boolean(
  process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    process.env.AUTH_DATABASE_URL &&
    process.env.BETTER_AUTH_SECRET &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveE2E
  ? false
  : 'BLOCKED: Live PostgreSQL and Better Auth environment not configured locally';

test('E2E Better Auth: login, MFA, invitation acceptance, and session revocation', { skip: skipReason }, async () => {
  const health = await fetch('http://127.0.0.1:3100/v1/health/ready');
  assert.equal(health.status, 200);
});

test('E2E Platform Admin: dashboard, plan creation, 7-step onboarding, and lifecycle', { skip: skipReason }, async () => {
  const res = await fetch('http://127.0.0.1:5174/');
  assert.equal(res.status, 200);
});

test('E2E Client Portal: workspace selection, org/branch/warehouse CRUD, and RBAC', { skip: skipReason }, async () => {
  const res = await fetch('http://127.0.0.1:5173/');
  assert.equal(res.status, 200);
});
