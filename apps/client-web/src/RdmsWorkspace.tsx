import './components/m11.css';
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
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';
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
import { SetupWorkspace, type SetupSectionId } from './setup/SetupWorkspace.js';
import { VyaparAiDrawer } from './components/VyaparAiDrawer.js';
import { DashboardBuilderPanel } from './workspace/DashboardBuilderPanel.js';
import {
  UniversalSearchModal,
  type UniversalSearchTarget
} from './workspace/UniversalSearchModal.js';
import { AccountingWorkspace } from './accounting/AccountingWorkspace.js';
import { DistributionWorkspace } from './distribution/DistributionWorkspace.js';
import { AdvancedDistributionWorkspace, type AdvancedRoute } from './distribution/AdvancedDistributionWorkspace.js';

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

interface NavGroup {
  label: string;
  items: Array<{ route: StandardRoute; label: string }>;
}
const NAVIGATION: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { route: 'dashboard', label: 'Dashboard' },
      { route: 'approvals', label: 'My Approvals & Tasks' }
    ]
  },
  {
    label: 'Master Data',
    items: [
      { route: 'products', label: 'Products' },
      { route: 'categories', label: 'Product Categories' },
      { route: 'brands', label: 'Brands' },
      { route: 'units', label: 'Units of Measure' },
      { route: 'customers', label: 'Customers' },
      { route: 'suppliers', label: 'Suppliers' },
      { route: 'price-lists', label: 'Price Lists' },
      { route: 'tax', label: 'Tax Configuration' }
    ]
  },
  {
    label: 'Sales Management',
    items: [
      { route: 'sales-dashboard', label: 'Sales Dashboard' },
      { route: 'sales-delivery', label: 'Delivery and Dispatch' },
      { route: 'sales-pos', label: 'POS Billing' },
      { route: 'sales-held', label: 'Held Carts' },
      { route: 'sales-sessions', label: 'POS Sessions' },
      { route: 'sales-orders', label: 'Sales Orders' },
      { route: 'sales-invoices', label: 'Sales Invoices' },
      { route: 'sales-returns', label: 'Sales Returns' },
      { route: 'credit-notes', label: 'Credit Notes' }
    ]
  },
  {
    label: 'Purchase Management',
    items: [
      { route: 'purchase-dashboard', label: 'Purchase Dashboard' },
      { route: 'purchase-orders', label: 'Purchase Orders' },
      { route: 'purchase-receipts', label: 'Goods Receipts' },
      { route: 'purchase-invoices', label: 'Purchase Invoices' },
      { route: 'purchase-returns', label: 'Purchase Returns' },
      { route: 'debit-notes', label: 'Debit Notes' }
    ]
  },
  {
    label: 'Inventory',
    items: [
      { route: 'stock-overview', label: 'Stock Overview' },
      { route: 'stock-ledger', label: 'Stock Ledger' },
      { route: 'stock-adjustments', label: 'Stock Adjustments' },
      { route: 'stock-transfers', label: 'Stock Transfers' },
      { route: 'warehouse-management', label: 'Warehouse Management' }
    ]
  },
  {
    label: 'Accounting',
    items: [
      { route: 'accounting-dashboard', label: 'Accounting Dashboard' },
      { route: 'chart-of-accounts', label: 'Chart of Accounts' },
      { route: 'general-ledger', label: 'General Ledger' },
      { route: 'journal-entries', label: 'Journal Entries' },
      { route: 'receipt-vouchers', label: 'Receipt Vouchers' },
      { route: 'payment-vouchers', label: 'Payment Vouchers' },
      { route: 'contra-vouchers', label: 'Contra Vouchers' },
      { route: 'journal-vouchers', label: 'Journal Vouchers' },
      { route: 'expense-vouchers', label: 'Expense Vouchers' },
      { route: 'opening-balances', label: 'Opening Balances' },
      { route: 'pending-approvals', label: 'Pending Approvals' },
      { route: 'customer-ledger', label: 'Customer Ledger' },
      { route: 'supplier-ledger', label: 'Supplier Ledger' },
      { route: 'receivable-aging', label: 'Receivable Aging' },
      { route: 'payable-aging', label: 'Payable Aging' },
      { route: 'allocations', label: 'Payment & Credit Allocations' },
      { route: 'cash-book', label: 'Cash Book' },
      { route: 'bank-book', label: 'Bank Book' },
      { route: 'bank-accounts', label: 'Bank Accounts' },
      { route: 'bank-import', label: 'Bank Statement Import' },
      { route: 'bank-reconciliation', label: 'Bank Reconciliation' },
      { route: 'trial-balance', label: 'Trial Balance' },
      { route: 'profit-loss', label: 'Profit & Loss' },
      { route: 'balance-sheet', label: 'Balance Sheet' },
      { route: 'financial-periods', label: 'Financial Periods' },
      { route: 'accounting-events', label: 'Accounting Event Monitor' },
      { route: 'banking', label: 'Banking' },
      { route: 'payments', label: 'Payments' },
      { route: 'receipts', label: 'Receipts' },
      { route: 'outstanding', label: 'Outstanding Balances' }
    ]
  },
  {
    label: 'Distribution Management',
    items: [
      { route: 'distribution-dashboard', label: 'Distribution Dashboard' },
      { route: 'distribution-territories', label: 'Territories' },
      { route: 'distribution-routes', label: 'Routes & Beats' },
      { route: 'distribution-stops', label: 'Retailer Route Stops' },
      { route: 'distribution-orders', label: 'Secondary Sales Orders' },
      { route: 'distribution-collections', label: 'Collections' },
      { route: 'distribution-hierarchy', label: 'Hierarchy' },
      { route: 'distribution-field-force', label: 'Sales Force & Visits' },
      { route: 'distribution-schemes', label: 'Schemes & Promotions' },
      { route: 'distribution-claims', label: 'Claims & Settlements' },
      { route: 'distribution-targets', label: 'Sales Targets' },
      { route: 'distribution-replenishment', label: 'Stock Replenishment' },
      { route: 'distribution-reports', label: 'Distribution Reports' }
    ]
  },
  {
    label: 'Administration',
    items: [{ route: 'administration', label: 'Client Setup & Security' }]
  },
  { label: 'Reports', items: [{ route: 'reports', label: 'Business Reports' }] }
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
  'distribution-dashboard': { title: 'Distribution Dashboard', description: 'Territory coverage, secondary orders, route activity and collections.' },
  'distribution-territories': { title: 'Distribution Territories', description: 'Maintain organization and branch-scoped distributor territories.' },
  'distribution-routes': { title: 'Routes & Beats', description: 'Plan recurring distributor routes and field beats.' },
  'distribution-stops': { title: 'Retailer Route Stops', description: 'Assign authorized retailer customers to route stops.' },
  'distribution-orders': { title: 'Secondary Sales Orders', description: 'Capture retailer orders with exact quantity, pricing and GST totals.' },
  'distribution-collections': { title: 'Collections', description: 'Record and reverse distributor or retailer collection references with audit reasons.' },
  'distribution-hierarchy': { title: 'Distribution Hierarchy', description: 'Configure distribution levels, nodes and dated assignments.' },
  'distribution-field-force': { title: 'Sales Force & Visits', description: 'Assign representatives and manage outlet visits.' },
  'distribution-schemes': { title: 'Schemes & Promotions', description: 'Configure and approve server-calculated promotions.' },
  'distribution-claims': { title: 'Claims & Settlements', description: 'Review claims and settle approved reimbursements through Accounting.' },
  'distribution-targets': { title: 'Sales Targets', description: 'Approve targets and compare actual posted performance.' },
  'distribution-replenishment': { title: 'Stock Replenishment', description: 'Review stock shortages and create authorized draft Purchase Orders.' },
  'distribution-reports': { title: 'Distribution Reports', description: 'Scope-aware operational reports with print and CSV export.' },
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

function Icon({ route }: { route: Route }) {
  const icons: Partial<Record<Route, string>> = {
    dashboard: '▦',
    products: '◫',
    customers: '◉',
    suppliers: '◌',
    'sales-orders': '↗',
    'purchase-orders': '↙',
    'stock-overview': '▤',
    banking: '◈',
    administration: '⚙',
    reports: '▥'
  };
  return (
    <span className="rdms-nav-icon" aria-hidden="true">
      {icons[route] ?? '·'}
    </span>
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
  onCloseRecord
}: {
  tenant: TenantSummary | undefined;
  ctx: TenantContext;
  orgs: OrganizationDto[];
  branches: BranchDto[];
  warehouses: WarehouseDto[];
  selectedRecord: { title: string; fields: Record<string, string> } | null;
  onOpenRecord: (rec: ListRecord) => void;
  onCloseRecord: () => void;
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
        <span className="rdms-status">LIVE ENTITLEMENT ACTIVE</span>
      </section>

      <div className="panel">
        <h2>Your business locations ({directoryRecords.length})</h2>
        <p className="rdms-muted">
          Organizations and branches available to your account. Select a location to see its details.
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
  const DEFAULT_DASHBOARD_TAB: WorkspaceTabDescriptorDto = {
    id: 'mod:dashboard',
    kind: 'DASHBOARD',
    route: 'dashboard',
    title: 'Executive Dashboard',
    pinned: true
  };

  const [route, setRoute] = useState<Route>('dashboard');
  const storageKey = 'rdms-ui:' + tenantId + ':' + userEmail;
  const [collapsed, setCollapsed] = useState(false);
  const [favorites, setFavorites] = useState<Route[]>([]);
  const [recent, setRecent] = useState<Route[]>([]);
  const [closed, setClosed] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [notificationFeed, setNotificationFeed] = useState<InAppNotificationDto[]>([]);
  const [showProfileCard, setShowProfileCard] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [setupNavigationRevision, setSetupNavigationRevision] = useState(0);
  const [aiRequestedView, setAiRequestedView] = useState<{ tab: 'ai' | 'tours' | 'help' | 'practice'; tourKey?: string; nonce: number }>();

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
  const [showOverflowTabs, setShowOverflowTabs] = useState(false);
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
      setClosed(Array.isArray(saved.closed) ? saved.closed : []);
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
        localStorage.setItem(
          storageKey,
          JSON.stringify({ collapsed, favorites, recent, closed, theme })
        );
      } catch {
        /* Storage unavailable. */
      }
    }
  }, [ready, storageKey, collapsed, favorites, recent, closed, theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.altKey || e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchModalOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
            if (tb.kind === 'SETUP') return isAdminUser;
            if ((tb.kind === 'CUSTOM_OBJECT' || tb.kind === 'RECORD') && tb.objectApiName) {
              return allowedObjNames.has(tb.objectApiName);
            }
            return true;
          });
          if (validRestored.length > 0) {
            setOpenTabs(validRestored);
            setActiveTabId(validRestored[0]!.id);
            setRoute(validRestored[0]!.route as Route);
          }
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
  }, [api, tenantId, ctx.role]);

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
    const stdTitle = titleOverride ?? DETAIL[id as StandardRoute]?.title ?? id;
    return { id: `mod:${id}`, kind: 'MODULE', route: id, title: stdTitle };
  }

  function openWorkspaceTab(tab: WorkspaceTabDescriptorDto) {
    setOpenTabs((prev) => {
      const existing = prev.find(
        (t) => t.id === tab.id || (tab.recordId && t.recordId === tab.recordId)
      );
      const next = existing ? prev : [...prev.slice(-19), tab];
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
    setRoute(id);
    setSelectedRecord(null);
    setRecent((items) => [id, ...items.filter((r) => r !== id)].slice(0, 5));
    const tab = buildTabDescriptor(id);
    openWorkspaceTab(tab);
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
  const canAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  const getRouteTitle = (r: Route): string => {
    if (r.startsWith('custom:')) {
      const apiName = r.slice('custom:'.length);
      return customTabs.find((t) => t.object_api_name === apiName)?.label ?? apiName;
    }
    return DETAIL[r as StandardRoute]?.title ?? r;
  };
  const results = useMemo(
    () =>
      [
        ...NAVIGATION.flatMap((group) => group.items),
        ...customTabs
          .filter((t) => t.object_api_name)
          .map((t) => ({
            route: `custom:${t.object_api_name!}` as Route,
            label: t.label
          }))
      ]
        .filter((item) => item.label.toLowerCase().includes(search.toLowerCase()))
        .slice(0, 7),
    [search, customTabs]
  );
  const activeCustomTab = route.startsWith('custom:')
    ? (customTabs.find((t) => t.object_api_name === route.slice('custom:'.length)) ?? null)
    : null;
  const meta = route.startsWith('custom:')
    ? {
        title: activeCustomTab?.label ?? route.slice('custom:'.length),
        description: `Dynamic M07 business object (${route.slice('custom:'.length)})`
      }
    : (DETAIL[route as StandardRoute] ?? { title: route, description: 'Accounting workspace' });
  const visibleBranches = selectedOrgId
    ? branches.filter((b) => b.organization_id === selectedOrgId)
    : branches;
  const visibleWarehouses = selectedBranchId
    ? warehouses.filter((w) => w.branch_id === selectedBranchId)
    : warehouses;

  function navigateGuidance(target: string) {
    if (target.startsWith('guide:') || target === 'practice:open') {
      setAiRequestedView({ tab: target === 'practice:open' ? 'practice' : 'tours', tourKey: target.startsWith('guide:') ? target.slice(6) : undefined, nonce: Date.now() });
      setAiDrawerOpen(true); return;
    }
    const setupRoutes: Record<string, SetupSectionId> = { 'setup-onboarding': 'onboarding', 'setup-company': 'company', 'setup-organization': 'company', 'setup-users': 'users' };
    if (setupRoutes[target]) {
      if (!canAdmin) { onMessage('This setup section requires tenant administration access.', 'error'); return; }
      setSetupNavigationRevision(value => value + 1);
      setSetupSectionOverride(setupRoutes[target]); visit('administration'); return;
    }
    const aliases: Record<string, string> = { 'price-books': 'price-lists', inventory: 'stock-overview', 'inventory-locations': 'warehouse-management', 'accounting-vouchers': 'receipt-vouchers', 'accounting-reports': 'trial-balance', 'accounting-banking': 'bank-reconciliation' };
    const resolved = aliases[target] ?? target;
    if (NAVIGATION.some(group => group.items.some(item => item.route === resolved))) visit(resolved as Route);
    else onMessage('This guidance destination is unavailable in your workspace.', 'error');
  }

  const activeApp = workspaceApps.find((a) => a.id === activeAppId) ?? null;

  return (
    <div
      className={`rdms-app ${aiDrawerOpen ? 'm11-assistant-open' : ''} ${collapsed ? 'rdms-sidebar-collapsed' : ''} ${theme === 'dark' ? 'rdms-dark' : ''} ${ctx.uiMode === 'CLASSIC' ? 'rdms-classic' : ''}`}
      data-density={density}
      data-ui-mode={ctx.uiMode}
      style={{ '--rdms-teal': tenantBranding?.primary_color || '#65508c' } as React.CSSProperties}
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
        <nav aria-label="Modules">
          {activeApp &&
            (activeApp.published_config_json?.navItems ?? activeApp.nav_items_json).length > 0 &&
            !collapsed && (
              <div className="rdms-nav-group">
                <p>App: {activeApp.name}</p>
                {(activeApp.published_config_json?.navItems ?? activeApp.nav_items_json).map(
                  (ni) => {
                    const mappedRoute = (
                      ni.objectApiName
                        ? `custom:${ni.objectApiName}`
                        : ni.route.startsWith('object:')
                          ? `custom:${ni.route.slice('object:'.length)}`
                          : ni.route === 'setup'
                            ? 'administration'
                            : ni.route
                    ) as Route;
                    return (
                      <button
                        type="button"
                        key={ni.id}
                        className={route === mappedRoute ? 'active' : ''}
                        onClick={() => visit(mappedRoute)}
                      >
                        <span>▸ {ni.label}</span>
                      </button>
                    );
                  }
                )}
              </div>
            )}
          {!collapsed && (
            <div className="rdms-nav-group">
              <p>Quick access</p>
              <button type="button" onClick={() => visit('dashboard')}>
                <span>Dashboard</span>
              </button>
              <button type="button" onClick={() => visit('approvals')}>
                <span>My Approvals &amp; Tasks</span>
              </button>
              <button type="button" onClick={() => visit('administration')}>
                <span>Administration</span>
              </button>
              {favorites.map((id) => (
                <button type="button" key={id} onClick={() => visit(id)}>
                  <span>★ {getRouteTitle(id)}</span>
                </button>
              ))}
              {recent.length > 0 && (
                <details>
                  <summary>Recently visited</summary>
                  {recent.map((id) => (
                    <button type="button" key={id} onClick={() => visit(id)}>
                      <span>{getRouteTitle(id)}</span>
                    </button>
                  ))}
                </details>
              )}
            </div>
          )}

          {customTabs.length > 0 && (
            <div className="rdms-nav-group">
              {!collapsed && <p>Custom Modules</p>}
              {customTabs
                .filter((t) => t.object_api_name)
                .map((tab) => {
                  const tabRoute: Route = `custom:${tab.object_api_name!}`;
                  return (
                    <button
                      type="button"
                      key={tab.id}
                      title={tab.label}
                      aria-current={route === tabRoute ? 'page' : undefined}
                      className={route === tabRoute ? 'active' : ''}
                      onClick={() => visit(tabRoute)}
                    >
                      <span aria-hidden="true">◆</span>
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
            </div>
          )}

          {NAVIGATION.map((group) => (
            <div className="rdms-nav-group" key={group.label}>
              {!collapsed && (
                <button
                  type="button"
                  aria-expanded={!closed.includes(group.label)}
                  onClick={() =>
                    setClosed((items) =>
                      items.includes(group.label)
                        ? items.filter((x) => x !== group.label)
                        : [...items, group.label]
                    )
                  }
                >
                  <span>
                    {group.label} {closed.includes(group.label) ? '+' : '−'}
                  </span>
                </button>
              )}
              {(collapsed || !closed.includes(group.label)) &&
                group.items.map((item) => (
                  <button
                    type="button"
                    key={item.route}
                    title={item.label}
                    aria-current={route === item.route ? 'page' : undefined}
                    className={route === item.route ? 'active' : ''}
                    onClick={() => visit(item.route)}
                  >
                    <Icon route={item.route} />
                    <span>{item.label}</span>
                  </button>
                ))}
            </div>
          ))}

          {!collapsed && (
            <div className="rdms-nav-group">
              <p>Security &amp; Session</p>
              <button type="button" onClick={onSetupMfa}>
                <span>Verify / Set Up MFA</span>
              </button>
              <button type="button" onClick={onSwitchWorkspace}>
                <span>Switch Workspace</span>
              </button>
              {onSignOutAll && (
                <button type="button" onClick={onSignOutAll}>
                  <span>Sign Out All Devices</span>
                </button>
              )}
            </div>
          )}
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
          {canAdmin && (
            <button
              type="button"
              className={`rdms-icon-button rdms-setup-button ${route === 'administration' ? 'active' : ''}`}
              aria-label="Open Setup"
              aria-current={route === 'administration' ? 'page' : undefined}
              title="Setup"
              onClick={() => visit('administration')}
            >
              ⚙
            </button>
          )}
          <button
            type="button"
            aria-expanded={aiDrawerOpen}
            className={`rdms-icon-button ${aiDrawerOpen ? 'active' : ''}`}
            aria-label="Open Vyapar AI Assistant"
            title="Vyapar AI Assistant"
            onClick={() => setAiDrawerOpen((v) => !v)}
          >
            AI
          </button>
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
                      setActiveTabId(tab.id);
                      setRoute(tab.route as Route);
                    }}
                    title={tab.title}
                  >
                    {isDirty ? '● ' : ''}
                    {tab.pinned ? '📌 ' : ''}
                    {tab.title}
                  </button>
                  <button
                    type="button"
                    className="rdms-wtab-iconbtn"
                    title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                    aria-label={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                    onClick={() => togglePinTab(tab.id)}
                  >
                    •
                  </button>
                  {openTabs.length > 1 && !tab.pinned && (
                    <button
                      type="button"
                      className="rdms-wtab-iconbtn"
                      title="Close tab"
                      aria-label={`Close ${tab.title}`}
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
              <button
                type="button"
                onClick={() => setShowOverflowTabs((v) => !v)}
                style={{ fontSize: 11 }}
              >
                Tabs ({openTabs.length})
              </button>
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
        {showOverflowTabs && (
          <div
            className="panel"
            style={{ margin: '6px 16px 0', display: 'flex', flexWrap: 'wrap', gap: 6 }}
          >
            {openTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                className={t.id === activeTabId ? 'primary' : ''}
                onClick={() => {
                  setActiveTabId(t.id);
                  setRoute(t.route as Route);
                  setShowOverflowTabs(false);
                }}
              >
                {t.title}
              </button>
            ))}
          </div>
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
                <button type="button" onClick={() => setShowProfileCard(false)}>
                  Close
                </button>
              </div>
            </div>
          )}

          <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <nav className="rdms-breadcrumb" aria-label="Breadcrumb" style={{ marginBottom: 0 }}>
              <span>Workspace</span>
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

          {route !== 'dashboard' && (
            <div className="rdms-title-row">
              <div>
                <h1>{meta.title}</h1>
                <p>{meta.description}</p>
              </div>
              {route !== 'administration' &&
                route !== 'approvals' &&
                !route.startsWith('custom:') &&
                ![
                  'products',
                  'categories',
                  'brands',
                  'units',
                  'customers',
                  'suppliers',
                  'price-lists',
                  'tax',
                  'sales-dashboard',
                  'sales-orders',
                  'sales-invoices',
                  'sales-returns',
                  'credit-notes',
                  'sales-delivery',
                  'sales-pos',
                  'sales-held',
                  'sales-sessions',
                  'purchase-dashboard',
                  'purchase-orders',
                  'purchase-receipts',
                  'purchase-invoices',
                  'purchase-returns',
                  'debit-notes',
                  'stock-overview',
                  'stock-ledger',
                  'stock-adjustments',
                  'stock-transfers',
                  'warehouse-management',
                  'distribution-dashboard',
                  'distribution-territories',
                  'distribution-routes',
                  'distribution-stops',
                  'distribution-orders',
                  'distribution-collections',
                  'distribution-hierarchy',
                  'distribution-field-force',
                  'distribution-schemes',
                  'distribution-claims',
                  'distribution-targets',
                  'distribution-replenishment',
                  'distribution-reports'
                ].includes(route) && (
                  <button type="button" disabled className="primary">
                    Create {meta.title.replace(/s$/, '')}
                  </button>
                )}
            </div>
          )}

          {openTabs.map((tab) => {
            const visible = tab.id === activeTabId;
            return (
              <div key={tab.id} style={{ display: visible ? 'block' : 'none' }}>
                {tab.kind === 'DASHBOARD' ? (
                  <div style={{ display: 'grid', gap: 16 }}>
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
                    <Dashboard
                      tenant={tenant}
                      ctx={ctx}
                      orgs={orgs}
                      branches={visibleBranches}
                      warehouses={visibleWarehouses}
                      selectedRecord={selectedRecord}
                      onOpenRecord={handleOpenRecord}
                      onCloseRecord={() => setSelectedRecord(null)}
                    />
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
                      navigationRevision={setupNavigationRevision}
                      onDirtyChange={(dirty) => setDirtyTabs(previous => Boolean(previous[tab.id]) === dirty ? previous : { ...previous, [tab.id]: dirty })}
                      onMessage={onMessage}
                      onTabsUpdated={refreshCustomTabs}
                      onAppsUpdated={refreshAppsAndBranding}
                      onBrandingUpdated={(b) => setTenantBranding(b)}
                      onPreferencesReset={(p) => {
                        setWorkspacePrefs(p);
                        setTheme(p.theme);
                        setDensity(p.density);
                        setOpenTabs([DEFAULT_DASHBOARD_TAB]);
                        setActiveTabId(DEFAULT_DASHBOARD_TAB.id);
                      }}
                      onOpenRoute={navigateGuidance}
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
                    api={api}
                    tenantId={tenantId}
                    warehouses={visibleWarehouses}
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
                    api={api}
                    tenantId={tenantId}
                    warehouses={visibleWarehouses}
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
                ) : ['distribution-hierarchy','distribution-field-force','distribution-schemes','distribution-claims','distribution-targets','distribution-replenishment','distribution-reports'].includes(tab.route) ? (
                  <AdvancedDistributionWorkspace
                    key={tab.id} api={api} tenantId={tenantId} route={tab.route as AdvancedRoute}
                    organizations={orgs} branches={visibleBranches} warehouses={visibleWarehouses} onMessage={onMessage}
                  />
                ) : tab.route.startsWith('distribution-') ? (
                  <DistributionWorkspace
                    key={tab.id}
                    api={api}
                    tenantId={tenantId}
                    route={tab.route as 'distribution-dashboard' | 'distribution-territories' | 'distribution-routes' | 'distribution-stops' | 'distribution-orders' | 'distribution-collections'}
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
      <VyaparAiDrawer
        open={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
        tenantId={tenantId}
        api={api}
        currentRoute={route}
        organizationId={selectedOrgId || undefined}
        requestedView={aiRequestedView}
        onNavigate={navigateGuidance}
      />
    </div>
  );
}
