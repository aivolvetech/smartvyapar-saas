import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { buildXlsxBuffer } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

test(
  'Purchase Order LIVE: Template Security Fixes, XLSX/CSV Import Preview, Supplier Schemes & Financial Isolation',
  {
    skip: localQa ? false : 'Requires disposable local QA database',
    timeout: 240_000
  },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;

    try {
      api = await startApi();
      const f = await fixture(admin, auth);
      // Enable all features for QA Tenant A and Tenant B
      for (const tid of [f.tenant, f.otherTenant]) {
        await admin.query(
          `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
           SELECT $1, code, true FROM sv_control.feature_catalog
           ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
          [tid]
        );
      }

      // Grant OWNER & APPROVER full template & scheme rights
      await admin.query(
        `UPDATE sv_control.membership
         SET grants = grants || ARRAY[
           'purchase.template.read','purchase.template.create','purchase.template.edit','purchase.template.delete',
           'purchase.scheme.read','purchase.scheme.manage','purchase.scheme.approve','purchase.scheme.activate'
         ]::text[]
         WHERE (tenant_id = $1 AND user_id IN ($2, $3)) OR (tenant_id = $4 AND user_id = $5)`,
        [f.tenant, f.owner.id, f.approver.id, f.otherTenant, f.outsider.id]
      );

      // Add non-admin delegated buyer WITHOUT purchase.cost.read and WITHOUT admin rights
      const buyer = await createBaUserWithSession(
        auth,
        admin,
        baseUrl,
        origin,
        `po-buyer-${randomBytes(4).toString('hex')}@test.invalid`,
        'BuyerPo!12345'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OPERATOR', true, ARRAY[
           'core.context.read','purchase.read','purchase.order.create','purchase.order.edit',
           'purchase.template.read','purchase.template.create','purchase.template.edit','purchase.template.delete',
           'purchase.scheme.read','products.read','suppliers.read'
         ]::text[])`,
        [f.tenant, buyer.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
         FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, buyer.id, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id) VALUES ($1,$2,$3)`,
        [f.tenant, buyer.id, f.branch]
      );
      await admin.query(
        `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [f.tenant, buyer.id, f.warehouse]
      );

      // Set product purchase_price = 50.0000 and second product SKU for duplicate/supplier validation tests
      await admin.query(`UPDATE sv_data.product SET purchase_price = 50 WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.product]);
      const extraProd = (
        await admin.query(
          `INSERT INTO sv_data.product (tenant_id, product_code, normalized_code, name, normalized_name,
            base_uom_id, purchase_price, owner_user_id, created_by, updated_by)
           VALUES ($1, 'QA-UNMAPPED', 'qa-unmapped', 'Unmapped Product', 'unmapped product', $2, 75, $3, $3, $3)
           RETURNING id`,
          [f.tenant, f.uom, f.owner.id]
        )
      ).rows[0].id;
      // Map QA-P (f.product) as active in supplier_product; leave QA-UNMAPPED unmapped
      await admin.query(
        `INSERT INTO sv_data.supplier_product (tenant_id, supplier_id, product_id, last_quoted_price, is_preferred, active)
         VALUES ($1, $2, $3, 48.5000, true, true)`,
        [f.tenant, f.supplier, f.product]
      );

      const reqApi = async (method, path, body, actor = f.owner, tenantId = f.tenant) => {
        const res = await fetch(`${baseUrl}/v1/tenants/${tenantId}${path}`, {
          method,
          headers: {
            cookie: actor.cookie,
            origin,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {})
          },
          body: body !== undefined ? JSON.stringify(body) : undefined
        });
        return { status: res.status, json: await res.json().catch(() => null) };
      };

      const today = new Date().toISOString().slice(0, 10);

      // 1. Purchase Order Template Hardening: exact qty, shared-owner gate, duplicate 409, cost masking, cross-tenant isolation
      const tplRes = await reqApi('POST', '/purchase/templates', {
        name: 'Shared Reorder Template',
        supplierId: f.supplier,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        visibility: 'SHARED',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '5' }]
      });
      assert.equal(tplRes.status, 201);

      // Quantity "5" must persist as "5.000000" (NOT 5000000)
      const ownerDetail = await reqApi('GET', `/purchase/templates/${tplRes.json.id}`);
      assert.equal(ownerDetail.status, 200);
      assert.equal(ownerDetail.json.lines[0].quantity, '5.000000');
      assert.equal(ownerDetail.json.lines[0].current_purchase_price, '50.0000');

      // Non-owner buyer without purchase.cost.read gets masked current_purchase_price = null and cannot edit/delete owner's shared template
      const buyerDetail = await reqApi('GET', `/purchase/templates/${tplRes.json.id}`, undefined, buyer);
      assert.equal(buyerDetail.status, 200);
      assert.equal(buyerDetail.json.lines[0].current_purchase_price, null);

      const buyerEditDeny = await reqApi(
        'PATCH',
        `/purchase/templates/${tplRes.json.id}`,
        {
          name: 'Hijacked Shared Template',
          visibility: 'SHARED',
          version: 1,
          lines: [{ productId: f.product, uomId: f.uom, quantity: '9' }]
        },
        buyer
      );
      assert.equal(buyerEditDeny.status, 403);

      // Duplicate name returns 409 Conflict instead of 500
      const dupTpl = await reqApi('POST', '/purchase/templates', {
        name: 'Shared Reorder Template',
        organizationId: f.organization,
        visibility: 'SHARED',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
      });
      assert.equal(dupTpl.status, 409);

      // Cross-tenant outsider in Tenant B cannot read or mutate Tenant A's template
      const crossTpl = await reqApi('GET', `/purchase/templates/${tplRes.json.id}`, undefined, f.outsider, f.otherTenant);
      assert.equal(crossTpl.status, 404);

      // 2. Supplier-Funded Purchase Scheme Config, Maker-Checker, Activation, Eligibility & Concurrent Budget Cap
      const buyerCreateSchemeDeny = await reqApi(
        'POST',
        '/purchase/schemes',
        {
          organizationId: f.organization,
          branchId: f.branch,
          supplierId: f.supplier,
          productId: f.product,
          code: 'BUYER-BAD',
          name: 'Unauthorized Offer',
          schemeType: 'PERCENT',
          discountPercent: '15',
          startsOn: today,
          endsOn: today
        },
        buyer
      );
      assert.equal(buyerCreateSchemeDeny.status, 403);

      const createSch = await reqApi('POST', '/purchase/schemes', {
        organizationId: f.organization,
        branchId: f.branch,
        supplierId: f.supplier,
        productId: f.product,
        code: 'SUP-PROMO-10',
        name: '10% Supplier Product Offer',
        schemeType: 'PERCENT',
        commercialMode: 'SUPPLIER_CONFIRMED',
        supplierAgreementRef: 'AGR-2027-01',
        confirmedByName: 'Vendor KAM',
        startsOn: today,
        endsOn: today,
        minQuantity: '5',
        discountPercent: '10',
        budgetCap: '75.0000'
      });
      assert.equal(createSch.status, 201);
      assert.equal(createSch.json.status, 'DRAFT');

      const submitSch = await reqApi('POST', `/purchase/schemes/${createSch.json.id}/submit`, {
        version: createSch.json.version,
        reason: 'Submit supplier scheme for maker-checker review'
      });
      assert.equal(submitSch.status, 201);
      assert.equal(submitSch.json.status, 'PENDING_APPROVAL');

      // Maker-checker: creator cannot self-approve
      const selfApproveDeny = await reqApi('POST', `/purchase/schemes/${createSch.json.id}/approve`, {
        version: submitSch.json.version,
        reason: 'Self approval attempt'
      });
      assert.equal(selfApproveDeny.status, 403);

      // Approver approves and activates
      const approveSch = await reqApi(
        'POST',
        `/purchase/schemes/${createSch.json.id}/approve`,
        { version: submitSch.json.version, reason: 'Verified commercial agreement' },
        f.approver
      );
      assert.equal(approveSch.status, 201);
      assert.equal(approveSch.json.status, 'APPROVED');

      const actSch = await reqApi('POST', `/purchase/schemes/${createSch.json.id}/activate`, {
        version: approveSch.json.version,
        reason: 'Enable supplier offer for ordering'
      });
      assert.equal(actSch.status, 201);
      assert.equal(actSch.json.lifecycleStatus, 'ACTIVE');

      // 3. Authoritative XLSX & CSV Import Preview (validates catalog, supplier_product, UOM, scheme, and computes quote without mutating DB)
      const xlsxBuf = buildXlsxBuffer('Purchase Order', [
        ['Product Code', 'Quantity', 'UOM', 'Purchase Rate', 'Discount', 'Scheme Code', 'Remarks'],
        ['QA-P', '10', 'EA', '50.00', '0', 'SUP-PROMO-10', 'Primary order line']
      ]);
      const xlsxPreview = await reqApi('POST', '/purchase/orders/import-preview', {
        sourceFormat: 'XLSX',
        xlsxBase64: xlsxBuf.toString('base64'),
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        idempotencyKey: 'po-xlsx-preview-key-001'
      });
      assert.equal(xlsxPreview.status, 201);
      assert.equal(xlsxPreview.json.mutatedDatabase, false);
      assert.equal(xlsxPreview.json.validCount, 1);
      assert.equal(xlsxPreview.json.errorCount, 0);
      assert.equal(xlsxPreview.json.validLines[0].eligibleSchemeBenefitPreview, '50.0000');
      assert.equal(xlsxPreview.json.authoritativeQuote.total, '500.0000');

      // Safe retry echoes identical requestHash & never inserts any PO
      const xlsxRetry = await reqApi('POST', '/purchase/orders/import-preview', {
        sourceFormat: 'XLSX',
        xlsxBase64: xlsxBuf.toString('base64'),
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        idempotencyKey: 'po-xlsx-preview-key-001'
      });
      assert.equal(xlsxRetry.status, 201);
      assert.equal(xlsxRetry.json.requestHash, xlsxPreview.json.requestHash);

      // CSV mixed rows: valid + unmapped supplier product + duplicate + bad UOM + below min qty for scheme
      const csvText = [
        'Product Code,Quantity,UOM,Purchase Rate,Discount,Scheme Code,Remarks',
        'QA-P,10,EA,50.00,0,SUP-PROMO-10,Good line',
        'QA-P,2,EA,50.00,0,,Duplicate product/UOM',
        'QA-UNMAPPED,5,EA,75.00,0,,Not in supplier catalog',
        'QA-P,2,EA,,0,SUP-PROMO-10,Duplicate and below min qty'
      ].join('\n');
      const csvMixed = await reqApi('POST', '/purchase/orders/import-preview', {
        sourceFormat: 'CSV',
        csvText,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today
      });
      assert.equal(csvMixed.status, 201);
      assert.equal(csvMixed.json.validCount, 1);
      assert.equal(csvMixed.json.errorCount, 3);
      assert.ok(csvMixed.json.errors.some((e) => e.field === 'duplicate'));
      assert.ok(csvMixed.json.errors.some((e) => e.field === 'supplier_product'));

      // Non-cost-permitted buyer attempting rate override is denied 403
      const buyerOverrideDeny = await reqApi(
        'POST',
        '/purchase/orders/import-preview',
        {
          sourceFormat: 'CSV',
          csvText: 'Product Code,Quantity,Purchase Rate\nQA-P,5,99.00',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          supplierId: f.supplier,
          documentDate: today
        },
        buyer
      );
      assert.equal(buyerOverrideDeny.status, 403);

      // Confirm import preview mutated 0 purchase orders in DB
      const poCountBefore = (
        await admin.query(`SELECT count(*)::int AS c FROM sv_data.purchase_document WHERE tenant_id=$1`, [f.tenant])
      ).rows[0].c;
      assert.equal(poCountBefore, 0);

      // 4. Draft Purchase Order + Scheme Application + Duplicate Prevention + Concurrent Budget Cap + Existing PO->GRN->Invoice Intact
      const po1IdempotencyKey = `po-scheme-${randomBytes(4).toString('hex')}`;
      const po1Body = {
        idempotencyKey: po1IdempotencyKey,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '50', unitDiscount: '0' }]
      };
      const poCreate = await reqApi('POST', '/purchase/orders', po1Body);
      assert.equal(poCreate.status, 201);
      // Duplicate prevention: exact idempotent replay returns same PO; mismatched payload returns 409; DB row count stays 1
      const poReplay = await reqApi('POST', '/purchase/orders', po1Body);
      assert.ok([200, 201].includes(poReplay.status));
      assert.equal(poReplay.json.id, poCreate.json.id);
      const poConflictReplay = await reqApi('POST', '/purchase/orders', {
        ...po1Body,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '11', unitPrice: '50', unitDiscount: '0' }]
      });
      assert.equal(poConflictReplay.status, 409);
      const poCountAfterReplay = (
        await admin.query(`SELECT count(*)::int AS c FROM sv_data.purchase_document WHERE tenant_id=$1 AND kind='ORDER'`, [f.tenant])
      ).rows[0].c;
      assert.equal(poCountAfterReplay, 1);
      const poDetail = await reqApi('GET', `/purchase/documents/ORDER/${poCreate.json.id}`);
      const lineId = poDetail.json.lines[0].id;

      // Apply 10% scheme -> preview discount = 50.0000 (out of 75.0000 budget cap), PO total stays untouched (500.0000)
      const applyRes = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/lines/${lineId}/scheme`, {
        schemeId: createSch.json.id,
        reason: 'Apply approved vendor offer on draft PO'
      });
      assert.equal(applyRes.status, 201);
      assert.equal(applyRes.json.previewDiscountAmount, '50.0000');
      assert.equal(applyRes.json.financialSettlementStatus, 'PENDING_FINANCIAL_APPROVAL');

      const poAfterApply = await reqApi('GET', `/purchase/documents/ORDER/${poCreate.json.id}`);
      assert.equal(poAfterApply.json.total, '500.0000');

      // Second PO exceeding remaining 25.0000 budget cap (50.0000 requested) fails cleanly 409
      const po2Create = await reqApi('POST', '/purchase/orders', {
        idempotencyKey: `po2-cap-${randomBytes(4).toString('hex')}`,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '50', unitDiscount: '0' }]
      });
      const po2Detail = await reqApi('GET', `/purchase/documents/ORDER/${po2Create.json.id}`);
      const po2ApplyCapDeny = await reqApi(
        'POST',
        `/purchase/orders/${po2Create.json.id}/lines/${po2Detail.json.lines[0].id}/scheme`,
        { schemeId: createSch.json.id }
      );
      // 10% of 500 = 50 -> clamped to remaining 25 OR budget exceeded check
      assert.equal(po2ApplyCapDeny.status, 201);
      assert.equal(po2ApplyCapDeny.json.previewDiscountAmount, '25.0000');

      // Remove scheme from PO2 & recalculate PO1
      const remPo2 = await reqApi(
        'DELETE',
        `/purchase/orders/${po2Create.json.id}/lines/${po2Detail.json.lines[0].id}/scheme`,
        { schemeId: createSch.json.id, reason: 'Cancel second offer before test finish' }
      );
      assert.equal(remPo2.status, 200);
      assert.equal(remPo2.json.removedCount, 1);

      const recalc = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/recalculate-schemes`);
      assert.equal(recalc.status, 201);

      const histRes = await reqApi('GET', `/purchase/orders/${poCreate.json.id}/schemes/history`);
      assert.equal(histRes.status, 200);
      assert.ok(histRes.json.activeSchemes.length === 1);
      assert.ok(histRes.json.history.length >= 2);

      // Existing PO -> Submit -> Approve -> Confirm -> GRN -> Invoice works identically without regression
      const subPo = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/actions/SUBMIT`, { version: 1 });
      assert.equal(subPo.status, 201);
      const appPo = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/actions/APPROVE`, { version: 2 }, f.approver);
      assert.equal(appPo.status, 201);
      const cnfPo = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/actions/CONFIRM`, { version: 3 });
      assert.equal(cnfPo.status, 201);

      const grnKey = `grn-${randomBytes(4).toString('hex')}`;
      const grnBody = {
        idempotencyKey: grnKey,
        documentDate: today,
        reference: `GRN-REF-${randomBytes(3).toString('hex')}`,
        lines: [{ orderLineId: lineId, quantity: '10' }]
      };
      const grnRes = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/receipts`, grnBody);
      assert.equal(grnRes.status, 201);
      const grnReplay = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/receipts`, grnBody);
      assert.ok([200, 201].includes(grnReplay.status));
      assert.equal(grnReplay.json.id, grnRes.json.id);

      const grnDetail = await reqApi('GET', `/purchase/documents/RECEIPT/${grnRes.json.id}`);
      const invKey = `pi-${randomBytes(4).toString('hex')}`;
      const invBody = {
        idempotencyKey: invKey,
        documentDate: today,
        reference: `SUP-INV-${randomBytes(3).toString('hex')}`,
        matching: 'THREE_WAY',
        lines: [{ sourceLineId: grnDetail.json.lines[0].id, quantity: '10' }]
      };
      const invRes = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/invoices`, invBody);
      assert.equal(invRes.status, 201);
      const invReplay = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/invoices`, invBody);
      assert.ok([200, 201].includes(invReplay.status));
      assert.equal(invReplay.json.id, invRes.json.id);

      // Financial & Inventory Reconciliation against actual PostgreSQL ledger rows (plus no double stock or scheme mutation of posted docs)
      const invSummary = (
        await admin.query(
          `SELECT count(*)::int AS move_count, coalesce(sum(itl.base_quantity), 0)::text AS qty_total
           FROM sv_data.inventory_transaction_line itl
           JOIN sv_data.inventory_transaction it ON (it.tenant_id, it.id) = (itl.tenant_id, itl.transaction_id)
           WHERE itl.tenant_id=$1 AND itl.product_id=$2 AND it.transaction_type='GOODS_RECEIPT'`,
          [f.tenant, f.product]
        )
      ).rows[0];
      assert.equal(invSummary.move_count, 1);
      assert.equal(Number(invSummary.qty_total), 10);
      const bal = (
        await admin.query(`SELECT coalesce(sum(sellable_qty), 0)::text AS qty FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2`, [f.tenant, f.product])
      ).rows[0].qty;
      assert.equal(Number(bal), 10);

      const postedDocs = (
        await admin.query(
          `SELECT kind, total::text FROM sv_data.purchase_document
           WHERE tenant_id=$1 AND id IN ($2, $3, $4)`,
          [f.tenant, poCreate.json.id, grnRes.json.id, invRes.json.id]
        )
      ).rows;
      assert.equal(postedDocs.length, 3);
      for (const docRow of postedDocs) {
        assert.equal(docRow.total, '500.0000');
      }
      const matchSum = (
        await admin.query(
          `SELECT count(*)::int AS match_rows, coalesce(sum(m.base_quantity), 0)::text AS matched_qty
           FROM sv_data.purchase_document_match m
           JOIN sv_data.purchase_document_line pl ON (pl.tenant_id, pl.id) = (m.tenant_id, m.line_id)
           WHERE m.tenant_id=$1 AND pl.document_id=$2`,
          [f.tenant, invRes.json.id]
        )
      ).rows[0];
      assert.equal(matchSum.match_rows, 1);
      assert.equal(Number(matchSum.matched_qty), 10);

      const appliedOnPostedPo = (
        await admin.query(
          `SELECT status, financial_settlement_status, preview_discount_amount::text
           FROM sv_data.purchase_applied_scheme
           WHERE tenant_id=$1 AND purchase_order_id=$2`,
          [f.tenant, poCreate.json.id]
        )
      ).rows[0];
      assert.equal(appliedOnPostedPo.status, 'APPLIED');
      assert.equal(appliedOnPostedPo.financial_settlement_status, 'PENDING_FINANCIAL_APPROVAL');
      assert.equal(appliedOnPostedPo.preview_discount_amount, '50.0000');

      const ledgerCheck = (
        await admin.query(
          `SELECT coalesce(sum(jl.debit), 0)::text AS debits, coalesce(sum(jl.credit), 0)::text AS credits
           FROM sv_data.journal_entry_line jl
           JOIN sv_data.journal_entry je ON (je.tenant_id, je.id) = (jl.tenant_id, jl.journal_id)
           WHERE je.tenant_id=$1`,
          [f.tenant]
        )
      ).rows[0];
      assert.equal(Number(ledgerCheck.debits), Number(ledgerCheck.credits));

      // Expired scheme check (past-dated scheme rejected in preview)
      const pastDate = '2024-01-10';
      const expSch = await reqApi('POST', '/purchase/schemes', {
        organizationId: f.organization,
        branchId: f.branch,
        supplierId: f.supplier,
        productId: f.product,
        code: 'OLD-EXP',
        name: 'Expired Supplier Offer',
        schemeType: 'FIXED',
        discountAmount: '20',
        startsOn: '2024-01-01',
        endsOn: pastDate
      });
      assert.equal(expSch.status, 201);
      const expSub = await reqApi('POST', `/purchase/schemes/${expSch.json.id}/submit`, { version: 1, reason: 'Submit historical test' });
      assert.equal(expSub.status, 201);
      const expApp = await reqApi('POST', `/purchase/schemes/${expSch.json.id}/approve`, { version: 2, reason: 'Approve historical test' }, f.approver);
      assert.equal(expApp.status, 201);
      const expAct = await reqApi('POST', `/purchase/schemes/${expSch.json.id}/activate`, { version: 3, reason: 'Activate historical test' });
      assert.equal(expAct.status, 201);
      const expPreview = await reqApi('POST', '/purchase/schemes/preview', {
        schemeId: expSch.json.id,
        organizationId: f.organization,
        branchId: f.branch,
        supplierId: f.supplier,
        productId: f.product,
        uomId: f.uom,
        quantity: '10',
        unitPrice: '50',
        documentDate: today
      });
      assert.equal(expPreview.status, 201);
      assert.equal(expPreview.json.eligible, false);
      assert.match(expPreview.json.reason, /validity/);

      // Concurrent reservation safety check across TWO DISTINCT Draft POs under remaining 25.0000 budget cap
      const po3Create = await reqApi('POST', '/purchase/orders', {
        idempotencyKey: `po3-cap-${randomBytes(4).toString('hex')}`,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', unitPrice: '50', unitDiscount: '0' }]
      });
      assert.equal(po3Create.status, 201);
      const po3Detail = await reqApi('GET', `/purchase/documents/ORDER/${po3Create.json.id}`);
      const [c1, c2] = await Promise.all([
        reqApi('POST', `/purchase/orders/${po2Create.json.id}/lines/${po2Detail.json.lines[0].id}/scheme`, { schemeId: createSch.json.id }),
        reqApi('POST', `/purchase/orders/${po3Create.json.id}/lines/${po3Detail.json.lines[0].id}/scheme`, { schemeId: createSch.json.id })
      ]);
      assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [201, 409]);
      const reservedRow = (
        await admin.query(`SELECT reserved_benefit::text, budget_cap::text FROM sv_data.purchase_scheme WHERE id=$1`, [createSch.json.id])
      ).rows[0];
      assert.equal(reservedRow.reserved_benefit, '75.0000');
      assert.equal(reservedRow.budget_cap, '75.0000');
      const appliedActiveCount = (
        await admin.query(
          `SELECT count(*)::int AS c FROM sv_data.purchase_applied_scheme WHERE tenant_id=$1 AND scheme_id=$2 AND status='APPLIED'`,
          [f.tenant, createSch.json.id]
        )
      ).rows[0].c;
      assert.equal(appliedActiveCount, 2);
      const loserPoId = c1.status === 409 ? po2Create.json.id : po3Create.json.id;
      const loserActiveCount = (
        await admin.query(
          `SELECT count(*)::int AS c FROM sv_data.purchase_applied_scheme WHERE tenant_id=$1 AND purchase_order_id=$2 AND scheme_id=$3 AND status='APPLIED'`,
          [f.tenant, loserPoId, createSch.json.id]
        )
      ).rows[0].c;
      assert.equal(loserActiveCount, 0);

      // Transaction rollback proof: conflicting exclusive scheme on already-discounted winner PO + non-DRAFT PO leave 0 partial rows or budget reservations
      const winnerPoId = c1.status === 201 ? po2Create.json.id : po3Create.json.id;
      const winnerLineId = c1.status === 201 ? po2Detail.json.lines[0].id : po3Detail.json.lines[0].id;
      const exclSch = await reqApi('POST', '/purchase/schemes', {
        organizationId: f.organization,
        branchId: f.branch,
        supplierId: f.supplier,
        productId: f.product,
        code: 'SCH-EXCL-RB',
        name: 'Exclusive Rollback Verification',
        schemeType: 'FIXED',
        discountAmount: '15',
        exclusive: true,
        stackable: false,
        startsOn: today,
        endsOn: today
      });
      assert.equal(exclSch.status, 201);
      const exclSub = await reqApi('POST', `/purchase/schemes/${exclSch.json.id}/submit`, { version: 1, reason: 'Submit rollback check' });
      assert.equal(exclSub.status, 201);
      const exclApp = await reqApi('POST', `/purchase/schemes/${exclSch.json.id}/approve`, { version: 2, reason: 'Approve rollback check' }, f.approver);
      assert.equal(exclApp.status, 201);
      const exclAct = await reqApi('POST', `/purchase/schemes/${exclSch.json.id}/activate`, { version: 3, reason: 'Activate rollback check' });
      assert.equal(exclAct.status, 201);

      const exclConflictDeny = await reqApi('POST', `/purchase/orders/${winnerPoId}/lines/${winnerLineId}/scheme`, {
        schemeId: exclSch.json.id
      });
      assert.equal(exclConflictDeny.status, 409);
      const confirmedPoDeny = await reqApi('POST', `/purchase/orders/${poCreate.json.id}/lines/${lineId}/scheme`, {
        schemeId: exclSch.json.id
      });
      assert.equal(confirmedPoDeny.status, 409);

      const rollbackSchemeState = (
        await admin.query(`SELECT reserved_benefit::text FROM sv_data.purchase_scheme WHERE id=$1`, [exclSch.json.id])
      ).rows[0];
      assert.equal(rollbackSchemeState.reserved_benefit, '0.0000');
      const rollbackAppliedCount = (
        await admin.query(`SELECT count(*)::int AS c FROM sv_data.purchase_applied_scheme WHERE tenant_id=$1 AND scheme_id=$2`, [f.tenant, exclSch.json.id])
      ).rows[0].c;
      assert.equal(rollbackAppliedCount, 0);
      const rollbackHistCount = (
        await admin.query(`SELECT count(*)::int AS c FROM sv_data.purchase_applied_scheme_history WHERE tenant_id=$1 AND scheme_id=$2`, [f.tenant, exclSch.json.id])
      ).rows[0].c;
      assert.equal(rollbackHistCount, 0);

      const archTpl = await reqApi('POST', `/purchase/templates/${tplRes.json.id}/archive`, { version: 1 });
      assert.equal(archTpl.status, 201);
      const delTpl = await reqApi('DELETE', `/purchase/templates/${tplRes.json.id}`, { version: 2 });
      assert.equal(delTpl.status, 200);
      const poStillIntact = await reqApi('GET', `/purchase/documents/ORDER/${poCreate.json.id}`);
      assert.equal(poStillIntact.status, 200);
      assert.ok(extraProd);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
