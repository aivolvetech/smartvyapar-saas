import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const base = 'e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212';
const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const evidence = resolve(root, 'docs/qa/evidence/premium-v3-ux-audit');

test('audit artifacts belong to QA, test, and milestone memory only', () => {
  const tracked = run('diff', '--name-only', base, 'HEAD').split(/\r?\n/).filter(Boolean);
  const pending = run('status', '--short', '--untracked-files=all').split(/\r?\n/).filter(Boolean).map((line) => line.slice(3));
  for (const path of [...tracked, ...pending]) {
    assert.match(path, /^(docs\/qa\/|tests\/ux-audit\/|docs\/ENGINEERING-MEMORY\.md$)/, path);
  }
  assert.equal(run('diff', '--name-only', base, '--', 'apps', 'packages', 'prisma', 'package.json', 'package-lock.json'), '');
});

test('five reports and completed, synthetic evidence exist', () => {
  for (const name of [
    'PREMIUM-V3-ENTERPRISE-UX-AUDIT.md',
    'PREMIUM-V3-OWNER-UAT-CHECKLIST.md',
    'PREMIUM-V3-ACCESSIBILITY-REPORT.md',
    'PREMIUM-V3-PERFORMANCE-ASSESSMENT.md',
    'PREMIUM-V3-UX-IMPROVEMENT-BACKLOG.md',
  ]) assert.ok(existsSync(resolve(root, 'docs/qa', name)), name);
  const browser = JSON.parse(readFileSync(resolve(evidence, 'browser-results.json'), 'utf8'));
  const load = JSON.parse(readFileSync(resolve(evidence, 'production-load.json'), 'utf8'));
  assert.equal(browser.status, 'COMPLETED_WITH_FINDINGS');
  assert.equal(load.status, 'COMPLETED');
  assert.equal(browser.screens.length, 156);
  assert.equal(browser.workflows.length, 17);
});
