import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canAllocateQuota,
  evaluateEntitlementAccess,
  isValidSubscriptionTransition
} from '../packages/authorization/dist/index.js';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const USER_ALPHA = '30000000-0000-4000-8000-000000000001';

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
  licenseType: {
    id: '40000000-0000-4000-8000-000000000099',
    code: 'sales_user',
    active: true,
    allowedModules: ['sales_orders', 'reports'],
    maxPermissions: 10,
    userCapacity: 100,
    apiAccess: false,
    desktopAccess: true,
    mobileAccess: true,
    isReadOnly: false
  },
  moduleCode: 'sales_orders',
  moduleImplemented: true,
  targetTenantId: TENANT_A,
  profilePermissions: ['sales.read'],
  permissionSetGrants: [],
  requiredPermission: 'sales.read',
  now: Date.parse('2026-12-08T00:00:00Z')
};

test('evaluateEntitlementAccess enforces all 8 conditions & license-type policies', () => {
  assert.equal(evaluateEntitlementAccess(baseEntitlement), 'ALLOW');

  assert.equal(
    evaluateEntitlementAccess({ ...baseEntitlement, userActive: false }),
    'DENIED_USER_INACTIVE'
  );
  assert.equal(
    evaluateEntitlementAccess({ ...baseEntitlement, tenantActive: false }),
    'DENIED_TENANT_INACTIVE'
  );

  // Subscription states
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      subscription: { tenantId: TENANT_A, status: 'TRIAL', endsAt: '2030-01-01T00:00:00Z' }
    }),
    'ALLOW'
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
  for (const status of ['EXPIRED', 'SUSPENDED', 'PAST_DUE', 'CANCELLED']) {
    assert.equal(
      evaluateEntitlementAccess({
        ...baseEntitlement,
        subscription: { tenantId: TENANT_A, status, endsAt: '2030-01-01T00:00:00Z' }
      }),
      'DENIED_SUBSCRIPTION'
    );
  }

  // User-specific assignment & expiry (null expiresAt fails closed!)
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
      userLicense: { ...baseEntitlement.userLicense, expiresAt: null }
    }),
    'DENIED_USER_LICENSE'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      userLicense: { ...baseEntitlement.userLicense, expiresAt: '2020-01-01T00:00:00Z' }
    }),
    'DENIED_USER_LICENSE'
  );

  // Configurable License Type policies
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      licenseType: { ...baseEntitlement.licenseType, active: false }
    }),
    'DENIED_LICENSE_TYPE_INACTIVE'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      write: true,
      licenseType: { ...baseEntitlement.licenseType, isReadOnly: true }
    }),
    'DENIED_READ_ONLY'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      channel: 'API'
    }),
    'DENIED_CHANNEL_ACCESS'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      licenseType: { ...baseEntitlement.licenseType, desktopAccess: false },
      channel: 'DESKTOP'
    }),
    'DENIED_CHANNEL_ACCESS'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      licenseType: { ...baseEntitlement.licenseType, maxPermissions: 1 },
      profilePermissions: ['sales.read', 'sales.create']
    }),
    'DENIED_LICENSE_MAX_PERMISSIONS'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      licenseType: { ...baseEntitlement.licenseType, allowedModules: ['inventory'] }
    }),
    'DENIED_MODULE_NOT_IN_LICENSE'
  );
  assert.equal(
    evaluateEntitlementAccess({ ...baseEntitlement, moduleImplemented: false }),
    'DENIED_MODULE_UNIMPLEMENTED'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      profilePermissions: [],
      permissionSetGrants: []
    }),
    'DENIED_PERMISSION'
  );
  assert.equal(
    evaluateEntitlementAccess({
      ...baseEntitlement,
      allowedOrganizations: ['40000000-0000-4000-8000-000000000001'],
      targetOrganizationId: '40000000-0000-4000-8000-000000000099'
    }),
    'DENIED_ORGANIZATION_SCOPE'
  );
});

test('isValidSubscriptionTransition enforces strict subscription lifecycle state machine', () => {
  assert.equal(isValidSubscriptionTransition('TRIAL', 'ACTIVE'), true);
  assert.equal(isValidSubscriptionTransition('ACTIVE', 'GRACE_PERIOD'), true);
  assert.equal(isValidSubscriptionTransition('GRACE_PERIOD', 'EXPIRED'), true);
  assert.equal(isValidSubscriptionTransition('EXPIRED', 'ACTIVE'), true);
  assert.equal(isValidSubscriptionTransition('SUSPENDED', 'CANCELLED'), true);

  assert.equal(isValidSubscriptionTransition('CANCELLED', 'ACTIVE'), false);
  assert.equal(isValidSubscriptionTransition('CANCELLED', 'TRIAL'), false);
  assert.equal(isValidSubscriptionTransition('TRIAL', 'PAST_DUE'), false);
});

test('canAllocateQuota enforces usage limits deterministically', () => {
  assert.equal(canAllocateQuota(4, 5, 1), true);
  assert.equal(canAllocateQuota(5, 5, 1), false);
  assert.equal(canAllocateQuota(3, 5, 3), false);
  assert.equal(canAllocateQuota(-1, 5, 1), false);
});

test('009 & 010 SQL migrations enforce immutable history, caller authorization, and atomic quotas', () => {
  const sql009 = fs.readFileSync(
    'packages/database/migrations/009_m05_1_security_hardening.sql',
    'utf8'
  );
  assert.match(sql009, /REVOKE UPDATE, DELETE, TRUNCATE ON/);
  assert.match(sql009, /prevent_history_mutation\(\)/);
  assert.match(sql009, /tenant_license_allocation FORCE ROW LEVEL SECURITY/);

  const sql010 = fs.readFileSync(
    'packages/database/migrations/010_m05_2_security_closure.sql',
    'utf8'
  );
  assert.match(sql010, /session_user NOT IN/);
  assert.match(sql010, /RESERVED_QUOTA_METRIC/);
  assert.match(sql010, /UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT/);
  assert.match(sql010, /permission_set_permission/);
  assert.match(sql010, /REVOKE ALL ON FUNCTION sv_control\.consume_tenant_quota/);
  assert.match(sql010, /SET search_path = pg_catalog/);
});
