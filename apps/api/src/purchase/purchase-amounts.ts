import {
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled
} from '@sv/shared-types';

export const TAX_SNAPSHOT_AMOUNTS = [
  'taxable_amount',
  'cgst_amount',
  'sgst_amount',
  'igst_amount',
  'cess_amount',
  'total_tax_amount',
  'gross_amount'
] as const;
export type PurchaseAmountField = (typeof TAX_SNAPSHOT_AMOUNTS)[number];
export type PurchaseSnapshotAmounts = Record<PurchaseAmountField, string>;

export function proratePurchaseReturn(
  source: PurchaseSnapshotAmounts,
  previous: PurchaseSnapshotAmounts,
  remaining: bigint,
  quantity: bigint
): PurchaseSnapshotAmounts {
  if (quantity <= 0n || quantity > remaining)
    throw new RangeError('Return quantity exceeds remaining source quantity');
  return Object.fromEntries(
    TAX_SNAPSHOT_AMOUNTS.map((field) => {
      const available =
        parseDecimalScaled(source[field], 4) - parseDecimalScaled(previous[field], 4);
      if (available < 0n) throw new RangeError('Posted return amounts exceed the source snapshot');
      return [
        field,
        formatScaledDecimal(
          divideBigIntWithRounding(available * quantity, remaining, 'HALF_UP'),
          4,
          4
        )
      ];
    })
  ) as PurchaseSnapshotAmounts;
}
