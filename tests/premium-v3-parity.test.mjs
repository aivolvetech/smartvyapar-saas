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
  let hasFrozenBackend = false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', m11FrozenBackend, 'HEAD'], {
      stdio: 'ignore'
    });
    hasFrozenBackend = true;
  } catch {
    hasFrozenBackend = false;
  }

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
        ':(exclude)packages/database/migrations/052_m11_intelligent_onboarding_ai_guide.sql',
        ':(exclude)packages/database/migrations/053_p0_auth_portal_isolation.sql',
        ':(exclude)apps/api/src/auth',
        ':(exclude)apps/api/src/main.ts',
        ':(exclude)apps/api/src/platform',
        ':(exclude)apps/api/src/licensing/platform-licensing.controller.ts',
        ':(exclude)apps/platform-admin/src/main.tsx',
        ':(exclude)packages/api-client/src/index.ts',
        ':(exclude)packages/auth-client/src',
        ':(exclude)packages/authorization/src/index.ts',
        ':(exclude)packages/shared-types/src/index.ts'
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
