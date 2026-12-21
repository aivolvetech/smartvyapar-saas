import assert from 'node:assert/strict';
import test from 'node:test';
import { createImportAttempt, importSnapshot, validateCsvFile } from '../apps/client-web/src/setup/import-safety.ts';

test('import preview is invalidated by any destination or effective-date change', () => {
  const request = { csvText: 'A,1.125', organizationId: 'org-a', branchId: 'branch-a', warehouseId: 'wh-a', financialYearId: 'fy-a', effectiveDate: '2026-04-01', reason: 'Opening' };
  for (const field of Object.keys(request)) {
    assert.notEqual(importSnapshot(request), importSnapshot({ ...request, [field]: `${request[field]}-changed` }), field);
  }
});

test('uncertain import retries retain their key and completed requests cannot be resubmitted', () => {
  let sequence = 0;
  const attempt = createImportAttempt(() => `request-${++sequence}`);
  const payload = { csvText: 'A,1.125', warehouseId: 'authorized-warehouse' };
  const first = attempt.keyFor(payload);
  assert.equal(attempt.keyFor({ ...payload }), first, 'network retry must replay the same operation');
  attempt.complete(payload);
  assert.equal(attempt.isComplete(payload), true);
  assert.equal(attempt.keyFor(payload), first);
  assert.notEqual(attempt.keyFor({ ...payload, warehouseId: 'another-warehouse' }), first);
  assert.equal(attempt.isComplete({ ...payload, warehouseId: 'another-warehouse' }), false);
});

test('CSV selection rejects workbooks, empty files and oversized uploads', () => {
  assert.match(validateCsvFile({ name: 'products.xlsx', size: 10 }), /CSV first/);
  assert.match(validateCsvFile({ name: 'products.csv', size: 0 }), /empty/);
  assert.match(validateCsvFile({ name: 'products.csv', size: 2 * 1024 * 1024 + 1 }), /2 MB/);
  assert.equal(validateCsvFile({ name: 'PRODUCTS.CSV', size: 2 * 1024 * 1024 }), null);
});

test('a confirmed bootstrap can start a new attempt after setup changes while uncertain attempts keep their key', () => {
  let sequence = 0;
  const attempt = createImportAttempt(() => `bootstrap-${++sequence}`);
  const payload = { organizationId: 'org', initializeAccounting: true };
  const first = attempt.keyFor(payload);
  assert.equal(attempt.keyFor(payload), first);
  attempt.reset(); // Only after a confirmed server response; e.g. a financial year can now be configured.
  assert.notEqual(attempt.keyFor(payload), first);
});
