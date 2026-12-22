import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecordDetail, RecordList, RecordFormLayout, WorkspaceMetric, WorkspaceMetricGrid, WorkspacePageHeader } from '../packages/ui/dist/index.js';

test('shared workspace components expose supplied content and actions without synthetic metrics', () => {
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
    React.createElement(WorkspacePageHeader, { title: 'Products', actions: React.createElement('button', null, 'New Product') }),
    React.createElement(WorkspaceMetricGrid, null, React.createElement(WorkspaceMetric, { label: 'Authorized branches', value: 0 })),
    React.createElement(RecordFormLayout, { title: 'Edit Product', label: 'Product Form' }, React.createElement('form', null, 'Existing form'))
  ));
  assert.match(html, /sv-page-header/);
  assert.match(html, /New Product/);
  assert.match(html, /Authorized branches/);
  assert.match(html, /<strong>0<\/strong>/);
  assert.match(html, /aria-label="Product Form"/);
  assert.match(html, /Existing form/);
});

test('shared record templates keep empty states, caller data and authorized action affordances', () => {
  const empty = renderToStaticMarkup(React.createElement(RecordList, { records: [] }));
  assert.match(empty, /No records available/);
  const list = renderToStaticMarkup(React.createElement(RecordList, { records: [{ id: '1', name: 'Authorized Product', status: 'ACTIVE' }] }));
  assert.match(list, /sv-list-toolbar/);
  assert.match(list, /Authorized Product/);
  assert.match(list, /disabled=""[^>]*>View/);
  const detail = renderToStaticMarkup(React.createElement(RecordDetail, { title: 'Product', fields: { Code: 'PRD-01' } }));
  assert.match(detail, /sv-record-fields/);
  assert.match(detail, /PRD-01/);
  assert.doesNotMatch(detail, /Approvals|Workflows/);
});

test('server-paged record list can show all supplied rows and extra columns without bulk-selection controls', () => {
  const records = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), name: `Product ${String(i).padStart(2, '0')}`, status: 'ACTIVE', values: { price: '—' }
  }));
  const html = renderToStaticMarkup(React.createElement(RecordList, {
    records, paginate: false, showSelection: false, columns: [{ key: 'price', label: 'Selling Price' }]
  }));
  assert.match(html, /Selling Price/);
  assert.match(html, /Product 24/);
  assert.match(html, /Search loaded page/);
  assert.doesNotMatch(html, /Page 1 of|Select Product 24/);
});

test('server-filtered empty tables retain column headers without duplicate filters and loading is explicit', () => {
  const props = { records: [], paginate: false, searchable: false, showFilters: false, showSelection: false, columns: [{ key: 'price', label: 'Selling Price' }] };
  const html = renderToStaticMarkup(React.createElement(RecordList, props));
  assert.match(html, /Selling Price/);
  assert.match(html, /No records available/);
  assert.match(html, /colSpan="4"/i);
  assert.doesNotMatch(html, /Search loaded page|Filters and columns|Page 1 of/);
  const loading = renderToStaticMarkup(React.createElement(RecordList, { ...props, loading: true }));
  assert.match(loading, /Loading records/);
  assert.doesNotMatch(loading, /No records available/);
});

test('detail record tabs only expose supplied related data and history', () => {
  const basic = renderToStaticMarkup(React.createElement(RecordDetail, { title: 'Category', fields: { Code: 'CAT' } }));
  assert.doesNotMatch(basic, /sv-record-tabs|>Related<|>Activity</);
  const full = renderToStaticMarkup(React.createElement(RecordDetail, { title: 'Product', fields: { Code: 'P' }, related: React.createElement('p', null, 'Authorized related records'), history: React.createElement('p', null, 'Authorized history') }));
  assert.match(full, />Related</);
  assert.match(full, />Activity</);
});
