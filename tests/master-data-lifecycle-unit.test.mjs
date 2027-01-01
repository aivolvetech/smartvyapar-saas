import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const controller = fs.readFileSync(new URL('../apps/api/src/master-data/master-data.controller.ts', import.meta.url), 'utf8');
const service = fs.readFileSync(new URL('../apps/api/src/master-data/master-data-catalog.service.ts', import.meta.url), 'utf8');
const client = fs.readFileSync(new URL('../packages/api-client/src/index.ts', import.meta.url), 'utf8');
const panel = fs.readFileSync(new URL('../apps/client-web/src/master-data/CatalogMastersPanel.tsx', import.meta.url), 'utf8');

test('unused category and brand deletion is tenant-scoped and dependency guarded', () => {
  assert.match(controller, /@Delete\('categories\/:catId'\)/);
  assert.match(controller, /@Delete\('brands\/:brandId'\)/);
  assert.match(service, /async deleteCategory\(/);
  assert.match(service, /async deleteBrand\(/);
  assert.match(service, /parent_category_id = \$2/);
  assert.match(service, /category_id = \$2 OR subcategory_id = \$2/);
  assert.match(service, /brand_id = \$2/);
  assert.match(service, /Category cannot be deleted because/);
  assert.match(service, /Brand cannot be deleted because/);
  assert.match(service, /assertStandardObjectAction\(meta, 'delete'/);
});

test('Catalog Masters exposes real guarded delete actions', () => {
  assert.match(client, /deleteProductCategory:/);
  assert.match(client, /deleteBrand:/);
  assert.match(panel, /handleDeleteUnused/);
  assert.match(panel, /api\.deleteProductCategory/);
  assert.match(panel, /api\.deleteBrand/);
  assert.match(panel, /Delete unused/);
});
