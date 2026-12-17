import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const migration = fs.readFileSync('packages/database/migrations/051_m10_9_onboarding_readiness.sql', 'utf8');
const controller = fs.readFileSync('apps/api/src/onboarding/onboarding.controller.ts', 'utf8');
const service = fs.readFileSync('apps/api/src/onboarding/onboarding.service.ts', 'utf8');
const contract = fs.readFileSync('docs/M10.9-API-CONTRACT.md', 'utf8');

test('M10.9 contract exposes secured onboarding operations', () => {
  for (const path of [
    'readiness', 'checklist', 'bootstrap', 'operations/:operationId',
    'imports/:entity/dry-run', 'imports/:entity/commit',
    'opening-stock/dry-run', 'opening-stock/commit'
  ]) assert.match(controller, new RegExp(path.replace(/[/:]/g, '\\$&')));
  assert.match(controller, /MFA_REQUIRED/);
  assert.match(controller, /verifyTenantContext/);
  assert.match(contract, /Idempotency-Key/);
});

test('M10.9 implementation preserves durable idempotency and authoritative posting boundaries', () => {
  assert.match(migration, /UNIQUE \(tenant_id, operation_type, idempotency_key\)/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(service, /ON CONFLICT \(tenant_id,operation_type,idempotency_key\) DO NOTHING/);
  assert.match(service, /this\.inventory\.createTransaction/);
  assert.match(service, /this\.accounting\.initialize/);
  assert.match(service, /sourceSha256/);
});

test('M10.9 import limits are explicit and bounded', () => {
  assert.match(service, /MAX_CSV_BYTES = 5 \* 1024 \* 1024/);
  assert.match(service, /MAX_ROWS = 5000/);
  assert.match(service, /MAX_COLUMNS = 64/);
  assert.match(service, /decimal\(r\.quantity[^\n]*12\)/);
  assert.match(service, /decimal\(r\.unitCost[^\n]*4\)/);
});

test('M10.9 retries do not reopen a failed operation and opening stock binds its dry-run digest', () => {
  assert.doesNotMatch(service, /SET status='PENDING'.*onboarding_operation/);
  assert.match(service, /dry\.operation_type !== 'OPENING_STOCK_IMPORT'/);
  assert.match(service, /dry\.result_json\['sourceSha256'\] !== sourceSha256/);
  assert.match(service, /UPDATE_EXISTING is not supported/);
});
