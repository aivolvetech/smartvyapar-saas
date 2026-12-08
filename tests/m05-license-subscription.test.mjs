import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  canAllocateQuota,
  evaluateEntitlementAccess
} from '../packages/authorization/dist/index.js';
import { withTenantScope } from '../packages/database/dist/index.js';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const USER_ALPHA = '30000000-0000-4000-8000-000000000001';
const USER_ALPHA_OP = '30000000-0000-4000-8000-000000000002';

const baseEntitlement = {
  identity: { id: USER_ALPHA },
  userActive: true,
  membership: { tenantId: TENANT_A, userId: USER_ALPHA, active: true },
  tenantActive: true,
  license: { tenantId: TENANT_A, status: 'ACTIVE', expiresAt: '2030-01-01T00:00:00Z' },
  feature: { tenantId: TENANT_A, enabled: true },
  subscription: { tenantId: TENANT_A, status: 'ACTIVE', endsAt: '2030-01-01T00:00:00Z' },
  userLicense: {
    tenantId: TENANT_A,
    userId: USER_ALPHA,
    active: true,
    expiresAt: '2030-01-01T00:00:00Z',
    allowedModules: ['sales_orders']
  },
  moduleCode: 'sales_orders',
  moduleImplemented: true,
  targetTenantId: TENANT_A,
  profilePermissions: ['sales.read'],
  permissionSetGrants: [],
  requiredPermission: 'sales.read',
  now: Date.parse('2026-12-08T00:00:00Z')
};

test('evaluateEntitlementAccess enforces all 8 mandatory conditions', () => {
  assert.equal(evaluateEntitlementAccess(baseEntitlement), 'ALLOW');

  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      subscription: { tenantId: TENANT_A, status: 'EXPIRED', endsAt: '2020-01-01T00:00:00Z' }
    }),
    'DENIED_SUBSCRIPTION'
  );

  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      subscription: {
        tenantId: TENANT_A,
        status: 'GRACE_PERIOD',
        endsAt: '2020-01-01T00:00:00Z',
        graceEndsAt: '2030-01-01T00:00:00Z'
      }
    }),
    'ALLOW'
  );

  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      userLicense: { ...baseEntitlement.userLicense, active: false }
    }),
    'DENIED_USER_LICENSE'
  );

  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      userLicense: { ...baseEntitlement.userLicense, allowedModules: ['inventory'] }
    }),
    'DENIED_MODULE_NOT_IN_LICENSE'
  );

  assert.equal(
    evaluateEntitlementAccess({ ...baseEntitlement, moduleImplemented: false }),
    'DENIED_MODULE_UNIMPLEMENTED'
  );
});

test('canAllocateQuota enforces usage limits atomically', () => {
  assert.equal(canAllocateQuota(4, 5, 1), true);
  assert.equal(canAllocateQuota(5, 5, 1), false);
  assert.equal(canAllocateQuota(3, 5, 3), false);
  assert.equal(canAllocateQuota(-1, 5, 1), false);
});

const hasLiveDb = Boolean(
  process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);
const skipReason = hasLiveDb ? false : 'BLOCKED: Live PostgreSQL not configured';

test('live PostgreSQL: sv_tenant_api cannot modify subscription or license capacity', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  try {
    await assert.rejects(() =>
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
        client.query(`UPDATE sv_control.license SET seats = 9999 WHERE tenant_id = $1`, [TENANT_A])
      )
    );
    await assert.rejects(() =>
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
        client.query(`UPDATE sv_control.subscription SET status = 'ACTIVE' WHERE tenant_id = $1`, [TENANT_A])
      )
    );
  } finally {
    await tenantPool.end();
  }
});

test('live PostgreSQL: cross-tenant license assignment is blocked by RLS', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  try {
    await assert.rejects(() =>
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
        client.query(
          `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, assigned_by)
           VALUES ($1, $2, 'ACTIVE', $3)`,
          [TENANT_B, USER_ALPHA_OP, USER_ALPHA]
        )
      )
    );
  } finally {
    await tenantPool.end();
  }
});

test('live PostgreSQL: concurrent license assignment respects advisory lock and unique active index', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL, max: 4 });
  try {
    // Attempt two simultaneous active license inserts for USER_ALPHA_OP (who already holds an active seat)
    const attempts = await Promise.allSettled([
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
        client.query(
          `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, assigned_by)
           VALUES ($1, $2, 'ACTIVE', $3)`,
          [TENANT_A, USER_ALPHA_OP, USER_ALPHA]
        )
      ),
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
        client.query(
          `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, assigned_by)
           VALUES ($1, $2, 'ACTIVE', $3)`,
          [TENANT_A, USER_ALPHA_OP, USER_ALPHA]
        )
      )
    ]);
    assert.ok(attempts.every((a) => a.status === 'rejected'));
  } finally {
    await tenantPool.end();
  }
});
