import type { TenantContext } from '@sv/shared-types';

export type ImportEntity = 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER' | 'OPENING_STOCK';
export type QuickAction = {
  id: string;
  group: string;
  label: string;
  route: string;
  permissions: string[];
  write?: boolean;
  create?: boolean;
  entity?: ImportEntity;
};

const ACTIONS: QuickAction[] = [
  {
    id: 'new-order',
    group: 'Sales & purchase',
    label: 'New Sales Order',
    route: 'sales-orders',
    permissions: ['sales.read', 'sales.order.create'],
    write: true,
    create: true
  },
  {
    id: 'new-invoice',
    group: 'Sales & purchase',
    label: 'New Sales Invoice',
    route: 'sales-invoices',
    permissions: ['sales.read', 'sales.invoice.post'],
    write: true,
    create: true
  },
  {
    id: 'pos',
    group: 'Sales & purchase',
    label: 'POS Billing',
    route: 'sales-pos',
    permissions: ['sales.read', 'sales.invoice.post'],
    write: true
  },
  {
    id: 'new-po',
    group: 'Sales & purchase',
    label: 'New Purchase Order',
    route: 'purchase-orders',
    permissions: ['purchase.read', 'purchase.order.create'],
    write: true,
    create: true
  },
  {
    id: 'new-purchase',
    group: 'Sales & purchase',
    label: 'Direct Purchase',
    route: 'purchase-invoices',
    permissions: ['purchase.read', 'purchase.invoice.post'],
    write: true,
    create: true
  },
  {
    id: 'new-product',
    group: 'Masters',
    label: 'New Product',
    route: 'products',
    permissions: ['products.read', 'products.create'],
    write: true,
    create: true
  },
  {
    id: 'new-customer',
    group: 'Masters',
    label: 'New Customer',
    route: 'customers',
    permissions: ['customers.read', 'customers.create'],
    write: true,
    create: true
  },
  {
    id: 'new-supplier',
    group: 'Masters',
    label: 'New Supplier',
    route: 'suppliers',
    permissions: ['suppliers.read', 'suppliers.create'],
    write: true,
    create: true
  },
  {
    id: 'import-products',
    group: 'Data import',
    label: 'Import Products',
    route: 'products',
    permissions: ['products.read', 'products.create'],
    write: true,
    entity: 'PRODUCT'
  },
  {
    id: 'import-customers',
    group: 'Data import',
    label: 'Import Customers',
    route: 'customers',
    permissions: ['customers.read', 'customers.create'],
    write: true,
    entity: 'CUSTOMER'
  },
  {
    id: 'import-suppliers',
    group: 'Data import',
    label: 'Import Suppliers',
    route: 'suppliers',
    permissions: ['suppliers.read', 'suppliers.create'],
    write: true,
    entity: 'SUPPLIER'
  },
  {
    id: 'import-stock',
    group: 'Data import',
    label: 'Import Opening Stock',
    route: 'stock-overview',
    permissions: ['inventory.read', 'inventory.transaction.create', 'inventory.opening.post'],
    write: true,
    entity: 'OPENING_STOCK'
  },
  {
    id: 'receipts',
    group: 'Daily work',
    label: 'Receipt Vouchers',
    route: 'receipt-vouchers',
    permissions: ['accounting.read']
  },
  {
    id: 'payments',
    group: 'Daily work',
    label: 'Payment Vouchers',
    route: 'payment-vouchers',
    permissions: ['accounting.read']
  },
  {
    id: 'stock',
    group: 'Daily work',
    label: 'Stock Overview',
    route: 'stock-overview',
    permissions: ['inventory.read']
  },
  {
    id: 'approvals',
    group: 'Daily work',
    label: 'My Approvals & Tasks',
    route: 'approvals',
    permissions: []
  }
];

export function availableQuickActions(
  ctx: TenantContext,
  allowedRoutes: ReadonlySet<string>
): QuickAction[] {
  return ACTIONS.filter(
    (action) =>
      allowedRoutes.has(action.route) &&
      (!action.write || (ctx.license?.status === 'ACTIVE' && !ctx.isReadOnly)) &&
      action.permissions.every((permission) =>
        (ctx.effectivePermissions ?? ctx.grants).includes(permission)
      )
  );
}

export function isQuickActionsShortcut(
  event: Pick<
    KeyboardEvent,
    'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'repeat' | 'isComposing'
  >
) {
  return (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.repeat &&
    !event.isComposing &&
    event.key.toLowerCase() === 'q'
  );
}
