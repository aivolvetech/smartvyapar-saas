import type { TenantContext } from '@sv/shared-types';

export const MODULES = [
  {
    key: 'sales',
    label: 'Sales',
    permission: 'sales.read',
    description: 'Orders, billing and customer transactions'
  },
  {
    key: 'inventory',
    label: 'Inventory',
    permission: 'inventory.read',
    description: 'Stock availability and warehouse operations'
  },
  {
    key: 'purchase',
    label: 'Purchases',
    permission: 'purchase.read',
    description: 'Purchase orders, receipts and suppliers'
  },
  {
    key: 'accounting',
    label: 'Accounting',
    permission: 'accounting.read',
    description: 'Books, vouchers and financial reports'
  },
  {
    key: 'distribution',
    label: 'Distribution',
    permission: 'distribution.read',
    description: 'Field sales, routes and collections'
  }
] as const;

/** Presentation only. Every API request still passes the server's current licensing and scope checks. */
export function visibleModules(context: TenantContext) {
  return MODULES.filter(
    (module) =>
      context.features.some(
        (feature) =>
          feature === module.key ||
          feature.startsWith(`${module.key}.`) ||
          feature.startsWith(`${module.key}_`)
      ) && context.grants.includes(module.permission)
  );
}
