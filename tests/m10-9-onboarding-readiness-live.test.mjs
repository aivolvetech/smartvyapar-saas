import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDatabasePool, withTenantScope } from '@sv/database';

const tenantDbUrl = process.env.TENANT_DATABASE_URL || process.env.DATABASE_URL;
const adminDbUrl = process.env.ADMIN_DATABASE_URL || process.env.MIGRATION_DATABASE_URL;

if (!tenantDbUrl || !adminDbUrl) {
  test('M10.9 live tests skipped without DB env', { skip: 'TENANT_DATABASE_URL and ADMIN_DATABASE_URL required' }, () => {});
} else {
  const { AccountingService } = await import('../apps/api/dist/accounting/accounting.service.js');
  const { FinancialEventProcessorService } = await import('../apps/api/dist/accounting/financial-event-processor.service.js');
  const { ApprovalService } = await import('../apps/api/dist/automation/approval.service.js');
  const { AutomationEngineService } = await import('../apps/api/dist/automation/automation-engine.service.js');
  const { DynamicRecordsService } = await import('../apps/api/dist/customization/dynamic-records.service.js');
  const { InventoryLocationService } = await import('../apps/api/dist/inventory/inventory-location.service.js');
  const { InventoryOperationsService } = await import('../apps/api/dist/inventory/inventory-operations.service.js');
  const { InventoryTransactionService } = await import('../apps/api/dist/inventory/inventory-transaction.service.js');
  const { MasterDataCatalogService } = await import('../apps/api/dist/master-data/master-data-catalog.service.js');
  const { MasterDataPartyService } = await import('../apps/api/dist/master-data/master-data-party.service.js');
  const { PricingService } = await import('../apps/api/dist/master-data/pricing.service.js');
  const { StandardObjectAdapterService } = await import('../apps/api/dist/master-data/standard-object-adapter.service.js');
  const { OnboardingReadinessService } = await import('../apps/api/dist/onboarding-readiness/onboarding-readiness.service.js');
  const { PurchaseOrderService } = await import('../apps/api/dist/purchase/purchase-order.service.js');
  const { SalesDocumentService } = await import('../apps/api/dist/sales/sales-document.service.js');
  const { SalesPostingService } = await import('../apps/api/dist/sales/sales-posting.service.js');
  const { createSale } = await import('../apps/api/dist/sales/sales.schemas.js');

  const adminPool = createDatabasePool({ connectionString: adminDbUrl, max: 4 });
  const tenantPool = createDatabasePool({ connectionString: tenantDbUrl, max: 4 });

  const records = new DynamicRecordsService();
  const approvals = new ApprovalService(records);
  const automation = new AutomationEngineService(records, approvals);
  const adapter = new StandardObjectAdapterService(records, automation);
  const catalog = new MasterDataCatalogService(adapter);
  const party = new MasterDataPartyService(adapter);
  const pricing = new PricingService(adapter);
  const accounting = new AccountingService();
  const eventProcessor = new FinancialEventProcessorService(accounting);
  const invLoc = new InventoryLocationService(adapter);
  const invTx = new InventoryTransactionService(adapter, invLoc);
  const invOps = new InventoryOperationsService(adapter, invLoc, invTx);
  const purchaseOrders = new PurchaseOrderService(invLoc, catalog, adapter, approvals);
  const salesDocs = new SalesDocumentService(purchaseOrders, adapter, pricing, catalog);
  const salesPosting = new SalesPostingService(salesDocs, invTx, invOps, approvals);
  const readinessSvc = new OnboardingReadinessService(catalog, party, adapter, accounting, invTx);

  test('M10.9 live: readiness evaluator, operational bootstrap, CSV dry-run/commit, opening stock, and ledger reconciliation', async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const userId = randomUUID();
    const orgId = randomUUID();
    const branchId = randomUUID();
    const warehouseId = randomUUID();
    const roleId = randomUUID();
    const fyId = randomUUID();

    // Seed isolated test tenant via admin pool
    await adminPool.query(`INSERT INTO sv_auth."user"(id, email, display_name, status) VALUES ($1, $2, 'M10.9 Owner', 'ACTIVE')`, [
      userId,
      `m10-9-${tenantId.slice(0, 8)}@example.com`
    ]);
    await adminPool.query(
      `INSERT INTO sv_control.tenant(id, slug, name, status) VALUES ($1, $2, 'M10.9 Test Tenant', 'ACTIVE'), ($3, $4, 'Other Tenant', 'ACTIVE')`,
      [tenantId, `m109-${tenantId.slice(0, 8)}`, otherTenantId, `m109-other-${otherTenantId.slice(0, 8)}`]
    );
    await adminPool.query(
      `INSERT INTO sv_data.organization(id, tenant_id, code, name, legal_name, gstin, active) VALUES ($1, $2, 'ORG1', 'Main Org', 'M10.9 Agro Pvt Ltd', '08AABCU9603R1ZM', true)`,
      [orgId, tenantId]
    );
    await adminPool.query(
      `INSERT INTO sv_data.branch(id, tenant_id, organization_id, code, name, active) VALUES ($1, $2, $3, 'BR1', 'Main Branch', true)`,
      [branchId, tenantId, orgId]
    );
    await adminPool.query(
      `INSERT INTO sv_data.warehouse(id, tenant_id, organization_id, branch_id, code, name, active) VALUES ($1, $2, $3, $4, 'WH1', 'Main Warehouse', true)`,
      [warehouseId, tenantId, orgId, branchId]
    );
    await adminPool.query(
      `INSERT INTO sv_data.role(id, tenant_id, code, name) VALUES ($1, $2, 'OWNER', 'Owner')`,
      [roleId, tenantId]
    );
    await adminPool.query(
      `INSERT INTO sv_control.membership(tenant_id, user_id, active, role) VALUES ($1, $2, true, 'OWNER')`,
      [tenantId, userId]
    );
    await adminPool.query(
      `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
       SELECT $1, code, true FROM sv_control.feature_catalog
       ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
      [tenantId]
    );
    const featureRows = await adminPool.query(`SELECT code FROM sv_control.feature_catalog`);
    await adminPool.query(
      `INSERT INTO sv_data.company_profile(tenant_id, legal_name) VALUES ($1, 'M10.9 Agro Pvt Ltd')`,
      [tenantId]
    );
    await adminPool.query(
      `INSERT INTO sv_data.financial_year(id, tenant_id, organization_id, code, starts_on, ends_on, status)
       VALUES ($1, $2, $3, 'FY26-27', '2026-04-01', '2027-03-31', 'OPEN')`,
      [fyId, tenantId, orgId]
    );

    const ctx = {
      tenantId,
      userId,
      role: 'OWNER',
      grants: ['*'],
      effectivePermissions: ['*'],
      licenseStatus: 'ACTIVE',
      subscriptionStatus: 'ACTIVE',
      licenseTypeId: randomUUID(),
      licenseTypeCode: 'FULL_BUSINESS_USER',
      isReadOnly: false,
      allowedModules: featureRows.rows.map((r) => r.code),
      allowedOrganizations: [orgId],
      allowedBranches: [branchId],
      allowedWarehouses: [warehouseId]
    };

    try {
      await withTenantScope(tenantPool, userId, tenantId, async (client) => {
        // 1. Initial readiness should show missing accounting book, UOMs, tax rates, products
        const before = await readinessSvc.evaluateReadiness(client, ctx, orgId);
        assert.equal(before.overallReady, false);

        // 2. Operational bootstrap + idempotent replay
        const boot1 = await readinessSvc.bootstrapOperationalDefaults(client, ctx, {
          organizationId: orgId,
          idempotencyKey: `boot-${tenantId}`
        });
        assert.equal(boot1.replayed, false);
        assert.equal(boot1.results.accounting.initialized, true);

        const boot2 = await readinessSvc.bootstrapOperationalDefaults(client, ctx, {
          organizationId: orgId,
          idempotencyKey: `boot-${tenantId}`
        });
        assert.equal(boot2.replayed, true);

        // 3. Dry-run VALIDATE product CSV must not persist rows
        const prodCsv = [
          'product_code,name,hsn_sac_code,base_uom_code,tax_rate_code,purchase_price,selling_price,mrp',
          'PRD-A1,Wheat Flour 10kg,10063020,PCS,GST_5,300.00,350.00,380.00'
        ].join('\n');
        const dryProd = await readinessSvc.importMasterDataCsv(client, ctx, {
          entity: 'PRODUCT',
          mode: 'VALIDATE',
          csvText: prodCsv,
          defaultOrganizationId: orgId,
          defaultBranchId: branchId
        });
        assert.equal(dryProd.validCount, 1, JSON.stringify(dryProd.errors));
        assert.equal(dryProd.errorCount, 0);
        assert.equal(dryProd.createdIds.length, 0);

        const prodCountAfterDry = await client.query(
          `SELECT count(*)::int AS cnt FROM sv_data.product WHERE tenant_id = $1`,
          [tenantId]
        );
        assert.equal(prodCountAfterDry.rows[0].cnt, 0);

        // 4. COMMIT product, customer, supplier CSV + idempotent replay
        const commitProd = await readinessSvc.importMasterDataCsv(client, ctx, {
          entity: 'PRODUCT',
          mode: 'COMMIT',
          csvText: prodCsv,
          idempotencyKey: `prod-${tenantId}`,
          defaultOrganizationId: orgId,
          defaultBranchId: branchId
        });
        assert.equal(commitProd.createdIds.length, 1);
        assert.equal(commitProd.replayed, false);

        const replayProd = await readinessSvc.importMasterDataCsv(client, ctx, {
          entity: 'PRODUCT',
          mode: 'COMMIT',
          csvText: prodCsv,
          idempotencyKey: `prod-${tenantId}`,
          defaultOrganizationId: orgId,
          defaultBranchId: branchId
        });
        assert.equal(replayProd.replayed, true);

        // Partial failure in COMMIT must abort atomically
        const badProdCsv = [
          'product_code,name,base_uom_code,purchase_price,selling_price',
          'PRD-OK,Good Item,PCS,10,12',
          'PRD-BAD,Bad UOM Item,NO_SUCH_UOM,10,12'
        ].join('\n');
        await assert.rejects(
          () =>
            readinessSvc.importMasterDataCsv(client, ctx, {
              entity: 'PRODUCT',
              mode: 'COMMIT',
              csvText: badProdCsv,
              idempotencyKey: `prod-bad-${tenantId}`
            }),
          /aborted/
        );
        const prdOkRows = await client.query(
          `SELECT id FROM sv_data.product WHERE tenant_id = $1 AND product_code = 'PRD-OK'`,
          [tenantId]
        );
        assert.equal(prdOkRows.rows.length, 0);

        await readinessSvc.importMasterDataCsv(client, ctx, {
          entity: 'CUSTOMER',
          mode: 'COMMIT',
          csvText: 'customer_code,name,customer_type,credit_limit\nCUST-1,Retail Mart,RETAILER,10000.00',
          idempotencyKey: `cust-${tenantId}`,
          defaultOrganizationId: orgId,
          defaultBranchId: branchId
        });
        await readinessSvc.importMasterDataCsv(client, ctx, {
          entity: 'SUPPLIER',
          mode: 'COMMIT',
          csvText: 'supplier_code,name\nSUP-1,National Mills',
          idempotencyKey: `sup-${tenantId}`,
          defaultOrganizationId: orgId,
          defaultBranchId: branchId
        });

        // 5. Opening stock dry-run + COMMIT + idempotency + ledger reconciliation
        const openCsv = 'product_code,uom_code,quantity,unit_cost\nPRD-A1,PCS,25,300.00';
        const dryOpen = await readinessSvc.importOpeningStockCsv(client, ctx, {
          mode: 'VALIDATE',
          csvText: openCsv,
          warehouseId,
          organizationId: orgId,
          branchId,
          financialYearId: fyId,
          effectiveDate: '2026-04-01'
        });
        assert.equal(dryOpen.validCount, 1, JSON.stringify(dryOpen.errors));
        assert.equal(dryOpen.transactionId, null);

        const commitOpen = await readinessSvc.importOpeningStockCsv(client, ctx, {
          mode: 'COMMIT',
          csvText: openCsv,
          warehouseId,
          organizationId: orgId,
          branchId,
          financialYearId: fyId,
          effectiveDate: '2026-04-01',
          idempotencyKey: `open-${tenantId}`
        });
        assert.ok(commitOpen.transactionId);
        assert.equal(commitOpen.replayed, false);

        const replayOpen = await readinessSvc.importOpeningStockCsv(client, ctx, {
          mode: 'COMMIT',
          csvText: openCsv,
          warehouseId,
          organizationId: orgId,
          branchId,
          financialYearId: fyId,
          effectiveDate: '2026-04-01',
          idempotencyKey: `open-${tenantId}`
        });
        assert.equal(replayOpen.replayed, true);
        assert.equal(replayOpen.transactionId, commitOpen.transactionId);

        // Verify inventory_balance matches stock_ledger exactly
        const recon = await client.query(
          `SELECT count(*)::int AS diff_count
           FROM sv_data.inventory_balance b
           LEFT JOIN sv_data.stock_ledger l
             ON l.tenant_id = b.tenant_id AND l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id
           WHERE b.tenant_id = $1
           GROUP BY b.tenant_id, b.product_id, b.warehouse_id, b.on_hand_qty
           HAVING b.on_hand_qty <> coalesce(sum(l.quantity_delta), 0)`,
          [tenantId]
        );
        assert.equal(recon.rows.length, 0);

        // 6. Final readiness should now be overallReady = true (100%)
        const after = await readinessSvc.evaluateReadiness(client, ctx, orgId);
        assert.equal(after.overallReady, true);
        assert.equal(after.completionPercent, 100);

        // 7. Security: out-of-scope org/warehouse and idempotency key mismatch must fail closed
        const foreignId = randomUUID();
        await assert.rejects(
          () => readinessSvc.evaluateReadiness(client, ctx, foreignId),
          /outside your authorized scope/
        );
        await assert.rejects(
          () =>
            readinessSvc.bootstrapOperationalDefaults(client, ctx, {
              organizationId: foreignId
            }),
          /outside your authorized scope/
        );
        await assert.rejects(
          () =>
            readinessSvc.importOpeningStockCsv(client, ctx, {
              mode: 'VALIDATE',
              csvText: openCsv,
              warehouseId: foreignId,
              effectiveDate: '2026-04-01'
            }),
          /outside your authorized scope/
        );
        await assert.rejects(
          () =>
            readinessSvc.importMasterDataCsv(client, ctx, {
              entity: 'PRODUCT',
              mode: 'COMMIT',
              csvText: prodCsv + '\nPRD-A2,Other,PCS,GST_5,10,12,15',
              idempotencyKey: `prod-${tenantId}`
            }),
          /Idempotency key reused with different request payload/
        );

        // 8. Full E2E business workflow: Sales Invoice -> Inventory Issue -> Accounting Verification
        const prodId = commitProd.createdIds[0];
        const custRow = await client.query(`SELECT id FROM sv_data.customer WHERE tenant_id = $1 LIMIT 1`, [tenantId]);
        const uomRow = await client.query(
          `SELECT id FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND code = 'PCS' LIMIT 1`,
          [tenantId]
        );
        const { idempotencyKey: _saleIdemKey, ...salePayload } = createSale.parse({
          idempotencyKey: `sale-create-${tenantId}`,
          organizationId: orgId,
          branchId,
          warehouseId,
          customerId: custRow.rows[0].id,
          documentDate: '2026-04-02',
          placeOfSupply: '08',
          source: 'MANUAL',
          lines: [
            {
              productId: prodId,
              uomId: uomRow.rows[0].id,
              quantity: '5',
              unitPrice: '350.00'
            }
          ]
        });
        void _saleIdemKey;
        const preparedSale = await salesDocs.prepare(client, ctx, salePayload, 'INVOICE');
        const createdInvoice = await salesDocs.insert(client, ctx, 'INVOICE', salePayload, preparedSale);
        await salesPosting.post(client, ctx, createdInvoice.id, {
          version: createdInvoice.version,
          payments: [{ method: 'CASH', amount: createdInvoice.total }]
        });

        // Verify inventory balance reduced from 25 -> 20 and reconciles with stock_ledger
        const balAfterSale = await client.query(
          `SELECT on_hand_qty::numeric::float8 AS qty FROM sv_data.inventory_balance WHERE tenant_id = $1 AND product_id = $2`,
          [tenantId, prodId]
        );
        assert.equal(balAfterSale.rows[0].qty, 20);

        // Process pending financial events and verify balanced Trial Balance
        await eventProcessor.processPending(client, ctx, 50, createdInvoice.id);
        const tb = await accounting.trialBalance(client, ctx, boot1.results.accounting.bookId);
        const totalDebit = tb.reduce((s, r) => s + Number(r.debit ?? 0), 0);
        const totalCredit = tb.reduce((s, r) => s + Number(r.credit ?? 0), 0);
        assert.ok(totalDebit > 0, 'Expected non-zero trial balance debits after sales posting');
        assert.equal(totalDebit.toFixed(4), totalCredit.toFixed(4));
      });

      // 9. Cross-tenant RLS isolation check
      await withTenantScope(tenantPool, userId, otherTenantId, async (otherClient) => {
        const leakedProducts = await otherClient.query(`SELECT id FROM sv_data.product`);
        assert.equal(leakedProducts.rows.length, 0);
        const leakedBalances = await otherClient.query(`SELECT id FROM sv_data.inventory_balance`);
        assert.equal(leakedBalances.rows.length, 0);
      });
    } finally {
      await adminPool.end();
      await tenantPool.end();
    }
  });
}
