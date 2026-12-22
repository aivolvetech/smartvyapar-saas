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
