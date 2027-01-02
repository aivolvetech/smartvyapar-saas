import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  proratePurchaseReturn,
  TAX_SNAPSHOT_AMOUNTS
} from '../apps/api/dist/purchase/purchase-amounts.js';

const amounts = (value) => Object.fromEntries(TAX_SNAPSHOT_AMOUNTS.map((field) => [field, value]));

test('partial returns allocate exactly the remaining invoice tax and monetary snapshot', () => {
  const source = amounts('0.0001');
  const first = proratePurchaseReturn(source, amounts('0'), 2n, 1n);
  assert.deepEqual(first, amounts('0.0001'));
  assert.deepEqual(proratePurchaseReturn(source, first, 1n, 1n), amounts('0.0000'));
  assert.throws(() => proratePurchaseReturn(source, first, 1n, 2n), RangeError);
});

test('purchase tables use forced RLS and append-only event, match, and history triggers', () => {
  const sql = readFileSync(
    new URL('../packages/database/migrations/027_m10_3_purchase_documents.sql', import.meta.url),
    'utf8'
  );
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /tenant_id = sv_control.request_tenant\(\)/);
  assert.match(sql, /REFERENCES sv_data.purchase_document\(tenant_id, id\)/);
  for (const table of [
    'purchase_document_match',
    'purchase_document_history',
    'supplier_payable_event'
  ]) {
    assert.match(sql, new RegExp(`BEFORE UPDATE OR DELETE ON sv_data[.]${table}`));
  }
  assert.match(
    sql,
    /REVOKE ALL ON sv_data.%I FROM PUBLIC, sv_platform_api, sv_auth_api, sv_worker_api/
  );
});

test('DEF-APP-01: organization GSTIN is exposed and validated without silently copying company_profile.gstin', () => {
  const orgCtrl = readFileSync(
    new URL('../apps/api/src/organization/organization.controller.ts', import.meta.url),
    'utf8'
  );
  assert.match(orgCtrl, /SELECT id, tenant_id, code, name, legal_name, tax_id, gstin, phone, active, created_at/);
  assert.match(orgCtrl, /INSERT INTO sv_data\.organization \(tenant_id, code, name, legal_name, tax_id, gstin\)/);
  assert.match(orgCtrl, /validateIndianGstinAndPan\(data\.gstin, null\)/);

  const poSvc = readFileSync(
    new URL('../apps/api/src/purchase/purchase-order.service.ts', import.meta.url),
    'utf8'
  );
  assert.match(poSvc, /GST purchase requires a GSTIN on buying organization/);
  assert.match(poSvc, /GST purchase requires a GSTIN on supplier/);
  assert.doesNotMatch(poSvc, /company_profile/);
});
