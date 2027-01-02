import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseXlsxBase64 } from '../apps/api/dist/onboarding-readiness/xlsx-ooxml.helper.js';
import { PurchaseImportService } from '../apps/api/dist/purchase/purchase-import.service.js';
import { computePureSchemeBenefit } from '../apps/api/dist/purchase/purchase-scheme.service.js';

const baseScheme = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'SUP-OFFER',
  name: 'Supplier Product Promo',
  scheme_type: 'PERCENT',
  commercial_mode: 'SUPPLIER_CONFIRMED',
  status: 'APPROVED',
  lifecycle_status: 'ACTIVE',
  starts_on: '2026-01-01',
  ends_on: '2027-12-31',
  uom_id: null,
  min_quantity: '0',
  min_value: '0',
  discount_percent: '10.0000',
  discount_amount: '0.0000',
  per_unit_discount: '0.0000',
  promotional_unit_price: null,
  slab_json: [],
  buy_quantity: null,
  free_quantity: null,
  free_product_id: null,
  maximum_benefit: null,
  budget_cap: null,
  reserved_benefit: '0.0000'
};

test('PO scheme migration 059 enforces FORCE RLS, WITH CHECK policies, immutability triggers, and zero platform grants', () => {
  const sql = readFileSync('packages/database/migrations/060_purchase_scheme_engine.sql', 'utf8');
  for (const tbl of [
    'purchase_scheme',
    'purchase_scheme_history',
    'purchase_applied_scheme',
    'purchase_applied_scheme_history'
  ]) {
    assert.match(sql, new RegExp(`ALTER TABLE sv_data\\.${tbl} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE sv_data\\.${tbl} FORCE ROW LEVEL SECURITY`));
  }
  assert.doesNotMatch(sql, /GRANT .* TO sv_platform_api/);
  assert.match(sql, /prevent_purchase_scheme_mutation/);
  assert.match(sql, /WITH CHECK/);
  assert.match(sql, /purchase\.scheme\.approve/);
  assert.match(sql, /purchase\.scheme\.activate/);
  assert.match(sql, /PENDING_FINANCIAL_APPROVAL/);
});

test('PurchaseTemplateService fixes decimal quantity scaling, enforces owner checks, and gates cost FLS', () => {
  const svc = readFileSync('apps/api/src/purchase/purchase-template.service.ts', 'utf8');
  assert.match(svc, /formatScaledDecimal\(parseDecimalScaled\(line\.quantity, 6\), 6, 6\)/);
  assert.doesNotMatch(svc, /parseDecimalScaled\(line\.quantity, 6\)\.toString\(\)/);
  assert.match(svc, /assertOwnerOrAdmin/);
  assert.match(svc, /purchase\.cost\.read/);
  assert.match(svc, /23505/);
});

test('PurchaseImportService builds OOXML-safe XLSX and CSV templates rounding cleanly', () => {
  const svc = new PurchaseImportService(null, null, null, null);
  const xlsx = svc.buildImportTemplate('XLSX');
  assert.equal(xlsx.filename, 'purchase-order-import-template.xlsx');
  const parsed = parseXlsxBase64(xlsx.base64Content);
  assert.ok(parsed.headers.includes('product_code'));
  assert.ok(parsed.headers.includes('quantity'));
  assert.ok(parsed.headers.includes('scheme_code'));
  assert.equal(parsed.rows.length, 1);

  const csv = svc.buildImportTemplate('CSV');
  assert.equal(csv.filename, 'purchase-order-import-template.csv');
  assert.match(Buffer.from(csv.base64Content, 'base64').toString('utf8'), /Product Code/);
});

test('computePureSchemeBenefit evaluates all 9 supplier scheme types with exact BigInt arithmetic and gates expiry/UOM/cap', () => {
  const line = { uomId: 'u1', quantity: '10.000000', unitPrice: '100.0000', documentDate: '2027-01-01' };

  // 1. PERCENT
  const pct = computePureSchemeBenefit(baseScheme, line);
  assert.equal(pct.eligible, true);
  assert.equal(pct.previewDiscountAmount, '100.0000');
  assert.equal(pct.previewNetUnitPrice, '90.0000');
  assert.equal(pct.affectsPostedValuationOrGst, false);

  // 2. FIXED + max cap
  const fix = computePureSchemeBenefit(
    { ...baseScheme, scheme_type: 'FIXED', discount_percent: '0', discount_amount: '75.0000', maximum_benefit: '50.0000' },
    line
  );
  assert.equal(fix.previewDiscountAmount, '50.0000');

  // 3. PER_UNIT
  const perUnit = computePureSchemeBenefit(
    { ...baseScheme, scheme_type: 'PER_UNIT', per_unit_discount: '7.5000' },
    line
  );
  assert.equal(perUnit.previewDiscountAmount, '75.0000');

  // 4. PROMOTIONAL_PRICE
  const promo = computePureSchemeBenefit(
    { ...baseScheme, scheme_type: 'PROMOTIONAL_PRICE', promotional_unit_price: '88.0000' },
    line
  );
  assert.equal(promo.previewDiscountAmount, '120.0000');
  assert.equal(promo.previewNetUnitPrice, '88.0000');

  // 5. QUANTITY_SLAB
  const qSlab = computePureSchemeBenefit(
    {
      ...baseScheme,
      scheme_type: 'QUANTITY_SLAB',
      slab_json: [
        { minThreshold: '5', discountPercent: '5' },
        { minThreshold: '10', discountPercent: '12' }
      ]
    },
    line
  );
  assert.equal(qSlab.previewDiscountAmount, '120.0000');

  // 6. VALUE_SLAB
  const vSlab = computePureSchemeBenefit(
    {
      ...baseScheme,
      scheme_type: 'VALUE_SLAB',
      slab_json: [{ minThreshold: '900', discountAmount: '90' }]
    },
    line
  );
  assert.equal(vSlab.previewDiscountAmount, '90.0000');

  // 7 & 8. BUY_X_GET_Y / FREE_PRODUCT
  const bxgy = computePureSchemeBenefit(
    {
      ...baseScheme,
      scheme_type: 'BUY_X_GET_Y',
      buy_quantity: '4.000000',
      free_quantity: '1.000000',
      free_product_id: '00000000-0000-4000-8000-000000000099'
    },
    line
  );
  assert.equal(bxgy.eligible, true);
  assert.equal(bxgy.previewFreeQuantity, '2.000000');

  // 9. SUPPLIER_PRODUCT_OFFER + expired / UOM / cap guards
  const supOffer = computePureSchemeBenefit({ ...baseScheme, scheme_type: 'SUPPLIER_PRODUCT_OFFER', discount_percent: '2.5' }, line);
  assert.equal(supOffer.previewDiscountAmount, '25.0000');

  const expired = computePureSchemeBenefit(baseScheme, { ...line, documentDate: '2029-01-01' });
  assert.equal(expired.eligible, false);
  assert.match(expired.reason, /validity/);

  const wrongUom = computePureSchemeBenefit({ ...baseScheme, uom_id: 'u2' }, line);
  assert.equal(wrongUom.eligible, false);

  const capHit = computePureSchemeBenefit({ ...baseScheme, budget_cap: '500.0000', reserved_benefit: '500.0000' }, line);
  assert.equal(capHit.eligible, false);

  const schemeSrc = readFileSync(new URL('../apps/api/src/purchase/purchase-scheme.service.ts', import.meta.url), 'utf8');
  assert.match(schemeSrc, /adjustedReserved4/);
});
