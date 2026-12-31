import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { canPlatformAdmin, canTenantAdmin } from '../packages/authorization/dist/index.js';
import { resolveEffectiveTenantMfaPolicy } from '../apps/api/dist/common/tenant-guard.helper.js';
import { BusinessActionRegistryService } from '../apps/api/dist/onboarding-readiness/business-action-registry.service.js';

const ROOT = process.cwd();

test('Tenant MFA unit: resolveEffectiveTenantMfaPolicy preserves legacy REQUIRED and honors authoritative updates', () => {
  assert.equal(
    resolveEffectiveTenantMfaPolicy({
      systemMfaRequiredForAll: true
    }),
    'REQUIRED'
  );
  assert.equal(
    resolveEffectiveTenantMfaPolicy({
      systemMfaPolicy: 'OPTIONAL',
      systemUpdatedAt: '2026-12-30T10:00:00Z',
      platformMfaPolicy: 'DISABLED',
      platformUpdatedAt: '2026-12-30T11:00:00Z'
    }),
    'DISABLED'
  );
  assert.equal(
    resolveEffectiveTenantMfaPolicy({
      systemMfaPolicy: 'REQUIRED',
      systemUpdatedAt: '2026-12-30T12:00:00Z',
      platformMfaPolicy: 'OPTIONAL',
      platformUpdatedAt: '2026-12-30T11:00:00Z'
    }),
    'REQUIRED'
  );
  assert.equal(resolveEffectiveTenantMfaPolicy({}), 'OPTIONAL');
});

test('Tenant MFA unit: canTenantAdmin honors requireMfa: false only when explicitly passed while canPlatformAdmin always enforces aal2', () => {
  const aal1Identity = { id: 'u-1', email: 'a@test.local', aal: 'aal1', roles: ['OWNER'] };
  const membership = { tenantId: 't-1', userId: 'u-1', active: true, role: 'OWNER' };
  const operator = { userId: 'u-1', active: true, role: 'PLATFORM_ADMIN' };

  assert.equal(canTenantAdmin(aal1Identity, membership, 't-1'), false);
  assert.equal(canTenantAdmin(aal1Identity, membership, 't-1', { requireMfa: true }), false);
  assert.equal(canTenantAdmin(aal1Identity, membership, 't-1', { requireMfa: false }), true);
  assert.equal(canPlatformAdmin(aal1Identity, operator), false);
});

test('Tenant MFA unit: BusinessActionRegistryService honors REQUIRED, OPTIONAL, and DISABLED tenant policies', () => {
  const registry = new BusinessActionRegistryService(
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {}
  );
  const def = registry.getDefinition('sales.create_order');
  const aiConfig = {
    action_agent_enabled: true,
    multi_step_workflow_enabled: true,
    allowed_action_categories: [],
    restricted_action_categories: []
  };
  const baseCtx = {
    tenantId: 't-1',
    userId: 'u-1',
    role: 'OWNER',
    grants: [],
    effectivePermissions: ['sales.orders.create'],
    licenseStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    licenseTypeId: 'lt-1',
    licenseTypeCode: 'enterprise',
    isReadOnly: false,
    allowedModules: ['*'],
    allowedOrganizations: [],
    allowedBranches: [],
    allowedWarehouses: []
  };

  assert.throws(
    () =>
      registry.assertActionAuthorized(
        { ...baseCtx, tenantMfaPolicy: 'REQUIRED', effectiveMfaRequired: true },
        aiConfig,
        def,
        { requireMfaNow: true, actorAal: 'aal1' }
      ),
    /requires MFA verification \(aal2\)/
  );

  assert.doesNotThrow(() =>
    registry.assertActionAuthorized(
      { ...baseCtx, tenantMfaPolicy: 'OPTIONAL', effectiveMfaRequired: false },
      aiConfig,
      def,
      { requireMfaNow: true, actorAal: 'aal1' }
    )
  );

  assert.throws(
    () =>
      registry.assertActionAuthorized(
        { ...baseCtx, tenantMfaPolicy: 'OPTIONAL', effectiveMfaRequired: true },
        aiConfig,
        def,
        { requireMfaNow: true, actorAal: 'aal1' }
      ),
    /requires MFA verification \(aal2\)/
  );

  assert.doesNotThrow(() =>
    registry.assertActionAuthorized(
      { ...baseCtx, tenantMfaPolicy: 'DISABLED', effectiveMfaRequired: false },
      aiConfig,
      def,
      { requireMfaNow: true, actorAal: 'aal1' }
    )
  );
});

test('Tenant MFA unit: migration 055 defines tri-state policy, legacy backfill, and least-privilege enrollment check', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'packages/database/migrations/055_tenant_mfa_policy.sql'),
    'utf8'
  );
  assert.match(sql, /CHECK \(mfa_policy IN \('REQUIRED', 'OPTIONAL', 'DISABLED'\)\)/);
  assert.match(sql, /WHERE ss\.mfa_required_for_all = true/);
  assert.match(sql, /sv_auth\.is_user_mfa_enrolled\(p_user_id uuid\)/);
  assert.match(sql, /WHERE u\.id = p_user_id\b/);
  assert.match(sql, /WHERE tf\."userId" = p_user_id\b/);
  assert.doesNotMatch(sql, /p_user_id::text/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION sv_auth\.is_user_mfa_enrolled\(uuid\) TO sv_tenant_api, sv_auth_api/);
  assert.match(sql, /MFA_DISABLED/);
});
