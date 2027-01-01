import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const form = fs.readFileSync(new URL('../apps/client-web/src/purchase/PurchaseOrderForm.tsx', import.meta.url), 'utf8');
const client = fs.readFileSync(new URL('../packages/api-client/src/index.ts', import.meta.url), 'utf8');

test('purchase workspace keeps quick, barcode, bulk and CSV entry on the existing draft contract', () => {
  assert.match(form, /lookupProductByBarcode/);
  assert.match(form, /entryMode.*QUICK.*BULK/s);
  assert.match(form, /listProducts\(tenantId, \{ activeOnly: true, productType: 'GOODS', search: bulkSearch, limit: 500 \}/);
  assert.match(form, /downloadPurchaseTemplate/);
  assert.match(form, /Required columns are Product Code and Quantity/);
  assert.match(form, /Merge valid rows/);
  assert.match(form, /Replace with valid rows/);
  assert.match(form, /previewPurchaseImport/);
  assert.match(form, /sourceFormat === 'XLSX'/);
  assert.match(form, /createPurchaseOrder\(tenantId/);
  assert.match(form, /quotePurchase\(tenantId/);
  assert.doesNotMatch(form, /localStorage/);
  assert.match(client, /createPurchaseOrder:/);
  assert.match(client, /quotePurchase:/);
});

test('purchase import is bounded and rejects invalid positive quantities', () => {
  assert.match(form, /file\.size > 5 \* 1024 \* 1024/);
  assert.match(form, /rows\.slice\(1, 501\)/);
  assert.match(form, /positive decimal/);
  assert.match(form, /not an active product in this tenant/);
});
