import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

test(
  'M11.3.1 ALL 66 Actions Individual Live PostgreSQL 18 Acceptance & Authorization Matrix',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 300_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth);
      const today = new Date().toISOString().slice(0, 10);

      // Ensure generous plan/tenant quotas for org/branch/warehouse/user actions in test
      await admin.query(
        `UPDATE sv_control.subscription_plan SET max_seats=500, max_organizations=20, max_branches=20, max_warehouses=20`
      );
      await admin.query(
        `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
         VALUES ($1, 'active_users', 1, 500), ($1, 'organizations', 1, 20), ($1, 'branches', 1, 20), ($1, 'warehouses', 2, 20)
         ON CONFLICT (tenant_id, metric_code) DO UPDATE SET limit_value = EXCLUDED.limit_value`,
        [f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         SELECT $1, code, true FROM sv_control.feature_catalog
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );
      await admin.query(
        `INSERT INTO sv_control.ai_tenant_config
           (tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled, provider_mode, max_workflow_steps, daily_action_limit)
         VALUES ($1, true, true, true, true, 'DETERMINISTIC', 10, 500)
         ON CONFLICT (tenant_id) DO UPDATE SET
           ai_enabled=true, bi_enabled=true, action_agent_enabled=true, multi_step_workflow_enabled=true, max_workflow_steps=10, daily_action_limit=500`,
        [f.tenant]
      );
      // Grant full permissions to owner + approver
      const allPerms = await admin.query(`SELECT code FROM sv_control.permission`);
      const permCodes = allPerms.rows.map((r) => r.code);
      await admin.query(
        `UPDATE sv_control.membership SET grants = $2::text[] WHERE tenant_id = $1 AND user_id = ANY($3::uuid[])`,
        [f.tenant, permCodes, [f.owner.id, f.approver.id]]
      );

      // Create an unprivileged member in Tenant A to verify RBAC denial on protected AI actions
      const restrictedUser = await createBaUserWithSession(
        auth,
        admin,
        baseUrl,
        origin,
        `m66-restricted-${randomUUID().slice(0, 6)}@test.invalid`,
        'Restricted!12345'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OPERATOR', true, ARRAY['core.context.read']::text[])`,
        [f.tenant, restrictedUser.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3 FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, restrictedUser.id, f.owner.id]
      );

      const postAi = async (path, body, actor = f.owner) => {
        const res = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: actor.cookie, origin },
          body: JSON.stringify(body)
        });
        const json = await res.json().catch(() => ({}));
        return { status: res.status, json };
      };

      const executedActions = new Set();
      const runAction = async (actionId, rawInput, actor = f.owner) => {
        const prev = await postAi(
          '/actions/preview',
          {
            actionId,
            organizationId: f.organization,
            branchId: f.branch,
            warehouseId: f.warehouse,
            rawInput
          },
          actor
        );
        assert.equal(
          prev.status,
          201,
          `Preview failed for ${actionId}: ${prev.status} ${JSON.stringify(prev.json)}`
        );
        assert.equal(
          prev.json.plan.status,
          'CONFIRMATION_REQUIRED',
          `Plan status not CONFIRMATION_REQUIRED for ${actionId}: ${JSON.stringify(prev.json)}`
        );
        const exec = await postAi(
          `/actions/${prev.json.plan.id}/confirm`,
          {
            confirmationToken: prev.json.plan.confirmationToken,
            payloadHash: prev.json.plan.payloadHash,
            organizationId: f.organization,
            branchId: f.branch,
            warehouseId: f.warehouse
          },
          actor
        );
        assert.equal(
          exec.status,
          201,
          `Confirm failed for ${actionId}: ${exec.status} ${JSON.stringify(exec.json)}`
        );
        assert.equal(
          exec.json.status,
          'SUCCEEDED',
          `Execution not SUCCEEDED for ${actionId}: ${JSON.stringify(exec.json)}`
        );
        executedActions.add(actionId);
        return { plan: prev.json.plan, result: exec.json.result.data };
      };

      // Verify capabilities list returns all 68 registered actions (66 M11.3.1 + 2 Vyapar AI 2.0 clone/restore)
      const capRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/capabilities`, {
        headers: { cookie: f.owner.cookie, origin }
      });
      assert.equal(capRes.status, 200);
      const capJson = await capRes.json();
      assert.ok(capJson.capabilities.length >= 68, `Expected >= 68 actions, got ${capJson.capabilities.length}`);

      // Negative Security Checks: unauthorized user (403) & outsider cross-tenant (403)
      const unauthDenied = await postAi(
        '/actions/preview',
        { actionId: 'master_data.create_product', rawInput: { name: 'Denied' } },
        restrictedUser
      );
      assert.equal(unauthDenied.status, 403);
      const crossTenantDenied = await postAi(
        '/actions/preview',
        { actionId: 'master_data.create_product', rawInput: { name: 'Outsider' } },
        f.outsider
      );
      assert.equal(crossTenantDenied.status, 403);

      // ======================== 1-14: MASTER DATA ========================
      const cat = await runAction('master_data.create_category', { name: 'All66 Beverages', code: 'BEV66' });
      const disposableCat = await runAction('master_data.create_category', { name: 'Temp Delete Cat', code: 'TMPDEL' });
      const brand = await runAction('master_data.create_brand', { name: 'All66 Brand', code: 'BR66' });
      const uomRes = await runAction('master_data.create_uom', { code: 'BOX', name: 'Box' });
      const taxRes = await runAction('master_data.create_tax_rate', { taxCode: 'GST5', name: 'GST 5%', ratePercent: '5' });
      await runAction('master_data.create_price_book', { code: 'PB66', name: 'All66 Wholesale PB', bookType: 'WHOLESALE' });
      const prod1 = await runAction('master_data.create_product', {
        productCode: 'ALL66-P1',
        name: 'All66 Item 1',
        baseUomId: f.uom,
        sellingPrice: '150.00',
        purchasePrice: '100.00'
      });
      const prod2 = await runAction('master_data.create_product', {
        productCode: 'ALL66-P2',
        name: 'All66 Disposable Item',
        baseUomId: f.uom,
        sellingPrice: '50.00',
        purchasePrice: '30.00'
      });
      await runAction('master_data.update_product', { productRef: prod1.result.productId, name: 'All66 Item 1 Updated', sellingPrice: '150.00' });
      await runAction('master_data.toggle_product_status', { productRef: prod2.result.productId, archived: true });
      await runAction('master_data.delete_unused_record', {
        entityType: 'CATEGORY',
        recordId: disposableCat.result.categoryId,
        reason: 'Cleanup unused test category'
      });
      const cust1 = await runAction('master_data.create_customer', {
        customerCode: 'ALL66-C1',
        name: 'All66 Customer 1',
        customerType: 'RETAILER',
        creditLimit: '500000'
      });
      await runAction('master_data.update_customer', { customerRef: cust1.result.customerId, name: 'All66 Customer 1 Renamed' });
      await runAction('master_data.add_customer_address', {
        customerId: cust1.result.customerId,
        line1: '101 MG Road',
        city: 'Gwalior',
        state: 'Madhya Pradesh',
        stateCode: '23',
        postalCode: '474001'
      });
      const sup1 = await runAction('master_data.create_supplier', {
        supplierCode: 'ALL66-S1',
        name: 'All66 Supplier 1'
      });
      await runAction('master_data.update_supplier', { supplierRef: sup1.result.supplierId, paymentTermsDays: 45 });
      assert.ok(cat.result.categoryId && brand.result.brandId && uomRes.result.uomId && taxRes.result.taxRateId);

      // Replay protection verification on preview confirmation token
      const replayCheck = await postAi(
        `/actions/${cat.plan.id}/confirm`,
        {
          confirmationToken: cat.plan.confirmationToken,
          payloadHash: cat.plan.payloadHash,
          organizationId: f.organization
        },
        f.owner
      );
      assert.equal(replayCheck.status, 409);

      // ======================== 15-21: ORGANIZATION & ADMIN ========================
      await runAction('organization.create_organization', { code: 'ORG66', name: 'All66 Org 2', legalName: 'All66 Org 2 Pvt Ltd' });
      await runAction('organization.create_branch', { organizationId: f.organization, code: 'BR66', name: 'All66 Branch 2' });
      await runAction('organization.create_warehouse', { organizationId: f.organization, branchId: f.branch, code: 'WH66', name: 'All66 Warehouse 2' });
      await runAction('organization.create_financial_year', { organizationId: f.organization, code: 'FY27-28', startsOn: '2027-04-01', endsOn: '2028-03-31', setActive: false });
      await runAction('organization.invite_user', { email: `invite66-${randomUUID().slice(0, 6)}@test.invalid`, recipientName: 'Invited Exec', role: 'OPERATOR' });
      await runAction('organization.toggle_user_status', { targetUserId: restrictedUser.id, active: false, reason: 'QA deactivate check' });
      await runAction('organization.toggle_user_status', { targetUserId: restrictedUser.id, active: true, reason: 'QA reactivate check' });
      await runAction('organization.assign_user_scope', { targetUserId: restrictedUser.id, organizationId: f.organization, branchId: f.branch, warehouseId: f.warehouse });

      // ======================== 22-23: SMART IMPORT ========================
      await runAction('data_import.csv_import', {
        entity: 'CUSTOMER',
        csvText: 'customer_code,name,customer_type\nCSVCUST1,CSV Customer One,RETAILER',
        mode: 'COMMIT'
      });
      await runAction('data_import.smart_import', {
        entity: 'CATEGORY',
        sourceFormat: 'CSV',
        csvText: 'code,name,description\nSMTCAT1,Smart Category One,Imported via smart_import',
        duplicatePolicy: 'CREATE_ONLY'
      });

      // ======================== 24-26: CUSTOM OBJECTS (CREATE, UPDATE, ARCHIVE) ========================
      const coApi = `visit66_${randomUUID().slice(0, 6)}_c`;
      const coId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.custom_object_definition
           (id, tenant_id, api_name, singular_label, plural_label, is_standard, status, active, created_by, updated_by)
         VALUES ($1,$2,$3,'All66 Visit','All66 Visits',false,'PUBLISHED',true,$4,$4)`,
        [coId, f.tenant, coApi, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.custom_object_permission
           (tenant_id, object_id, profile_id, can_read, can_create, can_update, can_delete)
         SELECT $1, $2, uaa.profile_id, true, true, true, true
         FROM sv_data.user_access_assignment uaa WHERE uaa.tenant_id = $1 AND uaa.user_id = $3 AND uaa.profile_id IS NOT NULL
         ON CONFLICT DO NOTHING`,
        [f.tenant, coId, f.owner.id]
      );
      const coCreate = await runAction('custom_object.create_record', { objectApiName: coApi, name: 'CO Rec 1', data: {} });
      const coUpdate = await runAction('custom_object.update_record', {
        objectApiName: coApi,
        recordId: coCreate.result.recordId,
        version: coCreate.result.version,
        name: 'CO Rec 1 Updated',
        data: {}
      });
      assert.ok(coUpdate.result.recordId);
      await runAction('custom_object.archive_record', {
        objectApiName: coApi,
        recordId: coCreate.result.recordId,
        restore: false
      });

      // ======================== 27-32: ACCOUNTING ========================
      const initAcct = await runAction('accounting.initialize_books', { organizationId: f.organization });
      const bookId = initAcct.result.book.id;
      const acctRows = (await admin.query(`SELECT id, code FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2`, [f.tenant, bookId])).rows;
      const acctByCode = (c) => acctRows.find((r) => r.code === c)?.id;
      const periodRow = (await admin.query(`SELECT id FROM sv_data.accounting_period WHERE tenant_id=$1 AND book_id=$2 AND status='OPEN' LIMIT 1`, [f.tenant, bookId])).rows[0];
      await runAction('accounting.create_bank_account', {
        bookId,
        organizationId: f.organization,
        accountId: acctByCode('1010') ?? acctByCode('1000'),
        bankName: 'HDFC All66 Bank',
        accountNumberLast4: '4321',
        ifscCode: 'HDFC0001234'
      });
      const jr = await runAction('accounting.create_and_post_journal', {
        bookId,
        organizationId: f.organization,
        branchId: f.branch,
        periodId: periodRow.id,
        entryDate: today,
        narration: 'All66 Balanced Journal',
        postImmediately: true,
        lines: [
          { accountId: acctByCode('5000'), debit: '1000.00' },
          { accountId: acctByCode('4000'), credit: '1000.00' }
        ]
      });
      await runAction('accounting.create_voucher', {
        bookId,
        organizationId: f.organization,
        branchId: f.branch,
        periodId: periodRow.id,
        voucherType: 'EXPENSE',
        voucherDate: today,
        narration: 'All66 Expense Voucher',
        approveAndPost: false,
        lines: [
          { accountId: acctByCode('5100') ?? acctByCode('5000'), debit: '200.00' },
          { accountId: acctByCode('1000'), credit: '200.00' }
        ]
      });
      await runAction('accounting.reverse_journal', {
        journalId: jr.result.journalId,
        reason: 'QA reversal test'
      });
      await runAction('accounting.control_period', { periodId: periodRow.id, action: 'SOFT_CLOSE', reason: 'Month-end close check' });
      await runAction('accounting.control_period', { periodId: periodRow.id, action: 'REOPEN', reason: 'Reopen for business tests' });

      // ======================== 33-41: INVENTORY ========================
      await runAction('inventory.create_opening_stock', { productId: f.product, quantity: '200', unitCost: '100', reason: 'All66 opening' });
      const gri = await runAction('inventory.create_goods_receipt_or_issue', {
        transactionType: 'GOODS_RECEIPT',
        productId: f.product,
        quantity: '25',
        unitCost: '100',
        effectiveDate: today,
        reason: 'All66 GR'
      });
      await runAction('inventory.reverse_transaction', { transactionId: gri.result.transactionId, reason: 'Reverse test GR' });
      await runAction('inventory.create_adjustment', { productId: f.product, quantity: '5', unitCost: '100', direction: 1, reason: 'All66 adj' });
      const balBeforeRsv = (
        await admin.query(
          `SELECT coalesce(sum(on_hand_qty),0)::text AS on_hand, coalesce(sum(reserved_qty),0)::text AS reserved
           FROM sv_data.inventory_balance WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3`,
          [f.tenant, f.warehouse, f.product]
        )
      ).rows[0];
      const rsv = await runAction('inventory.create_reservation', { productId: f.product, quantity: '10', warehouseId: f.warehouse });
      const balDuringRsv = (
        await admin.query(
          `SELECT coalesce(sum(on_hand_qty),0)::text AS on_hand, coalesce(sum(reserved_qty),0)::text AS reserved
           FROM sv_data.inventory_balance WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3`,
          [f.tenant, f.warehouse, f.product]
        )
      ).rows[0];
      assert.equal(Number(balDuringRsv.reserved), Number(balBeforeRsv.reserved) + 10);
      assert.equal(balDuringRsv.on_hand, balBeforeRsv.on_hand);
      await runAction('inventory.release_reservation', { reservationId: rsv.result.reservationId, reason: 'Release test reservation' });
      const balAfterRelease = (
        await admin.query(
          `SELECT coalesce(sum(on_hand_qty),0)::text AS on_hand, coalesce(sum(reserved_qty),0)::text AS reserved
           FROM sv_data.inventory_balance WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3`,
          [f.tenant, f.warehouse, f.product]
        )
      ).rows[0];
      assert.equal(balAfterRelease.reserved, balBeforeRsv.reserved);
      assert.equal(balAfterRelease.on_hand, balBeforeRsv.on_hand);
      const rsvRow = (
        await admin.query(`SELECT status, remaining_qty::text FROM sv_data.stock_reservation WHERE tenant_id=$1 AND id=$2`, [f.tenant, rsv.result.reservationId])
      ).rows[0];
      assert.equal(rsvRow.status, 'RELEASED');
      assert.equal(Number(rsvRow.remaining_qty), 0);
      const trf = await runAction('inventory.create_transfer', {
        productId: f.product,
        quantity: '10',
        sourceWarehouseId: f.warehouse,
        destWarehouseId: f.secondWarehouse
      });
      await runAction('inventory.transition_transfer', { transferId: trf.result.transferId, action: 'APPROVE' });
      await runAction('inventory.create_stock_count', { warehouseId: f.warehouse, countDate: today, notes: 'All66 cycle count' });

      // ======================== 42-49: PURCHASE ========================
      const po1 = await runAction('purchase.create_order', {
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '20', unitPrice: '100' }]
      });
      await runAction('purchase.update_draft_order', {
        orderId: po1.result.orderId,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '20', unitPrice: '100' }]
      });
      await runAction('purchase.transition_order', { orderId: po1.result.orderId, action: 'SUBMIT' });
      await runAction('purchase.transition_order', { orderId: po1.result.orderId, action: 'APPROVE' }, f.approver);
      await runAction('purchase.transition_order', { orderId: po1.result.orderId, action: 'CONFIRM' });
      const grn1 = await runAction('purchase.receive_goods', { orderId: po1.result.orderId, documentDate: today, reference: 'ALL66-GRN1' });
      const pinv1 = await runAction('purchase.create_invoice', { orderId: po1.result.orderId, receiptId: grn1.result.receiptId, documentDate: today, reference: 'ALL66-PINV1', draft: false });
      const pret1 = await runAction('purchase.create_return', {
        receiptId: grn1.result.receiptId,
        invoiceId: pinv1.result.invoiceId,
        documentDate: today,
        lines: [{ productRef: f.product, quantity: '2' }]
      });
      await runAction('purchase.create_debit_note', { returnId: pret1.result.returnId, documentDate: today, reference: 'ALL66-PDN1' });

      // Separate PO/Receipt for purchase.reverse_document
      const poRev = await runAction('purchase.create_order', {
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '5', unitPrice: '100' }]
      });
      await runAction('purchase.transition_order', { orderId: poRev.result.orderId, action: 'SUBMIT' });
      await runAction('purchase.transition_order', { orderId: poRev.result.orderId, action: 'APPROVE' }, f.approver);
      await runAction('purchase.transition_order', { orderId: poRev.result.orderId, action: 'CONFIRM' });
      const grnRev = await runAction('purchase.receive_goods', { orderId: poRev.result.orderId, documentDate: today, reference: 'ALL66-GRN-REV' });
      await runAction('purchase.reverse_document', { kind: 'RECEIPT', documentId: grnRev.result.receiptId, reason: 'QA purchase reversal' });

      // ======================== 50-59: SALES ========================
      await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/credit-policy/${f.organization}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: f.owner.cookie, origin },
        body: JSON.stringify({ allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true })
      });
      await runAction('sales.create_quotation', {
        customerId: f.customer,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '5', unitPrice: '150' }]
      });
      const so1 = await runAction('sales.create_order', {
        customerId: f.customer,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '150' }]
      });
      await runAction('sales.update_draft_order', {
        documentId: so1.result.documentId,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '150' }]
      });
      await runAction('sales.transition_document', { documentId: so1.result.documentId, action: 'SUBMIT' });
      await runAction('sales.transition_document', { documentId: so1.result.documentId, action: 'APPROVE' }, f.approver);
      await runAction('sales.transition_document', { documentId: so1.result.documentId, action: 'CONFIRM' });
      await runAction('sales.create_delivery', { orderId: so1.result.documentId, documentDate: today, postImmediately: true });

      const sinv1 = await runAction('sales.create_and_post_invoice', {
        customerId: f.customer,
        documentDate: today,
        postImmediately: true,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '150' }]
      });
      const sinv2 = await runAction('sales.create_and_post_invoice', {
        customerId: f.customer,
        documentDate: today,
        postImmediately: true,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '4', unitPrice: '150' }]
      });
      const sret1 = await runAction('sales.create_return', {
        invoiceId: sinv1.result.documentId,
        documentDate: today,
        disposition: 'SELLABLE',
        lines: [{ productRef: f.product, quantity: '2' }]
      });
      await runAction('sales.transition_document', { documentId: sret1.result.returnId, action: 'SUBMIT' });
      await runAction('sales.transition_document', { documentId: sret1.result.returnId, action: 'APPROVE' }, f.approver);
      const sretPost = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/RETURN/${sret1.result.returnId}/post`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: f.owner.cookie, origin },
        body: JSON.stringify({
          version: (await (await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/RETURN/${sret1.result.returnId}`, {
            headers: { cookie: f.owner.cookie, origin }
          })).json()).version
        })
      });
      assert.equal(sretPost.status, 201);

      const scn1 = await runAction('sales.create_credit_note', { returnId: sret1.result.returnId, documentDate: today });
      await runAction('sales.transition_document', { documentId: scn1.result.creditNoteId, action: 'SUBMIT' });
      await runAction('sales.transition_document', { documentId: scn1.result.creditNoteId, action: 'APPROVE' }, f.approver);
      const scnPost = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/CREDIT_NOTE/${scn1.result.creditNoteId}/post`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: f.owner.cookie, origin },
        body: JSON.stringify({
          version: (await (await fetch(`${baseUrl}/v1/tenants/${f.tenant}/sales/documents/CREDIT_NOTE/${scn1.result.creditNoteId}`, {
            headers: { cookie: f.owner.cookie, origin }
          })).json()).version
        })
      });
      assert.equal(scnPost.status, 201);

      await runAction('sales.allocate_payment', {
        creditId: scn1.result.creditNoteId,
        invoiceId: sinv2.result.documentId,
        amount: '100.0000'
      });
      const sinvRev = await runAction('sales.create_and_post_invoice', {
        customerId: f.customer,
        documentDate: today,
        postImmediately: true,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2', unitPrice: '150' }]
      });
      await runAction('sales.reverse_invoice', { documentId: sinvRev.result.documentId, reason: 'QA invoice reversal' });

      // ======================== 60-66: DISTRIBUTION ========================
      await admin.query(
        `UPDATE sv_data.organization SET gstin = '27AABCU9603R1ZM' WHERE tenant_id = $1 AND id = $2 AND (gstin IS NULL OR gstin = '')`,
        [f.tenant, f.organization]
      );
      const ter = await runAction('distribution.create_territory', { code: 'TER66', name: 'All66 Territory', warehouseId: f.warehouse });
      await runAction('distribution.create_route', { territoryId: ter.result.territoryId, code: 'RT66', name: 'All66 Route', warehouseId: f.warehouse });
      const dord = await runAction('distribution.create_order', {
        retailerId: f.customer,
        warehouseId: f.warehouse,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '3' }]
      });
      await runAction('distribution.transition_order', { orderId: dord.result.id, action: 'SUBMIT' });
      await runAction('distribution.create_collection', { retailerId: f.customer, amount: '150.0000', method: 'CASH', reference: 'ALL66-COL' });
      await runAction('distribution.create_target', {
        territoryId: ter.result.territoryId,
        periodStart: today,
        periodEnd: today,
        targetAmount: '50000.0000'
      });
      await runAction('distribution.create_claim', {
        claimantCustomerId: f.customer,
        claimType: 'DAMAGE',
        claimDate: today,
        claimedAmount: '100.0000',
        description: 'All66 claim test'
      });

      // ======================== 67-68: VYAPAR AI 2.0 CLONE & RESTORE ========================
      await runAction('master_data.clone_product', {
        sourceProductId: f.product,
        newProductCode: 'ALL66-CLONE',
        newName: 'All66 Cloned Product'
      });
      const catArch = await runAction('master_data.create_category', {
        name: 'Archivable Cat 68',
        code: 'ARCH68'
      });
      await admin.query(`UPDATE sv_data.product_category SET archived = true WHERE tenant_id = $1 AND id = $2`, [
        f.tenant,
        catArch.result.categoryId
      ]);
      await runAction('master_data.restore_record', {
        entityType: 'CATEGORY',
        recordId: catArch.result.categoryId
      });

      // Verify EVERY SINGLE ONE of all 68 registered actions executed and succeeded in PostgreSQL!
      const missing = capJson.capabilities
        .map((c) => c.actionId)
        .filter((id) => !executedActions.has(id));
      assert.deepEqual(missing, [], `Actions not individually live-tested: ${missing.join(', ')}`);
      assert.equal(executedActions.size, capJson.capabilities.length);

      // Verify multi-step workflow creation & execution under active policy
      const wfPrev = await postAi('/workflows/preview', {
        title: 'Create Brand and Category Workflow',
        goalSummary: 'Create brand and category in multi-step workflow',
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        steps: [
          { actionId: 'master_data.create_brand', rawInput: { name: 'WF Brand 66', code: 'WFBR66' } },
          { actionId: 'master_data.create_category', rawInput: { name: 'WF Category 66', code: 'WFCAT66' } }
        ]
      });
      assert.equal(wfPrev.status, 201, JSON.stringify(wfPrev.json));
      const wfConf = await postAi(`/workflows/${wfPrev.json.id}/confirm`, {
        confirmationToken: wfPrev.json.confirmationToken,
        payloadHash: wfPrev.json.payloadHash,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse
      });
      assert.equal(wfConf.status, 201, JSON.stringify(wfConf.json));
      assert.equal(wfConf.json.status, 'SUCCEEDED');
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
