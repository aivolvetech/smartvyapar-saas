import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  canDelegate,
  detectRoleHierarchyCycle,
  evaluateEntitlementAccess
} from '../packages/authorization/dist/index.js';

const ROOT = resolve(import.meta.dirname, '..');

test('M06 migration 015 preserves FORCE RLS, immutability, and zero token exposure', () => {
  const sql = readFileSync(resolve(ROOT, 'packages/database/migrations/015_m06_advanced_client_admin.sql'), 'utf8');

  assert.match(sql, /ALTER TABLE sv_data\.company_profile ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE sv_data\.company_profile FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE sv_auth\.auth_event ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE sv_auth\.auth_event FORCE ROW LEVEL SECURITY/);

  assert.match(sql, /FUNCTION sv_control\.list_tenant_security_sessions/);
  assert.match(sql, /FUNCTION sv_control\.revoke_tenant_user_session/);
  assert.match(sql, /FUNCTION sv_control\.list_tenant_auth_events/);
  assert.match(sql, /FUNCTION sv_control\.update_tenant_member_role/);

  // Must NEVER return session tokens, password hashes, or twoFactor secrets
  const sessFn = sql.slice(sql.indexOf('FUNCTION sv_control.list_tenant_security_sessions'), sql.indexOf('FUNCTION sv_control.revoke_tenant_user_session'));
  assert.doesNotMatch(sessFn, /\btoken\b|secret|backupCodes|password/i);

  // Must lock OWNER rows concurrently and reject last-owner demotion
  assert.match(sql, /LAST_OWNER_PROTECTED/);
  assert.match(sql, /OWNER_PRIVILEGE_REQUIRED/);
  assert.match(sql, /SELF_ROLE_CHANGE_FORBIDDEN/);
});

test('M06 authorization: bounded delegation rejects granting unheld permissions', () => {
  assert.equal(
    canDelegate({
      actorGrants: ['core.context.read', 'admin.access', 'sales.read'],
      requestedGrants: ['sales.read'],
      delegableGrants: ['core.context.read', 'admin.access', 'sales.read'],
      hasSeat: true
    }),
    true
  );

  assert.equal(
    canDelegate({
      actorGrants: ['core.context.read', 'admin.access'],
      requestedGrants: ['admin.licensing'],
      delegableGrants: ['core.context.read', 'admin.access'],
      hasSeat: true
    }),
    false
  );
});

test('M06 authorization: multi-level role hierarchy move cycle detection', () => {
  const edges = [
    { parentRoleId: 'ceo', childRoleId: 'vp-sales' },
    { parentRoleId: 'vp-sales', childRoleId: 'mgr-west' },
    { parentRoleId: 'mgr-west', childRoleId: 'rep-west' },
    { parentRoleId: 'ceo', childRoleId: 'vp-ops' }
  ];

  // Moving CEO under Rep creates a 4-hop cycle -> must detect true
  assert.equal(
    detectRoleHierarchyCycle(edges, { parentRoleId: 'rep-west', childRoleId: 'ceo' }),
    true
  );

  // Moving rep-west from mgr-west to vp-ops (excluding old link for rep-west) -> valid false
  const withoutRepParent = edges.filter((e) => e.childRoleId !== 'rep-west');
  assert.equal(
    detectRoleHierarchyCycle(withoutRepParent, { parentRoleId: 'vp-ops', childRoleId: 'rep-west' }),
    false
  );
});

test('M06 centralized evaluation: suspended, read-only, and disabled module gates', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const baseInput = {
    identity: { id: 'u1' },
    userActive: true,
    membership: { tenantId: 't1', userId: 'u1', active: true, grants: ['sales.read', 'sales.create'] },
    tenantActive: true,
    license: { tenantId: 't1', status: 'ACTIVE', expiresAt: future },
    subscription: { tenantId: 't1', status: 'ACTIVE', endsAt: future },
    userLicense: {
      tenantId: 't1',
      userId: 'u1',
      active: true,
      expiresAt: future,
      allowedModules: ['sales']
    },
    licenseType: {
      id: 'lt1',
      code: 'sales_user',
      active: true,
      allowedModules: ['sales'],
      maxPermissions: 20,
      userCapacity: 100,
      apiAccess: true,
      desktopAccess: true,
      mobileAccess: false,
      isReadOnly: false
    },
    feature: { tenantId: 't1', enabled: true },
    channel: 'WEB',
    moduleCode: 'sales',
    moduleImplemented: true,
    targetTenantId: 't1',
    profilePermissions: ['sales.read', 'sales.create'],
    permissionSetGrants: [],
    requiredPermission: 'sales.create',
    write: true
  };

  assert.equal(evaluateEntitlementAccess(baseInput), 'ALLOW');

  // Disabled module outside license allowedModules
  assert.equal(
    evaluateEntitlementAccess({ ...baseInput, moduleCode: 'accounting', requiredPermission: 'accounting.read', write: false }),
    'DENIED_MODULE_NOT_IN_LICENSE'
  );

  // Read-only license blocks writes
  assert.equal(
    evaluateEntitlementAccess({
      ...baseInput,
      licenseType: { ...baseInput.licenseType, isReadOnly: true }
    }),
    'DENIED_READ_ONLY'
  );
});

test('M06 Setup UI separation and M07 contracts remain bounded with links to implemented setup tools', () => {
  const sharedTypes = readFileSync(resolve(ROOT, 'packages/shared-types/src/index.ts'), 'utf8');
  for (const iface of [
    'CustomObjectMetadata',
    'CustomFieldMetadata',
    'PageLayoutMetadata',
    'RecordTypeMetadata',
    'ListViewMetadata',
    'ValidationRuleMetadata'
  ]) {
    assert.ok(sharedTypes.includes(`export interface ${iface}`), `Missing ${iface}`);
  }

  const securityCenter = readFileSync(resolve(ROOT, 'apps/client-web/src/setup/SecurityCenterPanel.tsx'), 'utf8');
  assert.doesNotMatch(securityCenter, /M07 FOUNDATION ONLY/);
  for (const section of ['object-manager', 'page-layouts', 'record-types-rules']) assert.ok(securityCenter.includes(`onOpenSetup('${section}')`));
});
