import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseXlsxBase64 } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';
import { SalesImportService } from '../apps/api/dist/sales/sales-import.service.js';

test('Sales completion migration 060 enforces outlet_type constraint, FORCE RLS with CHECK, and least-privilege grants', () => {
  const sql = readFileSync('packages/database/migrations/061_sales_order_completion.sql', 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS outlet_type text NULL/);
  assert.match(sql, /customer_outlet_type_chk/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION sv_control\.sales_owner_grant_codes\(\)/);
  assert.match(sql, /sales\.template\.read/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_data\.sales_order_template\b/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_data\.sales_order_template_line\b/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /WITH CHECK \(/);
  assert.match(sql, /REVOKE ALL ON sv_data\.sales_order_template, sv_data\.sales_order_template_line[\s\S]*sv_platform_api/);
});

test('SalesImportService builds OOXML-safe XLSX and CSV templates with expected columns', () => {
  const svc = new SalesImportService(null, null, null, null, null);
  const xlsx = svc.buildImportTemplate('XLSX');
  assert.equal(xlsx.filename, 'sales-order-import-template.xlsx');
  const parsed = parseXlsxBase64(xlsx.base64Content);
  assert.ok(parsed.headers.includes('product_code'));
  assert.ok(parsed.headers.includes('quantity'));
  assert.ok(parsed.headers.includes('selling_rate'));
  assert.ok(parsed.headers.includes('scheme_code'));
  assert.equal(parsed.rows.length, 1);

  const csv = svc.buildImportTemplate('CSV');
  assert.equal(csv.filename, 'sales-order-import-template.csv');
  assert.match(Buffer.from(csv.base64Content, 'base64').toString('utf8'), /Product Code/);
  assert.match(Buffer.from(csv.base64Content, 'base64').toString('utf8'), /Selling Rate/);
});

test('SalesTemplateService, MasterDataPartyService, and DistributionService preserve security & contract invariants', () => {
  const tplSrc = readFileSync('apps/api/src/sales/sales-template.service.ts', 'utf8');
  assert.match(tplSrc, /assertOwnerOrAdmin/);
  assert.match(tplSrc, /formatScaledDecimal\(parseDecimalScaled\(line\.quantity, 6\), 6, 6\)/);
  assert.match(tplSrc, /canReadPrice/);
  assert.match(tplSrc, /retailerFilterOptions/);

  const partySrc = readFileSync('apps/api/src/master-data/master-data-party.service.ts', 'utf8');
  assert.match(partySrc, /distribution_route_stop/);
  assert.match(partySrc, /distribution_beat_plan/);
  assert.match(partySrc, /distribution_sales_force_assignment/);
  assert.match(partySrc, /r\.outlet_type/);

  const distSrc = readFileSync('apps/api/src/distribution/distribution.service.ts', 'utf8');
  assert.match(distSrc, /evaluateSalesOrderSchemes/);
  assert.match(distSrc, /selectedSchemeIds/);
  assert.match(distSrc, /availableSchemes/);
  assert.match(distSrc, /Scheme budget exhausted by a concurrent order/);

  const impSrc = readFileSync('apps/api/src/sales/sales-import.service.ts', 'utf8');
  assert.match(impSrc, /mutatedDatabase: false/);
  assert.match(impSrc, /sales\.price\.override/);
  assert.match(impSrc, /sales\.discount\.override/);
  assert.match(impSrc, /parseXlsxBase64/);
});
