import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { listOrderedMigrations } from '../scripts/db-migrate.mjs';

const migrationPath = 'packages/database/migrations/041_m10_6_distribution_management.sql';
const integrationMigrationPath = 'packages/database/migrations/042_m10_6_distribution_domain_integrations.sql';
const servicePath = 'apps/api/src/distribution/distribution.service.ts';
const controllerPath = 'apps/api/src/distribution/distribution.controller.ts';

test('M10.6 migration is additive and follows the accounting baseline', () => {
  const names = listOrderedMigrations().map((migration) => migration.file);
  assert.ok(names.includes('040_m10_5_1_accounting_integrity_closure.sql'));
  assert.equal(names.indexOf('042_m10_6_distribution_domain_integrations.sql'), names.indexOf('041_m10_6_distribution_management.sql') + 1);
  assert.equal(names.filter((name) => name === '041_m10_6_distribution_management.sql').length, 1);
  assert.equal(names.filter((name) => name === '042_m10_6_distribution_domain_integrations.sql').length, 1);
});

test('distribution migration defines scoped tables, permissions and forced RLS', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  for (const table of ['distribution_territory', 'distribution_route', 'distribution_route_stop', 'distribution_order', 'distribution_order_line', 'distribution_collection']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS sv_data\\.${table}`));
  }
  assert.match(sql, /distribution_management/);
  assert.match(sql, /distribution\.read/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY distribution_scope_/);
});

test('distribution service uses exact decimal arithmetic and validates business scope', () => {
  const source = fs.readFileSync(servicePath, 'utf8');
  assert.match(source, /BigInt/);
  assert.match(source, /scaled\([^\n]+, 4\)/);
  assert.match(source, /scaled\([^\n]+, 6\)/);
  assert.match(source, /assertOrgBranch/);
  assert.match(source, /assertWarehouse/);
  assert.match(source, /RETAILER/);
  assert.match(source, /DISPATCH_READY/);
  assert.match(source, /allowedOrganizations/);
  assert.match(source, /Retailer is outside the order organization or branch/);
  assert.match(source, /Distributor is outside the collection organization or branch/);
});

test('distribution controller requires centralized authorization for every operation', () => {
  const source = fs.readFileSync(controllerPath, 'utf8');
  assert.match(source, /verifyRequest/);
  assert.match(source, /verifyTenantContext/);
  assert.match(source, /COMMERCIAL_MODULE/);
  assert.match(source, /distribution_management/);
  assert.match(source, /distribution\.(read|territory\.manage|route\.manage|order\.create|collection\.create)/);
});

test('collections are immutable except for authorized reversals with an audit reason', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /guard_distribution_collection/);
  assert.match(sql, /reversal_reason/);
  assert.match(sql, /DISTRIBUTION_COLLECTION_IMMUTABLE/);
  assert.match(sql, /status = 'REVERSED'/);
});

test('distribution orders protect approved totals and lines at the database boundary', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /guard_distribution_order/);
  assert.match(sql, /DISTRIBUTION_ORDER_IMMUTABLE/);
  assert.match(sql, /DISTRIBUTION_ORDER_INVALID_STATUS_TRANSITION/);
  assert.match(sql, /guard_distribution_order_line/);
  assert.match(sql, /DISTRIBUTION_ORDER_LINES_IMMUTABLE/);
});

test('distribution integration migration links authoritative sales and accounting records', () => {
  const sql = fs.readFileSync(integrationMigrationPath, 'utf8');
  assert.match(sql, /delivery_document_id/);
  assert.match(sql, /invoice_document_id/);
  assert.match(sql, /accounting_voucher_id/);
  assert.match(sql, /DISTRIBUTION_COLLECTION_REQUIRES_POSTED_VOUCHER/);
  assert.match(sql, /DISTRIBUTION_ORDER_REQUIRES_POSTED_SALES_DOCUMENTS/);
});

test('distribution service delegates posting, reservation, invoice, return and voucher lifecycle to domain services', () => {
  const source = fs.readFileSync(servicePath, 'utf8');
  for (const token of ['salesDocs.prepare', 'salesPosting.reserve', 'salesPosting.derive', 'salesPosting.post', 'accounting.createVoucher', 'accounting.postVoucher', 'accounting.reverseVoucher']) assert.match(source, new RegExp(token.replace('.', '\\.')));
});

test('distribution source explicitly injects domain services for tsx and CI runtime parity', () => {
  const distribution = fs.readFileSync(servicePath, 'utf8');
  const financialEvents = fs.readFileSync('apps/api/src/accounting/financial-event-processor.service.ts', 'utf8');
  assert.match(distribution, /@Inject\(SalesDocumentService\)/);
  assert.match(distribution, /@Inject\(FinancialEventProcessorService\)/);
  assert.match(financialEvents, /@Inject\(AccountingService\)/);
});

test('primary-channel schemes are additive, DB-constrained, and wired into Sales quotes, orders, and cancellations', () => {
  const names = listOrderedMigrations().map((migration) => migration.file);
  assert.equal(names.indexOf('050_m10_6_1_primary_channel_schemes.sql'), names.indexOf('049_m10_6_1_replenishment.sql') + 1);
  const sql = fs.readFileSync('packages/database/migrations/050_m10_6_1_primary_channel_schemes.sql', 'utf8');
  assert.match(sql, /distribution_applied_scheme_sales_doc_fk/);
  assert.match(sql, /distribution_applied_scheme_target_chk/);
  assert.match(sql, /distribution_scheme_budget_event_sales_doc_fk/);
  assert.match(sql, /distribution_scheme_budget_event_target_chk/);
  const distSource = fs.readFileSync(servicePath, 'utf8');
  assert.match(distSource, /channel IN \('PRIMARY','BOTH'\)/);
  assert.match(distSource, /AND retailer_id IS NULL/);
  assert.match(distSource, /evaluatePrimarySchemes/);
  assert.match(distSource, /recordPrimarySchemes/);
  assert.match(distSource, /releasePrimarySchemesForSalesDocument/);
  const salesCtrl = fs.readFileSync('apps/api/src/sales/sales.controller.ts', 'utf8');
  assert.match(salesCtrl, /@Inject\(DistributionService\)/);
  assert.match(salesCtrl, /evaluatePrimarySchemes/);
  assert.match(salesCtrl, /recordPrimarySchemes/);
  assert.match(salesCtrl, /releasePrimarySchemesForSalesDocument/);
  const reportSource = fs.readFileSync('apps/api/src/distribution/distribution-report.service.ts', 'utf8');
  assert.match(reportSource, /LEFT JOIN sv_data\.sales_document sd ON sd\.tenant_id=a\.tenant_id AND sd\.id=a\.sales_document_id/);
});
