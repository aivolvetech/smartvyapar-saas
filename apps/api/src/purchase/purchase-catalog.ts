import type { StandardMasterObjectApiName } from '@sv/shared-types';
import type { PurchaseKind } from './purchase.schemas.js';

export const purchaseCatalog = {
  ORDER: { object: 'purchase_order', feature: 'purchase_orders', label: 'Purchase Order' },
  RECEIPT: { object: 'goods_receipt', feature: 'purchase_orders', label: 'Goods Receipt' },
  INVOICE: { object: 'purchase_invoice', feature: 'purchase_invoices', label: 'Purchase Invoice' },
  RETURN: { object: 'purchase_return', feature: 'purchase_returns', label: 'Purchase Return' },
  DEBIT_NOTE: {
    object: 'supplier_debit_note',
    feature: 'purchase_returns',
    label: 'Supplier Debit Note'
  }
} as const satisfies Record<
  PurchaseKind,
  { object: StandardMasterObjectApiName; feature: string; label: string }
>;

export function purchaseKindForObject(apiName: string): PurchaseKind | undefined {
  return (Object.keys(purchaseCatalog) as PurchaseKind[]).find(
    (kind) => purchaseCatalog[kind].object === apiName
  );
}
