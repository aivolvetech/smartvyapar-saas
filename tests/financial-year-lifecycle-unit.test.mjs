import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const controller = fs.readFileSync(new URL('../apps/api/src/organization/organization.controller.ts', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../packages/database/migrations/057_financial_year_lifecycle.sql', import.meta.url), 'utf8');
const purchase = fs.readFileSync(new URL('../apps/api/src/purchase/purchase-order.service.ts', import.meta.url), 'utf8');
const organization = fs.readFileSync(new URL('../apps/api/src/organization/organization.controller.ts', import.meta.url), 'utf8');
const apiClient = fs.readFileSync(new URL('../packages/api-client/src/index.ts', import.meta.url), 'utf8');
const setup = fs.readFileSync(new URL('../apps/client-web/src/setup/CompanyOrgSettingsPanel.tsx', import.meta.url), 'utf8');

test('financial year lifecycle exposes tenant-scoped edit, close and dependency-checked delete', () => {
  assert.match(controller, /@Patch\('financial-years\/:financialYearId'\)/);
  assert.match(controller, /@Post\('financial-years\/:financialYearId\/close'\)/);
  assert.match(controller, /@Delete\('financial-years\/:financialYearId'\)/);
  assert.match(controller, /requiredPermission: 'admin\.organization'/g);
  assert.match(controller, /purchase_document/);
  assert.match(controller, /sales_document/);
  assert.match(controller, /inventory_transaction/);
  assert.match(controller, /accounting_period/);
  assert.match(controller, /Financial year cannot be deleted because/);
});

test('financial year lifecycle prevents new date overlaps without rewriting existing rows', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION sv_data\.prevent_financial_year_overlap/);
  assert.match(migration, /daterange\(fy\.starts_on, fy\.ends_on, '\[\]'\)/);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF organization_id, starts_on, ends_on/);
  assert.match(migration, /FINANCIAL_YEAR_OVERLAP/);
});

test('purchase order validation requires one open financial year covering the purchase date', () => {
  assert.match(purchase, /status = 'OPEN'/);
  assert.match(purchase, /Select an open financial year covering the purchase date/);
  assert.match(purchase, /LIMIT 2 FOR SHARE/);
});

test('tenant structure lifecycle exposes dependency-guarded APIs and real setup actions', () => {
  for (const route of [
    "@Delete('organizations/:orgId')",
    "@Delete('branches/:branchId')",
    "@Patch('departments/:departmentId')",
    "@Delete('departments/:departmentId')",
    "@Delete('warehouses/:warehouseId')"
  ]) assert.match(organization, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(organization, /SAVEPOINT organization_delete/);
  assert.match(organization, /SAVEPOINT branch_delete/);
  assert.match(organization, /SAVEPOINT warehouse_delete/);
  for (const method of ['deleteOrganization', 'deleteBranch', 'updateDepartment', 'deleteDepartment', 'deleteWarehouse']) {
    assert.match(apiClient, new RegExp(`${method}:`));
  }
  assert.match(setup, /deleteStructureRecord/);
  assert.match(setup, /onDelete=/);
  assert.match(setup, /api\.updateDepartment/);
});
