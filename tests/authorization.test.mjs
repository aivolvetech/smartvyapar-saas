import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, canDelegate, canPlatformAdmin } from '../packages/authorization/dist/index.js';

const base = {
  identity: { id: 'u1' },
  membership: { active: true, userId: 'u1', tenantId: 't1' },
  license: { tenantId: 't1', status: 'ACTIVE', expiresAt: '2030-01-01T00:00:00Z' },
  feature: { tenantId: 't1', enabled: true },
  permission: 'orders.read',
  grants: ['orders.read'],
  targetTenantId: 't1',
  now: Date.parse('2026-12-08T00:00:00Z')
};

for (const [name, patch, expected] of [
  ['authorized request', {}, 'ALLOW'],
  ['anonymous', { identity: null }, 'DENIED_MEMBERSHIP'],
  ['cross tenant', { targetTenantId: 't2' }, 'DENIED_MEMBERSHIP'],
  ['wrong identity', { identity: { id: 'u2' } }, 'DENIED_MEMBERSHIP'],
  ['inactive member', { membership: { ...base.membership, active: false } }, 'DENIED_MEMBERSHIP'],
  ['wrong tenant license', { license: { ...base.license, tenantId: 't2' } }, 'DENIED_LICENSE'],
  ['expired license', { license: { ...base.license, expiresAt: '2020-01-01' } }, 'DENIED_LICENSE'],
  ['invalid expiry', { license: { ...base.license, expiresAt: 'invalid' } }, 'DENIED_LICENSE'],
  ['suspended', { license: { ...base.license, status: 'SUSPENDED' } }, 'DENIED_LICENSE'],
  ['read only read', { license: { ...base.license, status: 'READ_ONLY' } }, 'ALLOW'],
  ['read only write', { license: { ...base.license, status: 'READ_ONLY' }, write: true }, 'DENIED_READ_ONLY'],
  ['feature disabled', { feature: { ...base.feature, enabled: false } }, 'DENIED_FEATURE'],
  ['feature other tenant', { feature: { tenantId: 't2', enabled: true } }, 'DENIED_FEATURE'],
  ['no feature', { feature: null }, 'DENIED_FEATURE'],
  ['missing permission', { grants: [] }, 'DENIED_PERMISSION'],
  ['unlicensed', { license: null }, 'DENIED_LICENSE']
]) {
  test(name, () => assert.equal(decide({ ...base, ...patch }), expected));
}

test('delegation cannot escalate', () =>
  assert.equal(
    canDelegate({
      actorGrants: ['orders.read'],
      requestedGrants: ['orders.write'],
      delegableGrants: ['orders.write'],
      hasSeat: true
    }),
    false
  ));

test('non-delegable permission', () =>
  assert.equal(
    canDelegate({
      actorGrants: ['admin'],
      requestedGrants: ['admin'],
      delegableGrants: [],
      hasSeat: true
    }),
    false
  ));

test('seat exhausted', () =>
  assert.equal(
    canDelegate({
      actorGrants: ['read'],
      requestedGrants: ['read'],
      delegableGrants: ['read'],
      hasSeat: false
    }),
    false
  ));

test('bounded delegation', () =>
  assert.equal(
    canDelegate({
      actorGrants: ['read'],
      requestedGrants: ['read'],
      delegableGrants: ['read'],
      hasSeat: true
    }),
    true
  ));

test('platform admin requires MFA', () =>
  assert.equal(canPlatformAdmin({ id: 'u1', aal: 'aal1' }, { userId: 'u1', active: true }), false));

test('platform operator must match identity', () =>
  assert.equal(canPlatformAdmin({ id: 'u1', aal: 'aal2' }, { userId: 'u2', active: true }), false));

test('platform operator active and MFA', () =>
  assert.equal(canPlatformAdmin({ id: 'u1', aal: 'aal2' }, { userId: 'u1', active: true }), true));
