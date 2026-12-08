import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectRoleHierarchyCycle,
  evaluateEffectiveAccess
} from '../packages/authorization/dist/index.js';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const USER_1 = '30000000-0000-4000-8000-000000000001';
const BRANCH_1 = '50000000-0000-4000-8000-000000000001';
const BRANCH_2 = '50000000-0000-4000-8000-000000000002';
const WH_1 = '60000000-0000-4000-8000-000000000001';
const WH_2 = '60000000-0000-4000-8000-000000000002';

const baseAccess = {
  identity: { id: USER_1 },
  userActive: true,
  membership: { tenantId: TENANT_A, userId: USER_1, active: true },
  tenantActive: true,
  license: { tenantId: TENANT_A, status: 'ACTIVE', expiresAt: '2030-01-01T00:00:00Z' },
  feature: { tenantId: TENANT_A, enabled: true },
  targetTenantId: TENANT_A,
  profilePermissions: ['sales.read'],
  permissionSetGrants: ['sales.create'],
  requiredPermission: 'sales.create',
  allowedBranches: [BRANCH_1],
  targetBranchId: BRANCH_1,
  allowedWarehouses: [WH_1],
  targetWarehouseId: WH_1,
  fieldPolicies: [{ objectName: 'sales', fieldName: 'margin', canRead: true, canEdit: false }],
  targetField: { objectName: 'sales', fieldName: 'margin', mode: 'READ' },
  now: Date.parse('2026-12-08T00:00:00Z')
};

test('evaluateEffectiveAccess allows valid profile + permission set + branch + warehouse + field read', () => {
  assert.equal(evaluateEffectiveAccess(baseAccess), 'ALLOW');
});

test('evaluateEffectiveAccess denies disabled user and suspended tenant', () => {
  assert.equal(
    evaluateEffectiveAccess({ ...baseAccess, userActive: false }),
    'DENIED_USER_INACTIVE'
  );
  assert.equal(
    evaluateEffectiveAccess({ ...baseAccess, tenantActive: false }),
    'DENIED_TENANT_INACTIVE'
  );
});

test('evaluateEffectiveAccess denies cross-tenant, unauthorized branch, warehouse, and field edit', () => {
  assert.equal(
    evaluateEffectiveAccess({ ...baseAccess, targetTenantId: TENANT_B }),
    'DENIED_MEMBERSHIP'
  );
  assert.equal(
    evaluateEffectiveAccess({ ...baseAccess, targetBranchId: BRANCH_2 }),
    'DENIED_BRANCH_SCOPE'
  );
  assert.equal(
    evaluateEffectiveAccess({ ...baseAccess, targetWarehouseId: WH_2 }),
    'DENIED_WAREHOUSE_SCOPE'
  );
  assert.equal(
    evaluateEffectiveAccess({
      ...baseAccess,
      targetField: { objectName: 'sales', fieldName: 'margin', mode: 'EDIT' }
    }),
    'DENIED_FIELD_ACCESS'
  );
  assert.equal(
    evaluateEffectiveAccess({
      ...baseAccess,
      targetField: { objectName: 'sales', fieldName: 'secret_cost', mode: 'READ' }
    }),
    'DENIED_FIELD_ACCESS'
  );
});

test('detectRoleHierarchyCycle blocks self-loops and multi-hop cycles', () => {
  assert.equal(
    detectRoleHierarchyCycle([], { parentRoleId: 'r1', childRoleId: 'r1' }),
    true
  );
  const existing = [
    { parentRoleId: 'r1', childRoleId: 'r2' },
    { parentRoleId: 'r2', childRoleId: 'r3' }
  ];
  assert.equal(
    detectRoleHierarchyCycle(existing, { parentRoleId: 'r3', childRoleId: 'r1' }),
    true
  );
  assert.equal(
    detectRoleHierarchyCycle(existing, { parentRoleId: 'r3', childRoleId: 'r4' }),
    false
  );
});

test('Better Auth server requires >=32 char secret and fails closed when unconfigured', () => {
  assert.throws(
    () => parseEnv({ NODE_ENV: 'development', BETTER_AUTH_SECRET: 'too-short' }),
    /at least 32 characters/
  );
  const env = parseEnv({ NODE_ENV: 'development' });
  assert.equal(createBetterAuthInstance(env), null);
});
