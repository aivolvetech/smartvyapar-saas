import { SalesWorkspace } from './sales/SalesWorkspace.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  BrandingConfig,
  BusinessApplicationDto,
  CustomTabDto,
  InAppNotificationDto,
  OrganizationDto,
  TenantBrandingDto,
  TenantContext,
  TenantSummary,
  WarehouseDto,
  WorkspaceDensity,
  WorkspacePreferenceDto,
  WorkspaceTabDescriptorDto
} from '@sv/shared-types';
import {
  RecordDetail,
  RecordList,
  WorkspaceMetricGrid,
  WorkspaceMetric,
  type ListRecord
} from '@sv/ui';
import { MyApprovalsWorkspace } from './automation/MyApprovalsWorkspace.js';
import { CatalogMastersPanel } from './master-data/CatalogMastersPanel.js';
import { PartyMasterPanel } from './master-data/PartyMasterPanel.js';
import { PriceBookPanel } from './master-data/PriceBookPanel.js';
import { ProductMasterPanel } from './master-data/ProductMasterPanel.js';
import { PurchaseWorkspace } from './purchase/PurchaseWorkspace.js';
import { InventoryOverviewPanel } from './inventory/InventoryOverviewPanel.js';
import { InventoryOperationsPanel } from './inventory/InventoryOperationsPanel.js';
import { StockTransfersPanel } from './inventory/StockTransfersPanel.js';
import { WarehouseLocationsPanel } from './inventory/WarehouseLocationsPanel.js';
import { DynamicObjectWorkspace } from './customization/DynamicObjectWorkspace.js';
import type { SetupScope } from './setup/businessSetup.js';
import { SetupWorkspace, type SetupSectionId } from './setup/SetupWorkspace.js';
import { DashboardBuilderPanel } from './workspace/DashboardBuilderPanel.js';
import {
  UniversalSearchModal,
  type UniversalSearchTarget
} from './workspace/UniversalSearchModal.js';
import { QuickActionsPanel } from './workspace/QuickActionsPanel.js';
import { QuickImportDialog } from './workspace/QuickImportDialog.js';
import { availableQuickActions, isQuickActionsShortcut, type QuickAction, type ImportEntity } from './workspace/quickActions.js';
import { AccountingWorkspace } from './accounting/AccountingWorkspace.js';
import { DistributionWorkspace } from './distribution/DistributionWorkspace.js';
import {
  AdvancedDistributionWorkspace,
  type AdvancedRoute
} from './distribution/AdvancedDistributionWorkspace.js';

type ApiClient = ReturnType<typeof createApiClient>;

type StandardRoute =
  | 'dashboard'
  | 'products'
  | 'categories'
  | 'brands'
  | 'units'
  | 'customers'
  | 'suppliers'
  | 'price-lists'
  | 'tax'
  | 'sales-dashboard'
  | 'sales-delivery'
  | 'sales-pos'
  | 'sales-sessions'
  | 'sales-held'
  | 'sales-orders'
  | 'sales-invoices'
  | 'sales-returns'
  | 'credit-notes'
  | 'purchase-dashboard'
  | 'purchase-receipts'
  | 'purchase-orders'
  | 'purchase-invoices'
  | 'purchase-returns'
  | 'debit-notes'
  | 'stock-overview'
  | 'stock-ledger'
  | 'stock-adjustments'
  | 'stock-transfers'
  | 'warehouse-management'
  | 'distribution-dashboard'
  | 'distribution-territories'
  | 'distribution-routes'
  | 'distribution-stops'
  | 'distribution-orders'
  | 'distribution-collections'
  | 'distribution-hierarchy'
  | 'distribution-field-force'
  | 'distribution-schemes'
  | 'distribution-claims'
  | 'distribution-targets'
  | 'distribution-replenishment'
  | 'distribution-reports'
  | 'customer-ledger'
  | 'supplier-ledger'
  | 'banking'
  | 'payments'
  | 'receipts'
  | 'outstanding'
  | 'accounting-dashboard'
  | 'chart-of-accounts'
  | 'general-ledger'
  | 'journal-entries'
  | 'receipt-vouchers'
  | 'payment-vouchers'
  | 'contra-vouchers'
  | 'journal-vouchers'
  | 'expense-vouchers'
  | 'opening-balances'
  | 'pending-approvals'
  | 'receivable-aging'
  | 'payable-aging'
  | 'allocations'
  | 'cash-book'
  | 'bank-book'
  | 'bank-accounts'
  | 'bank-import'
  | 'bank-reconciliation'
  | 'trial-balance'
  | 'profit-loss'
  | 'balance-sheet'
  | 'financial-periods'
  | 'accounting-events'
  | 'approvals'
  | 'administration'
  | 'reports';

const STANDARD_MASTER_OBJECT_ROUTE: Partial<Record<string, StandardRoute>> = {
  product: 'products',
  product_category: 'categories',
  brand: 'brands',
  tax_rate: 'tax',
  customer: 'customers',
  supplier: 'suppliers',
  price_book: 'price-lists',
  warehouse_location: 'warehouse-management',
  inventory_transaction: 'stock-ledger',
  stock_transfer: 'stock-transfers',
  physical_stock_count: 'stock-adjustments',
  sales_order: 'sales-orders',
  sales_quotation: 'sales-orders',
  sales_delivery: 'sales-delivery',
  sales_invoice: 'sales-invoices',
  sales_return: 'sales-returns',
  sales_credit_note: 'credit-notes',
  purchase_order: 'purchase-orders',
  goods_receipt: 'purchase-receipts',
  purchase_invoice: 'purchase-invoices',
  purchase_return: 'purchase-returns',
  supplier_debit_note: 'debit-notes'
};

type Route = StandardRoute | `custom:${string}`;

interface NavItem {
  route: StandardRoute;
  label: string;
  section: string;
  feature?: string;
}
interface NavGroup {
  area: string;
  label: string;
  icon: string;
  items: NavItem[];
}

// Presentation metadata only; the API remains authoritative for permissions and scope.
const NAVIGATION: NavGroup[] = [
  {
    area: 'Workspace',
    label: 'Workspace',
    icon: 'layout',
    items: [
      { route: 'dashboard', label: 'Dashboard', section: 'Overview' },
      { route: 'approvals', label: 'My Approvals & Tasks', section: 'Overview' }
    ]
  },
  {
    area: 'Operations',
    label: 'Master Data',
    icon: 'database',
    items: [
      {
        route: 'products',
        label: 'Products',
        section: 'Product Masters',
        feature: 'product_catalog'
      },
      {
        route: 'categories',
        label: 'Product Categories',
        section: 'Product Masters',
        feature: 'product_catalog'
      },
      { route: 'brands', label: 'Brands', section: 'Product Masters', feature: 'product_catalog' },
      {
        route: 'units',
        label: 'Units of Measure',
        section: 'Product Masters',
        feature: 'product_catalog'
      },
      {
        route: 'customers',
        label: 'Customers',
        section: 'Business Partners',
        feature: 'customer_management'
      },
      {
        route: 'suppliers',
        label: 'Suppliers',
        section: 'Business Partners',
        feature: 'supplier_management'
      },
      {
        route: 'price-lists',
        label: 'Price Lists',
        section: 'Commercial Masters',
        feature: 'pricing_management'
      },
      {
        route: 'tax',
        label: 'Tax Configuration',
        section: 'Commercial Masters',
        feature: 'tax_configuration'
      }
    ]
  },
  {
    area: 'Operations',
    label: 'Sales',
    icon: 'cart',
    items: [
      {
        route: 'sales-dashboard',
        label: 'Sales Dashboard',
        section: 'Overview',
        feature: 'sales_orders'
      },
      {
        route: 'sales-orders',
        label: 'Sales Orders',
        section: 'Order to Cash',
        feature: 'sales_orders'
      },
      {
        route: 'sales-delivery',
        label: 'Delivery and Dispatch',
        section: 'Order to Cash',
        feature: 'sales_orders'
      },
      {
        route: 'sales-invoices',
        label: 'Sales Invoices',
        section: 'Order to Cash',
        feature: 'sales_invoices'
      },
      {
        route: 'sales-returns',
        label: 'Sales Returns',
        section: 'Returns & Adjustments',
        feature: 'sales_returns'
      },
      {
        route: 'credit-notes',
        label: 'Credit Notes',
        section: 'Returns & Adjustments',
        feature: 'sales_returns'
      }
    ]
  },
  {
    area: 'Operations',
    label: 'POS',
    icon: 'receipt',
    items: [
      { route: 'sales-pos', label: 'POS Billing', section: 'Point of Sale', feature: 'pos' },
      { route: 'sales-held', label: 'Held Carts', section: 'Point of Sale', feature: 'pos' },
      { route: 'sales-sessions', label: 'POS Sessions', section: 'Point of Sale', feature: 'pos' }
    ]
  },
  {
    area: 'Operations',
    label: 'Purchase',
    icon: 'bag',
    items: [
      {
        route: 'purchase-dashboard',
        label: 'Purchase Dashboard',
        section: 'Overview',
        feature: 'purchase_orders'
      },
      {
        route: 'purchase-orders',
        label: 'Purchase Orders',
        section: 'Procurement',
        feature: 'purchase_orders'
      },
      {
        route: 'purchase-receipts',
        label: 'Goods Receipts',
        section: 'Procurement',
        feature: 'purchase_orders'
      },
      {
        route: 'purchase-invoices',
        label: 'Purchase Invoices',
        section: 'Procurement',
        feature: 'purchase_invoices'
      },
      {
        route: 'purchase-returns',
        label: 'Purchase Returns',
        section: 'Returns & Adjustments',
        feature: 'purchase_returns'
      },
      {
        route: 'debit-notes',
        label: 'Debit Notes',
        section: 'Returns & Adjustments',
        feature: 'purchase_returns'
      }
    ]
  },
  {
    area: 'Operations',
    label: 'Inventory',
    icon: 'box',
    items: [
      {
        route: 'stock-overview',
        label: 'Stock Overview',
        section: 'Stock Visibility',
        feature: 'inventory'
      },
      {
        route: 'stock-ledger',
        label: 'Stock Ledger',
        section: 'Stock Visibility',
        feature: 'inventory'
      },
      {
        route: 'stock-adjustments',
        label: 'Stock Adjustments',
        section: 'Stock Operations',
        feature: 'inventory'
      },
      {
        route: 'stock-transfers',
        label: 'Stock Transfers',
        section: 'Stock Operations',
        feature: 'warehouse_management'
      },
      {
        route: 'warehouse-management',
        label: 'Warehouse Management',
        section: 'Storage',
        feature: 'warehouse_management'
      }
    ]
  },
  {
    area: 'Operations',
    label: 'Distribution',
    icon: 'truck',
    items: [
      {
        route: 'distribution-dashboard',
        label: 'Distribution Dashboard',
        section: 'Overview',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-hierarchy',
        label: 'Hierarchy',
        section: 'Network',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-territories',
        label: 'Territories',
        section: 'Network',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-routes',
        label: 'Routes & Beats',
        section: 'Network',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-stops',
        label: 'Retailer Route Stops',
        section: 'Network',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-field-force',
        label: 'Sales Force & Visits',
        section: 'Field Operations',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-orders',
        label: 'Secondary Sales Orders',
        section: 'Field Operations',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-collections',
        label: 'Collections',
        section: 'Field Operations',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-schemes',
        label: 'Schemes & Promotions',
        section: 'Trade Programs',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-claims',
        label: 'Claims & Settlements',
        section: 'Trade Programs',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-targets',
        label: 'Sales Targets',
        section: 'Planning',
        feature: 'distribution_management'
      },
      {
        route: 'distribution-replenishment',
        label: 'Stock Replenishment',
        section: 'Planning',
        feature: 'distribution_management'
      }
    ]
  },
  {
    area: 'Finance',
    label: 'Accounting',
    icon: 'book',
    items: [
      {
        route: 'accounting-dashboard',
        label: 'Accounting Dashboard',
        section: 'Overview',
        feature: 'accounting'
      },
      {
        route: 'chart-of-accounts',
        label: 'Chart of Accounts',
        section: 'Books & Ledgers',
        feature: 'accounting'
      },
      {
        route: 'general-ledger',
        label: 'General Ledger',
        section: 'Books & Ledgers',
        feature: 'accounting'
      },
      {
        route: 'journal-entries',
        label: 'Journal Entries',
        section: 'Books & Ledgers',
        feature: 'accounting'
      },
      {
        route: 'receipt-vouchers',
        label: 'Receipt Vouchers',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'payment-vouchers',
        label: 'Payment Vouchers',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'contra-vouchers',
        label: 'Contra Vouchers',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'journal-vouchers',
        label: 'Journal Vouchers',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'expense-vouchers',
        label: 'Expense Vouchers',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'pending-approvals',
        label: 'Pending Approvals',
        section: 'Vouchers',
        feature: 'accounting'
      },
      {
        route: 'customer-ledger',
        label: 'Customer Ledger',
        section: 'Receivables & Payables',
        feature: 'accounting'
      },
      {
        route: 'supplier-ledger',
        label: 'Supplier Ledger',
        section: 'Receivables & Payables',
        feature: 'accounting'
      },
      {
        route: 'receivable-aging',
        label: 'Receivable Aging',
        section: 'Receivables & Payables',
        feature: 'accounting'
      },
      {
        route: 'payable-aging',
        label: 'Payable Aging',
        section: 'Receivables & Payables',
        feature: 'accounting'
      },
      {
        route: 'allocations',
        label: 'Payment & Credit Allocations',
        section: 'Receivables & Payables',
        feature: 'accounting'
      },
      {
        route: 'opening-balances',
        label: 'Opening Balances',
        section: 'Financial Controls',
        feature: 'accounting'
      },
      {
        route: 'financial-periods',
        label: 'Financial Periods',
        section: 'Financial Controls',
        feature: 'accounting'
      },
      {
        route: 'accounting-events',
        label: 'Accounting Event Monitor',
        section: 'Financial Controls',
        feature: 'accounting'
      },
      { route: 'payments', label: 'Payments', section: 'Legacy views', feature: 'accounting' },
      { route: 'receipts', label: 'Receipts', section: 'Legacy views', feature: 'accounting' },
      {
        route: 'outstanding',
        label: 'Outstanding Balances',
        section: 'Legacy views',
        feature: 'accounting'
      }
    ]
  },
  {
    area: 'Finance',
    label: 'Banking & Cash',
    icon: 'bank',
    items: [
      { route: 'cash-book', label: 'Cash Book', section: 'Cash & Bank', feature: 'accounting' },
      { route: 'bank-book', label: 'Bank Book', section: 'Cash & Bank', feature: 'accounting' },
      {
        route: 'bank-accounts',
        label: 'Bank Accounts',
        section: 'Cash & Bank',
        feature: 'accounting'
      },
      {
        route: 'bank-import',
        label: 'Bank Statement Import',
        section: 'Reconciliation',
        feature: 'accounting'
      },
      {
        route: 'bank-reconciliation',
        label: 'Bank Reconciliation',
        section: 'Reconciliation',
        feature: 'accounting'
      }
    ]
  },
  {
    area: 'Finance',
    label: 'Reports',
    icon: 'chart',
    items: [
      {
        route: 'trial-balance',
        label: 'Trial Balance',
        section: 'Financial Statements',
        feature: 'accounting'
      },
      {
        route: 'profit-loss',
        label: 'Profit & Loss',
        section: 'Financial Statements',
        feature: 'accounting'
      },
      {
        route: 'balance-sheet',
        label: 'Balance Sheet',
        section: 'Financial Statements',
        feature: 'accounting'
      },
      {
        route: 'distribution-reports',
        label: 'Distribution Reports',
        section: 'Distribution Reports',
        feature: 'distribution_management'
      },
      { route: 'reports', label: 'Business Reports', section: 'Coming soon' }
    ]
  },
  {
    area: 'System',
    label: 'Administration',
    icon: 'settings',
    items: [{ route: 'administration', label: 'Client Setup & Security', section: 'Setup' }]
  }
];

const DETAIL: Partial<Record<StandardRoute, { title: string; description: string }>> = {
  dashboard: {
    title: 'Executive Dashboard',
    description: 'A secure, entitlement-aware view of your distribution workspace.'
  },
  products: {
    title: 'Products',
    description: 'Product catalog, barcode, HSN, pricing and UOM management.'
  },
  categories: {
    title: 'Product Categories',
    description: 'Organize the product catalog by category and hierarchy.'
  },
  brands: { title: 'Brands', description: 'Maintain brand masters used by the product catalog.' },
  units: {
    title: 'Units of Measure',
    description: 'Configure base and alternate units of measure.'
  },
  customers: {
    title: 'Customers',
    description: 'Customer directory, credit controls and commercial profile.'
  },
  suppliers: {
    title: 'Suppliers',
    description: 'Supplier directory, GST details and procurement profile.'
  },
  'price-lists': {
    title: 'Price Lists',
    description: 'Selling price, wholesale price and MRP tiers by product.'
  },
  tax: {
    title: 'Tax Configuration',
    description: 'GST and tax configuration maintained per authorized workspace.'
  },
  'sales-dashboard': {
    title: 'Sales Dashboard',
    description: 'Posted sales documents and operational exposure.'
  },
  'sales-delivery': { title: 'Delivery and Dispatch', description: 'Picking and fulfilment.' },
  'sales-pos': { title: 'POS Billing', description: 'Register checkout.' },
  'sales-held': { title: 'Held Carts', description: 'Saved invoice drafts.' },
  'sales-sessions': { title: 'POS Sessions', description: 'Cashier declarations and closing.' },
  'sales-orders': {
    title: 'Sales Orders',
    description: 'Draft, confirm and track authorized sales orders.'
  },
  'sales-invoices': {
    title: 'Sales Invoices',
    description: 'Invoice lifecycle, collections and printable invoice records.'
  },
  'sales-returns': {
    title: 'Sales Returns',
    description: 'Customer return review and stock reversal workflow.'
  },
  'credit-notes': {
    title: 'Credit Notes',
    description: 'Customer adjustments with approval and audit history.'
  },
  'purchase-dashboard': {
    title: 'Purchase Dashboard',
    description: 'Purchase approvals, receipts and invoice matching.'
  },
  'purchase-receipts': {
    title: 'Goods Receipts',
    description: 'Receipt posting and stock traceability.'
  },
  'purchase-orders': {
    title: 'Purchase Orders',
    description: 'Supplier purchase planning and approval workflow.'
  },
  'purchase-invoices': {
    title: 'Purchase Invoices',
    description: 'Procurement bills, tax validation and stock receipt lifecycle.'
  },
  'purchase-returns': {
    title: 'Purchase Returns',
    description: 'Supplier return workflow and debit-side adjustments.'
  },
  'debit-notes': {
    title: 'Debit Notes',
    description: 'Supplier adjustments with controlled financial posting.'
  },
  'stock-overview': {
    title: 'Stock Overview',
    description: 'Warehouse stock, valuation and low-stock alerts.'
  },
  'stock-ledger': {
    title: 'Stock Ledger',
    description: 'Traceable inventory movement history by product and warehouse.'
  },
  'stock-adjustments': {
    title: 'Stock Adjustments',
    description: 'Controlled damage, expiry, loss and count variance adjustments.'
  },
  'stock-transfers': {
    title: 'Stock Transfers',
    description: 'Inter-warehouse transfer workflow with stock validation.'
  },
  'warehouse-management': {
    title: 'Warehouse Management',
    description: 'Create and control warehouse access by branch and role.'
  },
  'distribution-dashboard': {
    title: 'Distribution Dashboard',
    description: 'Territory coverage, secondary orders, route activity and collections.'
  },
  'distribution-territories': {
    title: 'Distribution Territories',
    description: 'Maintain organization and branch-scoped distributor territories.'
  },
  'distribution-routes': {
    title: 'Routes & Beats',
    description: 'Plan recurring distributor routes and field beats.'
  },
  'distribution-stops': {
    title: 'Retailer Route Stops',
    description: 'Assign authorized retailer customers to route stops.'
  },
  'distribution-orders': {
    title: 'Secondary Sales Orders',
    description: 'Capture retailer orders with exact quantity, pricing and GST totals.'
  },
  'distribution-collections': {
    title: 'Collections',
    description:
      'Record and reverse distributor or retailer collection references with audit reasons.'
  },
  'distribution-hierarchy': {
    title: 'Distribution Hierarchy',
    description: 'Configure distribution levels, nodes and dated assignments.'
  },
  'distribution-field-force': {
    title: 'Sales Force & Visits',
    description: 'Assign representatives and manage outlet visits.'
  },
  'distribution-schemes': {
    title: 'Schemes & Promotions',
    description: 'Configure and approve server-calculated promotions.'
  },
  'distribution-claims': {
    title: 'Claims & Settlements',
    description: 'Review claims and settle approved reimbursements through Accounting.'
  },
  'distribution-targets': {
    title: 'Sales Targets',
    description: 'Approve targets and compare actual posted performance.'
  },
  'distribution-replenishment': {
    title: 'Stock Replenishment',
    description: 'Review stock shortages and create authorized draft Purchase Orders.'
  },
  'distribution-reports': {
    title: 'Distribution Reports',
    description: 'Scope-aware operational reports with print and CSV export.'
  },
  'customer-ledger': {
    title: 'Customer Ledger',
    description: 'Customer transactions, receipts and running balance.'
  },
  'supplier-ledger': {
    title: 'Supplier Ledger',
    description: 'Supplier transactions, payments and running balance.'
  },
  banking: {
    title: 'Banking',
    description: 'Cash and bank accounts, reconciliation and controlled entries.'
  },
  payments: {
    title: 'Payments',
    description: 'Supplier payment recording and outstanding settlement.'
  },
  receipts: {
    title: 'Receipts',
    description: 'Customer receipt recording and allocation workflow.'
  },
  outstanding: {
    title: 'Outstanding Balances',
    description: 'Receivables and payables aging by approved party.'
  },
  approvals: {
    title: 'My Approvals & Tasks',
    description:
      'Pending approval steps, submitted requests, assigned tasks and real-time in-app notifications.'
  },
  administration: {
    title: 'Client Setup & Administration',
    description:
      'Centralized setup home, users, role hierarchy, profiles, permission sets, company settings, security center & licensing.'
  },
  reports: {
    title: 'Business Reports',
    description: 'Sales, purchase, inventory and financial report workspace.'
  }
};

function NavigationIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    layout: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    database: 'M4 5a8 3 0 1 0 16 0 8 3 0 1 0-16 0 M4 5v14a8 3 0 0 0 16 0V5 M4 12a8 3 0 0 0 16 0',
    cart: 'M3 4h3l3 12h10l3-9H7 M10 20h.01 M18 20h.01',
    receipt: 'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h8 M8 16h4',
    bag: 'M5 8h14l2 13H3z M8 8V6a4 4 0 0 1 8 0v2',
    box: 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10',
    truck: 'M3 6h12v12H3z M15 10h4l3 4v4h-7 M7 20h.01 M18 20h.01',
    book: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h8',
    bank: 'M3 9l9-6 9 6z M5 12v6 M10 12v6 M14 12v6 M19 12v6 M3 21h18',
    chart: 'M4 3v18h17 M8 17v-5 M13 17V8 M18 17V5',
    settings:
      'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M5.6 18.4l2.1-2.1 M16.3 7.7l2.1-2.1 M12 6a6 6 0 1 0 0 12 6 6 0 1 0 0-12',
    star: 'M12 3l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z',
    user: 'M12 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8 M4 21v-2a8 8 0 0 1 16 0v2'
  };
  return (
    <svg
      className="rdms-category-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths.layout} />
    </svg>
  );
}

function EmptyPrototype({
  route,
  title,
  description,
  entitledSales,
  onProbeSales
}: {
  route: Route;
  title: string;
  description: string;
  entitledSales: boolean;
  onProbeSales?: () => Promise<void>;
}) {
  const isSales = route.startsWith('sales-') || route === 'credit-notes';
  return (
    <section className="rdms-prototype panel">
      <div className="rdms-prototype-icon" aria-hidden="true">
        ◫
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <span className="rdms-status">COMING SOON</span>
        <h2>{title}</h2>
        <p>{description}</p>
        <p className="rdms-muted">
          This module is scheduled for M06+. Creating transactions and importing files remain
          disabled until backend module APIs ship.
        </p>
        <div className="actions" style={{ marginBottom: 14 }}>
          <button type="button" disabled>
            Create record
          </button>
          <button type="button" disabled>
            Import CSV / Excel
          </button>
          {isSales && onProbeSales && (
            <button type="button" className="primary" onClick={() => void onProbeSales()}>
              Verify Sales Entitlement ({entitledSales ? 'Enabled' : 'Not Entitled'})
            </button>
          )}
        </div>
        <RecordList records={[]} />
      </div>
    </section>
  );
}

function Dashboard({
  tenant,
  ctx,
  orgs,
  branches,
  warehouses,
  selectedRecord,
  onOpenRecord,
  onCloseRecord,
  children
}: {
  tenant: TenantSummary | undefined;
  ctx: TenantContext;
  orgs: OrganizationDto[];
  branches: BranchDto[];
  warehouses: WarehouseDto[];
  selectedRecord: { title: string; fields: Record<string, string> } | null;
  onOpenRecord: (rec: ListRecord) => void;
  onCloseRecord: () => void;
  children?: React.ReactNode;
}) {
  const orgRecords: ListRecord[] = orgs.map((o) => ({
    id: `org:${o.id}`,
    name: `${o.code} — ${o.name} (Organization)`,
    status: o.active ? 'ACTIVE' : 'INACTIVE'
  }));
  const branchRecords: ListRecord[] = branches.map((b) => ({
    id: `br:${b.id}`,
    name: `${b.code} — ${b.name} (Branch)`,
    status: b.active ? 'ACTIVE' : 'INACTIVE'
  }));
  const directoryRecords = [...orgRecords, ...branchRecords];

  return (
    <>
      <section className="rdms-welcome">
        <div>
          <p className="eyebrow">DISTRIBUTION WORKSPACE</p>
          <h1>{tenant?.name ?? 'Smart Vyapar RDMS'}</h1>
          <p>
            Role: <strong>{ctx.role}</strong> · License:{' '}
            <strong>{ctx.license?.status ?? 'Unlicensed'}</strong> · Authorized Modules:{' '}
            <strong>{ctx.features.length}</strong> · Warehouses:{' '}
            <strong>{warehouses.length}</strong>
          </p>
        </div>
        <span className="rdms-status">{ctx.license?.status ?? 'UNLICENSED'}</span>
      </section>

      <WorkspaceMetricGrid>
        <WorkspaceMetric label="Authorized organizations" value={orgs.length} />
        <WorkspaceMetric label="Authorized branches" value={branches.length} />
        <WorkspaceMetric label="Authorized warehouses" value={warehouses.length} />
        <WorkspaceMetric label="Authorized modules" value={ctx.features.length} />
      </WorkspaceMetricGrid>
      {children}
      <div className="panel">
        <h2>Your business locations ({directoryRecords.length})</h2>
        <p className="rdms-muted">
          Organizations and branches available to your account. Select a location to see its
          details.
        </p>
        <RecordList records={directoryRecords} onOpen={onOpenRecord} />
      </div>

      {selectedRecord && (
        <RecordDetail
          title={selectedRecord.title}
          fields={selectedRecord.fields}
          actions={
            <button type="button" onClick={onCloseRecord}>
              Close
            </button>
          }
        />
      )}
    </>
  );
}

const DEFAULT_DASHBOARD_TAB: WorkspaceTabDescriptorDto = {
  id: 'mod:dashboard',
  kind: 'DASHBOARD',
  route: 'dashboard',
  title: 'Dashboard',
  pinned: true
};

export function RdmsWorkspace({
  tenantId,
  tenants,
  ctx,
  api,
  userEmail,
  branding,
  onMessage,
  onPreference,
  onSetupMfa,
  onSwitchWorkspace,
  onSignOutAll
}: {
  tenantId: string;
  tenants: TenantSummary[];
  ctx: TenantContext;
  api: ApiClient;
  userEmail: string;
  branding: BrandingConfig;
  onMessage: (message: string, kind?: 'success' | 'error') => void;
  onPreference: (mode: 'CLASSIC' | 'MODERN') => Promise<void>;
  onSetupMfa: () => void;
  onSwitchWorkspace: () => void;
  onSignOutAll?: () => void;
}) {
  const canAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  const visibleNavigation = useMemo(
    () =>
      NAVIGATION.map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            (item.route !== 'administration' || canAdmin) &&
            (!item.feature || ctx.features.includes(item.feature)) &&
            (item.feature !== 'pos' || ctx.features.includes('sales_invoices'))
        )
      })).filter((group) => group.items.length > 0),
    [canAdmin, ctx.features]
  );
  const allowedStandard = useMemo(
    () =>
      new Set<StandardRoute>([
        ...visibleNavigation.flatMap((group) => group.items.map((item) => item.route)),
        ...(ctx.features.includes('accounting') ? ['banking' as const] : [])
      ]),
    [visibleNavigation, ctx.features]
  );

  const quickActions = useMemo(() => availableQuickActions(ctx, allowedStandard), [ctx, allowedStandard]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [importEntity, setImportEntity] = useState<ImportEntity | null>(null);
  const [importRevision, setImportRevision] = useState(0);
  const [stockImportRevision, setStockImportRevision] = useState(0);
  const [route, setRoute] = useState<Route>('dashboard');
  const storageKey = 'rdms-ui:' + tenantId + ':' + userEmail;
  const [collapsed, setCollapsed] = useState(false);
  const [favorites, setFavorites] = useState<Route[]>([]);
  const [recent, setRecent] = useState<Route[]>([]);
  const [menuOverride, setMenuOverride] = useState<string | null>(null);
  const [secondaryHidden, setSecondaryHidden] = useState(false);
  const [ready, setReady] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [notificationFeed, setNotificationFeed] = useState<InAppNotificationDto[]>([]);
  const [showProfileCard, setShowProfileCard] = useState(false);

  const [orgs, setOrgs] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [customTabs, setCustomTabs] = useState<CustomTabDto[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('');
  const [selectedRecord, setSelectedRecord] = useState<{
    title: string;
    fields: Record<string, string>;
  } | null>(null);

  const [search, setSearch] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [density, setDensity] = useState<WorkspaceDensity>('comfortable');
  const [workspaceApps, setWorkspaceApps] = useState<BusinessApplicationDto[]>([]);
  const [activeAppId, setActiveAppId] = useState<string>('');
  const [tenantBranding, setTenantBranding] = useState<TenantBrandingDto | null>(null);
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePreferenceDto | null>(null);
  const [openTabs, setOpenTabs] = useState<WorkspaceTabDescriptorDto[]>([DEFAULT_DASHBOARD_TAB]);
  const [activeTabId, setActiveTabId] = useState<string>(DEFAULT_DASHBOARD_TAB.id);
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({});
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [setupSectionOverride, setSetupSectionOverride] = useState<SetupSectionId | undefined>(
    undefined
  );

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      setCollapsed(saved.collapsed === true);
      setFavorites(
        Array.isArray(saved.favorites)
          ? saved.favorites.filter((id: Route) => id in DETAIL || String(id).startsWith('custom:'))
          : []
      );
      setRecent(
        Array.isArray(saved.recent)
          ? saved.recent.filter((id: Route) => id in DETAIL || String(id).startsWith('custom:'))
          : []
      );
      if (saved.theme === 'dark' || saved.theme === 'light') {
        setTheme(saved.theme);
      }
    } catch {
      /* Preferences are optional on restricted browsers. */
    }
    setReady(true);
  }, [storageKey]);

  useEffect(() => {
    if (ready) {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ collapsed, favorites, recent, theme }));
      } catch {
        /* Storage unavailable. */
      }
    }
  }, [ready, storageKey, collapsed, favorites, recent, theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((importEntity && quickActions.some(action => action.entity === importEntity)) || e.defaultPrevented) return;
      if (isQuickActionsShortcut(e)) {
        e.preventDefault();
        setSearchModalOpen(false);
        setQuickOpen(open => !open);
        return;
      }
      if (quickOpen) return;
      if ((e.altKey || e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchModalOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickOpen, importEntity, quickActions]);

  const persistWorkspacePrefs = useCallback(
    (patch: Parameters<ApiClient['updateWorkspacePreferences']>[1]) => {
      void api
        .updateWorkspacePreferences(tenantId, patch)
        .then(setWorkspacePrefs)
        .catch(() => {
          /* Non-blocking persistence for read-only/transient errors. */
        });
    },
    [api, tenantId]
  );

  const refreshAppsAndBranding = useCallback(() => {
    void Promise.all([
      api.listWorkspaceApps(tenantId, false).catch(() => []),
      api.getTenantBranding(tenantId).catch(() => null),
      api.getWorkspacePreferences(tenantId).catch(() => null)
    ]).then(([apps, brandInfo, prefs]) => {
      setWorkspaceApps(apps);
      if (brandInfo) setTenantBranding(brandInfo);
      if (prefs) {
        setWorkspacePrefs(prefs);
        setTheme(prefs.theme);
        setDensity(prefs.density);
        if (prefs.default_app_id && apps.some((a) => a.id === prefs.default_app_id)) {
          setActiveAppId(prefs.default_app_id);
        } else if (apps[0] && !activeAppId) {
          setActiveAppId(apps[0].id);
        }
      } else if (brandInfo) {
        setTheme(brandInfo.default_theme);
        setDensity(brandInfo.default_density);
      }
    });
  }, [api, tenantId, activeAppId]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      api.listOrganizations(tenantId).catch(() => []),
      api.listBranches(tenantId).catch(() => []),
      api.listWarehouses(tenantId).catch(() => []),
      api.listCustomTabs(tenantId).catch(() => []),
      api.listWorkspaceApps(tenantId, false).catch(() => []),
      api.getTenantBranding(tenantId).catch(() => null),
      api.getWorkspacePreferences(tenantId).catch(() => null)
    ]).then(([orgList, branchList, whList, tabList, appList, brandInfo, prefs]) => {
      if (!active) return;
      setOrgs(orgList);
      setBranches(branchList);
      setWarehouses(whList);
      setCustomTabs(tabList);
      setWorkspaceApps(appList);
      if (brandInfo) setTenantBranding(brandInfo);
      if (prefs) {
        setWorkspacePrefs(prefs);
        setTheme(prefs.theme);
        setDensity(prefs.density);
        if (prefs.default_app_id && appList.some((a) => a.id === prefs.default_app_id)) {
          setActiveAppId(prefs.default_app_id);
        } else if (appList[0]) {
          setActiveAppId(appList[0].id);
        }
        const allowedObjNames = new Set(tabList.map((t) => t.object_api_name).filter(Boolean));
        const isAdminUser = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
        if (Array.isArray(prefs.open_tabs_json) && prefs.open_tabs_json.length > 0) {
          const validRestored = prefs.open_tabs_json.filter((tb) => {
            if (tb.id.startsWith('quick:new:')) return false;
            if (tb.kind === 'SETUP') return isAdminUser;
            if ((tb.kind === 'CUSTOM_OBJECT' || tb.kind === 'RECORD') && tb.objectApiName) {
              return allowedObjNames.has(tb.objectApiName);
            }
            return allowedStandard.has(tb.route as StandardRoute);
          });
          const restored = [
            DEFAULT_DASHBOARD_TAB,
            ...validRestored.filter(
              (tb) => tb.route !== 'dashboard' && tb.id !== DEFAULT_DASHBOARD_TAB.id
            )
          ];
          setOpenTabs(restored);
          setActiveTabId(DEFAULT_DASHBOARD_TAB.id);
          setRoute('dashboard');
        }
      } else if (brandInfo) {
        setTheme(brandInfo.default_theme);
        setDensity(brandInfo.default_density);
      }
      if (orgList[0]) setSelectedOrgId((prev) => prev || orgList[0]!.id);
    });
    return () => {
      active = false;
    };
  }, [api, tenantId, ctx.role, allowedStandard]);

  const refreshBusinessStructure = useCallback(async (scope?: SetupScope) => {
    try {
      const [nextOrgs, nextBranches, nextWarehouses] = await Promise.all([
        api.listOrganizations(tenantId), api.listBranches(tenantId), api.listWarehouses(tenantId)
      ]);
      setOrgs(nextOrgs);
      setBranches(nextBranches);
      setWarehouses(nextWarehouses);
      // Only use the newly configured scope if it is returned by the authorized API.
      const org = scope && nextOrgs.find(o => o.id === scope.organizationId && o.active);
      const branch = scope && org && nextBranches.find(b => b.id === scope.branchId && b.organization_id === org.id && b.active);
      const warehouse = scope && branch && nextWarehouses.find(w => w.id === scope.warehouseId && w.branch_id === branch.id && w.organization_id === branch.organization_id && w.active);
      if (org && branch && warehouse) {
        setSelectedOrgId(org.id); setSelectedBranchId(branch.id); setSelectedWarehouseId(warehouse.id);
      } else {
        setSelectedOrgId(prev => nextOrgs.some(o => o.id === prev && o.active) ? prev : nextOrgs.find(o => o.active)?.id ?? '');
        setSelectedBranchId(prev => nextBranches.some(b => b.id === prev && b.active && nextOrgs.some(o => o.id === b.organization_id && o.active)) ? prev : '');
        setSelectedWarehouseId(prev => nextWarehouses.some(w => w.id === prev && w.active && nextBranches.some(b => b.id === w.branch_id && b.active) && nextOrgs.some(o => o.id === w.organization_id && o.active)) ? prev : '');
      }
      if (scope && !(org && branch && warehouse)) {
        onMessage('The configured location is not in your current authorized access. Review user scope.', 'error');
        return false;
      }
      return true;
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Unable to refresh workspace locations. Refresh the app.', 'error');
      return false;
    }
  }, [api, tenantId, onMessage]);

  function refreshCustomTabs() {
    void api
      .listCustomTabs(tenantId)
      .then(setCustomTabs)
      .catch(() => setCustomTabs([]));
  }

  function buildTabDescriptor(id: Route, titleOverride?: string): WorkspaceTabDescriptorDto {
    if (id === 'dashboard') return DEFAULT_DASHBOARD_TAB;
    if (id === 'approvals') {
      return {
        id: 'mod:approvals',
        kind: 'APPROVALS',
        route: 'approvals',
        title: 'My Approvals & Tasks'
      };
    }
    if (id === 'administration') {
      return {
        id: 'mod:administration',
        kind: 'SETUP',
        route: 'administration',
        title: 'Client Setup'
      };
    }
    if (id.startsWith('custom:')) {
      const apiName = id.slice('custom:'.length);
      return {
        id: `obj:${apiName}`,
        kind: 'CUSTOM_OBJECT',
        route: id,
        title:
          titleOverride ?? customTabs.find((t) => t.object_api_name === apiName)?.label ?? apiName,
        objectApiName: apiName
      };
    }
    const stdTitle = titleOverride ?? getRouteTitle(id);
    return { id: `mod:${id}`, kind: 'MODULE', route: id, title: stdTitle };
  }

  function openWorkspaceTab(tab: WorkspaceTabDescriptorDto) {
    if (!tab.route.startsWith('custom:') && !allowedStandard.has(tab.route as StandardRoute)) {
      onMessage('This module is not available in your workspace.', 'error');
      return;
    }
    setMenuOverride(null);
    setSecondaryHidden(false);
    const current = openTabs.find((t) => t.id === tab.id);
    if (!current && openTabs.length >= 20) {
      onMessage('Close a workspace tab before opening another (maximum 20).', 'error');
      return;
    }
    setOpenTabs((prev) => {
      const existing = prev.find((t) => t.id === tab.id);
      const next = existing ? prev : [...prev, tab];
      const sorted = [...next.filter((t) => t.pinned), ...next.filter((t) => !t.pinned)];
      persistWorkspacePrefs({ openTabsJson: sorted });
      return sorted;
    });
    setActiveTabId(tab.id);
    setRoute(tab.route as Route);
  }

  function openRecordTab(objectApiName: string, recordId: string, title: string) {
    const mappedRoute = STANDARD_MASTER_OBJECT_ROUTE[objectApiName];
    if (mappedRoute) {
      openWorkspaceTab({
        id: `rec:${objectApiName}:${recordId}`,
        kind: 'MODULE',
        route: mappedRoute,
        title: title || objectApiName,
        objectApiName,
        recordId
      });
      return;
    }
    const tab: WorkspaceTabDescriptorDto = {
      id: `rec:${objectApiName}:${recordId}`,
      kind: 'RECORD',
      route: `custom:${objectApiName}`,
      title: title || objectApiName,
      objectApiName,
      recordId
    };
    openWorkspaceTab(tab);
  }

  function closeWorkspaceTab(tabId: string) {
    if (tabId === DEFAULT_DASHBOARD_TAB.id) return;
    if (
      dirtyTabs[tabId] &&
      !window.confirm('You have unsaved form changes in this tab. Close anyway?')
    ) {
      return;
    }
    setDirtyTabs((prev) => {
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setOpenTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== tabId);
      const next = remaining.length > 0 ? remaining : [DEFAULT_DASHBOARD_TAB];
      if (activeTabId === tabId) {
        const fallback = next[next.length - 1]!;
        setActiveTabId(fallback.id);
        setRoute(fallback.route as Route);
      }
      persistWorkspacePrefs({ openTabsJson: next });
      return next;
    });
  }

  function closeOtherTabs(keepId: string) {
    const dirtyOthers = openTabs.some((t) => t.id !== keepId && !t.pinned && dirtyTabs[t.id]);
    if (dirtyOthers && !window.confirm('Discard unsaved edits in other unpinned tabs?')) return;
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.id === keepId || t.pinned);
      persistWorkspacePrefs({ openTabsJson: next });
      return next;
    });
  }

  function closeAllTabs() {
    const anyDirty = openTabs.some((t) => !t.pinned && dirtyTabs[t.id]);
    if (anyDirty && !window.confirm('Discard unsaved edits in unpinned tabs?')) return;
    setOpenTabs((prev) => {
      const pinned = prev.filter((t) => t.pinned);
      const next = pinned.length > 0 ? pinned : [DEFAULT_DASHBOARD_TAB];
      setActiveTabId(next[0]!.id);
      setRoute(next[0]!.route as Route);
      persistWorkspacePrefs({ openTabsJson: next });
      return next;
    });
  }

  function togglePinTab(tabId: string) {
    if (tabId === DEFAULT_DASHBOARD_TAB.id) return;
    setOpenTabs((prev) => {
      const mapped = prev.map((t) => (t.id === tabId ? { ...t, pinned: !t.pinned } : t));
      const sorted = [...mapped.filter((t) => t.pinned), ...mapped.filter((t) => !t.pinned)];
      persistWorkspacePrefs({ openTabsJson: sorted });
      return sorted;
    });
  }

  function reorderTabs(fromId: string, toId: string) {
    if (fromId === toId) return;
    setOpenTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.id === fromId);
      const toIdx = prev.findIndex((t) => t.id === toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved!);
      const sorted = [...copy.filter((t) => t.pinned), ...copy.filter((t) => !t.pinned)];
      persistWorkspacePrefs({ openTabsJson: sorted });
      return sorted;
    });
  }

  function visit(id: Route) {
    if (!id.startsWith('custom:') && !allowedStandard.has(id as StandardRoute)) {
      onMessage('This module is not available in your workspace.', 'error');
      return;
    }
    setSelectedRecord(null);
    setRecent((items) => [id, ...items.filter((r) => r !== id)].slice(0, 5));
    const tab = buildTabDescriptor(id);
    openWorkspaceTab(tab);
  }

  function selectQuickAction(action: QuickAction) {
    if (!quickActions.some(item => item.id === action.id)) return;
    setQuickOpen(false);
    if (action.entity) {
      setImportEntity(action.entity);
    } else if (action.create) {
      openWorkspaceTab({ id: 'quick:new:' + action.route + ':' + crypto.randomUUID(), kind: 'MODULE', route: action.route, title: action.label });
    } else {
      visit(action.route as Route);
    }
  }

  function importAction(entity: ImportEntity) {
    const action = quickActions.find(item => item.entity === entity);
    return action ? () => selectQuickAction(action) : undefined;
  }

  function handleOpenRecord(rec: ListRecord) {
    if (rec.id.startsWith('org:')) {
      const found = orgs.find((o) => `org:${o.id}` === rec.id);
      if (found) {
        setSelectedRecord({
          title: `Organization: ${found.name}`,
          fields: {
            Code: found.code,
            'Legal Name': found.legal_name,
            Status: found.active ? 'ACTIVE' : 'INACTIVE',
            'Tax ID': found.tax_id ?? '—',
            Created: found.created_at
          }
        });
      }
    } else if (rec.id.startsWith('br:')) {
      const found = branches.find((b) => `br:${b.id}` === rec.id);
      if (found) {
        setSelectedRecord({
          title: `Branch: ${found.name}`,
          fields: {
            Code: found.code,
            Status: found.active ? 'ACTIVE' : 'INACTIVE',
            'Organization ID': found.organization_id,
            Created: found.created_at
          }
        });
      }
    }
  }

  async function probeSalesAccess() {
    try {
      const res = await api.probeSalesAccess(tenantId);
      onMessage(
        `Sales entitlement verified cleanly (feature=${res.feature}, allowed=${res.allowed}).`,
        'success'
      );
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Sales entitlement check failed.', 'error');
    }
  }

  const tenant = tenants.find((item) => item.id === tenantId);
  const getRouteTitle = (r: Route): string => {
    if (r.startsWith('custom:')) {
      const apiName = r.slice('custom:'.length);
      return customTabs.find((t) => t.object_api_name === apiName)?.label ?? apiName;
    }
    return (
      NAVIGATION.flatMap((group) => group.items).find((item) => item.route === r)?.label ??
      DETAIL[r as StandardRoute]?.title ??
      (r === 'banking' ? 'Bank Book' : r)
    );
  };
  const results = useMemo(
    () =>
      [
        ...visibleNavigation.flatMap((group) => group.items),
        ...customTabs
          .filter((t) => t.object_api_name)
          .map((t) => ({
            route: `custom:${t.object_api_name!}` as Route,
            label: t.label
          }))
      ]
        .filter((item) => item.label.toLowerCase().includes(search.toLowerCase()))
        .slice(0, 7),
    [search, customTabs, visibleNavigation]
  );
  const activeCustomTab = route.startsWith('custom:')
    ? (customTabs.find((t) => t.object_api_name === route.slice('custom:'.length)) ?? null)
    : null;
  const meta = route.startsWith('custom:')
    ? {
        title: activeCustomTab?.label ?? route.slice('custom:'.length),
        description: `Dynamic M07 business object (${route.slice('custom:'.length)})`
      }
    : {
        title: getRouteTitle(route),
        description: DETAIL[route as StandardRoute]?.description ?? ''
      };
  const visibleBranches = selectedOrgId
    ? branches.filter((b) => b.organization_id === selectedOrgId)
    : branches;
  const visibleWarehouses = selectedBranchId
    ? warehouses.filter((w) => w.branch_id === selectedBranchId)
    : warehouses;

  const quickWarehouses = visibleWarehouses.filter(w => w.active && (!selectedOrgId || w.organization_id === selectedOrgId) && (!selectedWarehouseId || w.id === selectedWarehouseId));

  const activeApp = workspaceApps.find((a) => a.id === activeAppId) ?? null;

  const activeCategory =
    menuOverride ??
    (route.startsWith('custom:')
      ? 'Custom Modules'
      : (visibleNavigation.find((group) =>
          group.items.some(
            (item) => item.route === route || (route === 'banking' && item.route === 'bank-book')
          )
        )?.label ?? 'Workspace'));
  const activeGroup = visibleNavigation.find((group) => group.label === activeCategory);
  const appNavItems = (
    activeApp?.published_config_json?.navItems ??
    activeApp?.nav_items_json ??
    []
  )
    .map((ni) => ({
      ...ni,
      mappedRoute: (ni.objectApiName
        ? `custom:${ni.objectApiName}`
        : ni.route.startsWith('object:')
          ? `custom:${ni.route.slice(7)}`
          : ni.route === 'setup'
            ? 'administration'
            : ni.route) as Route
    }))
    .filter(
      (ni) =>
        ni.mappedRoute.startsWith('custom:') || allowedStandard.has(ni.mappedRoute as StandardRoute)
    );
  const shortcutAllowed = (id: Route) =>
    id.startsWith('custom:')
      ? customTabs.some((t) => `custom:${t.object_api_name}` === id)
      : allowedStandard.has(id as StandardRoute);
  const showSecondary =
    !secondaryHidden &&
    activeCategory !== 'Administration' &&
    (activeCategory !== 'Workspace' || route !== 'dashboard' || menuOverride === 'Workspace');
  const renderMenuItem = (id: Route, label: string, key: string = id) => (
    <button
      type="button"
      key={key}
      className={route === id ? 'selected' : ''}
      aria-current={route === id ? 'page' : undefined}
      onClick={() => visit(id)}
    >
      {label}
    </button>
  );

  return (
    <div
      className={`rdms-app ${collapsed ? 'rdms-sidebar-collapsed' : ''} ${theme === 'dark' ? 'rdms-dark' : ''} ${ctx.uiMode === 'CLASSIC' ? 'rdms-classic' : ''}`}
      data-density={density}
      data-ui-mode={ctx.uiMode}
      style={{ '--rdms-teal': tenantBranding?.primary_color || '#6055d9' } as React.CSSProperties}
    >
      <aside className="rdms-sidebar" aria-label="RDMS navigation">
        <div className="rdms-sidebar-brand">
          {tenantBranding?.logo_url ? (
            <img
              src={tenantBranding.logo_url}
              alt="Tenant logo"
              style={{ width: 26, height: 26, borderRadius: 6, objectFit: 'cover' }}
            />
          ) : (
            <span>{branding.shortCode}</span>
          )}
          <strong>
            {collapsed ? '' : tenantBranding?.app_display_name || branding.productName}
          </strong>
        </div>
        <div className="rdms-org-label">
          <strong>{tenant?.name ?? 'Workspace'}</strong>
          <small>Distributor workspace</small>
        </div>
        <nav aria-label="Modules" className="rdms-categories">
          {['Workspace', 'Operations', 'Finance', 'System'].map((area) => (
            <div className="rdms-nav-group" key={area}>
              {area !== 'Workspace' && <p>{area}</p>}
              {visibleNavigation
                .filter((group) => group.area === area)
                .map((group) => (
                  <button
                    type="button"
                    key={group.label}
                    title={group.label}
                    aria-label={group.label}
                    aria-current={activeCategory === group.label ? 'true' : undefined}
                    className={activeCategory === group.label ? 'active' : ''}
                    onClick={() => {
                      if (!group.items.some((item) => item.route === route))
                        visit(group.items[0]!.route);
                      setMenuOverride(group.label);
                      setSecondaryHidden(false);
                    }}
                  >
                    <NavigationIcon name={group.icon} />
                    <span>{group.label}</span>
                    <span className="rdms-category-chevron">›</span>
                  </button>
                ))}
              {area === 'Workspace' && (
                <button
                  type="button"
                  title="Shortcuts"
                  aria-label="Shortcuts"
                  className={activeCategory === 'Shortcuts' ? 'active' : ''}
                  onClick={() => {
                    setMenuOverride('Shortcuts');
                    setSecondaryHidden(false);
                  }}
                >
                  <NavigationIcon name="star" />
                  <span>Shortcuts</span>
                  <span className="rdms-category-chevron">›</span>
                </button>
              )}
              {area === 'Operations' && customTabs.some((tab) => tab.object_api_name) && (
                <button
                  type="button"
                  title="Custom Modules"
                  aria-label="Custom Modules"
                  className={activeCategory === 'Custom Modules' ? 'active' : ''}
                  onClick={() => {
                    setMenuOverride('Custom Modules');
                    setSecondaryHidden(false);
                  }}
                >
                  <NavigationIcon name="box" />
                  <span>Custom Modules</span>
                  <span className="rdms-category-chevron">›</span>
                </button>
              )}
              {area === 'Operations' && activeApp && appNavItems.length > 0 && (
                <button
                  type="button"
                  title={activeApp.name}
                  aria-label="Application menu"
                  className={activeCategory === 'Application' ? 'active' : ''}
                  onClick={() => {
                    setMenuOverride('Application');
                    setSecondaryHidden(false);
                  }}
                >
                  <NavigationIcon name="layout" />
                  <span>{activeApp.name}</span>
                  <span className="rdms-category-chevron">›</span>
                </button>
              )}
              {area === 'System' && (
                <button
                  type="button"
                  title="Account"
                  aria-label="Account"
                  onClick={() => setShowProfileCard((v) => !v)}
                >
                  <NavigationIcon name="user" />
                  <span>Account</span>
                </button>
              )}
            </div>
          ))}
        </nav>
      </aside>

      <div className="rdms-main">
        <header className="rdms-topbar">
          <button
            className="rdms-icon-button"
            type="button"
            aria-label="Toggle navigation"
            onClick={() => setCollapsed(!collapsed)}
          >
            ☰
          </button>
          {workspaceApps.length > 0 && (
            <select
              aria-label="Switch Application"
              value={activeAppId}
              onChange={(e) => {
                const nextId = e.target.value;
                setActiveAppId(nextId);
                const chosen = workspaceApps.find((a) => a.id === nextId);
                if (chosen) {
                  persistWorkspacePrefs({ defaultAppId: chosen.id });
                  const def = chosen.default_route;
                  const targetRoute = (
                    def.startsWith('object:')
                      ? `custom:${def.slice('object:'.length)}`
                      : def === 'setup'
                        ? 'administration'
                        : def
                  ) as Route;
                  visit(targetRoute);
                } else {
                  persistWorkspacePrefs({ defaultAppId: null });
                }
              }}
              style={{ maxWidth: 190 }}
            >
              <option value="">All Workspace Modules</option>
              {workspaceApps.map((app) => (
                <option key={app.id} value={app.id}>
                  App: {app.name}
                </option>
              ))}
            </select>
          )}
          <div className="rdms-search">
            <span>⌕</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a screen…"
              aria-label="Global search"
            />
            <button
              type="button"
              onClick={() => setSearchModalOpen(true)}
              title="Universal Search (Alt+K)"
              style={{ marginLeft: 4, padding: '2px 8px', fontSize: 11 }}
            >
              Search (Alt+K)
            </button>
            {search && (
              <div className="rdms-search-results">
                {results.length ? (
                  results.map((item) => (
                    <button
                      type="button"
                      key={item.route}
                      onClick={() => {
                        visit(item.route);
                        setSearch('');
                      }}
                    >
                      {item.label}
                    </button>
                  ))
                ) : (
                  <span>No modules found</span>
                )}
              </div>
            )}
          </div>
          <button type="button" className="sv-quick-trigger" aria-keyshortcuts="Alt+Q" onClick={() => { setSearchModalOpen(false); setQuickOpen(true); }}>
            Quick Actions <kbd>Alt+Q</kbd>
          </button>
          <div className="rdms-selectors">
            <select
              aria-label="Organization"
              value={selectedOrgId}
              onChange={(e) => {
                setSelectedOrgId(e.target.value);
                setSelectedBranchId('');
                setSelectedWarehouseId('');
              }}
            >
              {orgs.length === 0 ? (
                <option value="">{tenant?.name ?? 'Organization'}</option>
              ) : (
                orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} — {o.name}
                  </option>
                ))
              )}
            </select>
            <select
              aria-label="Branch"
              value={selectedBranchId}
              onChange={(e) => {
                setSelectedBranchId(e.target.value);
                setSelectedWarehouseId('');
              }}
            >
              <option value="">All branches ({visibleBranches.length})</option>
              {visibleBranches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Warehouse"
              value={selectedWarehouseId}
              onChange={(e) => setSelectedWarehouseId(e.target.value)}
            >
              <option value="">All warehouses ({visibleWarehouses.length})</option>
              {visibleWarehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="rdms-icon-button"
            aria-label="Notifications"
            aria-expanded={notifications}
            onClick={() => {
              const next = !notifications;
              setNotifications(next);
              if (next) {
                void api
                  .listInAppNotifications(tenantId)
                  .then(setNotificationFeed)
                  .catch(() => {});
              }
            }}
          >
            ♢
            {notificationFeed.filter((n) => !n.read_at).length > 0
              ? ` (${notificationFeed.filter((n) => !n.read_at).length})`
              : ''}
          </button>
          <button
            type="button"
            className="rdms-profile"
            aria-label="Account and session"
            aria-expanded={showProfileCard}
            onClick={() => setShowProfileCard(!showProfileCard)}
          >
            <span>{userEmail.slice(0, 1).toUpperCase()}</span>
            <em>{userEmail}</em>
          </button>
        </header>

        <div className="rdms-tabbar" role="tablist" aria-label="Workspace Tabs">
          <div className="rdms-tabbar-list">
            {openTabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const isDirty = Boolean(dirtyTabs[tab.id]);
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  draggable
                  onDragStart={() => setDragTabId(tab.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragTabId) reorderTabs(dragTabId, tab.id);
                    setDragTabId(null);
                  }}
                  className={`rdms-wtab ${isActive ? 'active' : ''} ${tab.pinned ? 'pinned' : ''}`}
                >
                  <button
                    type="button"
                    className="rdms-wtab-title"
                    onClick={() => {
                      setMenuOverride(null);
                      setSecondaryHidden(false);
                      setActiveTabId(tab.id);
                      setRoute(tab.route as Route);
                    }}
                    title={tab.recordId ? tab.title : getRouteTitle(tab.route as Route)}
                  >
                    {isDirty ? '● ' : ''}
                    {tab.pinned ? '📌 ' : ''}
                    {tab.recordId ? tab.title : getRouteTitle(tab.route as Route)}
                  </button>
                  {tab.id !== DEFAULT_DASHBOARD_TAB.id && (
                    <button
                      type="button"
                      className="rdms-wtab-iconbtn"
                      title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                      aria-label={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                      onClick={() => togglePinTab(tab.id)}
                    >
                      {tab.pinned ? '◆' : '◇'}
                    </button>
                  )}
                  {openTabs.length > 1 && !tab.pinned && (
                    <button
                      type="button"
                      className="rdms-wtab-iconbtn"
                      title="Close tab"
                      aria-label={`Close ${tab.recordId ? tab.title : getRouteTitle(tab.route as Route)}`}
                      onClick={() => closeWorkspaceTab(tab.id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="actions" style={{ flexShrink: 0 }}>
            {openTabs.length > 4 && (
              <select
                className="rdms-tab-selector"
                aria-label="Switch open workspace tab"
                value=""
                onChange={(event) => {
                  const tab = openTabs.find((item) => item.id === event.target.value);
                  if (!tab) return;
                  setMenuOverride(null);
                  setSecondaryHidden(false);
                  setActiveTabId(tab.id);
                  setRoute(tab.route as Route);
                }}
              >
                <option value="">Tabs ({openTabs.length})</option>
                {openTabs.map((tab) => (
                  <option key={tab.id} value={tab.id}>
                    {tab.recordId ? tab.title : getRouteTitle(tab.route as Route)}
                  </option>
                ))}
              </select>
            )}
            {openTabs.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => closeOtherTabs(activeTabId)}
                  style={{ fontSize: 11 }}
                >
                  Close Others
                </button>
                <button type="button" onClick={closeAllTabs} style={{ fontSize: 11 }}>
                  Close All
                </button>
              </>
            )}
          </div>
        </div>
        <div className="rdms-workspace-body">
          {showSecondary && (
            <nav className="rdms-secondary" aria-label={activeCategory + ' screens'}>
              <div className="rdms-secondary-header">
                <strong>{activeCategory}</strong>
                <button
                  type="button"
                  title="Hide module menu"
                  aria-label="Hide module menu"
                  onClick={() => setSecondaryHidden(true)}
                >
                  ‹
                </button>
              </div>
              {activeGroup &&
                Array.from(new Set(activeGroup.items.map((item) => item.section))).map(
                  (section) => (
                    <div className="rdms-secondary-group" key={section}>
                      <h3>{section}</h3>
                      {activeGroup.items
                        .filter((item) => item.section === section)
                        .map((item) => renderMenuItem(item.route, item.label))}
                    </div>
                  )
                )}
              {activeCategory === 'Shortcuts' && (
                <>
                  <div className="rdms-secondary-group">
                    <h3>Favourites</h3>
                    {favorites
                      .filter(shortcutAllowed)
                      .map((id) => renderMenuItem(id, getRouteTitle(id)))}
                    {!favorites.filter(shortcutAllowed).length && <small>No favourites yet</small>}
                  </div>
                  <div className="rdms-secondary-group">
                    <h3>Recently visited</h3>
                    {recent
                      .filter(shortcutAllowed)
                      .map((id) => renderMenuItem(id, getRouteTitle(id)))}
                  </div>
                </>
              )}
              {activeCategory === 'Custom Modules' && (
                <div className="rdms-secondary-group">
                  {customTabs
                    .filter((t) => t.object_api_name)
                    .map((t) => renderMenuItem(`custom:${t.object_api_name}`, t.label))}
                </div>
              )}
              {activeCategory === 'Application' && (
                <div className="rdms-secondary-group">
                  {appNavItems.map((ni) => renderMenuItem(ni.mappedRoute, ni.label, ni.id))}
                </div>
              )}
            </nav>
          )}
          <main className="rdms-content">
            {notifications && (
              <div role="status" className="panel">
                <div className="actions" style={{ justifyContent: 'space-between' }}>
                  <h2 style={{ margin: 0 }}>In-App Notifications</h2>
                  <div className="actions">
                    <button
                      type="button"
                      onClick={() => {
                        setNotifications(false);
                        visit('approvals');
                      }}
                    >
                      Open Approvals &amp; Tasks
                    </button>
                    <button type="button" onClick={() => setNotifications(false)}>
                      Close
                    </button>
                  </div>
                </div>
                {notificationFeed.length === 0 ? (
                  <p className="rdms-muted">No notifications yet.</p>
                ) : (
                  <ul style={{ marginBottom: 0 }}>
                    {notificationFeed.slice(0, 5).map((n) => (
                      <li key={n.id}>
                        <strong>{n.title}:</strong> {n.body} {!n.read_at ? '(Unread)' : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {showProfileCard && (
              <div className="panel">
                <h2>Account &amp; Workspace Session</h2>
                <p>
                  <strong>Email:</strong> {userEmail} · <strong>Role:</strong> {ctx.role} ·{' '}
                  <strong>License:</strong> {ctx.license?.status ?? 'Unlicensed'}
                </p>
                <div className="actions">
                  <button type="button" className="primary" onClick={onSetupMfa}>
                    Verify / Set Up MFA
                  </button>
                  <button type="button" onClick={onSwitchWorkspace}>
                    Switch Workspace
                  </button>
                  {onSignOutAll && (
                    <button type="button" onClick={onSignOutAll}>
                      Sign Out All Devices
                    </button>
                  )}
                  <button type="button" onClick={() => setShowProfileCard(false)}>
                    Close
                  </button>
                </div>
              </div>
            )}

            <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <nav className="rdms-breadcrumb" aria-label="Breadcrumb" style={{ marginBottom: 0 }}>
                <span>{activeCategory}</span>
                <b>/</b>
                <span>{meta.title}</span>
              </nav>
              <button
                type="button"
                aria-pressed={favorites.includes(route)}
                onClick={() =>
                  setFavorites((items) =>
                    items.includes(route) ? items.filter((id) => id !== route) : [...items, route]
                  )
                }
              >
                {favorites.includes(route) ? '★ Remove favourite' : '☆ Add favourite'}
              </button>
            </div>

            {(
              ['stock-overview', 'stock-ledger', 'stock-adjustments', 'approvals'] as Route[]
            ).includes(route) && (
              <div className="rdms-title-row">
                <div>
                  <h1>{meta.title}</h1>
                  <p>{meta.description}</p>
                </div>
              </div>
            )}

            {openTabs.map((tab) => {
              const visible = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  className="sv-module-screen"
                  style={{ display: visible ? 'block' : 'none' }}
                >
                  {tab.id.startsWith('quick:new:') && !quickActions.some(action => action.create && action.route === tab.route) ? (
                    <section className="panel rdms-denied">This action is no longer available in your workspace.</section>
                  ) : tab.kind === 'DASHBOARD' ? (
                    <div style={{ display: 'grid', gap: 16 }}>
                      <Dashboard
                        tenant={tenant}
                        ctx={ctx}
                        orgs={orgs}
                        branches={visibleBranches}
                        warehouses={visibleWarehouses}
                        selectedRecord={selectedRecord}
                        onOpenRecord={handleOpenRecord}
                        onCloseRecord={() => setSelectedRecord(null)}
                      >
                        <div className="panel rdms-quick-actions">
                          <div className="sv-page-header"><h2>Quick actions</h2><button type="button" onClick={() => setQuickOpen(true)}>All actions · Alt+Q</button></div>
                          <div className="rdms-quick-grid">
                            {(
                              [
                                ['sales-orders', 'Sales Orders', 'cart'],
                                ['purchase-orders', 'Purchase Orders', 'bag'],
                                ['sales-pos', 'POS Billing', 'receipt'],
                                ['receipt-vouchers', 'Receive Payment', 'bank'],
                                ['approvals', 'My Approvals & Tasks', 'layout'],
                                ['administration', 'Setup & Readiness', 'settings']
                              ] as const
                            )
                              .filter(([id]) => allowedStandard.has(id))
                              .map(([id, label, icon]) => (
                                <button
                                  type="button"
                                  key={id}
                                  onClick={() => {
                                    if (id === 'administration')
                                      setSetupSectionOverride('onboarding');
                                    visit(id);
                                  }}
                                >
                                  <NavigationIcon name={icon} />
                                  {label}
                                  <span aria-hidden="true">›</span>
                                </button>
                              ))}
                          </div>
                        </div>
                        <DashboardBuilderPanel
                          tenantId={tenantId}
                          api={api}
                          canManageShared={canAdmin}
                          defaultDashboardId={
                            workspacePrefs?.default_dashboard_id ??
                            tenantBranding?.default_dashboard_id ??
                            null
                          }
                          organizations={orgs}
                          branches={visibleBranches}
                          onOpenRecord={openRecordTab}
                          onOpenApprovals={() => visit('approvals')}
                          onMessage={onMessage}
                        />
                      </Dashboard>
                    </div>
                  ) : tab.kind === 'CUSTOM_OBJECT' || tab.kind === 'RECORD' ? (
                    <DynamicObjectWorkspace
                      tenantId={tenantId}
                      objectApiName={tab.objectApiName ?? String(tab.route).replace(/^custom:/, '')}
                      api={api}
                      selectedOrgId={selectedOrgId}
                      selectedBranchId={selectedBranchId}
                      selectedWarehouseId={selectedWarehouseId}
                      initialRecordId={tab.recordId ?? null}
                      onOpenRecordTab={openRecordTab}
                      onOpenApprovals={() => visit('approvals')}
                      onDirtyChange={(dirty) =>
                        setDirtyTabs((prev) =>
                          Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty }
                        )
                      }
                      onMessage={onMessage}
                    />
                  ) : tab.kind === 'APPROVALS' ? (
                    <MyApprovalsWorkspace
                      tenantId={tenantId}
                      api={api}
                      onOpenCustomRecord={(objectApiName, recordId) => {
                        if (recordId) openRecordTab(objectApiName, recordId, objectApiName);
                        else visit(`custom:${objectApiName}`);
                      }}
                      onMessage={onMessage}
                      onNotificationsChanged={() => {
                        void api
                          .listInAppNotifications(tenantId)
                          .then(setNotificationFeed)
                          .catch(() => {});
                      }}
                    />
                  ) : tab.kind === 'SETUP' ? (
                    canAdmin ? (
                      <SetupWorkspace
                        tenantId={tenantId}
                        api={api}
                        initialSection={setupSectionOverride}
                        onMessage={onMessage}
                        onTabsUpdated={refreshCustomTabs}
                        onStructureUpdated={refreshBusinessStructure}
                        onAppsUpdated={refreshAppsAndBranding}
                        onBrandingUpdated={(b) => setTenantBranding(b)}
                        onPreferencesReset={(p) => {
                          setWorkspacePrefs(p);
                          setTheme(p.theme);
                          setDensity(p.density);
                          setOpenTabs([DEFAULT_DASHBOARD_TAB]);
                          setActiveTabId(DEFAULT_DASHBOARD_TAB.id);
                          setRoute('dashboard');
                          setMenuOverride(null);
                        }}
                        onOpenRoute={(targetRoute) => visit(targetRoute as Route)}
                      />
                    ) : (
                      <section className="panel rdms-denied">
                        <h2>Administration access required</h2>
                        <p>Your current role does not have access to tenant administration.</p>
                      </section>
                    )
                  ) : tab.route === 'products' ? (
                    <ProductMasterPanel
                      api={api}
                      initialCreate={tab.id.startsWith('quick:new:')}
                      onImport={importAction('PRODUCT')}
                      importRevision={importRevision}
                      inventoryEntitled={ctx.features.includes('inventory')}
                      tenantId={tenantId}
                      orgs={orgs}
                      branches={branches}
                      selectedOrgId={selectedOrgId}
                      selectedBranchId={selectedBranchId}
                      initialSelectedId={tab.recordId ?? undefined}
                      onDirtyChange={(dirty) =>
                        setDirtyTabs((prev) =>
                          Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty }
                        )
                      }
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'categories' ||
                    tab.route === 'brands' ||
                    tab.route === 'units' ||
                    tab.route === 'tax' ? (
                    <CatalogMastersPanel
                      mode={tab.route}
                      api={api}
                      tenantId={tenantId}
                      orgs={orgs}
                      branches={branches}
                      selectedOrgId={selectedOrgId}
                      selectedBranchId={selectedBranchId}
                      initialSelectedId={tab.recordId ?? undefined}
                      onDirtyChange={(dirty) =>
                        setDirtyTabs((prev) =>
                          Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty }
                        )
                      }
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'customers' || tab.route === 'suppliers' ? (
                    <PartyMasterPanel
                      initialCreate={tab.id.startsWith('quick:new:')}
                      onImport={importAction(tab.route === 'customers' ? 'CUSTOMER' : 'SUPPLIER')}
                      importRevision={importRevision}
                      mode={tab.route}
                      api={api}
                      tenantId={tenantId}
                      orgs={orgs}
                      branches={branches}
                      selectedOrgId={selectedOrgId}
                      selectedBranchId={selectedBranchId}
                      initialSelectedId={tab.recordId ?? undefined}
                      onDirtyChange={(dirty) =>
                        setDirtyTabs((prev) =>
                          Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty }
                        )
                      }
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'price-lists' ? (
                    <PriceBookPanel
                      api={api}
                      tenantId={tenantId}
                      orgs={orgs}
                      branches={branches}
                      selectedOrgId={selectedOrgId}
                      selectedBranchId={selectedBranchId}
                      initialSelectedId={tab.recordId ?? undefined}
                      onDirtyChange={(dirty) =>
                        setDirtyTabs((prev) =>
                          Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty }
                        )
                      }
                      onMessage={onMessage}
                    />
                  ) : tab.route.startsWith('sales-') || tab.route === 'credit-notes' ? (
                    <SalesWorkspace
                      key={tab.id}
                      initialCreate={tab.id.startsWith('quick:new:')}
                      onDirtyChange={(dirty) => setDirtyTabs(prev => Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty })}
                      api={api}
                      tenantId={tenantId}
                      warehouses={quickWarehouses}
                      canCreateOrder={ctx.license?.status === 'ACTIVE' && !ctx.isReadOnly && ctx.features.includes('sales_orders') && (ctx.effectivePermissions ?? ctx.grants).includes('sales.order.create')}
                      canCreateInvoice={ctx.license?.status === 'ACTIVE' && !ctx.isReadOnly && ctx.features.includes('sales_invoices') && (ctx.effectivePermissions ?? ctx.grants).includes('sales.invoice.post')}
                      allowedKinds={[
                        ...(ctx.features.includes('sales_orders') ? ['ORDER', 'QUOTATION', 'DELIVERY'] as const : []),
                        ...(ctx.features.includes('sales_invoices') ? ['INVOICE'] as const : []),
                        ...(ctx.features.includes('sales_returns') ? ['RETURN', 'CREDIT_NOTE'] as const : [])
                      ]}
                      sessionOnly={tab.route === 'sales-sessions'}
                      onSetupWarehouse={canAdmin ? () => {setSetupSectionOverride('company'); visit('administration');} : undefined}
                      onMessage={onMessage}
                      initialDocumentId={tab.recordId}
                      dashboard={tab.route === 'sales-dashboard'}
                      held={tab.route === 'sales-held'}
                      pos={
                        tab.route === 'sales-pos' ||
                        tab.route === 'sales-sessions' ||
                        tab.route === 'sales-held'
                      }
                      initialKind={
                        tab.route === 'sales-returns'
                          ? 'RETURN'
                          : tab.route === 'credit-notes'
                            ? 'CREDIT_NOTE'
                            : tab.route === 'sales-delivery'
                              ? 'DELIVERY'
                              : [
                                    'sales-invoices',
                                    'sales-held',
                                    'sales-pos',
                                    'sales-sessions'
                                  ].includes(tab.route)
                                ? 'INVOICE'
                                : 'ORDER'
                      }
                    />
                  ) : tab.route === 'purchase-dashboard' ||
                    tab.route === 'purchase-orders' ||
                    tab.route === 'purchase-receipts' ||
                    tab.route === 'purchase-invoices' ||
                    tab.route === 'purchase-returns' ||
                    tab.route === 'debit-notes' ? (
                    <PurchaseWorkspace
                      key={tab.id}
                      initialCreate={tab.id.startsWith('quick:new:')}
                      onDirtyChange={(dirty) => setDirtyTabs(prev => Boolean(prev[tab.id]) === dirty ? prev : { ...prev, [tab.id]: dirty })}
                      api={api}
                      tenantId={tenantId}
                      warehouses={tab.id.startsWith('quick:new:') ? quickWarehouses : visibleWarehouses}
                      onMessage={onMessage}
                      initialDocumentId={tab.recordId}
                      dashboard={tab.route === 'purchase-dashboard'}
                      initialKind={
                        tab.route === 'purchase-receipts'
                          ? 'RECEIPT'
                          : tab.route === 'purchase-invoices'
                            ? 'INVOICE'
                            : tab.route === 'purchase-returns'
                              ? 'RETURN'
                              : tab.route === 'debit-notes'
                                ? 'DEBIT_NOTE'
                                : 'ORDER'
                      }
                    />
                  ) : [
                      'distribution-hierarchy',
                      'distribution-field-force',
                      'distribution-schemes',
                      'distribution-claims',
                      'distribution-targets',
                      'distribution-replenishment',
                      'distribution-reports'
                    ].includes(tab.route) ? (
                    <AdvancedDistributionWorkspace
                      key={tab.id}
                      api={api}
                      tenantId={tenantId}
                      route={tab.route as AdvancedRoute}
                      organizations={orgs}
                      branches={visibleBranches}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : tab.route.startsWith('distribution-') ? (
                    <DistributionWorkspace
                      key={tab.id}
                      api={api}
                      tenantId={tenantId}
                      route={
                        tab.route as
                          | 'distribution-dashboard'
                          | 'distribution-territories'
                          | 'distribution-routes'
                          | 'distribution-stops'
                          | 'distribution-orders'
                          | 'distribution-collections'
                      }
                      organizations={orgs}
                      branches={visibleBranches}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : [
                      'customer-ledger',
                      'supplier-ledger',
                      'banking',
                      'payments',
                      'receipts',
                      'outstanding',
                      'accounting-dashboard',
                      'chart-of-accounts',
                      'general-ledger',
                      'journal-entries',
                      'receipt-vouchers',
                      'payment-vouchers',
                      'contra-vouchers',
                      'journal-vouchers',
                      'expense-vouchers',
                      'opening-balances',
                      'pending-approvals',
                      'receivable-aging',
                      'payable-aging',
                      'allocations',
                      'cash-book',
                      'bank-book',
                      'bank-accounts',
                      'bank-import',
                      'bank-reconciliation',
                      'trial-balance',
                      'profit-loss',
                      'balance-sheet',
                      'financial-periods',
                      'accounting-events'
                    ].includes(tab.route) ? (
                    <AccountingWorkspace
                      api={api}
                      tenantId={tenantId}
                      organizations={orgs}
                      branches={visibleBranches}
                      route={tab.route}
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'stock-overview' ? (
                    <InventoryOverviewPanel
                      onImport={importAction('OPENING_STOCK')}
                      importRevision={stockImportRevision}
                      api={api}
                      tenantId={tenantId}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'stock-ledger' || tab.route === 'stock-adjustments' ? (
                    <InventoryOperationsPanel
                      mode={tab.route}
                      api={api}
                      tenantId={tenantId}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'stock-transfers' ? (
                    <StockTransfersPanel
                      api={api}
                      tenantId={tenantId}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : tab.route === 'warehouse-management' ? (
                    <WarehouseLocationsPanel
                      api={api}
                      tenantId={tenantId}
                      warehouses={visibleWarehouses}
                      onMessage={onMessage}
                    />
                  ) : (
                    <EmptyPrototype
                      route={tab.route as Route}
                      title={DETAIL[tab.route as StandardRoute]?.title ?? tab.title}
                      description={
                        DETAIL[tab.route as StandardRoute]?.description ?? 'Module workspace'
                      }
                      entitledSales={ctx.features.some((f) => f.startsWith('sales'))}
                      onProbeSales={probeSalesAccess}
                    />
                  )}
                </div>
              );
            })}
          </main>
        </div>

        {quickOpen && <QuickActionsPanel actions={quickActions} onSelect={selectQuickAction} onClose={() => setQuickOpen(false)} />}
        {importEntity && quickActions.some(action => action.entity === importEntity) && <QuickImportDialog
          key={tenantId + ':' + importEntity} entity={importEntity} tenantId={tenantId} api={api}
          orgs={orgs} branches={branches} warehouses={visibleWarehouses.filter(w => !selectedOrgId || w.organization_id === selectedOrgId)}
          selectedOrgId={selectedOrgId} selectedBranchId={selectedBranchId} selectedWarehouseId={selectedWarehouseId}
          onClose={() => setImportEntity(null)} onImported={() => importEntity === 'OPENING_STOCK' ? setStockImportRevision(value => value + 1) : setImportRevision(value => value + 1)}
        />}
        <UniversalSearchModal
          open={searchModalOpen}
          tenantId={tenantId}
          api={api}
          recentSearches={workspacePrefs?.recent_searches ?? []}
          onClose={() => setSearchModalOpen(false)}
          onUpdateRecentSearches={(searches) => persistWorkspacePrefs({ recentSearches: searches })}
          onSelectTarget={(target: UniversalSearchTarget) => {
            if (target.kind === 'APP') {
              setActiveAppId(target.appId);
              const mapped = target.defaultRoute.startsWith('object:')
                ? (`custom:${target.defaultRoute.slice('object:'.length)}` as Route)
                : target.defaultRoute === 'setup'
                  ? 'administration'
                  : (target.defaultRoute as Route);
              visit(mapped);
            } else if (target.kind === 'ROUTE') {
              visit(target.route as Route);
            } else if (target.kind === 'OBJECT') {
              const stdRoute = STANDARD_MASTER_OBJECT_ROUTE[target.objectApiName];
              visit(stdRoute ?? (`custom:${target.objectApiName}` as Route));
            } else if (target.kind === 'RECORD') {
              openRecordTab(target.objectApiName, target.recordId, target.title);
            } else if (target.kind === 'APPROVALS') {
              visit('approvals');
            } else if (target.kind === 'SETUP') {
              setSetupSectionOverride(target.sectionId as SetupSectionId);
              visit('administration');
            }
          }}
        />

        <footer className="rdms-footer">
          <span>
            {branding.productName} · {branding.tagline}
          </span>
          <div>
            <button
              type="button"
              onClick={() => {
                const nextDensity: WorkspaceDensity =
                  density === 'comfortable' ? 'compact' : 'comfortable';
                setDensity(nextDensity);
                persistWorkspacePrefs({ density: nextDensity });
              }}
            >
              {density === 'comfortable' ? 'Compact density' : 'Comfortable density'}
            </button>
            <button
              type="button"
              onClick={() => {
                const nextTheme = theme === 'light' ? 'dark' : 'light';
                setTheme(nextTheme);
                persistWorkspacePrefs({ theme: nextTheme });
              }}
            >
              {theme === 'light' ? 'Dark theme' : 'Light theme'}
            </button>
            <button
              type="button"
              onClick={() => void onPreference(ctx.uiMode === 'CLASSIC' ? 'MODERN' : 'CLASSIC')}
            >
              {ctx.uiMode === 'CLASSIC' ? 'Use modern workspace' : 'Use classic workspace'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
