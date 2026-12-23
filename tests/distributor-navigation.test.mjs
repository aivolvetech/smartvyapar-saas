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
const { QuickBusinessSetup } = await import('../apps/client-web/src/setup/QuickBusinessSetup.tsx');
const { SetupWorkspace, SETUP_ITEMS, SETUP_GROUPS, readSetupStats, quickAccessIds, searchSetupSettings } = await import('../apps/client-web/src/setup/SetupWorkspace.tsx');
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
  assert.match(order,/Search products \/ barcode/);
  assert.doesNotMatch(order,/Add Line|Find customer|Calculate the current total|Clear cart/);
  assert.equal((order.match(/aria-label="Search customers"/g)||[]).length,1);
  assert.equal((order.match(/aria-label="Back to list"/g)||[]).length,1);
  const held = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'INVOICE',pos:true,held:true});
  assert.match(held,/Held Carts/);
  assert.doesNotMatch(held,/Confirm checkout/);
  const sessions = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'INVOICE',pos:true,sessionOnly:true});
  assert.match(sessions,/POS Sessions/);
  assert.doesNotMatch(sessions,/Confirm checkout|Search number/);
});

const { indiaBusinessDate, indianFinancialYear, planBusinessSetup, executeBusinessSetup } = await import('../apps/client-web/src/setup/businessSetup.ts');
const setupChoice = { organizationId: '', branchId: '', warehouseId: '', branchName: 'Main Branch', warehouseName: 'Main Warehouse' };
const setupOrg = { id: 'org', code: 'HQ_ORG', name: 'Sampada Enterprises', active: true };
const setupBranch = { id: 'branch', organization_id: 'org', code: '001', name: 'Company 1', active: true };
const setupWarehouse = { id: 'wh', organization_id: 'org', branch_id: 'branch', code: 'WH-MAIN', name: 'Main Warehouse', active: true };
const setupYear = { id: 'year', organization_id: 'org', code: 'FY26-27', starts_on: '2026-04-01', ends_on: '2027-03-31', status: 'OPEN' };

test('quick setup selects existing company, branch and financial year; only missing warehouse is proposed', () => {
  const result = planBusinessSetup({ orgs: [setupOrg], branches: [setupBranch], warehouses: [], years: [setupYear] }, setupChoice, '2026-12-22');
  assert.equal(result.organizationId, 'org');
  assert.equal(result.branch.id, 'branch');
  assert.equal(result.year.id, 'year');
  assert.deepEqual(result.warehouse, { code: 'WH-MAIN', name: 'Main Warehouse' });
});

test('quick setup derives Indian FY across March/April and IST midnight', () => {
  assert.deepEqual(indianFinancialYear('2027-03-31'), { code: 'FY26-27', startsOn: '2026-04-01', endsOn: '2027-03-31' });
  assert.deepEqual(indianFinancialYear('2027-04-01'), { code: 'FY27-28', startsOn: '2027-04-01', endsOn: '2028-03-31' });
  assert.equal(indiaBusinessDate(new Date('2027-03-31T18:31:00Z')), '2027-04-01');
});

test('quick setup never reactivates inactive resources, duplicates existing codes or guesses ambiguous scopes', () => {
  const data = { orgs: [setupOrg], branches: [{ ...setupBranch, code: 'MAIN', active: false }], warehouses: [], years: [] };
  assert.equal(planBusinessSetup(data, setupChoice, '2026-12-22').branch.code, 'MAIN-2');
  assert.throws(() => planBusinessSetup({ ...data, orgs: [setupOrg, { ...setupOrg, id: 'second' }] }, setupChoice, '2026-12-22'), /Select which organization/);
  assert.throws(() => planBusinessSetup({ ...data, branches: [setupBranch, { ...setupBranch, id: 'second' }] }, setupChoice, '2026-12-22'), /Select which branch/);
  assert.throws(() => planBusinessSetup({ ...data, branches: [setupBranch], warehouses: [setupWarehouse, { ...setupWarehouse, id: 'second' }] }, setupChoice, '2026-12-22'), /Select which warehouse/);
});

test('quick setup refuses closed and overlapping FY rather than silently changing it', () => {
  const data = { orgs: [setupOrg], branches: [setupBranch], warehouses: [setupWarehouse], years: [{ ...setupYear, status: 'CLOSED' }] };
  assert.throws(() => planBusinessSetup(data, setupChoice, '2026-12-22'), /not open/);
  assert.throws(() => planBusinessSetup({ ...data, years: [{ ...setupYear, ends_on: '2026-10-01' }] }, setupChoice, '2026-12-22'), /overlaps/);
  assert.throws(() => planBusinessSetup({ ...data, years: [setupYear, { ...setupYear, id: 'second' }] }, setupChoice, '2026-12-22'), /Multiple financial years/);
});

test('quick setup uses existing protected API methods, resumes after a partial failure, and does not duplicate records', async () => {
  const data = { orgs: [setupOrg], branches: [], warehouses: [], years: [] };
  const calls = [];
  let failWarehouse = true;
  const api = {
    listOrganizations: async () => data.orgs, listBranches: async () => data.branches,
    listWarehouses: async () => data.warehouses, listFinancialYears: async () => data.years,
    createBranch: async (_, body) => { calls.push('branch'); const row = { ...setupBranch, ...body }; data.branches.push(row); return row; },
    createWarehouse: async (_, body) => { calls.push('warehouse'); if (failWarehouse) throw Error('Quota denied'); const row = { ...setupWarehouse, code: body.code }; data.warehouses.push(row); return row; },
    createFinancialYear: async (_, body) => { calls.push('year'); const row = { ...setupYear, code: body.code, starts_on: body.startsOn, ends_on: body.endsOn }; data.years.push(row); return row; }
  };
  const original = planBusinessSetup(data, setupChoice, indiaBusinessDate());
  await assert.rejects(executeBusinessSetup(api, 'tenant', setupChoice, original, noop), /Quota denied/);
  await assert.rejects(executeBusinessSetup(api, 'tenant', setupChoice, original, noop), /structure changed/);
  failWarehouse = false;
  const resumed = planBusinessSetup(data, setupChoice, indiaBusinessDate());
  assert.deepEqual(await executeBusinessSetup(api, 'tenant', setupChoice, resumed, noop), { organizationId: 'org', branchId: 'branch', warehouseId: 'wh' });
  const completed = planBusinessSetup(data, setupChoice, indiaBusinessDate());
  await executeBusinessSetup(api, 'tenant', setupChoice, completed, noop);
  assert.deepEqual(calls, ['branch', 'warehouse', 'warehouse', 'year']);
});

test('quick setup displays a simple review with existing resources and only missing ones proposed', () => {
  const year = { ...setupYear, ...indianFinancialYear(indiaBusinessDate()), starts_on: indianFinancialYear(indiaBusinessDate()).startsOn, ends_on: indianFinancialYear(indiaBusinessDate()).endsOn };
  const html = renderModule(QuickBusinessSetup, {
    data: { orgs: [setupOrg], branches: [setupBranch], warehouses: [], years: [year] },
    loading: false, error: '', onRefresh: noop, onComplete: noop, onAdvanced: noop, onCompany: noop
  });
  assert.match(html, /Get your business ready/);
  assert.match(html, /Company 1/);
  assert.match(html, /Main Warehouse/);
  assert.match(html, /Already configured/);
  assert.match(html, /Create missing essentials/);
  assert.doesNotMatch(html, /Create Organization|Add FY|Add Branch/);
  const blocked = renderModule(QuickBusinessSetup, { data: { orgs: [], branches: [], warehouses: [], years: [] }, loading: false, error: 'Access unavailable', onRefresh: noop });
  assert.match(blocked, /Access unavailable/);
  assert.doesNotMatch(blocked, /Create missing essentials/);
});

test('compact setup preserves every existing tool and groups six basic destinations and five advanced categories', () => {
  assert.equal(SETUP_GROUPS.basic.length, 6);
  assert.equal(SETUP_GROUPS.advanced.length, 5);
  const reachable = new Set(Object.values(SETUP_GROUPS).flat().flatMap(g => g.targets.map(t => t.id)));
  assert.deepEqual([...reachable].sort(), SETUP_ITEMS.filter(i => i.id !== 'home').map(i => i.id).sort());
  assert.equal(SETUP_GROUPS.basic.find(g => g.id === 'preferences').targets[0].companySection, 'formats');
  assert.equal(SETUP_GROUPS.advanced.find(g => g.id === 'system').targets[0].companySection, 'structure');
});

test('compact setup searches advanced settings from basic mode, and finds data import by category name', () => {
  assert.ok(searchSetupSettings('flow builder').some(i => i.id === 'workflows'));
  assert.ok(searchSetupSettings('data import').some(i => i.id === 'onboarding'));
  assert.ok(searchSetupSettings('financial years').some(i => i.id === 'company'));
  assert.equal(searchSetupSettings('no-such-setup-thing').length, 0);
});

test('compact settings preference and quick access are safe, deduplicated, and backward compatible', () => {
  assert.deepEqual(readSetupStats('invalid'), { recent: [], counts: {}, collapsed: false });
  const stats = readSetupStats(JSON.stringify({ recent: ['users','users','bad','home','security'], counts: { users: 3, roles: 7, profiles: -1, branding: 2, 'bad': 10 }, collapsed: true }));
  assert.equal(stats.collapsed, true);
  assert.deepEqual(stats.recent, ['users', 'security']);
  assert.deepEqual(quickAccessIds(stats), ['users', 'security', 'roles', 'branding']);
  assert.equal(readSetupStats(JSON.stringify({ recent: ['company'], counts: { company: 4 } })).collapsed, false);
});

test('compact setup home renders only six cards, keeps global search and exposes a sidebar minimize action', () => {
  const html = renderModule(SetupWorkspace, { onOpenRoute: noop });
  assert.equal((html.match(/class="sv-setup-group-card /g) ?? []).length, 6);
  assert.match(html, /Business Settings/);
  assert.match(html, /Basic Settings/);
  assert.match(html, /Advanced Settings/);
  assert.match(html, /aria-label="Quick Find setup settings"/);
  assert.match(html, /aria-label="Minimize settings sidebar"/);
  assert.doesNotMatch(html, /Recently Visited Settings|Frequently Used Settings|Workflows &amp; Flow Builder/);
});

test('saved minimized setup renders icon navigation and still exposes all basic destinations and global search', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify({ collapsed: true, recent: ['users'], counts: { users: 2 } }) } });
  try {
    const html = renderModule(SetupWorkspace, { onOpenRoute: noop });
    assert.match(html, /setup-rail-minimized/);
    assert.match(html, /aria-label="Expand settings sidebar"/);
    assert.match(html, /aria-label="Company Setup"/);
    assert.match(html, /aria-label="Quick Find setup settings"/);
    assert.match(html, /Quick Access/);
    assert.doesNotMatch(html, /<span>Company Setup<\/span>/);
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else delete globalThis.localStorage;
  }
});

test('Sales Orders starts with monthly summary and a single primary create action', () => {
  const wh = {id:'w1',name:'Main Warehouse',organization_id:'o1',branch_id:'b1',active:true};
  const html = renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'ORDER'});
  assert.match(html,/Monthly sales order summary/);
  assert.equal((html.match(/New Sales Order/g)||[]).length,1);
  assert.doesNotMatch(html,/Review monthly orders|Sales overview ·|aria-pressed="true">Sales orders/);
  assert.doesNotMatch(html,/Search number \/ customer/);
  assert.doesNotMatch(renderModule(SalesWorkspace,{warehouses:[wh],initialKind:'ORDER',canCreateOrder:false}),/New Sales Order/);
});
test('monthly summary renders actual values, restricted amounts and twelve selectable months; drilldown shows month totals', async () => {
  const { SalesOrderOverview, monthBounds, inr } = await import('../apps/client-web/src/sales/SalesOrderOverview.tsx');
  assert.deepEqual(monthBounds(2024,2),{start:'2024-02-01',end:'2024-02-29'});
  assert.deepEqual(monthBounds(2026,12),{start:'2026-12-01',end:'2026-12-31'});
  assert.equal(inr('1234567.1234'),'₹12,34,567.12');
  const months = Array.from({length:12},(_,i)=>({month:i+1,states:i===11?[{status:'DRAFT',count:5}]:[],orderAmount:i===11?'10000.0000':'0.0000',linkedPostedInvoiceAmount:null}));
  const props = {data:{year:2026,months},year:2026,month:null,loading:false,error:'',onYear:noop,onMonth:noop,onRefresh:noop};
  const all = renderModule(SalesOrderOverview,props);
  assert.equal((all.match(/aria-label="View \w+ orders"/g)||[]).length,12);
  assert.match(all,/₹10,000.00/);
  assert.match(all,/Restricted/);
  const selected = renderModule(SalesOrderOverview,{...props,month:12});
  assert.match(selected,/December 2026/);
  assert.match(selected,/All months/);
  assert.doesNotMatch(selected,/Monthly sales order summary/);
  const error=renderModule(SalesOrderOverview,{...props,error:'offline'});
  assert.match(error,/Unable to load monthly summary/);
  assert.doesNotMatch(error,/₹10,000.00/);
});

test('product form uses org-wide catalog and has primary supplier lookup and scheme reference', () => {
  const html=renderModule(ProductMasterPanel,{initialCreate:true});
  assert.match(html,/Primary supplier/);
  assert.match(html,/Product Scheme Value/);
  assert.match(html,/Classification &amp; supplier/);
  assert.match(html,/Stock levels &amp; other options/);
  assert.doesNotMatch(html,/Branch Scope/);
});
