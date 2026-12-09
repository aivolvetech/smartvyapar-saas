import { useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  BrandingConfig,
  CustomTabDto,
  InAppNotificationDto,
  OrganizationDto,
  TenantContext,
  TenantSummary,
  WarehouseDto
} from '@sv/shared-types';
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';
import { MyApprovalsWorkspace } from './automation/MyApprovalsWorkspace.js';
import { DynamicObjectWorkspace } from './customization/DynamicObjectWorkspace.js';
import { SetupWorkspace } from './setup/SetupWorkspace.js';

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
  | 'sales-orders'
  | 'sales-invoices'
  | 'sales-returns'
  | 'credit-notes'
  | 'purchase-orders'
  | 'purchase-invoices'
  | 'purchase-returns'
  | 'debit-notes'
  | 'stock-overview'
  | 'stock-ledger'
  | 'stock-adjustments'
  | 'stock-transfers'
  | 'warehouse-management'
  | 'customer-ledger'
  | 'supplier-ledger'
  | 'banking'
  | 'payments'
  | 'receipts'
  | 'outstanding'
  | 'approvals'
  | 'administration'
  | 'reports';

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
      { route: 'sales-orders', label: 'Sales Orders' },
      { route: 'sales-invoices', label: 'Sales Invoices' },
      { route: 'sales-returns', label: 'Sales Returns' },
      { route: 'credit-notes', label: 'Credit Notes' }
    ]
  },
  {
    label: 'Purchase Management',
    items: [
      { route: 'purchase-orders', label: 'Purchase Orders' },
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
      { route: 'customer-ledger', label: 'Customer Ledger' },
      { route: 'supplier-ledger', label: 'Supplier Ledger' },
      { route: 'banking', label: 'Banking' },
      { route: 'payments', label: 'Payments' },
      { route: 'receipts', label: 'Receipts' },
      { route: 'outstanding', label: 'Outstanding Balances' }
    ]
  },
  { label: 'Administration', items: [{ route: 'administration', label: 'Client Setup & Security' }] },
  { label: 'Reports', items: [{ route: 'reports', label: 'Business Reports' }] }
];

const DETAIL: Record<StandardRoute, { title: string; description: string }> = {
  dashboard: {
    title: 'Executive Dashboard',
    description: 'A secure, entitlement-aware view of your distribution workspace.'
  },
  products: { title: 'Products', description: 'Product catalog, barcode, HSN, pricing and UOM management.' },
  categories: { title: 'Product Categories', description: 'Organize the product catalog by category and hierarchy.' },
  brands: { title: 'Brands', description: 'Maintain brand masters used by the product catalog.' },
  units: { title: 'Units of Measure', description: 'Configure base and alternate units of measure.' },
  customers: { title: 'Customers', description: 'Customer directory, credit controls and commercial profile.' },
  suppliers: { title: 'Suppliers', description: 'Supplier directory, GST details and procurement profile.' },
  'price-lists': { title: 'Price Lists', description: 'Selling price, wholesale price and MRP tiers by product.' },
  tax: { title: 'Tax Configuration', description: 'GST and tax configuration maintained per authorized workspace.' },
  'sales-orders': { title: 'Sales Orders', description: 'Draft, confirm and track authorized sales orders.' },
  'sales-invoices': { title: 'Sales Invoices', description: 'Invoice lifecycle, collections and printable invoice records.' },
  'sales-returns': { title: 'Sales Returns', description: 'Customer return review and stock reversal workflow.' },
  'credit-notes': { title: 'Credit Notes', description: 'Customer adjustments with approval and audit history.' },
  'purchase-orders': { title: 'Purchase Orders', description: 'Supplier purchase planning and approval workflow.' },
  'purchase-invoices': { title: 'Purchase Invoices', description: 'Procurement bills, tax validation and stock receipt lifecycle.' },
  'purchase-returns': { title: 'Purchase Returns', description: 'Supplier return workflow and debit-side adjustments.' },
  'debit-notes': { title: 'Debit Notes', description: 'Supplier adjustments with controlled financial posting.' },
  'stock-overview': { title: 'Stock Overview', description: 'Warehouse stock, valuation and low-stock alerts.' },
  'stock-ledger': { title: 'Stock Ledger', description: 'Traceable inventory movement history by product and warehouse.' },
  'stock-adjustments': {
    title: 'Stock Adjustments',
    description: 'Controlled damage, expiry, loss and count variance adjustments.'
  },
  'stock-transfers': { title: 'Stock Transfers', description: 'Inter-warehouse transfer workflow with stock validation.' },
  'warehouse-management': {
    title: 'Warehouse Management',
    description: 'Create and control warehouse access by branch and role.'
  },
  'customer-ledger': { title: 'Customer Ledger', description: 'Customer transactions, receipts and running balance.' },
  'supplier-ledger': { title: 'Supplier Ledger', description: 'Supplier transactions, payments and running balance.' },
  banking: { title: 'Banking', description: 'Cash and bank accounts, reconciliation and controlled entries.' },
  payments: { title: 'Payments', description: 'Supplier payment recording and outstanding settlement.' },
  receipts: { title: 'Receipts', description: 'Customer receipt recording and allocation workflow.' },
  outstanding: { title: 'Outstanding Balances', description: 'Receivables and payables aging by approved party.' },
  approvals: {
    title: 'My Approvals & Tasks',
    description: 'Pending approval steps, submitted requests, assigned tasks and real-time in-app notifications.'
  },
  administration: {
    title: 'Client Setup & Administration',
    description: 'Centralized setup home, users, role hierarchy, profiles, permission sets, company settings, security center & licensing.'
  },
  reports: { title: 'Business Reports', description: 'Sales, purchase, inventory and financial report workspace.' }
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
          This module is scheduled for M06+. Creating transactions and importing files remain disabled until backend module APIs ship.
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
  const cards = [
    ['Sales overview', 'Live data pending (M06+)'],
    ['Purchase overview', 'Live data pending (M06+)'],
    ['Stock overview', 'Live data pending (M06+)'],
    ['Receivables', 'Live data pending (M06+)'],
    ['Payables', 'Live data pending (M06+)'],
    ['Low stock alerts', 'Live data pending (M06+)']
  ];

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
            <strong>{ctx.features.length}</strong> · Warehouses: <strong>{warehouses.length}</strong>
          </p>
        </div>
        <span className="rdms-status">LIVE ENTITLEMENT ACTIVE</span>
      </section>

      <div className="rdms-kpi-grid">
        {cards.map(([label, value]) => (
          <article className="rdms-kpi" key={label}>
            <p>{label}</p>
            <strong>—</strong>
            <small>{value}</small>
          </article>
        ))}
      </div>

      <section className="rdms-grid-2" style={{ marginBottom: 16 }}>
        <div className="panel">
          <h2>Recent transactions</h2>
          <div className="rdms-empty">No transaction API is enabled for this workspace yet.</div>
        </div>
        <div className="panel">
          <h2>Operational alerts</h2>
          <div className="rdms-empty">
            Low stock and due alerts will appear after inventory and accounting APIs are approved.
          </div>
        </div>
      </section>

      <div className="panel">
        <h2>Authorized Organizational Directory ({directoryRecords.length})</h2>
        <p className="rdms-muted">
          Backed by live PostgreSQL RLS (`sv_data.organization` and `sv_data.branch`).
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
      setTheme(saved.theme === 'dark' ? 'dark' : 'light');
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
    let active = true;
    void Promise.all([
      api.listOrganizations(tenantId).catch(() => []),
      api.listBranches(tenantId).catch(() => []),
      api.listWarehouses(tenantId).catch(() => []),
      api.listCustomTabs(tenantId).catch(() => [])
    ]).then(([orgList, branchList, whList, tabList]) => {
      if (!active) return;
      setOrgs(orgList);
      setBranches(branchList);
      setWarehouses(whList);
      setCustomTabs(tabList);
      if (orgList[0]) setSelectedOrgId((prev) => prev || orgList[0]!.id);
    });
    return () => {
      active = false;
    };
  }, [api, tenantId]);

  function refreshCustomTabs() {
    void api
      .listCustomTabs(tenantId)
      .then(setCustomTabs)
      .catch(() => setCustomTabs([]));
  }

  function visit(id: Route) {
    setRoute(id);
    setSelectedRecord(null);
    setRecent((items) => [id, ...items.filter((r) => r !== id)].slice(0, 5));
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
      onMessage(`Sales entitlement verified cleanly (feature=${res.feature}, allowed=${res.allowed}).`, 'success');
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
    return DETAIL[r as StandardRoute].title;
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
    ? customTabs.find((t) => t.object_api_name === route.slice('custom:'.length)) ?? null
    : null;
  const meta = route.startsWith('custom:')
    ? {
        title: activeCustomTab?.label ?? route.slice('custom:'.length),
        description: `Dynamic M07 business object (${route.slice('custom:'.length)})`
      }
    : DETAIL[route as StandardRoute];
  const visibleBranches = selectedOrgId
    ? branches.filter((b) => b.organization_id === selectedOrgId)
    : branches;
  const visibleWarehouses = selectedBranchId
    ? warehouses.filter((w) => w.branch_id === selectedBranchId)
    : warehouses;

  return (
    <div
      className={`rdms-app ${collapsed ? 'rdms-sidebar-collapsed' : ''} ${theme === 'dark' ? 'rdms-dark' : ''} ${ctx.uiMode === 'CLASSIC' ? 'rdms-classic' : ''}`}
    >
      <aside className="rdms-sidebar" aria-label="RDMS navigation">
        <div className="rdms-sidebar-brand">
          <span>{branding.shortCode}</span>
          <strong>{collapsed ? '' : branding.productName}</strong>
        </div>
        <nav aria-label="Modules">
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
          <div className="rdms-search">
            <span>⌕</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search workspace modules…"
              aria-label="Global search"
            />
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
            <select disabled aria-label="Financial year (coming soon)">
              <option>FY 2026–27</option>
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
                void api.listInAppNotifications(tenantId).then(setNotificationFeed).catch(() => {});
              }
            }}
          >
            ♢{notificationFeed.filter((n) => !n.read_at).length > 0 ? ` (${notificationFeed.filter((n) => !n.read_at).length})` : ''}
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

        <main className="rdms-content">
          {notifications && (
            <div role="status" className="panel">
              <div className="actions" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>In-App Notifications</h2>
                <div className="actions">
                  <button type="button" onClick={() => { setNotifications(false); visit('approvals'); }}>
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
              {route !== 'administration' && !route.startsWith('custom:') && (
                <button type="button" disabled className="primary">
                  Create {meta.title.replace(/s$/, '')}
                </button>
              )}
            </div>
          )}

          {route === 'dashboard' ? (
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
          ) : route.startsWith('custom:') ? (
            <DynamicObjectWorkspace
              tenantId={tenantId}
              objectApiName={route.slice('custom:'.length)}
              api={api}
              selectedOrgId={selectedOrgId}
              selectedBranchId={selectedBranchId}
              selectedWarehouseId={selectedWarehouseId}
              onMessage={onMessage}
            />
          ) : route === 'approvals' ? (
            <MyApprovalsWorkspace
              tenantId={tenantId}
              api={api}
              onOpenCustomRecord={(objectApiName) => visit(`custom:${objectApiName}`)}
              onMessage={onMessage}
              onNotificationsChanged={() => {
                void api.listInAppNotifications(tenantId).then(setNotificationFeed).catch(() => {});
              }}
            />
          ) : route === 'administration' ? (
            canAdmin ? (
              <SetupWorkspace
                tenantId={tenantId}
                api={api}
                onMessage={onMessage}
                onTabsUpdated={refreshCustomTabs}
              />
            ) : (
              <section className="panel rdms-denied">
                <h2>Administration access required</h2>
                <p>Your current role does not have access to tenant administration.</p>
              </section>
            )
          ) : (
            <EmptyPrototype
              route={route}
              title={meta.title}
              description={meta.description}
              entitledSales={ctx.features.some((f) => f.startsWith('sales'))}
              onProbeSales={probeSalesAccess}
            />
          )}
        </main>

        <footer className="rdms-footer">
          <span>
            {branding.productName} · {branding.tagline}
          </span>
          <div>
            <button type="button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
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
