import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDatabasePool, withTenantScope } from '@sv/database';

const tenantDbUrl = process.env.TENANT_DATABASE_URL || process.env.DATABASE_URL;
const adminDbUrl = process.env.ADMIN_DATABASE_URL || process.env.MIGRATION_DATABASE_URL;

if (!tenantDbUrl || !adminDbUrl) {
  test('M11.2 live tests skipped without DB env', { skip: 'TENANT_DATABASE_URL and ADMIN_DATABASE_URL required' }, () => {});
} else {
  const { AccountingService } = await import('../apps/api/dist/accounting/accounting.service.js');
  const { ApprovalService } = await import('../apps/api/dist/automation/approval.service.js');
  const { AutomationEngineService } = await import('../apps/api/dist/automation/automation-engine.service.js');
  const { DynamicRecordsService } = await import('../apps/api/dist/customization/dynamic-records.service.js');
  const { DistributionService } = await import('../apps/api/dist/distribution/distribution.service.js');
  const { InventoryLocationService } = await import('../apps/api/dist/inventory/inventory-location.service.js');
  const { InventoryOperationsService } = await import('../apps/api/dist/inventory/inventory-operations.service.js');
  const { InventoryTransactionService } = await import('../apps/api/dist/inventory/inventory-transaction.service.js');
  const { MasterDataCatalogService } = await import('../apps/api/dist/master-data/master-data-catalog.service.js');
  const { PricingService } = await import('../apps/api/dist/master-data/pricing.service.js');
  const { StandardObjectAdapterService } = await import('../apps/api/dist/master-data/standard-object-adapter.service.js');
  const { PurchaseOrderService } = await import('../apps/api/dist/purchase/purchase-order.service.js');
  const { SalesDocumentService } = await import('../apps/api/dist/sales/sales-document.service.js');
  const { SalesPostingService } = await import('../apps/api/dist/sales/sales-posting.service.js');
  const { SalesSettlementService } = await import('../apps/api/dist/sales/sales-settlement.service.js');

  const adminPool = createDatabasePool({ connectionString: adminDbUrl, max: 4 });
  const tenantPool = createDatabasePool({ connectionString: tenantDbUrl, max: 4 });

  const records = new DynamicRecordsService();
  const approvals = new ApprovalService(records);
  const automation = new AutomationEngineService(records, approvals);
  const adapter = new StandardObjectAdapterService(records, automation);
  const catalog = new MasterDataCatalogService(adapter);
  const pricing = new PricingService(adapter);
  const accounting = new AccountingService();
  const invLoc = new InventoryLocationService(adapter);
  const invTx = new InventoryTransactionService(adapter, invLoc);
  const invOps = new InventoryOperationsService(adapter, invLoc, invTx);
  const purchaseOrders = new PurchaseOrderService(invLoc, catalog, adapter, approvals);
  const salesDocs = new SalesDocumentService(purchaseOrders, adapter, pricing, catalog);
  const salesPosting = new SalesPostingService(salesDocs, invTx, invOps, approvals);
  const salesSettlement = new SalesSettlementService(salesDocs, accounting);
  const distService = new DistributionService(salesDocs, salesPosting, salesSettlement, accounting);

  test('M11.2 live: GPS attendance check-in/out idempotency and tenant RLS isolation', async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const repId = randomUUID();
    const orgA = randomUUID();
    const branchA = randomUUID();

    await adminPool.query(
      `INSERT INTO sv_auth."user"(id, email, display_name, status) VALUES ($1, $2, 'M11.2 Rep', 'ACTIVE')`,
      [repId, `m112-rep-${repId.slice(0, 8)}@example.com`]
    );
    await adminPool.query(
      `INSERT INTO sv_control.tenant(id, slug, name, status) VALUES ($1, $2, 'M11.2 A', 'ACTIVE'), ($3, $4, 'M11.2 B', 'ACTIVE')`,
      [tenantA, `m112-a-${tenantA.slice(0, 8)}`, tenantB, `m112-b-${tenantB.slice(0, 8)}`]
    );
    await adminPool.query(
      `INSERT INTO sv_control.membership(tenant_id, user_id, active, role, grants) VALUES ($1, $2, true, 'OPERATOR', ARRAY['distribution.visit.read','distribution.visit.manage'])`,
      [tenantA, repId]
    );
    await adminPool.query(
      `INSERT INTO sv_data.organization(id, tenant_id, code, name, legal_name, active) VALUES ($1, $2, 'ORGA', 'Org A', 'Org A Ltd', true)`,
      [orgA, tenantA]
    );
    await adminPool.query(
      `INSERT INTO sv_data.branch(id, tenant_id, organization_id, code, name, active) VALUES ($1, $2, $3, 'BRA', 'Branch A', true)`,
      [branchA, tenantA, orgA]
    );

    const ctx = {
      tenantId: tenantA,
      userId: repId,
      role: 'OPERATOR',
      grants: ['distribution.visit.read', 'distribution.visit.manage'],
      effectivePermissions: ['distribution.visit.read', 'distribution.visit.manage'],
      licenseStatus: 'ACTIVE',
      subscriptionStatus: 'ACTIVE',
      mobileAccess: true,
      allowedOrganizations: [orgA],
      allowedBranches: [branchA],
      allowedWarehouses: []
    };

    try {
      const checkIn1 = await withTenantScope(tenantPool, { userId: repId, tenantId: tenantA }, (c) =>
        distService.checkInAttendance(c, ctx, {
          organizationId: orgA,
          branchId: branchA,
          attendanceDate: '2026-12-21',
          latitude: 28.6139,
          longitude: 77.209,
          accuracyM: 12.5,
          notes: 'Start day',
          idempotencyKey: `in-${tenantA.slice(0, 8)}`
        })
      );
      assert.equal(checkIn1.status, 'CHECKED_IN');
      assert.equal(checkIn1.replayed, false);

      // Idempotent replay returns same record
      const checkInReplay = await withTenantScope(tenantPool, { userId: repId, tenantId: tenantA }, (c) =>
        distService.checkInAttendance(c, ctx, {
          organizationId: orgA,
          branchId: branchA,
          attendanceDate: '2026-12-21',
          latitude: 28.6139,
          longitude: 77.209,
          idempotencyKey: `in-${tenantA.slice(0, 8)}`
        })
      );
      assert.equal(checkInReplay.id, checkIn1.id);
      assert.equal(checkInReplay.replayed, true);

      const checkOut1 = await withTenantScope(tenantPool, { userId: repId, tenantId: tenantA }, (c) =>
        distService.checkOutAttendance(c, ctx, {
          attendanceDate: '2026-12-21',
          latitude: 28.62,
          longitude: 77.215,
          accuracyM: 10.0,
          notes: 'End day',
          idempotencyKey: `out-${tenantA.slice(0, 8)}`
        })
      );
      assert.equal(checkOut1.status, 'CHECKED_OUT');
      assert.equal(checkOut1.replayed, false);

      // Cross-tenant RLS isolation: Tenant B sees 0 rows
      const crossRows = await withTenantScope(tenantPool, { userId: repId, tenantId: tenantB }, (c) =>
        distService.listAttendance(c, { ...ctx, tenantId: tenantB }, '2026-12-01', '2026-12-31')
      );
      assert.equal(crossRows.length, 0);
    } finally {
      await adminPool.query(`DELETE FROM sv_data.sales_rep_attendance WHERE tenant_id = $1`, [tenantA]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_data.branch WHERE tenant_id = $1`, [tenantA]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [tenantA]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.membership WHERE tenant_id = $1`, [tenantA]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_control.tenant WHERE id IN ($1, $2)`, [tenantA, tenantB]).catch(() => {});
      await adminPool.query(`DELETE FROM sv_auth."user" WHERE id = $1`, [repId]).catch(() => {});
      await adminPool.end();
      await tenantPool.end();
    }
  });
}
