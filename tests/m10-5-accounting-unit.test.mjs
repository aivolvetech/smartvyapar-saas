import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseDecimalScaled } from '../packages/shared-types/dist/index.js';
import { listOrderedMigrations } from '../scripts/db-migrate.mjs';

test('M10.5 accounting migration is additive and ordered after M10.4', () => {
  const migrations = listOrderedMigrations();
  const names = migrations.map((migration) => migration.file);
  assert.ok(names.includes('040_m10_5_1_accounting_integrity_closure.sql'));
  assert.ok(names.includes('041_m10_6_distribution_management.sql'));
  assert.ok(names.indexOf('041_m10_6_distribution_management.sql') > names.indexOf('040_m10_5_1_accounting_integrity_closure.sql'));
  assert.equal(names.filter((name) => name.startsWith('035_')).length, 1);
  assert.equal(names.filter((name) => name.startsWith('036_')).length, 1);
  assert.match(fs.readFileSync('packages/database/migrations/035_m10_5_accounting_core.sql', 'utf8'), /FORCE ROW LEVEL SECURITY/);
});

test('accounting money totals use exact four-place integer arithmetic', () => {
  const debit = ['100.10', '0.0050', '20'].reduce((sum, value) => sum + parseDecimalScaled(value, 4), 0n);
  const credit = ['80.1050', '40'].reduce((sum, value) => sum + parseDecimalScaled(value, 4), 0n);
  assert.equal(debit, credit);
  assert.equal(parseDecimalScaled('0.0001', 4), 1n);
});

test('posted accounting records are guarded by immutable triggers', () => {
  const sql = fs.readFileSync('packages/database/migrations/035_m10_5_accounting_core.sql', 'utf8');
  assert.match(sql, /journal_immutable BEFORE UPDATE OR DELETE/);
  assert.match(sql, /journal_line_immutable BEFORE UPDATE OR DELETE/);
  assert.match(sql, /assert_posted_journal_balanced/);
});
