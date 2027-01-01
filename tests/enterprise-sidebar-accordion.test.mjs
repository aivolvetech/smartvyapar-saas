import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { expandedGroupForRoute, toggleSingleExpandedGroup } from '../packages/ui/dist/navigation.js';

const groups = [
  { label: 'Workspace', items: [{ route: 'dashboard' }, { route: 'approvals' }] },
  { label: 'Sales', items: [{ route: 'sales-orders' }, { route: 'sales-invoices' }] },
  { label: 'Accounting', items: [{ route: 'ledger' }] }
];

test('enterprise sidebar accordion permits zero or one expanded top-level group', () => {
  assert.equal(toggleSingleExpandedGroup(null, 'Sales'), 'Sales');
  assert.equal(toggleSingleExpandedGroup('Sales', 'Accounting'), 'Accounting');
  assert.equal(toggleSingleExpandedGroup('Accounting', 'Accounting'), null);
});

test('enterprise sidebar route synchronization resolves active module parents', () => {
  assert.equal(expandedGroupForRoute('sales-invoices', groups), 'Sales');
  assert.equal(expandedGroupForRoute('ledger', groups), 'Accounting');
  assert.equal(expandedGroupForRoute('custom-object', groups), null);
});

test('both portal accordions use keyboard-operable buttons with expanded state and panel relationships', () => {
  const client = fs.readFileSync(new URL('../apps/client-web/src/RdmsWorkspace.tsx', import.meta.url), 'utf8');
  const platform = fs.readFileSync(new URL('../apps/platform-admin/src/main.tsx', import.meta.url), 'utf8');
  assert.match(client, /className=\{active \? 'rdms-nav-heading active' : 'rdms-nav-heading'\}[^\n]*aria-expanded=\{expanded && !collapsed\}[^\n]*aria-controls=\{panelId\}/);
  assert.match(client, /useEffect\(\(\) => \{\s*const parent = expandedGroupForRoute\(route, NAVIGATION\)/);
  assert.match(platform, /className="nav-group-toggle"[\s\S]*?aria-expanded=\{expandedNavGroup === group\.label\}[\s\S]*?aria-controls=/);
  assert.match(platform, /useEffect\(\(\) => \{\s*const parent = expandedGroupForRoute\(section,/);
});

test('accordion panels retain collapsed sidebar behavior and reduced-motion support', () => {
  const clientCss = fs.readFileSync(new URL('../apps/client-web/src/premium-v3.css', import.meta.url), 'utf8');
  const sharedCss = fs.readFileSync(new URL('../packages/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(clientCss, /\.rdms-nav-panel\.is-open/);
  assert.match(clientCss, /\.rdms-sidebar-collapsed \.rdms-nav-heading/);
  assert.match(clientCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(sharedCss, /\.sidebar-collapsed \.nav-group-toggle/);
  assert.match(sharedCss, /\.nav-group\.is-expanded \.nav-group-panel/);
  assert.match(sharedCss, /prefers-reduced-motion:\s*reduce/);
});
