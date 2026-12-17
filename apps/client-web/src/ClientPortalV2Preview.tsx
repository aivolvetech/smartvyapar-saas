import { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BrandingConfig,
  BranchDto,
  InventoryBalanceDto,
  OrganizationDto,
  TenantContext,
  TenantSummary,
  WarehouseDto
} from '@sv/shared-types';
import { AccountingWorkspace } from './accounting/AccountingWorkspace.js';
import { InventoryOverviewPanel } from './inventory/InventoryOverviewPanel.js';
import { ProductMasterPanel } from './master-data/ProductMasterPanel.js';
import { PurchaseWorkspace } from './purchase/PurchaseWorkspace.js';
import { SalesWorkspace } from './sales/SalesWorkspace.js';

type ApiClient = ReturnType<typeof createApiClient>;
type PreviewScreen = 'dashboard' | 'products' | 'sales-order' | 'purchase-order' | 'inventory' | 'accounting';

const NAV: Array<{ id: PreviewScreen; label: string; icon: string }> = [
  { id: 'dashboard', label: 'Workspace', icon: '⌂' },
  { id: 'products', label: 'Product master', icon: '▦' },
  { id: 'sales-order', label: 'Sales order', icon: '↗' },
  { id: 'purchase-order', label: 'Purchase order', icon: '↙' },
  { id: 'inventory', label: 'Inventory', icon: '▤' },
  { id: 'accounting', label: 'Accounting', icon: '₹' }
];

function formatDate(value?: string | null) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value));
}

function formatMoney(value?: string | null) {
  if (!value) return '—';
  return `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Status({ value }: { value?: string | null }) {
  return <span className={`portal-v2-status portal-v2-status-${(value ?? 'pending').toLowerCase()}`}>{value ?? 'Pending'}</span>;
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return <div className="portal-v2-empty"><div className="portal-v2-empty-mark">∅</div><strong>{title}</strong><span>{body}</span></div>;
}

export function ClientPortalV2Preview({
  tenantId,
  tenant,
  tenants,
  ctx,
  api,
  branding,
  warehouses,
  branches,
  userEmail,
  onMessage,
  onExit
}: {
  tenantId: string;
  tenant: TenantSummary;
  tenants: TenantSummary[];
  ctx: TenantContext;
  api: ApiClient;
  branding: BrandingConfig;
  warehouses: WarehouseDto[];
  branches: BranchDto[];
  userEmail: string;
  onMessage: (message: string, kind?: 'success' | 'error') => void;
  onExit: () => void;
}) {
  const [screen, setScreen] = useState<PreviewScreen>('dashboard');
  const [productTotal, setProductTotal] = useState(0);
  const [customerTotal, setCustomerTotal] = useState(0);
  const [salesOrders, setSalesOrders] = useState<Array<Record<string, string>>>([]);
  const [balances, setBalances] = useState<InventoryBalanceDto[]>([]);
  const [inventoryTotal, setInventoryTotal] = useState(0);
  const [organizations, setOrganizations] = useState<OrganizationDto[]>([]);
  const [scopeWarehouses, setScopeWarehouses] = useState<WarehouseDto[]>(warehouses);
  const [scopeBranches, setScopeBranches] = useState<BranchDto[]>(branches);
  const [selectedWarehouse, setSelectedWarehouse] = useState(warehouses[0]?.id ?? '');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');

  const notify = (message: string, kind: 'success' | 'error' = 'success') => onMessage(message, kind);
  const currentMeta = NAV.find((item) => item.id === screen) ?? NAV[0]!;
  const selectedWarehouseName = scopeWarehouses.find((warehouse) => warehouse.id === selectedWarehouse)?.name;

  useEffect(() => {
    let active = true;
    void Promise.all([
      warehouses.length ? Promise.resolve(warehouses) : api.listWarehouses(tenantId),
      branches.length ? Promise.resolve(branches) : api.listBranches(tenantId),
      api.listOrganizations(tenantId)
    ]).then(([warehouseList, branchList, organizationList]) => {
      if (!active) return;
      setScopeWarehouses(warehouseList);
      setScopeBranches(branchList);
      setOrganizations(organizationList);
      setSelectedWarehouse((current) => current || warehouseList[0]?.id || '');
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : 'Authorized workspace scope is unavailable.');
    });
    return () => { active = false; };
  }, [api, branches, tenantId, warehouses]);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    const warehouseId = selectedWarehouse || undefined;
    void Promise.all([
      api.listProducts(tenantId, { activeOnly: true, limit: 8 }),
      api.listCustomers(tenantId, { activeOnly: true, limit: 8 }),
      warehouseId ? api.listSalesDocuments(tenantId, { kind: 'ORDER', warehouseId, limit: 6 }) : Promise.resolve({ items: [], hasMore: false }),
      api.listInventoryBalances(tenantId, { warehouseId, limit: 8 })
    ]).then(([productResult, customerResult, salesResult, inventoryResult]) => {
      if (!active) return;
      setProductTotal(productResult.total);
      setCustomerTotal(customerResult.total);
      setSalesOrders(salesResult.items as unknown as Array<Record<string, string>>);
      setBalances(inventoryResult.items);
      setInventoryTotal(inventoryResult.total);
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : 'Some live workspace data is unavailable.');
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [api, tenantId, selectedWarehouse]);

  return (
    <div className={`portal-v2-shell portal-v2-${mode.toLowerCase()}`}>
      <aside className="portal-v2-sidebar">
        <div className="portal-v2-brand"><img src="/brand-logo.svg" alt={`${branding.productName || 'Smart Vyapar RDMS'} · Powered by AIVOLVE Tech`} /></div>
        <div className="portal-v2-tenant-switcher"><span className="portal-v2-overline">WORKSPACE</span><strong>{tenant.name}</strong><small>{ctx.role} · {tenants.length} workspaces</small></div>
        <nav aria-label="Client Portal navigation"><span className="portal-v2-nav-label">OPERATIONS</span>{NAV.map((item) => <button type="button" key={item.id} className={screen === item.id ? 'active' : ''} onClick={() => setScreen(item.id)}><span aria-hidden="true">{item.icon}</span><span>{item.label}</span>{screen === item.id && <i aria-hidden="true">›</i>}</button>)}</nav>
        <div className="portal-v2-sidebar-footer"><button type="button" onClick={onExit}>← Return to current workspace</button><span>{userEmail}</span></div>
      </aside>
      <section className="portal-v2-main">
        <header className="portal-v2-header"><div className="portal-v2-breadcrumb"><span>Client Portal</span><b>/</b><strong>{currentMeta.label}</strong></div><div className="portal-v2-header-actions"><label className="portal-v2-header-search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search this workspace" /></label><button type="button" className="portal-v2-mode-toggle" onClick={() => setMode((current) => current === 'MODERN' ? 'CLASSIC' : 'MODERN')}>{mode === 'MODERN' ? 'Modern' : 'Classic'} <span>⌄</span></button><button type="button" className="portal-v2-avatar" aria-label="Open account menu">{userEmail.slice(0, 1).toUpperCase()}</button></div></header>
        <div className="portal-v2-tabs" role="tablist" aria-label="Client Portal screens">{NAV.map((item) => <button key={item.id} type="button" role="tab" aria-selected={screen === item.id} className={screen === item.id ? 'active' : ''} onClick={() => setScreen(item.id)}>{item.label}</button>)}</div>
        <main className="portal-v2-content">
          <div className="portal-v2-page-heading"><div><span className="portal-v2-overline">{screen === 'dashboard' ? 'TODAY AT A GLANCE' : 'OPERATIONS'}</span><h1>{screen === 'dashboard' ? 'Good morning, let’s get work moving.' : currentMeta.label}</h1><p>{screen === 'dashboard' ? 'Live work queues and authorized scope, with every transaction handled by the secured domain workspace.' : 'Fast, clear workflows for the people who run your business every day.'}</p></div><div className="portal-v2-heading-actions"><span className="portal-v2-scope-pill">{selectedWarehouseName || 'All authorized warehouses'}</span></div></div>
          {error && <div className="portal-v2-alert" role="status">Live data notice: {error}</div>}
          {busy && <div className="portal-v2-loading" role="status"><span /> Loading authorized workspace data…</div>}
          {!busy && screen === 'dashboard' && <><section className="portal-v2-kpi-grid"><article><span>Active products</span><strong>{productTotal || '—'}</strong><small>{productTotal ? 'Live catalog records' : 'No records in current scope'}</small></article><article><span>Customers</span><strong>{customerTotal || '—'}</strong><small>{customerTotal ? 'Authorized party records' : 'No records in current scope'}</small></article><article><span>Stock lines</span><strong>{inventoryTotal || '—'}</strong><small>{inventoryTotal ? 'Warehouse-scoped balances' : 'Inventory data unavailable'}</small></article><article className="portal-v2-kpi-neutral"><span>Financial readiness</span><strong>Secured</strong><small>Open Accounting for authoritative reports</small></article></section><section className="portal-v2-dashboard-grid"><article className="portal-v2-surface portal-v2-wide"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">WORK QUEUE</span><h2>Recent sales orders</h2></div><button type="button" onClick={() => setScreen('sales-order')}>Open sales workspace →</button></div>{salesOrders.length ? <PreviewSalesTable items={salesOrders.slice(0, 4)} /> : <EmptyState title="No sales orders in scope" body="Orders will appear here once the secured Sales API returns records." />}</article><article className="portal-v2-surface"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">STOCK WATCH</span><h2>Inventory attention</h2></div><button type="button" onClick={() => setScreen('inventory')}>View inventory →</button></div>{balances.length ? <div className="portal-v2-mini-list">{balances.slice(0, 4).map((balance) => <div key={balance.id}><span>{balance.product_name || balance.product_code || 'Product'}</span><strong>{balance.available_qty} {balance.base_uom_code || ''}</strong><Status value={balance.stock_status} /></div>)}</div> : <EmptyState title="No stock alerts" body="Warehouse-scoped availability will be shown here." />}</article></section></>}
          {!busy && screen === 'products' && <section className="portal-v2-native-workspace"><ProductMasterPanel api={api} tenantId={tenantId} orgs={organizations} branches={scopeBranches} selectedOrgId={organizations[0]?.id ?? ''} selectedBranchId={scopeBranches[0]?.id ?? ''} inventoryEntitled={ctx.features.includes('inventory')} onMessage={notify} /></section>}
          {!busy && screen === 'sales-order' && <section className="portal-v2-native-workspace"><SalesWorkspace api={api} tenantId={tenantId} warehouses={scopeWarehouses} initialKind="ORDER" onMessage={notify} /></section>}
          {!busy && screen === 'purchase-order' && <section className="portal-v2-native-workspace"><PurchaseWorkspace api={api} tenantId={tenantId} warehouses={scopeWarehouses} initialKind="ORDER" onMessage={notify} /></section>}
          {!busy && screen === 'inventory' && <section className="portal-v2-native-workspace"><InventoryOverviewPanel api={api} tenantId={tenantId} warehouses={scopeWarehouses} onMessage={notify} /></section>}
          {!busy && screen === 'accounting' && <section className="portal-v2-native-workspace"><AccountingWorkspace api={api} tenantId={tenantId} organizations={organizations} branches={scopeBranches} route="accounting-dashboard" onMessage={notify} /></section>}
        </main>
      </section>
    </div>
  );
}

function PreviewSalesTable({ items }: { items: Array<Record<string, string>> }) {
  return <table className="portal-v2-table portal-v2-compact-table"><thead><tr><th>Order</th><th>Date</th><th>Status</th><th>Total</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong>{item.number || 'Order'}</strong></td><td>{formatDate(item.document_date)}</td><td><Status value={item.status} /></td><td>{formatMoney(item.total)}</td></tr>)}</tbody></table>;
}
