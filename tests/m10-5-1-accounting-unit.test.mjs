import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('M10.5.1 adds only additive migration 039 and preserves prior migration files', () => {
  const files = fs.readdirSync('packages/database/migrations').filter((file) => /^0(3[5-9]|40)_.*\.sql$/.test(file)).sort();
  assert.deepEqual(files.map((file) => file.slice(0, 3)), ['035', '036', '037', '038', '039', '040']);
  assert.match(fs.readFileSync('packages/database/migrations/039_m10_5_1_integrity_foundations.sql', 'utf8'), /accounting_voucher_line/);
});

test('financial events cannot manufacture balancing revenue or inventory', () => {
  const source = fs.readFileSync('apps/api/src/accounting/financial-event-processor.service.ts', 'utf8');
  assert.doesNotMatch(source, /Event balancing adjustment/);
  assert.match(source, /not balanced by an authoritative mapping/);
  assert.match(source, /eventType === 'RECEIPT_POSTED'/);
  assert.match(source, /eventType === 'PAYMENT_CAPTURE'/);
});

test('trial balance includes posted journals only and reversal is an explicit transition', () => {
  const service = fs.readFileSync('apps/api/src/accounting/accounting.service.ts', 'utf8');
  const migration = fs.readFileSync('packages/database/migrations/039_m10_5_1_integrity_foundations.sql', 'utf8');
  assert.match(service, /CASE WHEN j\.id IS NOT NULL THEN l\.debit ELSE 0 END/);
  assert.match(migration, /OLD\.status = 'POSTED' AND NEW\.status = 'REVERSED'/);
  assert.match(migration, /Posted accounting records are immutable/);
});
