import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const entry = fs.readFileSync(new URL('../apps/client-web/src/sales/SalesEntry.tsx', import.meta.url), 'utf8');
const workspace = fs.readFileSync(new URL('../apps/client-web/src/sales/SalesWorkspace.tsx', import.meta.url), 'utf8');
const retailer = fs.readFileSync(new URL('../apps/client-web/src/sales/RetailerSelection.tsx', import.meta.url), 'utf8');

test('sales order uses retailer-first selection without changing direct POS or edit flows', () => {
  assert.match(workspace, /setRetailerPicker\(!pos && kind === 'ORDER'\);\s*setEntry\(true\);/);
  assert.match(workspace, /kind === 'ORDER' && !editing && retailerPicker/);
  assert.match(workspace, /initialCustomerId=\{selectedRetailer\?\.id\}/);
  assert.match(retailer, /customerType: 'RETAILER'/);
  assert.match(retailer, /salesExposure\(tenantId, selected\.id, warehouseId\)/);
});

test('sales product entry supports bounded bulk catalogue quantities and safe barcode rejection', () => {
  assert.match(entry, /entryMode, setEntryMode/);
  assert.match(entry, /productType: 'GOODS', limit: 200/);
  assert.match(entry, /Add selected products/);
  assert.match(entry, /No active product matches that barcode/);
  assert.doesNotMatch(entry, /const p = products\[0\]/);
  assert.match(entry, /Clear all unsaved products from this draft/);
});

test('sales order UI is wired to the authoritative completion contracts', () => {
  assert.match(retailer, /getSalesRetailerFilters\(tenantId\)/);
  assert.match(retailer, /territoryId: territoryId/);
  assert.match(entry, /listSalesTemplates\(tenantId/);
  assert.match(entry, /createSalesTemplate\(tenantId/);
  assert.match(entry, /archiveSalesTemplate\(tenantId/);
  assert.match(entry, /restoreSalesTemplate\(tenantId/);
  assert.match(entry, /deleteSalesTemplate\(tenantId/);
  assert.match(entry, /previewSalesOrderImport\(tenantId/);
  assert.match(entry, /getSalesOrderImportTemplate\(tenantId/);
  assert.match(entry, /selectedSchemeIds/);
  assert.match(entry, /availableSchemes/);
  assert.doesNotMatch(entry, /localStorage/);
});
