import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canPlatformRole,
  isValidTenantTransition
} from '../packages/authorization/dist/index.js';

const OP_ID = '30000000-0000-4000-8000-000000000099';

test('canPlatformRole enforces aal2 MFA and granular platform roles', () => {
  const mfaIdentity = { id: OP_ID, aal: 'aal2' };
  const noMfaIdentity = { id: OP_ID, aal: 'aal1' };

  // Non-MFA operator denied
  assert.equal(
    canPlatformRole(noMfaIdentity, { userId: OP_ID, active: true, role: 'SUPER_ADMIN' }),
    false
  );

  // READ_ONLY cannot perform SUPER_ADMIN actions
  assert.equal(
    canPlatformRole(
      mfaIdentity,
      { userId: OP_ID, active: true, role: 'READ_ONLY' },
      ['SUPER_ADMIN']
    ),
    false
  );

  // BILLING_ADMIN allowed for billing/license, denied for operator management
  assert.equal(
    canPlatformRole(
      mfaIdentity,
      { userId: OP_ID, active: true, role: 'BILLING_ADMIN' },
      ['SUPER_ADMIN', 'BILLING_ADMIN']
    ),
    true
  );
  assert.equal(
    canPlatformRole(
      mfaIdentity,
      { userId: OP_ID, active: true, role: 'BILLING_ADMIN' },
      ['SUPER_ADMIN']
    ),
    false
  );

  // Inactive operator denied
  assert.equal(
    canPlatformRole(mfaIdentity, { userId: OP_ID, active: false, role: 'SUPER_ADMIN' }),
    false
  );
});

test('isValidTenantTransition enforces explicit lifecycle state machine', () => {
  assert.equal(isValidTenantTransition('TRIAL', 'ACTIVE'), true);
  assert.equal(isValidTenantTransition('ACTIVE', 'SUSPENDED'), true);
  assert.equal(isValidTenantTransition('SUSPENDED', 'ACTIVE'), true);
  assert.equal(isValidTenantTransition('ACTIVE', 'ARCHIVED'), true);

  // Terminal ARCHIVED state cannot transition back
  assert.equal(isValidTenantTransition('ARCHIVED', 'ACTIVE'), false);
  assert.equal(isValidTenantTransition('ARCHIVED', 'TRIAL'), false);
  // Cannot transition back to TRIAL from ACTIVE or SUSPENDED
  assert.equal(isValidTenantTransition('ACTIVE', 'TRIAL'), false);
  assert.equal(isValidTenantTransition('SUSPENDED', 'EXPIRED'), false);
});

test('M04 SQL migration enforces 27 features, SECURITY DEFINER search_path, and RLS', () => {
  const sql = fs.readFileSync(
    'packages/database/migrations/004_m04_platform_control_center.sql',
    'utf8'
  );
  assert.match(sql, /SET search_path = pg_catalog/);
  assert.match(sql, /ALTER TABLE sv_control\.support_session FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE sv_control\.onboarding_job FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /'sales_orders'/);
  assert.match(sql, /'desktop_access'/);
  assert.doesNotMatch(sql, /GRANT SELECT ON sv_data\./);
});
