import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(new URL('../packages/database/migrations/058_purchase_order_templates.sql', import.meta.url), 'utf8');
const controller = fs.readFileSync(new URL('../apps/api/src/purchase/purchase.controller.ts', import.meta.url), 'utf8');
const service = fs.readFileSync(new URL('../apps/api/src/purchase/purchase-template.service.ts', import.meta.url), 'utf8');
const client = fs.readFileSync(new URL('../packages/api-client/src/index.ts', import.meta.url), 'utf8');

test('purchase templates are persistent, tenant-owned and forced-RLS', () => {
  assert.match(migration, /CREATE TABLE sv_data\.purchase_order_template/);
  assert.match(migration, /CREATE TABLE sv_data\.purchase_order_template_line/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /tenant_purchase_template_scope/);
  assert.match(migration, /purchase\.template\.create/);
  assert.match(migration, /purchase\.template\.delete/);
  assert.doesNotMatch(migration, /localStorage/);
});

test('template lifecycle exposes guarded CRUD, clone and archive/restore contracts', () => {
  for (const route of ['templates', 'templates/:id', 'templates/:id/archive', 'templates/:id/restore', 'templates/:id/clone']) {
    assert.match(controller, new RegExp(route.replaceAll('/', '\\/')));
  }
  assert.match(controller, /@Delete\('templates\/:id'\)/);
  assert.match(service, /purchase_order_template_line/);
  assert.match(service, /Only archived templates can be deleted/);
  assert.match(service, /Purchase template is outside/);
  assert.match(client, /listPurchaseTemplates:/);
  assert.match(client, /createPurchaseTemplate:/);
  assert.match(client, /clonePurchaseTemplate:/);
  assert.match(client, /deletePurchaseTemplate:/);
});
