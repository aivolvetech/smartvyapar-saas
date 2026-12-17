import { useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BrandingConfig,
  BranchDto,
  CustomerDto,
  InventoryBalanceDto,
  ProductDto,
  PurchaseDocumentSummary,
  SupplierDto,
  TenantContext,
  TenantSummary,
  WarehouseDto
} from '@sv/shared-types';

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
  return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).format(
    new Date(value)
  );
}

function formatMoney(value?: string | null) {
  if (!value) return '—';
  return `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Status({ value }: { value?: string | null }) {
  return <span className={`portal-v2-status portal-v2-status-${(value ?? 'pending').toLowerCase()}`}>{value ?? 'Pending'}</span>;
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="portal-v2-empty">
      <div className="portal-v2-empty-mark">∅</div>
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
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
  onExit: () => void;
}) {
  const [screen, setScreen] = useState<PreviewScreen>('dashboard');
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [salesOrders, setSalesOrders] = useState<Array<Record<string, string>>>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseDocumentSummary[]>([]);
  const [balances, setBalances] = useState<InventoryBalanceDto[]>([]);
  const [inventoryTotal, setInventoryTotal] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selectedWarehouse, setSelectedWarehouse] = useState(warehouses[0]?.id ?? '');
  const [selectedCustomer, setSelectedCustomer] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [selectedProduct, setSelectedProduct] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [mode, setMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');
  const [scopeWarehouses, setScopeWarehouses] = useState<WarehouseDto[]>(warehouses);
  const [scopeBranches, setScopeBranches] = useState<BranchDto[]>(branches);

  useEffect(() => {
    if (warehouses.length && branches.length) return;
    void Promise.all([
      warehouses.length ? Promise.resolve(warehouses) : api.listWarehouses(tenantId),
      branches.length ? Promise.resolve(branches) : api.listBranches(tenantId)
    ]).then(([warehouseList, branchList]) => {
      setScopeWarehouses(warehouseList);
      setScopeBranches(branchList);
      setSelectedWarehouse((current) => current || warehouseList[0]?.id || '');
    }).catch(() => {
      /* Empty authorized scopes remain a valid preview state. */
    });
  }, [api, branches, tenantId, warehouses]);

  const selectedWarehouseName = scopeWarehouses.find((warehouse) => warehouse.id === selectedWarehouse)?.name;
  const visibleProducts = useMemo(
    () => products.filter((product) => `${product.product_code} ${product.name}`.toLowerCase().includes(query.toLowerCase())),
    [products, query]
  );
  const selectedProductRecord = products.find((product) => product.id === selectedProduct);
  const selectedSupplierRecord = suppliers.find((supplier) => supplier.id === selectedSupplier);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    const warehouseId = selectedWarehouse || undefined;
    void Promise.all([
      api.listProducts(tenantId, { activeOnly: true, limit: 8 }),
      api.listCustomers(tenantId, { activeOnly: true, limit: 8 }),
      api.listSuppliers(tenantId, { activeOnly: true, limit: 8 }),
      warehouseId
        ? api.listSalesDocuments(tenantId, { kind: 'ORDER', warehouseId, limit: 6 })
        : Promise.resolve({ items: [], hasMore: false }),
      warehouseId
        ? api.listPurchaseDocuments(tenantId, { kind: 'ORDER', warehouseId, limit: 6 })
        : Promise.resolve({ items: [], hasMore: false }),
      api.listInventoryBalances(tenantId, { warehouseId, limit: 8 })
    ])
      .then(([productResult, customerResult, supplierResult, salesResult, purchaseResult, inventoryResult]) => {
        if (!active) return;
        setProducts(productResult.items);
        setCustomers(customerResult.items);
        setSuppliers(supplierResult.items);
        setSalesOrders(salesResult.items as unknown as Array<Record<string, string>>);
        setPurchaseOrders(purchaseResult.items);
        setBalances(inventoryResult.items);
        setInventoryTotal(inventoryResult.total);
        setSelectedProduct((current) => current || productResult.items[0]?.id || '');
        setSelectedCustomer((current) => current || customerResult.items[0]?.id || '');
        setSelectedSupplier((current) => current || supplierResult.items[0]?.id || '');
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Some live workspace data is unavailable.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, selectedWarehouse]);

  const currentMeta = NAV.find((item) => item.id === screen) ?? NAV[0]!;

  return (
    <div className={`portal-v2-shell portal-v2-${mode.toLowerCase()}`}>
      <aside className="portal-v2-sidebar">
        <div className="portal-v2-brand">
          <img src="/brand-logo.svg" alt={`${branding.productName || 'Smart Vyapar RDMS'} · Powered by AIVOLVE Tech`} />
        </div>
        <div className="portal-v2-tenant-switcher">
          <span className="portal-v2-overline">WORKSPACE</span>
          <strong>{tenant.name}</strong>
          <small>{ctx.role} · {tenants.length} workspaces</small>
        </div>
        <nav aria-label="Client Portal preview navigation">
          <span className="portal-v2-nav-label">OPERATIONS</span>
          {NAV.map((item) => (
            <button type="button" key={item.id} className={screen === item.id ? 'active' : ''} onClick={() => setScreen(item.id)}>
              <span aria-hidden="true">{item.icon}</span><span>{item.label}</span>
              {screen === item.id && <i aria-hidden="true">›</i>}
            </button>
          ))}
        </nav>
        <div className="portal-v2-sidebar-footer">
          <button type="button" onClick={onExit}>← Return to current workspace</button>
          <span>{userEmail}</span>
        </div>
      </aside>

      <section className="portal-v2-main">
        <header className="portal-v2-header">
          <div className="portal-v2-breadcrumb"><span>Client Portal</span><b>/</b><strong>{currentMeta.label}</strong></div>
          <div className="portal-v2-header-actions">
            <label className="portal-v2-header-search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search this workspace" /></label>
            <button type="button" className="portal-v2-mode-toggle" onClick={() => setMode((current) => current === 'MODERN' ? 'CLASSIC' : 'MODERN')}>
              {mode === 'MODERN' ? 'Modern' : 'Classic'} <span>⌄</span>
            </button>
            <button type="button" className="portal-v2-avatar" aria-label="Open account menu">{userEmail.slice(0, 1).toUpperCase()}</button>
          </div>
        </header>

        <div className="portal-v2-tabs" role="tablist" aria-label="Preview screens">
          {NAV.map((item) => <button key={item.id} type="button" role="tab" aria-selected={screen === item.id} className={screen === item.id ? 'active' : ''} onClick={() => setScreen(item.id)}>{item.label}</button>)}
        </div>

        <main className="portal-v2-content">
          <div className="portal-v2-page-heading">
            <div><span className="portal-v2-overline">{screen === 'dashboard' ? 'TODAY AT A GLANCE' : 'OPERATIONS'}</span><h1>{screen === 'dashboard' ? 'Good morning, let’s get work moving.' : currentMeta.label}</h1><p>{screen === 'dashboard' ? 'A focused view of the work that needs attention across your business.' : 'Fast, clear workflows for the people who run your business every day.'}</p></div>
            <div className="portal-v2-heading-actions">
              {screen === 'sales-order' && <button type="button" className="portal-v2-primary" disabled title="Available when the transactional workflow is enabled">Save as draft</button>}
              {screen === 'purchase-order' && <button type="button" className="portal-v2-primary" disabled title="Available when the transactional workflow is enabled">New purchase order</button>}
              {screen === 'products' && <button type="button" className="portal-v2-primary" disabled title="Available in the secured master-data workspace">New product</button>}
              <button type="button" className="portal-v2-secondary" disabled title="Export is available from the secured workspace">Export</button>
            </div>
          </div>

          {error && <div className="portal-v2-alert" role="status">Live data notice: {error}</div>}
          {busy && <div className="portal-v2-loading" role="status"><span /> Loading authorized workspace data…</div>}

          {!busy && screen === 'dashboard' && (
            <>
              <section className="portal-v2-kpi-grid">
                <article><span>Active products</span><strong>{products.length || '—'}</strong><small>{products.length ? 'Live catalog records loaded' : 'No records in current scope'}</small></article>
                <article><span>Customers</span><strong>{customers.length || '—'}</strong><small>{customers.length ? 'Authorized party records' : 'No records in current scope'}</small></article>
                <article><span>Stock lines</span><strong>{inventoryTotal || '—'}</strong><small>{inventoryTotal ? 'Warehouse-scoped balances' : 'Inventory data unavailable'}</small></article>
                <article className="portal-v2-kpi-neutral"><span>Financial readiness</span><strong>Review</strong><small>Open Accounting for secured reports</small></article>
              </section>
              <section className="portal-v2-dashboard-grid">
                <article className="portal-v2-surface portal-v2-wide"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">WORK QUEUE</span><h2>Recent sales orders</h2></div><button type="button" onClick={() => setScreen('sales-order')}>Open sales workspace →</button></div>{salesOrders.length ? <PreviewSalesTable items={salesOrders.slice(0, 4)} /> : <EmptyState title="No sales orders in scope" body="Orders will appear here once the secured Sales API returns records." />}</article>
                <article className="portal-v2-surface"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">STOCK WATCH</span><h2>Inventory attention</h2></div><button type="button" onClick={() => setScreen('inventory')}>View inventory →</button></div>{balances.length ? <div className="portal-v2-mini-list">{balances.slice(0, 4).map((balance) => <div key={balance.id}><span>{balance.product_name || balance.product_code || 'Product'}</span><strong>{balance.available_qty} {balance.base_uom_code || ''}</strong><Status value={balance.stock_status} /></div>)}</div> : <EmptyState title="No stock alerts" body="Warehouse-scoped availability will be shown here." />}</article>
              </section>
            </>
          )}

          {!busy && screen === 'products' && <section className="portal-v2-surface"><div className="portal-v2-toolbar"><label><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search code or product name" /></label><select aria-label="Product status"><option>Active products</option><option>All products</option></select><span className="portal-v2-result-count">{visibleProducts.length} shown</span></div>{visibleProducts.length ? <table className="portal-v2-table"><thead><tr><th>Product</th><th>Category</th><th>UOM</th><th>Tax</th><th>Status</th><th /></tr></thead><tbody>{visibleProducts.map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small>{product.product_code}{product.sku ? ` · ${product.sku}` : ''}</small></td><td>{product.category_name || '—'}</td><td>{product.base_uom_code || '—'}</td><td>{product.tax_rate_name || 'Not configured'}</td><td><Status value={product.active ? 'Active' : 'Archived'} /></td><td><button type="button" className="portal-v2-row-action">Open →</button></td></tr>)}</tbody></table> : <EmptyState title="No products found" body="Try another search or check the authorized organization scope." />}</section>}

          {!busy && screen === 'sales-order' && <section className="portal-v2-entry-layout"><article className="portal-v2-surface"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">NEW TRANSACTION · DRAFT</span><h2>Sales order</h2></div><Status value="Draft" /></div><div className="portal-v2-form-grid"><label>Customer<select value={selectedCustomer} onChange={(event) => setSelectedCustomer(event.target.value)}><option value="">Choose customer</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label><label>Warehouse<select value={selectedWarehouse} onChange={(event) => setSelectedWarehouse(event.target.value)}><option value="">Choose warehouse</option>{scopeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}</select></label><label className="portal-v2-form-wide">Reference<input placeholder="Optional customer reference" /></label></div><div className="portal-v2-line-editor"><div className="portal-v2-line-editor-heading"><span>Order lines</span><small>Server pricing and GST will be applied on save</small></div><div className="portal-v2-line-row"><select value={selectedProduct} onChange={(event) => setSelectedProduct(event.target.value)}><option value="">Select product</option>{products.map((product) => <option key={product.id} value={product.id}>{product.product_code} · {product.name}</option>)}</select><input aria-label="Quantity" type="number" min="0" step="0.001" value={quantity} onChange={(event) => setQuantity(event.target.value)} /><span className="portal-v2-line-uom">{selectedProductRecord?.base_uom_code || 'UOM'}</span><strong>{selectedProductRecord?.selling_price ? formatMoney(selectedProductRecord.selling_price) : 'Server priced'}</strong></div>{selectedProductRecord ? <div className="portal-v2-selected-line"><span>{selectedProductRecord.name}</span><span>{quantity} {selectedProductRecord.base_uom_code || ''}</span><span>{selectedProductRecord.tax_rate_name || 'Tax by server rule'}</span></div> : <EmptyState title="Start with a product" body="Search the live product master to add an authorized line." />}</div></article><aside className="portal-v2-surface portal-v2-summary"><span className="portal-v2-overline">ORDER SUMMARY</span><h2>Ready to review</h2><dl><div><dt>Customer</dt><dd>{customers.find((customer) => customer.id === selectedCustomer)?.name || 'Not selected'}</dd></div><div><dt>Warehouse</dt><dd>{selectedWarehouseName || 'Not selected'}</dd></div><div><dt>Lines</dt><dd>{selectedProductRecord ? '1' : '0'}</dd></div><div><dt>Total</dt><dd>Calculated by server</dd></div></dl><button type="button" className="portal-v2-primary portal-v2-full" disabled>Save draft</button><small>Saving creates a real draft through the existing Sales service. This visual preview leaves mutations disabled.</small></aside></section>}

          {!busy && screen === 'purchase-order' && <>
            <section className="portal-v2-entry-layout">
              <article className="portal-v2-surface">
                <div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">NEW TRANSACTION · DRAFT</span><h2>Purchase order</h2></div><Status value="Draft" /></div>
                <div className="portal-v2-form-grid">
                  <label>Supplier<select value={selectedSupplier} onChange={(event) => setSelectedSupplier(event.target.value)}><option value="">Choose supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.supplier_code} · {supplier.name}</option>)}</select></label>
                  <label>Warehouse<select value={selectedWarehouse} onChange={(event) => setSelectedWarehouse(event.target.value)}><option value="">Choose warehouse</option>{scopeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}</select></label>
                  <label className="portal-v2-form-wide">Supplier reference<input placeholder="Optional invoice or quotation reference" /></label>
                </div>
                <div className="portal-v2-line-editor">
                  <div className="portal-v2-line-editor-heading"><span>Order lines</span><small>Authoritative purchase pricing, UOM and tax are applied by the server</small></div>
                  <div className="portal-v2-line-row"><select value={selectedProduct} onChange={(event) => setSelectedProduct(event.target.value)}><option value="">Select product</option>{products.map((product) => <option key={product.id} value={product.id}>{product.product_code} · {product.name}</option>)}</select><input aria-label="Purchase quantity" type="number" min="0" step="0.001" value={quantity} onChange={(event) => setQuantity(event.target.value)} /><span className="portal-v2-line-uom">{selectedProductRecord?.base_uom_code || 'UOM'}</span><strong>{selectedProductRecord?.purchase_price ? formatMoney(selectedProductRecord.purchase_price) : 'Server priced'}</strong></div>
                  {selectedProductRecord ? <div className="portal-v2-selected-line"><span>{selectedProductRecord.name}</span><span>{quantity} {selectedProductRecord.base_uom_code || ''}</span><span>{selectedProductRecord.tax_rate_name || 'Tax by server rule'}</span></div> : <EmptyState title="Start with a product" body="Search the live product master to add an authorized line." />}
                </div>
              </article>
              <aside className="portal-v2-surface portal-v2-summary"><span className="portal-v2-overline">ORDER SUMMARY</span><h2>Ready to review</h2><dl><div><dt>Supplier</dt><dd>{selectedSupplierRecord?.name || 'Not selected'}</dd></div><div><dt>Warehouse</dt><dd>{selectedWarehouseName || 'Not selected'}</dd></div><div><dt>Lines</dt><dd>{selectedProductRecord ? '1' : '0'}</dd></div><div><dt>Total</dt><dd>Calculated by server</dd></div></dl><button type="button" className="portal-v2-primary portal-v2-full" disabled>Save draft</button><small>Saving creates a real draft through the existing Purchase service. This visual preview leaves mutations disabled.</small></aside>
            </section>
            <section className="portal-v2-surface portal-v2-purchase-history"><div className="portal-v2-toolbar"><label><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search purchase order number" /></label><span className="portal-v2-result-count">{purchaseOrders.length} loaded</span></div>{purchaseOrders.length ? <table className="portal-v2-table"><thead><tr><th>Order</th><th>Supplier</th><th>Date</th><th>Total</th><th>Status</th><th /></tr></thead><tbody>{purchaseOrders.filter((order) => !query || order.number.toLowerCase().includes(query.toLowerCase())).map((order) => <tr key={order.id}><td><strong>{order.number}</strong><small>{order.reference || 'No reference'}</small></td><td>{order.supplier_id.slice(0, 8)}…</td><td>{formatDate(order.document_date)}</td><td>{formatMoney(order.total)}</td><td><Status value={order.status} /></td><td><button type="button" className="portal-v2-row-action">Open →</button></td></tr>)}</tbody></table> : <EmptyState title="No purchase orders in scope" body="Saved orders will appear here once the secured Purchase API returns records." />}</section>
          </>}

          {!busy && screen === 'inventory' && <section className="portal-v2-surface"><div className="portal-v2-toolbar"><label><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search product, SKU or warehouse" /></label><select value={selectedWarehouse} onChange={(event) => setSelectedWarehouse(event.target.value)} aria-label="Inventory warehouse"><option value="">All authorized warehouses</option>{scopeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}</select><span className="portal-v2-result-count">{inventoryTotal} total lines</span></div>{balances.length ? <table className="portal-v2-table"><thead><tr><th>Product</th><th>Warehouse</th><th>Available</th><th>Reserved</th><th>Valuation</th><th>Status</th></tr></thead><tbody>{balances.filter((balance) => !query || `${balance.product_name} ${balance.product_code} ${balance.warehouse_name}`.toLowerCase().includes(query.toLowerCase())).map((balance) => <tr key={balance.id}><td><strong>{balance.product_name || balance.product_code || 'Product'}</strong><small>{balance.product_code || '—'} · {balance.location_name || 'Default location'}</small></td><td>{balance.warehouse_name || balance.warehouse_code || '—'}</td><td>{balance.available_qty} {balance.base_uom_code || ''}</td><td>{balance.reserved_qty}</td><td>{balance.valuation_total ? formatMoney(balance.valuation_total) : 'Restricted'}</td><td><Status value={balance.stock_status} /></td></tr>)}</tbody></table> : <EmptyState title="No inventory balances in scope" body="Choose an authorized warehouse or receive stock through the Inventory workflow." />}</section>}

          {!busy && screen === 'accounting' && <section className="portal-v2-accounting-grid"><article className="portal-v2-surface portal-v2-wide"><div className="portal-v2-surface-heading"><div><span className="portal-v2-overline">CONTROLLED FINANCE</span><h2>Accounting workspace</h2></div><Status value="Secured" /></div><p className="portal-v2-copy">Reports and vouchers are always read from the centralized Accounting APIs. This preview does not calculate balances in the browser.</p><div className="portal-v2-report-list"><div><span>Trial balance</span><strong>Open full report →</strong></div><div><span>Profit &amp; loss</span><strong>Open full report →</strong></div><div><span>Receivables &amp; payables</span><strong>Open full report →</strong></div></div></article><article className="portal-v2-surface"><span className="portal-v2-overline">ACCESS CONTEXT</span><h2>Protected by scope</h2><dl className="portal-v2-context-list"><div><dt>Role</dt><dd>{ctx.role}</dd></div><div><dt>Branches</dt><dd>{scopeBranches.length || 'None assigned'}</dd></div><div><dt>Warehouses</dt><dd>{scopeWarehouses.length || 'None assigned'}</dd></div><div><dt>Financial year</dt><dd>Use secured Accounting controls</dd></div></dl><div className="portal-v2-notice">No financial values are fabricated in this visual preview.</div></article></section>}
        </main>
      </section>
    </div>
  );
}

function PreviewSalesTable({ items }: { items: Array<Record<string, string>> }) {
  return <table className="portal-v2-table portal-v2-compact-table"><thead><tr><th>Order</th><th>Date</th><th>Status</th><th>Total</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong>{item.number || 'Order'}</strong></td><td>{formatDate(item.document_date)}</td><td><Status value={item.status} /></td><td>{formatMoney(item.total)}</td></tr>)}</tbody></table>;
}
