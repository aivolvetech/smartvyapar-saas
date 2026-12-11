import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGstTaxBreakdown,
  parseDecimalScaled
} from '../packages/shared-types/dist/index.js';
import { allocateSalesSnapshot } from '../apps/api/dist/sales/sales-amounts.js';
const tax = (unitPrice, quantity, taxInclusive = false, supplyType = 'INTRA_STATE') =>
  calculateGstTaxBreakdown({
    taxRateId: 'qa',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    cessPercent: '0',
    roundingMode: 'HALF_UP',
    roundingScale: 2,
    unitPrice,
    quantity,
    taxInclusive,
    supplyType
  });
test('sales GST preserves paise for inclusive, exclusive and interstate goods', () => {
  const exclusive = tax('10.25', '3');
  assert.equal(exclusive.gross_amount, '36.29');
  assert.equal(exclusive.taxable_amount, '30.75');
  const inclusive = tax('118', '2', true);
  assert.equal(inclusive.taxable_amount, '200.00');
  assert.equal(inclusive.cgst_amount, '18.00');
  assert.equal(inclusive.sgst_amount, '18.00');
  const interstate = tax('100', '1', false, 'INTER_STATE');
  assert.equal(interstate.igst_amount, '18.00');
  assert.equal(interstate.cgst_amount, '0.00');
});
test('partial sales snapshot allocation conserves every original component and final remainder', () => {
  const source = tax('0.07', '3');
  const allocated = [];
  for (let i = 0; i < 3; i++)
    allocated.push(allocateSalesSnapshot(source, allocated, BigInt(3 - i) * 1000000n, 1000000n));
  for (const f of [
    'taxable_amount',
    'cgst_amount',
    'sgst_amount',
    'igst_amount',
    'cess_amount',
    'total_tax_amount',
    'gross_amount'
  ])
    assert.equal(
      allocated.reduce((s, p) => s + parseDecimalScaled(p[f], 4), 0n),
      parseDecimalScaled(source[f], 4)
    );
  for (const p of allocated)
    assert.equal(
      parseDecimalScaled(p.gross_amount, 4),
      parseDecimalScaled(p.taxable_amount, 4) + parseDecimalScaled(p.total_tax_amount, 4)
    );
});
test('sales snapshot allocation rejects over-credit and zero quantities', () => {
  const s = tax('100', '1');
  assert.throws(() => allocateSalesSnapshot(s, [], 1000000n, 1000001n), RangeError);
  assert.throws(() => allocateSalesSnapshot(s, [], 1000000n, 0n), RangeError);
});
