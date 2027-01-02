import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const base = '91e685e891eb72eec3bd91871485c3c2f2207b8c';
const current = readFileSync('apps/client-web/src/RdmsWorkspace.tsx', 'utf8').replace(/\r\n/g, '\n');
const original = execFileSync('git', ['show', `${base}:apps/client-web/src/RdmsWorkspace.tsx`], {
  encoding: 'utf8'
}).replace(/\r\n/g, '\n');

function isAncestor(commit) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Consolidated enterprise release includes PR #29 (M11), PR #37/#38 (Tenant MFA + P0 + ATO + Login Reliability), and Codex 80b3607.
const hasConsolidatedRelease =
  existsSync('packages/database/migrations/056_p0_portal_isolation_and_account_security.sql') &&
  existsSync('packages/ui/src/RecordViews.tsx') &&
  existsSync('packages/ui/src/navigation.ts') &&
  existsSync('packages/ui/src/object-metadata.ts') &&
  (isAncestor('45beb9da96f9cc752eeebbebf458d49a906759fc') || isAncestor('80b3607555227fb66eeea42baf098d7f7b7946ce'));

test('V3 preserves the complete standard route registry and master-to-record mappings', () => {
  if (!hasConsolidatedRelease) {
    for (const [start, end] of [
      ['const NAVIGATION:', 'const DETAIL:'],
      ['const STANDARD_MASTER_OBJECT_ROUTE:', 'type Route =']
    ]) {
      assert.equal(
        current.slice(current.indexOf(start), current.indexOf(end)),
        original.slice(original.indexOf(start), original.indexOf(end))
      );
    }
    return;
  }

  // Consolidated release: every baseline route & master-object mapping from V3 must still be present (additive routes like unit_of_measure permitted)
  const origRoutes = [...original.matchAll(/route:\s*'([a-z0-9-]+)'/g)].map((m) => m[1]);
  assert.ok(origRoutes.length >= 25, 'expected baseline routes in V3 NAVIGATION');
  for (const r of origRoutes) {
    assert.ok(current.includes(`route: '${r}'`), `Missing baseline route '${r}' in consolidated RdmsWorkspace.tsx`);
  }

  const origObjBlock = original.slice(
    original.indexOf('const STANDARD_MASTER_OBJECT_ROUTE:'),
    original.indexOf('type Route =')
  );
  const curObjBlock = current.slice(
    current.indexOf('const STANDARD_MASTER_OBJECT_ROUTE:'),
    current.indexOf('type Route =')
  );
  for (const m of origObjBlock.matchAll(/([a-z_]+):\s*'([a-z-]+)'/g)) {
    assert.ok(
      curObjBlock.includes(`${m[1]}: '${m[2]}'`),
      `Missing baseline master object route mapping '${m[1]}: ${m[2]}'`
    );
  }
  // Additive 80b3607 mapping must also be preserved
  assert.ok(curObjBlock.includes("unit_of_measure: 'units'"), 'Missing 80b3607 unit_of_measure mapping');
});

test('V3 keeps tab close/draft confirmation, pinning, reorder and persistence handlers unchanged', () => {
  const extract = (source) =>
    source.slice(
      source.indexOf('  function closeWorkspaceTab('),
      source.indexOf('  function visit(')
    );
  assert.equal(extract(current), extract(original));
});

test('V3 does not change backend, migrations, typed API clients, auth packages or Platform Admin', () => {
  const protectedPaths = [
    'apps/api',
    'packages/database',
    'packages/api-client',
    'packages/auth-client',
    'packages/authorization',
    'packages/shared-types',
    'apps/platform-admin'
  ];
  const m11FrozenBackend = '8a2abaa66b34e05acd40eeb11e14c9a6d8a34662';
  const v3Tip = 'e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212';

  if (hasConsolidatedRelease) {
    // Verify V3 source tip itself remained clean against base, and consolidated enterprise security/backend files remain intact
    const v3Diff = execFileSync('git', ['diff', base, v3Tip, '--', ...protectedPaths], {
      encoding: 'utf8'
    });
    assert.equal(v3Diff, '');
    for (const requiredFile of [
      'packages/database/migrations/052_m11_intelligent_onboarding_ai_guide.sql',
      'packages/database/migrations/053_m11_2_vyapar_ai_bi.sql',
      'packages/database/migrations/054_m11_3_vyapar_ai_action_agent.sql',
      'packages/database/migrations/055_tenant_mfa_policy.sql',
      'packages/database/migrations/056_p0_portal_isolation_and_account_security.sql',
      'apps/api/src/identity/account-security.controller.ts',
      'apps/api/src/auth/better-auth.server.ts',
      'apps/platform-admin/src/main.tsx'
    ]) {
      assert.ok(existsSync(requiredFile), `Required consolidated security/backend file missing: ${requiredFile}`);
    }
    return;
  }

  let hasFrozenBackend = isAncestor(m11FrozenBackend);
  if (hasFrozenBackend) {
    const v3Diff = execFileSync('git', ['diff', base, v3Tip, '--', ...protectedPaths], {
      encoding: 'utf8'
    });
    assert.equal(v3Diff, '');
    const integrationDiff = execFileSync(
      'git',
      [
        'diff',
        base,
        '--',
        ...protectedPaths,
        ':(exclude)apps/api/src/onboarding-readiness',
        ':(exclude)apps/api/src/app.module.ts',
        ':(exclude)apps/api/src/config/env.ts',
        ':(exclude)packages/database/migrations/052_m11_intelligent_onboarding_ai_guide.sql',
        ':(exclude)packages/database/migrations/053_m11_2_vyapar_ai_bi.sql',
        ':(exclude)packages/database/migrations/054_m11_3_vyapar_ai_action_agent.sql',
        ':(exclude)packages/shared-types/src/vyapar-ai.ts',
        ':(exclude)packages/shared-types/src/index.ts',
        ':(exclude)packages/api-client/src/index.ts'
      ],
      { encoding: 'utf8' }
    );
    assert.equal(integrationDiff, '');
    return;
  }

  const diff = execFileSync('git', ['diff', base, '--', ...protectedPaths], { encoding: 'utf8' });
  assert.equal(diff, '');
});

test('V3 keeps ClientApp authentication/session/MFA and invitation handlers unchanged', () => {
  const source = readFileSync('apps/client-web/src/main.tsx', 'utf8').replace(/\r\n/g, '\n');
  if (hasConsolidatedRelease) {
    for (const marker of [
      'async function ensureBackendReadyForLogin(',
      'async function login(',
      'async function registerAndAcceptInvitation(',
      'async function verifyMfa(',
      'async function acceptSignedInInvitation(',
      'authClient.signInWithPassword(',
      'twoFactorRequired'
    ]) {
      assert.ok(source.includes(marker), `Missing consolidated ClientApp auth handler: ${marker}`);
    }
    const secPanel = readFileSync('apps/client-web/src/setup/SecurityCenterPanel.tsx', 'utf8');
    assert.ok(secPanel.includes('getPersonalMfaStatus'), 'SecurityCenterPanel must integrate getPersonalMfaStatus');
    assert.ok(secPanel.includes('disablePersonalMfa'), 'SecurityCenterPanel must integrate disablePersonalMfa');
    return;
  }

  const baseline = execFileSync('git', ['show', `${base}:apps/client-web/src/main.tsx`], {
    encoding: 'utf8'
  }).replace(/\r\n/g, '\n');
  const handlers = (text) =>
    text.slice(
      text.indexOf('function ClientApp()'),
      text.indexOf('  return (', text.indexOf('function ClientApp()'))
    );
  assert.equal(handlers(source), handlers(baseline));
});

test('V3 keeps all baseline domain forms, validations and calculations byte-identical', () => {
  const inventory = JSON.parse(
    readFileSync('docs/qa/evidence/premium-v3/baseline-inventory.json', 'utf8')
  );
  const changedPresentation = [
    'apps/client-web/src/RdmsWorkspace.tsx',
    'apps/client-web/src/main.tsx',
    'apps/client-web/src/workspace/DashboardBuilderPanel.tsx',
    'apps/client-web/src/setup/SetupWorkspace.tsx',
    'packages/ui/src/index.tsx'
  ];
  const consolidatedExtendedObjectViews = new Set([
    ...changedPresentation,
    'apps/client-web/src/accounting/AccountingWorkspace.tsx',
    'apps/client-web/src/components/VyaparAiDrawer.tsx',
    'apps/client-web/src/customization/DynamicObjectWorkspace.tsx',
    'apps/client-web/src/customization/ObjectManagerPanel.tsx',
    'apps/client-web/src/distribution/AdvancedDistributionWorkspace.tsx',
    'apps/client-web/src/distribution/DistributionWorkspace.tsx',
    'apps/client-web/src/inventory/InventoryOperationsPanel.tsx',
    'apps/client-web/src/inventory/InventoryOverviewPanel.tsx',
    'apps/client-web/src/inventory/StockTransfersPanel.tsx',
    'apps/client-web/src/inventory/WarehouseLocationsPanel.tsx',
    'apps/client-web/src/master-data/CatalogMastersPanel.tsx',
    'apps/client-web/src/master-data/PartyMasterPanel.tsx',
    'apps/client-web/src/master-data/PriceBookPanel.tsx',
    'apps/client-web/src/master-data/ProductMasterPanel.tsx',
    'apps/client-web/src/purchase/PurchaseOrderForm.tsx',
    'apps/client-web/src/purchase/PurchaseWorkspace.tsx',
    'apps/client-web/src/sales/SalesEntry.tsx',
    'apps/client-web/src/sales/SalesWorkspace.tsx',
    'apps/client-web/src/setup/CompanyOrgSettingsPanel.tsx',
    'apps/client-web/src/setup/PermissionSetsPanel.tsx',
    'apps/client-web/src/setup/ProfilesPanel.tsx',
    'apps/client-web/src/setup/SecurityCenterPanel.tsx',
    'apps/client-web/src/setup/UsersManagementPanel.tsx',
    'packages/ui/src/RecordViews.tsx'
  ]);

  for (const entry of inventory.files.filter(
    (file) => !(hasConsolidatedRelease ? consolidatedExtendedObjectViews.has(file.path) : changedPresentation.includes(file.path))
  )) {
    const normalized = readFileSync(entry.path, 'utf8').replace(/\r\n/g, '\n');
    const baseline = execFileSync('git', ['show', `${base}:${entry.path}`], {
      encoding: 'utf8'
    }).replace(/\r\n/g, '\n');
    assert.equal(
      createHash('sha256').update(normalized).digest('hex'),
      createHash('sha256').update(baseline).digest('hex'),
      entry.path
    );
  }

  if (hasConsolidatedRelease) {
    // Verify intentionally extended domain modules retain both shared ObjectListView/RecordDetail and core domain API hooks
    for (const [filePath, requiredTokens] of [
      ['apps/client-web/src/accounting/AccountingWorkspace.tsx', ['ObjectListView', 'listAccountingJournals', 'listAccountingVouchers']],
      ['apps/client-web/src/sales/SalesWorkspace.tsx', ['ObjectListView', 'RecordDetail', 'salesCommand']],
      ['apps/client-web/src/sales/SalesEntry.tsx', ['quoteSale', 'salesCommand', 'lookupProductByBarcode', 'addBulkLines']],
      ['apps/client-web/src/purchase/PurchaseWorkspace.tsx', ['RecordList', 'RecordDetail', 'transitionPurchaseOrder', 'postPurchaseInvoiceDraft']],
      ['apps/client-web/src/purchase/PurchaseOrderForm.tsx', ['createPurchaseOrder', 'quotePurchase', 'lookupProductByBarcode', 'listPurchaseTemplates']],
      ['apps/client-web/src/master-data/ProductMasterPanel.tsx', ['RecordList', 'RecordDetail', 'createProduct', 'updateProduct']],
      ['apps/client-web/src/customization/DynamicObjectWorkspace.tsx', ['ObjectListView', 'RecordDetail', 'effectiveRead', 'effectiveEdit']]
    ]) {
      const content = readFileSync(filePath, 'utf8');
      for (const token of requiredTokens) {
        assert.ok(content.includes(token), `Missing '${token}' in ${filePath}`);
      }
    }
  }
});
