import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  }
});
const { RdmsWorkspace } = await import('../apps/client-web/src/RdmsWorkspace.tsx');
const { ProductMasterPanel } = await import('../apps/client-web/src/master-data/ProductMasterPanel.tsx');
const { CatalogMastersPanel } = await import('../apps/client-web/src/master-data/CatalogMastersPanel.tsx');
const { PartyMasterPanel } = await import('../apps/client-web/src/master-data/PartyMasterPanel.tsx');
const { PriceBookPanel } = await import('../apps/client-web/src/master-data/PriceBookPanel.tsx');
const { WarehouseLocationsPanel } = await import('../apps/client-web/src/inventory/WarehouseLocationsPanel.tsx');
const { StockTransfersPanel } = await import('../apps/client-web/src/inventory/StockTransfersPanel.tsx');
const { PurchaseWorkspace } = await import('../apps/client-web/src/purchase/PurchaseWorkspace.tsx');
const { SalesWorkspace } = await import('../apps/client-web/src/sales/SalesWorkspace.tsx');
cssHook.deregister();

const noop = () => {};
function render(features, role = 'OWNER') {
  return renderToStaticMarkup(React.createElement(RdmsWorkspace, {
    tenantId: 'test-tenant', tenants: [{ id: 'test-tenant', name: 'Distributor' }],
    ctx: { tenantId: 'test-tenant', role, features, grants: [], uiMode: 'MODERN', license: null },
    api: {}, userEmail: 'tester@example.invalid',
    branding: { shortCode: 'SV', productName: 'SmartVyapar' },
    onMessage: noop, onPreference: noop, onSetupMfa: noop, onSwitchWorkspace: noop,
    onSignOutAll: noop
  }));
}

test('category rail displays only licensed modules; dashboard is pinned, named and not closable', () => {
  const html = render(['product_catalog', 'sales_orders', 'sales_invoices', 'pos', 'accounting']);
  for (const name of ['Workspace', 'Shortcuts', 'Master Data', 'Sales', 'POS', 'Accounting', 'Banking &amp; Cash', 'Reports', 'Administration'])
    assert.ok(html.includes('aria-label="' + name + '"'), name);
  assert.doesNotMatch(html, /aria-label="Purchase"|aria-label="Distribution"|aria-label="Inventory"/);
  assert.match(html, /rdms-wtab active pinned/);
  assert.match(html, /title="Dashboard"[^>]*>📌 Dashboard/);
  assert.doesNotMatch(html, /aria-label="Unpin tab"|aria-label="Close Dashboard"/);
});

test('non-admin and POS-without-invoice access are filtered without inventing permissions', () => {
  const html = render(['pos', 'purchase_orders'], 'MEMBER');
  assert.match(html, /aria-label="Purchase"/);
  assert.doesNotMatch(html, /aria-label="POS"|aria-label="Administration"|aria-label="Accounting"/);
  assert.match(html, /aria-label="Account"/);
});

test('every standard route is retained by the categorized navigation except the Bank Book alias', () => {
  const source = readFileSync(new URL('../apps/client-web/src/RdmsWorkspace.tsx', import.meta.url), 'utf8');
  const types = source.slice(source.indexOf('type StandardRoute ='), source.indexOf('const STANDARD_MASTER_OBJECT_ROUTE'));
  const catalog = source.slice(source.indexOf('const NAVIGATION:'), source.indexOf('const DETAIL:'));
  const routes = [...types.matchAll(/\| '([^']+)'/g)].map(match => match[1]);
  const listed = [...catalog.matchAll(/route: '([^']+)'/g)].map(match => match[1]);
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual(routes.filter(route => !listed.includes(route)), ['banking']);
  assert.ok(listed.indexOf('sales-orders') < listed.indexOf('sales-delivery'));
  assert.ok(listed.indexOf('sales-delivery') < listed.indexOf('sales-invoices'));
});

const fixture = { api: {}, tenantId: 'test-tenant', orgs: [], branches: [], warehouses: [], selectedOrgId: '', selectedBranchId: '', inventoryEntitled: false, onMessage: noop };
function renderModule(component, props = {}) {
  return renderToStaticMarkup(React.createElement(component, { ...fixture, ...props }));
}
test('master pages open in list mode with one header and no unsolicited detail or editor', () => {
  const cases = [
    [ProductMasterPanel, {}, 'Products'],
    [CatalogMastersPanel, { mode: 'categories' }, 'Product Categories'],
    [CatalogMastersPanel, { mode: 'brands' }, 'Brands'],
    [PartyMasterPanel, { mode: 'customers' }, 'Customers'],
    [PartyMasterPanel, { mode: 'suppliers' }, 'Suppliers'],
    [PriceBookPanel, {}, 'Price Lists'],
    [WarehouseLocationsPanel, {}, 'Storage Locations'],
    [StockTransfersPanel, {}, 'Stock Transfers']
  ];
  for (const [component, props, name] of cases) {
    const html = renderModule(component, props);
    assert.ok(html.includes('<h2>' + name + '</h2>'), name);
    assert.match(html, /sv-record-list/, name);
    assert.doesNotMatch(html, /sv-record-detail|sv-record-form|sv-back-link/, name);
    assert.doesNotMatch(html, /M10\.1 MASTER DATA|M10\.1 PRICING ENGINE/, name);
  }
});
test('products and parties use one server-search area and preserve table columns in empty state', () => {
  const product = renderModule(ProductMasterPanel);
  assert.match(product, /Search products/);
  assert.match(product, /Exact barcode/);
  assert.match(product, /Selling Price/);
  assert.doesNotMatch(product, /Search loaded page|Filters and columns|Loaded Page|Matching Products/);
  const parties = renderModule(PartyMasterPanel, { mode: 'customers' });
  assert.match(parties, /Search Name, Code or GSTIN/);
  assert.doesNotMatch(parties, /Search records|Filters and columns/);
});
test('direct record links do not mount an unrelated list or editable form', () => {
  for (const [component, props] of [[ProductMasterPanel, {}], [CatalogMastersPanel, { mode: 'brands' }], [PartyMasterPanel, { mode: 'customers' }], [PriceBookPanel, {}]]) {
    const html = renderModule(component, { ...props, initialSelectedId: 'requested-record' });
    assert.match(html, /Back to/);
    assert.doesNotMatch(html, /sv-record-list|sv-record-form/);
  }
});
test('purchase and sales are usable on tenant with no assigned warehouse', () => {
  const purchase = renderModule(PurchaseWorkspace, { initialKind: 'ORDER' });
  assert.match(purchase, /assigned warehouse/);
  const sales = renderModule(SalesWorkspace, { initialKind: 'INVOICE', pos: true });
  assert.match(sales, /Select a warehouse|warehouse/);
});

test('quick actions respect effective profile grants, routes and read-only status', async () => {
  const { availableQuickActions, isQuickActionsShortcut } = await import('../apps/client-web/src/workspace/quickActions.ts');
  const routes = new Set(['products', 'customers', 'stock-overview', 'sales-orders']);
  const ctx = { grants: [], effectivePermissions: ['products.read', 'products.create', 'sales.read', 'sales.order.create', 'inventory.read', 'inventory.transaction.create', 'inventory.opening.post'], license: { status: 'ACTIVE' } };
  const ids = availableQuickActions(ctx, routes).map(a => a.id);
  assert.ok(ids.includes('new-product') && ids.includes('import-products') && ids.includes('new-order') && ids.includes('import-stock'));
  assert.ok(!ids.includes('import-customers') && !ids.includes('new-po'));
  assert.deepEqual(availableQuickActions({ ...ctx, isReadOnly: true }, routes).map(a => a.id), ['stock']);
  assert.ok(!availableQuickActions({ ...ctx, effectivePermissions: ['inventory.read', 'inventory.transaction.create'] }, routes).some(a => a.entity === 'OPENING_STOCK'));
  const event = { key: 'q', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false };
  assert.equal(isQuickActionsShortcut(event), true);
  for (const change of [{ altKey: false }, { ctrlKey: true }, { repeat: true }, { isComposing: true }, { key: 'k' }]) assert.equal(isQuickActionsShortcut({ ...event, ...change }), false);
});

test('quick create goes straight to existing master forms, and import button is explicit', () => {
  assert.match(renderModule(ProductMasterPanel, { initialCreate: true }), /<h2>New Product<\/h2>/);
  assert.match(renderModule(PartyMasterPanel, { mode: 'customers', initialCreate: true }), /Create Customer/);
  assert.match(renderModule(ProductMasterPanel, { onImport: noop }), /Import CSV/);
  assert.doesNotMatch(renderModule(ProductMasterPanel), /Import CSV/);
  assert.match(render(['product_catalog']), /aria-keyshortcuts="Alt\+Q"/);
});

test('desktop-compatible quick order CSV keeps leading zeros and rejects malformed or over-limit data', async () => {
  const { parseQuickOrderCsv } = await import('../apps/client-web/src/sales/salesCsv.ts');
  assert.deepEqual(parseQuickOrderCsv('\uFEFFItemCode,Qty\r\n00123,2.5\r\n"SKU,4",1'), [
    { rowNumber: 2, productCode: '00123', quantity: '2.5', error: undefined },
    { rowNumber: 3, productCode: 'SKU,4', quantity: '1', error: undefined }
  ]);
  assert.ok(parseQuickOrderCsv('ProductCode,Quantity\nABC,0\nABC,-1\nABC,0.1234567').every(r=>r.error));
  assert.throws(()=>parseQuickOrderCsv('ProductCode,Rate\nA,1'),/columns/);
  assert.throws(()=>parseQuickOrderCsv('ProductCode,Quantity\n'+Array.from({length:101},(_,i)=>'P'+i+',1').join('\n')), /100 lines/);
  assert.ok(parseQuickOrderCsv('ProductCode,Quantity\n"A,1')[0].error);
});

test('sales dashboard explains missing warehouse and held/session screens do not open checkout automatically', () => {
  const wh = {id:'w1', name:'Main Warehouse', organization_id:'o1', branch_id:'b1', active:true};
  assert.match(renderModule(SalesWorkspace,{dashboard:true}),/No authorized warehouse selected/);
  const order = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'ORDER',initialCreate:true});
  assert.match(order,/Import order items/);
  assert.match(order,/Search customers/);
  assert.match(order,/Add Line/);
  const held = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'INVOICE',pos:true,held:true});
  assert.match(held,/Held Carts/);
  assert.doesNotMatch(held,/Confirm checkout/);
  const sessions = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'INVOICE',pos:true,sessionOnly:true});
  assert.match(sessions,/POS Sessions/);
  assert.doesNotMatch(sessions,/Confirm checkout|Search number/);
});
