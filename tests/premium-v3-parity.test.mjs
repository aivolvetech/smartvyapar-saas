import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const base = '91e685e891eb72eec3bd91871485c3c2f2207b8c';
const current = readFileSync('apps/client-web/src/RdmsWorkspace.tsx', 'utf8').replace(
  /\r\n/g,
  '\n'
);
const original = execFileSync('git', ['show', `${base}:apps/client-web/src/RdmsWorkspace.tsx`], {
  encoding: 'utf8'
}).replace(/\r\n/g, '\n');
test('V3 preserves the complete standard route registry and master-to-record mappings', () => {
  for (const [start, end] of [
    ['const NAVIGATION:', 'const DETAIL:'],
    ['const STANDARD_MASTER_OBJECT_ROUTE:', 'type Route =']
  ]) {
    assert.equal(
      current.slice(current.indexOf(start), current.indexOf(end)),
      original.slice(original.indexOf(start), original.indexOf(end))
    );
  }
});
test('V3 keeps explicit tab close, pinning and reorder handlers while cleaning discarded dirty state', () => {
  const extract = (source, start, end) =>
    source.slice(source.indexOf(start), source.indexOf(end));
  assert.equal(extract(current, '  function closeWorkspaceTab(', '  function closeOtherTabs('),
    extract(original, '  function closeWorkspaceTab(', '  function closeOtherTabs('));
  assert.equal(extract(current, '  function togglePinTab(', '  function visit('),
    extract(original, '  function togglePinTab(', '  function visit('));
  assert.match(current, /function closeOtherTabs[\s\S]*?setDirtyTabs/);
  assert.match(current, /function closeAllTabs[\s\S]*?setDirtyTabs/);
});
test('V3 does not change backend, migrations, typed API clients, auth packages or Platform Admin', () => {
  const diff = execFileSync(
    'git',
    [
      'diff',
      base,
      '--',
      'apps/api',
      'packages/database',
      'packages/api-client',
      'packages/auth-client',
      'packages/authorization',
      'packages/shared-types',
      'apps/platform-admin'
    ],
    { encoding: 'utf8' }
  );
  assert.equal(diff, '');
});
test('V3 keeps ClientApp authentication/session/MFA and invitation handlers unchanged', () => {
  const source = readFileSync('apps/client-web/src/main.tsx', 'utf8').replace(/\r\n/g, '\n');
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
test('V3 keeps all other baseline domain forms, validations and calculations byte-identical', () => {
  const inventory = JSON.parse(
    readFileSync('docs/qa/evidence/premium-v3/baseline-inventory.json', 'utf8')
  );
  const changedPresentation = [
    'apps/client-web/src/RdmsWorkspace.tsx',
    'apps/client-web/src/main.tsx',
    'apps/client-web/src/workspace/DashboardBuilderPanel.tsx',
    'apps/client-web/src/setup/SetupWorkspace.tsx',
    'packages/ui/src/index.tsx',
    // Audited UX-001/002/004/015 release fixes. Their behavior is covered by
    // tests/ux-audit/release-blockers.mjs; financial APIs and calculations remain server-owned.
    'apps/client-web/src/master-data/ProductMasterPanel.tsx',
    'apps/client-web/src/purchase/PurchaseOrderForm.tsx',
    'apps/client-web/src/purchase/PurchaseWorkspace.tsx',
    'apps/client-web/src/sales/SalesEntry.tsx',
    'apps/client-web/src/sales/SalesWorkspace.tsx',
    'apps/client-web/src/workspace/UniversalSearchModal.tsx'
  ];
  for (const entry of inventory.files.filter((file) => !changedPresentation.includes(file.path))) {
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
});
