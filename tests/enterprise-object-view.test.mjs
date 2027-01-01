import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ENTERPRISE_OBJECT_METADATA, resolveEnterpriseObjectMetadata } from '../packages/ui/dist/object-metadata.js';

test('object metadata registry covers supported standard and Platform Admin object labels', () => {
  for (const apiName of [
    'product', 'customer', 'supplier', 'product_category', 'brand', 'tax_rate', 'price_book',
    'warehouse_location', 'inventory_transaction', 'stock_transfer', 'physical_stock_count',
    'sales_order', 'sales_quotation', 'sales_delivery', 'sales_invoice', 'sales_return',
    'sales_credit_note', 'purchase_order', 'goods_receipt', 'purchase_invoice', 'purchase_return',
    'supplier_debit_note', 'tenant', 'subscription', 'license_type', 'subscription_plan', 'feature',
    'platform_operator', 'audit_log', 'upgrade_request'
  ]) {
    assert.ok(ENTERPRISE_OBJECT_METADATA[apiName], `missing metadata for ${apiName}`);
    assert.ok(ENTERPRISE_OBJECT_METADATA[apiName].label);
    assert.ok(ENTERPRISE_OBJECT_METADATA[apiName].pluralLabel);
  }
});

test('custom object metadata is derived from supplied runtime metadata', () => {
  assert.deepEqual(resolveEnterpriseObjectMetadata('tenant_custom_thing', {
    label: 'Repair Ticket', pluralLabel: 'Repair Tickets', icon: 'wrench'
  }), {
    apiName: 'tenant_custom_thing', label: 'Repair Ticket', pluralLabel: 'Repair Tickets',
    icon: 'wrench', source: 'custom'
  });
  assert.equal(resolveEnterpriseObjectMetadata('unknown_without_metadata'), undefined);
});

test('shared object views expose list states, configurable columns, permission-gated bulk actions and detail tabs', () => {
  const views = fs.readFileSync(new URL('../packages/ui/src/RecordViews.tsx', import.meta.url), 'utf8');
  assert.match(views, /export function ObjectListView/);
  assert.match(views, /: error \?/);
  assert.match(views, /columns\?\.length/);
  assert.match(views, /onBulkAction && selected\.length > 0/);
  assert.match(views, /aria-label=\{`\$\{title/);
  assert.match(views, /export function RecordDetail/);
  assert.match(views, /editableFields\.includes\(name\)/);
  assert.match(views, /sections\?\.length/);
  assert.match(views, /className="object-record-fields"/);
});

test('custom object rendering filters visible fields by runtime read and edit permissions', () => {
  const dynamic = fs.readFileSync(new URL('../apps/client-web/src/customization/DynamicObjectWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(dynamic, /runtime\.fields\.filter\(\(field\) => field\.effectiveRead\)/);
  assert.match(dynamic, /candidate\.effectiveRead/);
  assert.match(dynamic, /!f\.effectiveRead/);
  assert.match(dynamic, /effectiveEdit/);
  assert.match(dynamic, /metadata=\{objectViewMetadata\}/);
});

test('Platform Admin and all client modules use shared RecordViews without overlapping table-cell flexbox', () => {
  const views = fs.readFileSync(new URL('../packages/ui/src/RecordViews.tsx', import.meta.url), 'utf8');
  assert.match(views, /<td><div className="object-row-actions">/);
  assert.doesNotMatch(views, /<td className="object-row-actions">/);

  for (const relPath of [
    '../apps/client-web/src/accounting/AccountingWorkspace.tsx',
    '../apps/client-web/src/sales/SalesWorkspace.tsx',
    '../apps/client-web/src/distribution/DistributionWorkspace.tsx',
    '../apps/client-web/src/distribution/AdvancedDistributionWorkspace.tsx',
    '../apps/client-web/src/customization/DynamicObjectWorkspace.tsx',
    '../apps/client-web/src/setup/CompanyOrgSettingsPanel.tsx',
    '../apps/platform-admin/src/main.tsx'
  ]) {
    const src = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.match(src, /<ObjectListView/, `${relPath} must use shared ObjectListView`);
  }

  const platform = fs.readFileSync(new URL('../apps/platform-admin/src/main.tsx', import.meta.url), 'utf8');
  assert.match(platform, /<ObjectListView\s+objectApiName="tenant"/);
  assert.match(platform, /<RecordDetail\s+objectApiName="tenant"/);
  assert.match(platform, /<ObjectListView\s+objectApiName="subscription"/);
  assert.match(platform, /id: 'actions', label: 'Actions', defaultVisible: true, render:/);
});
