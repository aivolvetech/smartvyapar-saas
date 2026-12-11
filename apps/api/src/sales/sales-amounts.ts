import {
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  type TaxCalculationBreakdownDto
} from '@sv/shared-types';
const componentFields = [
  'taxable_amount',
  'cgst_amount',
  'sgst_amount',
  'igst_amount',
  'cess_amount'
] as const;
/** Allocate remaining immutable components; the final slice consumes every remainder. */
export function allocateSalesSnapshot(
  source: TaxCalculationBreakdownDto,
  previous: TaxCalculationBreakdownDto[],
  remaining: bigint,
  quantity: bigint
): TaxCalculationBreakdownDto {
  if (quantity <= 0n || quantity > remaining)
    throw new RangeError('Quantity exceeds remaining source quantity');
  const result = { ...source };
  for (const field of componentFields) {
    const available =
      parseDecimalScaled(source[field], 4) -
      previous.reduce((s, p) => s + parseDecimalScaled(p[field], 4), 0n);
    if (available < 0n) throw new RangeError('Allocated amount exceeds source snapshot');
    result[field] = formatScaledDecimal(
      divideBigIntWithRounding(available * quantity, remaining, 'HALF_UP'),
      4,
      4
    );
  }
  const tax = componentFields.slice(1).reduce((s, f) => s + parseDecimalScaled(result[f], 4), 0n);
  result.total_tax_amount = formatScaledDecimal(tax, 4, 4);
  result.gross_amount = formatScaledDecimal(
    parseDecimalScaled(result.taxable_amount, 4) + tax,
    4,
    4
  );
  return result;
}
