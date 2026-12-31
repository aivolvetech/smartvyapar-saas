export type EnterpriseObjectSource = 'standard' | 'custom' | 'platform';

export interface EnterpriseObjectMetadata {
  apiName: string;
  label: string;
  pluralLabel: string;
  icon: string;
  source: EnterpriseObjectSource;
  /** Backend-derived fields and actions are supplied by the caller at runtime. */
}

const STANDARD_OBJECTS: ReadonlyArray<Omit<EnterpriseObjectMetadata, 'source'>> = [
  { apiName: 'product', label: 'Product', pluralLabel: 'Products', icon: 'box' },
  { apiName: 'customer', label: 'Customer', pluralLabel: 'Customers', icon: 'users' },
  { apiName: 'supplier', label: 'Supplier', pluralLabel: 'Suppliers', icon: 'users' },
  { apiName: 'product_category', label: 'Product Category', pluralLabel: 'Product Categories', icon: 'box' },
  { apiName: 'brand', label: 'Brand', pluralLabel: 'Brands', icon: 'tag' },
  { apiName: 'tax_rate', label: 'Tax Rate', pluralLabel: 'Tax Rates', icon: 'percent' },
  { apiName: 'price_book', label: 'Price Book', pluralLabel: 'Price Books', icon: 'currency' },
  { apiName: 'warehouse_location', label: 'Warehouse Location', pluralLabel: 'Warehouse Locations', icon: 'warehouse' },
  { apiName: 'inventory_transaction', label: 'Inventory Transaction', pluralLabel: 'Inventory Transactions', icon: 'inventory' },
  { apiName: 'stock_transfer', label: 'Stock Transfer', pluralLabel: 'Stock Transfers', icon: 'truck' },
  { apiName: 'physical_stock_count', label: 'Physical Stock Count', pluralLabel: 'Physical Stock Counts', icon: 'inventory' },
  { apiName: 'sales_order', label: 'Sales Order', pluralLabel: 'Sales Orders', icon: 'sales' },
  { apiName: 'sales_quotation', label: 'Sales Quotation', pluralLabel: 'Sales Quotations', icon: 'sales' },
  { apiName: 'sales_delivery', label: 'Sales Delivery', pluralLabel: 'Sales Deliveries', icon: 'truck' },
  { apiName: 'sales_invoice', label: 'Sales Invoice', pluralLabel: 'Sales Invoices', icon: 'receipt' },
  { apiName: 'sales_return', label: 'Sales Return', pluralLabel: 'Sales Returns', icon: 'return' },
  { apiName: 'sales_credit_note', label: 'Sales Credit Note', pluralLabel: 'Sales Credit Notes', icon: 'receipt' },
  { apiName: 'purchase_order', label: 'Purchase Order', pluralLabel: 'Purchase Orders', icon: 'purchase' },
  { apiName: 'goods_receipt', label: 'Goods Receipt', pluralLabel: 'Goods Receipts', icon: 'warehouse' },
  { apiName: 'purchase_invoice', label: 'Purchase Invoice', pluralLabel: 'Purchase Invoices', icon: 'receipt' },
  { apiName: 'purchase_return', label: 'Purchase Return', pluralLabel: 'Purchase Returns', icon: 'return' },
  { apiName: 'supplier_debit_note', label: 'Supplier Debit Note', pluralLabel: 'Supplier Debit Notes', icon: 'receipt' },
  { apiName: 'unit_of_measure', label: 'Unit of Measure', pluralLabel: 'Units of Measure', icon: 'ruler' },
  { apiName: 'organization', label: 'Organization', pluralLabel: 'Organizations', icon: 'tenant' },
  { apiName: 'branch', label: 'Branch', pluralLabel: 'Branches', icon: 'tenant' },
  { apiName: 'warehouse', label: 'Warehouse', pluralLabel: 'Warehouses', icon: 'warehouse' },
  { apiName: 'department', label: 'Department', pluralLabel: 'Departments', icon: 'users' },
  { apiName: 'financial_year', label: 'Financial Year', pluralLabel: 'Financial Years', icon: 'calendar' },
  { apiName: 'number_sequence', label: 'Number Sequence', pluralLabel: 'Number Sequences', icon: 'number' },
  { apiName: 'accounting_account', label: 'Accounting Account', pluralLabel: 'Accounting Accounts', icon: 'billing' },
  { apiName: 'accounting_journal', label: 'Accounting Journal', pluralLabel: 'Accounting Journals', icon: 'receipt' },
  { apiName: 'accounting_voucher', label: 'Accounting Voucher', pluralLabel: 'Accounting Vouchers', icon: 'receipt' },
  { apiName: 'accounting_open_item', label: 'Accounting Open Item', pluralLabel: 'Accounting Open Items', icon: 'billing' },
  { apiName: 'accounting_allocation', label: 'Accounting Allocation', pluralLabel: 'Accounting Allocations', icon: 'billing' },
  { apiName: 'accounting_bank_transaction', label: 'Bank Transaction', pluralLabel: 'Bank Transactions', icon: 'billing' },
  { apiName: 'accounting_bank_account', label: 'Bank Account', pluralLabel: 'Bank Accounts', icon: 'billing' },
  { apiName: 'accounting_bank_reconciliation', label: 'Bank Reconciliation', pluralLabel: 'Bank Reconciliations', icon: 'billing' },
  { apiName: 'accounting_period', label: 'Accounting Period', pluralLabel: 'Accounting Periods', icon: 'calendar' },
  { apiName: 'accounting_event', label: 'Accounting Event', pluralLabel: 'Accounting Events', icon: 'audit' },
  { apiName: 'distribution_territory', label: 'Distribution Territory', pluralLabel: 'Distribution Territories', icon: 'truck' },
  { apiName: 'distribution_route', label: 'Distribution Route', pluralLabel: 'Distribution Routes', icon: 'truck' },
  { apiName: 'distribution_stop', label: 'Distribution Stop', pluralLabel: 'Distribution Stops', icon: 'truck' },
  { apiName: 'distribution_order', label: 'Distribution Order', pluralLabel: 'Distribution Orders', icon: 'sales' },
  { apiName: 'distribution_collection', label: 'Distribution Collection', pluralLabel: 'Distribution Collections', icon: 'currency' },
  { apiName: 'distribution_scheme', label: 'Distribution Scheme', pluralLabel: 'Distribution Schemes', icon: 'percent' },
  { apiName: 'distribution_claim', label: 'Distribution Claim', pluralLabel: 'Distribution Claims', icon: 'receipt' },
  { apiName: 'distribution_target', label: 'Distribution Target', pluralLabel: 'Distribution Targets', icon: 'target' },
  { apiName: 'distribution_replenishment', label: 'Distribution Replenishment', pluralLabel: 'Distribution Replenishments', icon: 'warehouse' },
  { apiName: 'distribution_hierarchy_node', label: 'Distribution Hierarchy Node', pluralLabel: 'Distribution Hierarchy Nodes', icon: 'truck' },
  { apiName: 'distribution_sales_force_assignment', label: 'Sales Force Assignment', pluralLabel: 'Sales Force Assignments', icon: 'users' },
  { apiName: 'distribution_beat_plan', label: 'Beat Plan', pluralLabel: 'Beat Plans', icon: 'calendar' },
  { apiName: 'distribution_outlet_visit', label: 'Outlet Visit', pluralLabel: 'Outlet Visits', icon: 'truck' },
  { apiName: 'distribution_stock_policy', label: 'Distribution Stock Policy', pluralLabel: 'Distribution Stock Policies', icon: 'warehouse' }
];
const PLATFORM_OBJECTS: ReadonlyArray<Omit<EnterpriseObjectMetadata, 'source'>> = [
  { apiName: 'tenant', label: 'Tenant', pluralLabel: 'Tenants', icon: 'tenant' },
  { apiName: 'subscription', label: 'Subscription', pluralLabel: 'Subscriptions', icon: 'billing' },
  { apiName: 'license_type', label: 'License Type', pluralLabel: 'License Types', icon: 'license' },
  { apiName: 'subscription_plan', label: 'Subscription Plan', pluralLabel: 'Subscription Plans', icon: 'plan' },
  { apiName: 'feature', label: 'Feature', pluralLabel: 'Features', icon: 'feature' },
  { apiName: 'platform_operator', label: 'Platform Operator', pluralLabel: 'Platform Operators', icon: 'users' },
  { apiName: 'audit_log', label: 'Audit Log', pluralLabel: 'Audit Logs', icon: 'audit' },
  { apiName: 'upgrade_request', label: 'Upgrade Request', pluralLabel: 'Upgrade Requests', icon: 'request' },
  { apiName: 'client_user', label: 'Client User', pluralLabel: 'Client Users', icon: 'users' },
  { apiName: 'profile', label: 'Profile', pluralLabel: 'Profiles', icon: 'profile' },
  { apiName: 'permission_set', label: 'Permission Set', pluralLabel: 'Permission Sets', icon: 'permissions' },
  { apiName: 'custom_object', label: 'Custom Object', pluralLabel: 'Custom Objects', icon: 'object' }
];

export const ENTERPRISE_OBJECT_METADATA: Readonly<Record<string, EnterpriseObjectMetadata>> =
  Object.fromEntries(
    [
      ...STANDARD_OBJECTS.map((object) => [object.apiName, { ...object, source: 'standard' as const }] as const),
      ...PLATFORM_OBJECTS.map((object) => [object.apiName, { ...object, source: 'platform' as const }] as const)
    ]
  );

export function resolveEnterpriseObjectMetadata(
  apiName: string,
  custom?: { label: string; pluralLabel?: string; icon?: string }
): EnterpriseObjectMetadata | undefined {
  const standard = ENTERPRISE_OBJECT_METADATA[apiName];
  if (standard) return standard;
  if (!custom) return undefined;
  return {
    apiName,
    label: custom.label,
    pluralLabel: custom.pluralLabel ?? custom.label,
    icon: custom.icon ?? 'box',
    source: 'custom'
  };
}
