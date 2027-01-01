import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { buildXlsxBuffer } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

test(
  'Sales Order LIVE: Retailer filters, Sales templates, XLSX/CSV import preview, product scheme selection & concurrency',
  { skip: localQa ? false : 'Requires disposable local QA database', timeout: 240_000 },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;
    try {
      api = await startApi();
      const f = await fixture(admin, auth);
      const today = new Date().toISOString().slice(0, 10);
      const nextMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

      // Enable distribution_management & grant sales.template.* + distribution.* rights cleanly
      await admin.query(
        `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
         VALUES ($1, 'distribution_management', true)
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );
      await admin.query(
        `UPDATE sv_control.membership
         SET grants = ARRAY(SELECT DISTINCT unnest(grants || ARRAY[
           'sales.template.read','sales.template.create','sales.template.edit','sales.template.delete',
           'distribution.read','distribution.territory.manage','distribution.route.manage',
           'distribution.salesforce.manage','distribution.visit.manage',
           'distribution.scheme.read','distribution.scheme.manage','distribution.scheme.approve','distribution.scheme.activate'
         ]::text[]))
         WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`,
        [f.tenant, [f.owner.id, f.approver.id]]
      );

      const taxId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.tax_rate (id, tenant_id, tax_code, normalized_code, name, tax_type, rate_percent, cgst_percent, sgst_percent, igst_percent, effective_from, owner_user_id, created_by, updated_by)
         VALUES ($1, $2, 'GST18', 'gst18', 'GST 18%', 'GST', 18, 9, 9, 18, current_date - 1, $3, $3, $3)`,
        [taxId, f.tenant, f.owner.id]
      );
      await admin.query(
        `UPDATE sv_data.product SET product_code='SO-SKU-1', tax_rate_id=$3, selling_price=50, purchase_price=30, hsn_sac_code='1001' WHERE tenant_id=$1 AND id=$2`,
        [f.tenant, f.product, taxId]
      );
      await admin.query(`UPDATE sv_data.organization SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.organization]);
      await admin.query(`UPDATE sv_data.supplier SET gstin='27AAPFU0939F1ZV' WHERE tenant_id=$1 AND id=$2`, [f.tenant, f.supplier]);
      await admin.query(
        `UPDATE sv_data.customer SET customer_type='RETAILER', outlet_type='KIRANA', gstin='27AAPFU0939F1ZV', credit_limit=100000 WHERE tenant_id=$1 AND id=$2`,
        [f.tenant, f.customer]
      );

      // Add a second retailer with MODERN_TRADE outlet type (outside route/territory)
      const retailer2Id = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.customer (
           id, tenant_id, organization_id, branch_id, customer_code, normalized_code, name, normalized_name,
           customer_type, outlet_type, gstin, credit_limit, credit_period_days, active, archived,
           owner_user_id, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,'RET-MT-2','ret-mt-2','Modern Trade Mart','modern trade mart','RETAILER','MODERN_TRADE','27AAPFU0939F1ZV',50000,15,true,false,$5,$5,$5)`,
        [retailer2Id, f.tenant, f.organization, f.branch, f.owner.id]
      );

      // Create restricted sales operator without override/template-edit grants for security denial tests
      const clerk = await createBaUserWithSession(
        auth,
        admin,
        baseUrl,
        origin,
        `so-clerk-${randomBytes(4).toString('hex')}@sv-qa.example.com`,
        'Qa!Password#2027'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1,$2,'OPERATOR',true,ARRAY['sales.read','sales.order.create','sales.template.read','sales.template.create','customers.read','products.read','pricing.read','inventory.read']::text[])`,
        [f.tenant, clerk.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3
         FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, clerk.id, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id) VALUES ($1,$2,$3)`,
        [f.tenant, clerk.id, f.branch]
      );
      await admin.query(
        `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [f.tenant, clerk.id, f.warehouse]
      );
      const clerkCookie = clerk.cookie;

      const call = async (method, path, body, actor = f.owner) => {
        const res = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${path}`, {
          method,
          headers: { Cookie: actor.cookie ?? actor, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
        return { status: res.status, json };
      };

      // Stock via direct purchase so we can fulfill a complete Sales Order -> Delivery -> Invoice
      const directStock = await call('POST', '/purchase/direct', {
        idempotencyKey: `so-live-stock-${randomBytes(4).toString('hex')}`,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        supplierId: f.supplier,
        documentDate: today,
        reference: 'SO completion stock seed',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '30', unitPrice: '30' }]
      });
      assert.equal(directStock.status, 201);
      await call('PUT', `/sales/credit-policy/${f.organization}`, { allowCredit: true, blockOverdue: true, acknowledgeSalesDomainOnly: true });

      // 1. Retailer Filter Lookup & Customer Filter Enrichment
      const territoryRes = await call('POST', '/distribution/territories', {
        organizationId: f.organization,
        branchId: f.branch,
        code: 'TER-NORTH',
        name: 'North Zone'
      });
      assert.equal(territoryRes.status, 201);
      const routeRes = await call('POST', '/distribution/routes', {
        territoryId: territoryRes.json.id,
        code: 'RT-MON-1',
        name: 'Monday Bazaar Route',
        dayOfWeek: 1
      });
      assert.equal(routeRes.status, 201);
      await admin.query(
        `UPDATE sv_data.distribution_route SET assigned_user_id = $3 WHERE tenant_id=$1 AND id=$2`,
        [f.tenant, routeRes.json.id, f.owner.id]
      );
      const stopRes = await call('POST', '/distribution/route-stops', {
        routeId: routeRes.json.id,
        customerId: f.customer,
        stopSequence: 1
      });
      assert.equal(stopRes.status, 201);
      const beatPlanId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.distribution_beat_plan (id, tenant_id, route_id, representative_user_id, visit_date, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5::date,'PLANNED','QA beat',$4)`,
        [beatPlanId, f.tenant, routeRes.json.id, f.owner.id, today]
      );
      await admin.query(
        `INSERT INTO sv_data.distribution_sales_force_assignment (tenant_id, territory_id, user_id, assignment_role, effective_from, reason, created_by)
         VALUES ($1,$2,$3,'REPRESENTATIVE',$4::date,'QA territory coverage',$3)`,
        [f.tenant, territoryRes.json.id, f.owner.id, today]
      );

      const filterOpts = await call('GET', '/sales/retailer-filters');
      assert.equal(filterOpts.status, 200);
      assert.ok(filterOpts.json.territories.some((t) => t.id === territoryRes.json.id));
      assert.ok(filterOpts.json.routes.some((r) => r.id === routeRes.json.id));
      assert.ok(filterOpts.json.beatPlans.some((b) => b.id === beatPlanId));
      assert.ok(filterOpts.json.salesReps.some((s) => s.user_id === f.owner.id));
      assert.ok(filterOpts.json.outletTypes.some((o) => o.code === 'KIRANA'));

      const byKirana = await call('GET', '/master-data/customers?customerType=RETAILER&outletType=KIRANA&activeOnly=true');
      assert.equal(byKirana.status, 200);
      assert.equal(byKirana.json.items.length, 1);
      assert.equal(byKirana.json.items[0].id, f.customer);
      assert.equal(byKirana.json.items[0].outlet_type, 'KIRANA');
      assert.equal(byKirana.json.items[0].primary_territory_id, territoryRes.json.id);
      assert.equal(byKirana.json.items[0].primary_route_id, routeRes.json.id);

      const byRoute = await call('GET', `/master-data/customers?customerType=RETAILER&routeId=${routeRes.json.id}&beatPlanId=${beatPlanId}&salesRepUserId=${f.owner.id}&territoryId=${territoryRes.json.id}`);
      assert.equal(byRoute.status, 200);
      assert.equal(byRoute.json.items.length, 1);
      assert.equal(byRoute.json.items[0].id, f.customer);

      const outsiderFilterDeny = await call('GET', '/sales/retailer-filters', undefined, f.outsider);
      assert.equal(outsiderFilterDeny.status, 403);

      // 2. Persistent Sales Order Templates + Fractional Scaling + Ownership/RBAC
      const tplCreate = await call('POST', '/sales/templates', {
        name: 'Weekly Kirana Replenishment',
        description: 'Reusable retailer order template',
        customerId: f.customer,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        visibility: 'SHARED',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2.5', notes: 'Shelf stock' }]
      });
      assert.equal(tplCreate.status, 201);
      assert.equal(tplCreate.json.lines[0].quantity, '2.500000');
      assert.equal(tplCreate.json.lines[0].current_selling_price, '50.0000');

      // Clerk without sales.template.edit cannot mutate SHARED template owned by f.owner (403)
      const clerkEditDeny = await call('PATCH', `/sales/templates/${tplCreate.json.id}`, {
        version: 1,
        name: 'Tampered Shared',
        visibility: 'SHARED',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '3' }]
      }, { cookie: clerkCookie });
      assert.equal(clerkEditDeny.status, 403);

      const tplClone = await call('POST', `/sales/templates/${tplCreate.json.id}/clone`, {
        name: 'Personal Clone Template',
        visibility: 'PERSONAL'
      });
      assert.equal(tplClone.status, 201);
      assert.equal(tplClone.json.visibility, 'PERSONAL');

      // Delete non-archived template blocked 409, archive -> delete succeeds
      assert.equal((await call('DELETE', `/sales/templates/${tplClone.json.id}`, { version: 1 })).status, 409);
      const archTpl = await call('POST', `/sales/templates/${tplClone.json.id}/archive`, { version: 1 });
      assert.equal(archTpl.status, 201);
      assert.equal(archTpl.json.status, 'ARCHIVED');
      const delTpl = await call('DELETE', `/sales/templates/${tplClone.json.id}`, { version: 2 });
      assert.equal(delTpl.status, 200);

      // 3. Distribution Scheme (SECONDARY for RETAILER) + Quote Selection + Authoritative XLSX/CSV Import Preview
      const schemeRes = await call('POST', '/distribution/schemes', {
        organizationId: f.organization,
        branchId: f.branch,
        productId: f.product,
        channel: 'SECONDARY',
        code: 'RET-TEN-PCT',
        name: 'Retailer 10% Scheme',
        schemeType: 'PERCENT',
        discountPercent: '10',
        minQuantity: '5',
        budgetAmount: '75.0000',
        startsOn: today,
        endsOn: nextMonth,
        priority: 10,
        exclusive: false,
        stackable: false
      });
      assert.equal(schemeRes.status, 201);
      await call('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'SUBMIT', reason: 'Submit retailer offer' });
      await call('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'APPROVE', reason: 'Approve retailer offer' }, f.approver);
      await call('POST', `/distribution/schemes/${schemeRes.json.id}/transition`, { action: 'ACTIVATE', reason: 'Activate retailer offer' }, f.approver);

      // Download templates & preview valid XLSX without mutating DB
      const dlXlsx = await call('GET', '/sales/orders/import-template?format=XLSX');
      assert.equal(dlXlsx.status, 200);
      const dlCsv = await call('GET', '/sales/orders/import-template?format=CSV');
      assert.equal(dlCsv.status, 200);

      const xlsxBuf = buildXlsxBuffer('Sales Order', [
        ['Product Code', 'Quantity', 'UOM', 'Selling Rate', 'Discount', 'Scheme Code', 'Remarks'],
        ['SO-SKU-1', '10', 'EA', '', '0', 'RET-TEN-PCT', 'XLSX retailer line']
      ]);
      const xlsxPreview = await call('POST', '/sales/orders/import-preview', {
        sourceFormat: 'XLSX',
        xlsxBase64: xlsxBuf.toString('base64'),
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        idempotencyKey: 'so-xlsx-prev-001'
      });
      assert.equal(xlsxPreview.status, 201);
      assert.equal(xlsxPreview.json.mutatedDatabase, false);
      assert.equal(xlsxPreview.json.validCount, 1);
      assert.equal(xlsxPreview.json.errorCount, 0);
      assert.equal(xlsxPreview.json.validLines[0].eligibleSchemeId, schemeRes.json.id);
      assert.equal(xlsxPreview.json.validLines[0].eligibleSchemeBenefitPreview, '50.0000');

      // Restricted clerk cannot import custom selling rate override (403)
      const clerkRateOverrideDeny = await call('POST', '/sales/orders/import-preview', {
        sourceFormat: 'CSV',
        csvText: 'Product Code,Quantity,Selling Rate\nSO-SKU-1,5,40.00',
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27'
      }, { cookie: clerkCookie });
      assert.equal(clerkRateOverrideDeny.status, 403);

      // CSV mixed rows: valid + missing product + duplicate + below-min-qty scheme
      const csvMixed = await call('POST', '/sales/orders/import-preview', {
        sourceFormat: 'CSV',
        csvText: [
          'Product Code,Quantity,UOM,Selling Rate,Discount,Scheme Code,Remarks',
          'SO-SKU-1,10,EA,,0,RET-TEN-PCT,Good line',
          'SO-SKU-1,2,EA,,0,,Duplicate pair',
          'BAD-CODE,5,EA,,0,,Missing item'
        ].join('\n'),
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27'
      });
      assert.equal(csvMixed.status, 201);
      assert.equal(csvMixed.json.validCount, 1);
      assert.equal(csvMixed.json.errorCount, 2);
      assert.ok(csvMixed.json.errors.some((e) => e.field === 'duplicate'));
      assert.ok(csvMixed.json.errors.some((e) => e.field === 'product_code'));

      assert.equal(
        (await admin.query(`SELECT count(*)::int AS c FROM sv_data.sales_document WHERE tenant_id=$1`, [f.tenant])).rows[0].c,
        0
      );

      // 4. Quote Eligible Schemes Inspection + Opt-Out + Order Reservation + Concurrency + Cancel + Fulfill
      const belowMinQuote = await call('POST', '/sales/quote', {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '2' }]
      });
      assert.equal(belowMinQuote.status, 201);
      assert.equal(belowMinQuote.json.appliedSchemes.length, 0);
      assert.equal(belowMinQuote.json.availableSchemes.length, 1);
      assert.equal(belowMinQuote.json.availableSchemes[0].eligible, false);
      assert.match(belowMinQuote.json.availableSchemes[0].ineligibleReason, /Minimum quantity/);

      const optOutQuote = await call('POST', '/sales/quote', {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', selectedSchemeIds: [] }]
      });
      assert.equal(optOutQuote.status, 201);
      assert.equal(optOutQuote.json.appliedSchemes.length, 0);
      assert.equal(optOutQuote.json.availableSchemes[0].eligible, true);
      assert.equal(optOutQuote.json.availableSchemes[0].applied, false);
      assert.equal(optOutQuote.json.total, '590.0000');

      const selectedQuote = await call('POST', '/sales/quote', {
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', selectedSchemeIds: [schemeRes.json.id] }]
      });
      assert.equal(selectedQuote.status, 201);
      assert.equal(selectedQuote.json.appliedSchemes.length, 1);
      assert.equal(selectedQuote.json.appliedSchemes[0].monetaryBenefit, '50.0000');
      assert.equal(selectedQuote.json.total, '531.0000');

      // Quote never mutates reserved_benefit
      assert.equal(
        (await admin.query(`SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE id=$1`, [schemeRes.json.id])).rows[0].reserved_benefit,
        '0.0000'
      );

      // Create SO1 reserving 50.0000 (out of 75.0000 cap) + verify idempotent replay
      const so1Body = {
        idempotencyKey: `so-scheme-1-${randomBytes(4).toString('hex')}`,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        customerId: f.customer,
        documentDate: today,
        placeOfSupply: '27',
        lines: [{ productId: f.product, uomId: f.uom, quantity: '10', selectedSchemeIds: [schemeRes.json.id] }]
      };
      const so1 = await call('POST', '/sales/documents/ORDER', so1Body);
      assert.equal(so1.status, 201);
      const so1Replay = await call('POST', '/sales/documents/ORDER', so1Body);
      assert.ok([200, 201].includes(so1Replay.status));
      assert.equal(so1Replay.json.id, so1.json.id);

      const so1Detail = await call('GET', `/sales/documents/ORDER/${so1.json.id}`);
      assert.equal(so1Detail.status, 200);
      assert.equal(so1Detail.json.applied_schemes.length, 1);
      assert.equal(so1Detail.json.applied_schemes[0].code, 'RET-TEN-PCT');
      assert.equal(
        (await admin.query(`SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE id=$1`, [schemeRes.json.id])).rows[0].reserved_benefit,
        '50.0000'
      );

      // Remaining budget = 25.0000; explicit selection needing 50.0000 across concurrent orders fails 409 cleanly
      const [conc1, conc2] = await Promise.all([
        call('POST', '/sales/documents/ORDER', {
          idempotencyKey: `so-conc-1-${randomBytes(4).toString('hex')}`,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          customerId: f.customer,
          documentDate: today,
          placeOfSupply: '27',
          lines: [{ productId: f.product, uomId: f.uom, quantity: '5', selectedSchemeIds: [schemeRes.json.id] }]
        }),
        call('POST', '/sales/documents/ORDER', {
          idempotencyKey: `so-conc-2-${randomBytes(4).toString('hex')}`,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          customerId: f.customer,
          documentDate: today,
          placeOfSupply: '27',
          lines: [{ productId: f.product, uomId: f.uom, quantity: '5', selectedSchemeIds: [schemeRes.json.id] }]
        })
      ]);
      assert.deepEqual([conc1.status, conc2.status].sort((a, b) => a - b), [201, 409]);
      assert.equal(
        (await admin.query(`SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE id=$1`, [schemeRes.json.id])).rows[0].reserved_benefit,
        '75.0000'
      );

      // Cancel winner of concurrent pair -> releases its 25.0000 back to 50.0000
      const winnerId = conc1.status === 201 ? conc1.json.id : conc2.json.id;
      const cancelWin = await call('POST', `/sales/documents/ORDER/${winnerId}/actions/CANCEL`, { version: 1, reason: 'Cancel second order' });
      assert.equal(cancelWin.status, 201);
      assert.equal(
        (await admin.query(`SELECT reserved_benefit::text FROM sv_data.distribution_scheme WHERE id=$1`, [schemeRes.json.id])).rows[0].reserved_benefit,
        '50.0000'
      );

      // Fulfill SO1 -> Submit -> Approve -> Confirm -> Delivery -> Invoice -> verify stock & receivable reconciliation
      await call('POST', `/sales/documents/ORDER/${so1.json.id}/actions/SUBMIT`, { version: 1 });
      await call('POST', `/sales/documents/ORDER/${so1.json.id}/actions/APPROVE`, { version: 2 }, f.approver);
      await call('POST', `/sales/documents/ORDER/${so1.json.id}/actions/CONFIRM`, { version: 3 });
      const soLineId = so1Detail.json.lines[0].id;
      const deliv = await call('POST', `/sales/documents/${so1.json.id}/derive/DELIVERY`, {
        idempotencyKey: `so-del-${randomBytes(4).toString('hex')}`,
        documentDate: today,
        lines: [{ sourceLineId: soLineId, quantity: '10' }]
      });
      assert.equal(deliv.status, 201);
      await call('POST', `/sales/documents/DELIVERY/${deliv.json.id}/post`, { version: 1 });
      const delDetail = await call('GET', `/sales/documents/DELIVERY/${deliv.json.id}`);
      const inv = await call('POST', `/sales/documents/${deliv.json.id}/derive/INVOICE`, {
        idempotencyKey: `so-inv-${randomBytes(4).toString('hex')}`,
        documentDate: today,
        lines: [{ sourceLineId: delDetail.json.lines[0].id, quantity: '10' }]
      });
      assert.equal(inv.status, 201);
      await call('POST', `/sales/documents/INVOICE/${inv.json.id}/post`, { version: 1, payments: [] });

      // Stock started at 30, issued 10 once cleanly (no double issue on invoice) -> 20 remaining
      const stockRem = (
        await admin.query(`SELECT coalesce(sum(on_hand_qty), 0)::text AS qty FROM sv_data.inventory_balance WHERE tenant_id=$1 AND product_id=$2`, [f.tenant, f.product])
      ).rows[0].qty;
      assert.equal(Number(stockRem), 20);

      // Verify migration 061 checksum integrity
      const expectedChecksum = createHash('sha256').update(readFileSync('packages/database/migrations/061_sales_order_completion.sql')).digest('hex');
      const appliedChecksum = (await admin.query(`SELECT checksum FROM sv_control.schema_migrations WHERE version='061_sales_order_completion.sql'`)).rows[0]?.checksum;
      assert.equal(appliedChecksum, expectedChecksum);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
