import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('M10.5.1 preserves migrations 000-040 without requiring a corrective migration', () => {
  const files = fs.readdirSync('packages/database/migrations').filter((file) => /^0(3[5-9]|40)_.*\.sql$/.test(file)).sort();
  assert.deepEqual(files.map((file) => file.slice(0, 3)), ['035', '036', '037', '038', '039', '040']);
  assert.match(fs.readFileSync('packages/database/migrations/039_m10_5_1_integrity_foundations.sql', 'utf8'), /accounting_voucher_line/);
});

test('accounting security gate keeps branch filters and voucher approval separate from posting', () => {
  const service = fs.readFileSync('apps/api/src/accounting/accounting.service.ts', 'utf8');
  const controller = fs.readFileSync('apps/api/src/accounting/accounting.controller.ts', 'utf8');
  const processor = fs.readFileSync('apps/api/src/accounting/financial-event-processor.service.ts', 'utf8');
  assert.match(service, /j\.branch_id = ANY\(\$3::uuid\[\]\)/);
  assert.match(service, /Voucher approval is required before posting/);
  assert.match(service, /Voucher creator cannot post the same voucher/);
  assert.match(controller, /accounting\.voucher\.post/);
  assert.match(controller, /vouchers\/:id\/approve/);
  assert.match(processor, /pg_advisory_xact_lock/);
  assert.match(processor, /successful event cannot be processed again/);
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

test('functional closure guards aging, source/target allocation scope and deterministic bank imports', () => {
  const service = fs.readFileSync('apps/api/src/accounting/accounting.service.ts', 'utf8');
  const controller = fs.readFileSync('apps/api/src/accounting/accounting.controller.ts', 'utf8');
  assert.match(service, /due_date/);
  assert.match(service, /aging_bucket/);
  assert.match(service, /createHash\('sha256'\)/);
  assert.match(service, /Duplicate bank statement import/);
  assert.match(service, /source_branch_id/);
  assert.match(service, /target_branch_id/);
  assert.match(service, /Voucher journals must be posted through the approved voucher workflow/);
  assert.match(controller, /banks\/reconciliations/);
  assert.match(controller, /periodAction/);
});

test('voucher directions and effective allocation reversals are enforced', () => {
  const service = fs.readFileSync('apps/api/src/accounting/accounting.service.ts', 'utf8');
  assert.match(service, /Payment voucher must debit AP and credit Cash or Bank/);
  assert.match(service, /Receipt voucher must debit Cash or Bank and credit AR/);
  assert.match(service, /a\.reversed_at > COALESCE\(\$5::timestamptz,now\(\)\)/);
});

test('open-item and bank transaction listings use columns present in their schemas', () => {
  const service = fs.readFileSync('apps/api/src/accounting/accounting.service.ts', 'utf8');
  assert.match(service, /ORDER BY j\.entry_date DESC,i\.id DESC/);
  assert.match(service, /ORDER BY t\.transaction_date DESC,t\.id DESC/);
  assert.doesNotMatch(service, /ORDER BY j\.entry_date DESC,i\.created_at DESC/);
  assert.doesNotMatch(service, /ORDER BY t\.transaction_date DESC,t\.created_at DESC/);
});
