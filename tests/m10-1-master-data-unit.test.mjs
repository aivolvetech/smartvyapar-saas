import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  calculateGstTaxBreakdown,
  convertUomQuantityExact,
  detectCategoryHierarchyCycle,
  divideBigIntWithRounding,
  formatScaledDecimal,
  maskSensitiveBankAccount,
  parseDecimalScaled,
  validateHsnSacCode,
  validateIndianGstinAndPan,
  validateSafeImageUrl
} from '../packages/shared-types/dist/index.js';

test('M10.1 unit: exact BigInt decimal parsing and rounding modes prevent binary float drift', () => {
  const a = parseDecimalScaled('0.1', 6);
  const b = parseDecimalScaled('0.2', 6);
  assert.equal(formatScaledDecimal(a + b, 6, 2), '0.30');

  assert.equal(divideBigIntWithRounding(5n, 2n, 'HALF_UP'), 3n);
  assert.equal(divideBigIntWithRounding(5n, 2n, 'HALF_EVEN'), 2n); // 2.5 -> even 2
  assert.equal(divideBigIntWithRounding(7n, 2n, 'HALF_EVEN'), 4n); // 3.5 -> even 4
  assert.equal(divideBigIntWithRounding(5n, 2n, 'CEILING'), 3n);
  assert.equal(divideBigIntWithRounding(5n, 2n, 'FLOOR'), 2n);
  assert.throws(() => divideBigIntWithRounding(5n, 0n, 'HALF_UP'), /Division by zero/);
});

test('M10.1 unit: GST tax breakdown computes CGST/SGST, IGST, inclusive, nearest rupee, and exempt vs zero-rated', () => {
  // Exclusive Intra-State 18% GST
  const intra = calculateGstTaxBreakdown({
    taxRateId: 't1',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    cessPercent: '0',
    roundingMode: 'HALF_UP',
    roundingScale: 2,
    unitPrice: '100.00',
    quantity: '2',
    taxInclusive: false,
    supplyType: 'INTRA_STATE'
  });
  assert.equal(intra.taxable_amount, '200.00');
  assert.equal(intra.cgst_amount, '18.00');
  assert.equal(intra.sgst_amount, '18.00');
  assert.equal(intra.igst_amount, '0.00');
  assert.equal(intra.total_tax_amount, '36.00');
  assert.equal(intra.gross_amount, '236.00');

  // Exclusive Inter-State 18% GST
  const inter = calculateGstTaxBreakdown({
    taxRateId: 't1',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    unitPrice: '100.00',
    quantity: '2',
    taxInclusive: false,
    supplyType: 'INTER_STATE'
  });
  assert.equal(inter.cgst_amount, '0.00');
  assert.equal(inter.sgst_amount, '0.00');
  assert.equal(inter.igst_amount, '36.00');
  assert.equal(inter.gross_amount, '236.00');

  // Inclusive Intra-State 18% GST reconciles exactly to gross total
  const incl = calculateGstTaxBreakdown({
    taxRateId: 't1',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    unitPrice: '118.00',
    quantity: '1',
    taxInclusive: true,
    supplyType: 'INTRA_STATE'
  });
  assert.equal(incl.taxable_amount, '100.00');
  assert.equal(incl.cgst_amount, '9.00');
  assert.equal(incl.sgst_amount, '9.00');
  assert.equal(incl.gross_amount, '118.00');

  // Penny reconciliation when inclusive total is 100.00 at 18%
  const incl100 = calculateGstTaxBreakdown({
    taxRateId: 't1',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    unitPrice: '100.00',
    quantity: '1',
    taxInclusive: true,
    supplyType: 'INTRA_STATE'
  });
  const reconSum =
    parseDecimalScaled(incl100.taxable_amount, 2) + parseDecimalScaled(incl100.total_tax_amount, 2);
  assert.equal(formatScaledDecimal(reconSum, 2, 2), incl100.gross_amount);
  assert.equal(incl100.gross_amount, '100.00');

  // NEAREST_RUPEE (CGST Sec 170)
  const nearestUp = calculateGstTaxBreakdown({
    taxRateId: 't2',
    taxCode: 'GST5',
    taxType: 'GST',
    ratePercent: '5',
    cgstPercent: '2.5',
    sgstPercent: '2.5',
    igstPercent: '5',
    roundingMode: 'NEAREST_RUPEE',
    roundingScale: 0,
    unitPrice: '100.00',
    quantity: '1',
    taxInclusive: false,
    supplyType: 'INTRA_STATE'
  });
  assert.equal(nearestUp.cgst_amount, '3.00'); // 2.50 -> 3.00
  assert.equal(nearestUp.sgst_amount, '3.00');

  // Separate classifications: EXEMPT vs ZERO_RATED
  const exempt = calculateGstTaxBreakdown({
    taxRateId: 't3',
    taxCode: 'EXEMPT0',
    taxType: 'EXEMPT',
    ratePercent: '0',
    cgstPercent: '0',
    sgstPercent: '0',
    igstPercent: '0',
    unitPrice: '500.00',
    quantity: '1',
    taxInclusive: false,
    supplyType: 'INTRA_STATE'
  });
  assert.equal(exempt.tax_type, 'EXEMPT');
  assert.equal(exempt.total_tax_amount, '0.00');

  const zeroRated = calculateGstTaxBreakdown({
    taxRateId: 't4',
    taxCode: 'ZERO0',
    taxType: 'ZERO_RATED',
    ratePercent: '0',
    cgstPercent: '0',
    sgstPercent: '0',
    igstPercent: '0',
    unitPrice: '500.00',
    quantity: '1',
    taxInclusive: false,
    supplyType: 'INTER_STATE'
  });
  assert.equal(zeroRated.tax_type, 'ZERO_RATED');
  assert.equal(zeroRated.total_tax_amount, '0.00');
});

test('M10.1 unit: UOM exact conversions and integer-only enforcement', () => {
  const casesToPcs = convertUomQuantityExact({
    quantity: '5',
    fromConversionFactorToBase: '12',
    toConversionFactorToBase: '1',
    toDecimalAllowed: false,
    toDecimalPlaces: 0
  });
  assert.equal(casesToPcs.convertedQuantity, '60');
  assert.equal(casesToPcs.baseQuantity, '60.000');

  const gmToKg = convertUomQuantityExact({
    quantity: '2500',
    fromConversionFactorToBase: '0.001',
    toConversionFactorToBase: '1',
    toDecimalAllowed: true,
    toDecimalPlaces: 3
  });
  assert.equal(gmToKg.convertedQuantity, '2.500');

  assert.throws(
    () =>
      convertUomQuantityExact({
        quantity: '7',
        fromConversionFactorToBase: '1',
        toConversionFactorToBase: '12',
        toDecimalAllowed: false,
        toDecimalPlaces: 0
      }),
    /fraction not permitted/
  );
  assert.throws(
    () =>
      convertUomQuantityExact({
        quantity: '1',
        fromConversionFactorToBase: '0',
        toConversionFactorToBase: '1',
        toDecimalAllowed: true,
        toDecimalPlaces: 2
      }),
    /strictly positive/
  );

  // M10.2 Phase 0: Preserve full precision & reject incompatible UOM precision instead of truncating
  const fullPrec = convertUomQuantityExact({
    quantity: '0.123456',
    fromConversionFactorToBase: '1',
    toConversionFactorToBase: '0.000001',
    fromDecimalAllowed: true,
    fromDecimalPlaces: 6,
    toDecimalAllowed: false,
    toDecimalPlaces: 0
  });
  assert.equal(fullPrec.convertedQuantity, '123456');
  assert.equal(fullPrec.baseQuantity, '0.123456');

  assert.throws(
    () =>
      convertUomQuantityExact({
        quantity: '1.234',
        fromConversionFactorToBase: '1',
        toConversionFactorToBase: '1',
        fromDecimalAllowed: true,
        fromDecimalPlaces: 2,
        toDecimalAllowed: true,
        toDecimalPlaces: 2
      }),
    /exceeding configured precision \(2\)/
  );
  assert.throws(
    () =>
      convertUomQuantityExact({
        quantity: '2.5',
        fromConversionFactorToBase: '0.001',
        toConversionFactorToBase: '1',
        fromDecimalAllowed: true,
        fromDecimalPlaces: 3,
        toDecimalAllowed: true,
        toDecimalPlaces: 3
      }),
    /incompatible with target UOM/
  );
});

test('M10.1 unit: GSTIN/PAN/HSN validation, category cycle detection, bank masking, and XSS image rejection', () => {
  assert.equal(validateIndianGstinAndPan('27AAPFU0939F1ZV', 'AAPFU0939F').valid, true);
  assert.equal(validateIndianGstinAndPan('96AAPFU0939F1ZV', null).valid, false);
  assert.equal(validateIndianGstinAndPan('27AAPFU0939F1ZV', 'BBPFU0939F').valid, false);
  assert.equal(validateHsnSacCode('2201'), true);
  assert.equal(validateHsnSacCode('22011010'), true);
  assert.equal(validateHsnSacCode('221'), false);

  const edges = [
    { id: 'c1', parent_category_id: null },
    { id: 'c2', parent_category_id: 'c1' },
    { id: 'c3', parent_category_id: 'c2' }
  ];
  assert.equal(detectCategoryHierarchyCycle(edges, 'c1', 'c3'), true);
  assert.equal(detectCategoryHierarchyCycle(edges, 'c1', 'c1'), true);
  assert.equal(detectCategoryHierarchyCycle(edges, 'c3', 'c1'), false);

  assert.equal(maskSensitiveBankAccount('123456789012'), '********9012');
  assert.equal(maskSensitiveBankAccount('123'), '****');
  assert.equal(maskSensitiveBankAccount(null), null);

  assert.equal(validateSafeImageUrl('javascript:alert(1)').valid, false);
  assert.equal(validateSafeImageUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').valid, false);
  assert.equal(validateSafeImageUrl('https://cdn.example.com/item.png').valid, true);
});

test('M10.1 unit: migration 025 preserves FORCE RLS, append-only price history, and M10.1 commercial permissions', () => {
  const sql = fs.readFileSync('packages/database/migrations/025_m10_1_master_data_pricing.sql', 'utf8');
  const expectedTables = [
    'product_category',
    'brand',
    'unit_of_measure',
    'tax_rate',
    'price_book',
    'product',
    'product_barcode',
    'product_uom',
    'customer',
    'customer_address',
    'supplier',
    'supplier_product',
    'price_book_entry',
    'price_book_tier',
    'price_revision_history'
  ];
  for (const tbl of expectedTables) {
    assert.ok(sql.includes(`ENABLE ROW LEVEL SECURITY`) && sql.includes(`sv_data.${tbl}`), `Missing RLS on ${tbl}`);
    assert.ok(sql.includes(`FORCE ROW LEVEL SECURITY`), `Missing FORCE RLS in 025`);
  }
  assert.ok(sql.includes('prevent_history_mutation()'), 'Missing immutable trigger on price_revision_history');
  assert.ok(
    sql.includes('REVOKE ALL ON sv_data.price_revision_history') &&
      sql.includes('GRANT SELECT, INSERT ON sv_data.price_revision_history TO sv_tenant_api'),
    'Missing append-only privileges on price_revision_history'
  );
  assert.ok(sql.includes('suppliers.bank_details.read'), 'Missing restricted supplier banking read permission');
  assert.ok(sql.includes('tax_configuration'), 'Missing tax_configuration feature');
  assert.ok(!sql.includes('gst_management'), 'gst_management statutory filing must not be enabled in M10.1');
});
