import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InventoryBalanceDto,
  InventoryCostLayerDto,
  InventoryDashboardDto,
  InventoryReconciliationRowDto,
  InventoryValuationHistoryDto,
  ValuationMethod,
  WarehouseDto
} from '@sv/shared-types';
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';
import {
  AccessBlockedNotice,
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient
} from '../master-data/masterDataShared.js';

export function InventoryOverviewPanel({
  api,
  tenantId,
  warehouses,
  onImport,
  importRevision = 0,
  onMessage
}: {
  api: MasterDataApiClient;
  tenantId: string;
  warehouses: WarehouseDto[];
  onImport?: () => void;
  importRevision?: number;
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const [tab, setTab] = useState<'balances' | 'alerts' | 'reconciliation' | 'valuation'>('balances');
  const [loading, setLoading] = useState(true);
  const [blockedError, setBlockedError] = useState<string | null>(null);

  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [dashboard, setDashboard] = useState<InventoryDashboardDto | null>(null);
  const [balances, setBalances] = useState<InventoryBalanceDto[]>([]);
  const [selectedBalanceId, setSelectedBalanceId] = useState('');
  const [reconciliation, setReconciliation] = useState<InventoryReconciliationRowDto[]>([]);
  const [costLayers, setCostLayers] = useState<InventoryCostLayerDto[]>([]);
  const [valHistory, setValHistory] = useState<InventoryValuationHistoryDto[]>([]);

  // Settings & valuation migration form
  const [allowNegative, setAllowNegative] = useState(false);
  const [enforceFy, setEnforceFy] = useState(true);
  const [resExpiryHrs, setResExpiryHrs] = useState('72');
  const [nearExpiryDays, setNearExpiryDays] = useState('30');
  const [defaultMethod, setDefaultMethod] = useState<ValuationMethod>('MOVING_WEIGHTED_AVERAGE');
  const [migrateMethod, setMigrateMethod] = useState<ValuationMethod>('FIFO');
  const [migrateReason, setMigrateReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const [dash, balRes] = await Promise.all([
        api.getInventoryDashboard(tenantId, warehouseFilter || undefined),
        api.listInventoryBalances(tenantId, {
          warehouseId: warehouseFilter || undefined,
          search: searchFilter || undefined,
          lowStockOnly,
          limit: 200
        })
      ]);
      setDashboard(dash);
      setBalances(balRes.items);
      setAllowNegative(dash.settings.allow_negative_stock);
      setEnforceFy(dash.settings.enforce_financial_year_opening);
      setResExpiryHrs(String(dash.settings.default_reservation_expiry_hours));
      setNearExpiryDays(String(dash.settings.near_expiry_alert_days));
      setDefaultMethod(dash.settings.default_valuation_method);
      setMigrateMethod(dash.settings.default_valuation_method === 'FIFO' ? 'MOVING_WEIGHTED_AVERAGE' : 'FIFO');
      if (balRes.items.length > 0) {
        setSelectedBalanceId((prev) => (prev && balRes.items.some((b) => b.id === prev) ? prev : balRes.items[0]!.id));
      } else {
        setSelectedBalanceId('');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isAccessDeniedMessage(msg)) {
        setBlockedError(msg);
      } else {
        onMessageRef.current(msg, 'error');
      }
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, warehouseFilter, searchFilter, lowStockOnly]);

  const loadReconciliationAndCost = useCallback(async () => {
    try {
      const rec = await api.getInventoryReconciliation(tenantId, warehouseFilter || undefined);
      setReconciliation(rec);
      if (dashboard?.cost_visible) {
        const [layers, hist] = await Promise.all([
          api.listInventoryCostLayers(tenantId, { warehouseId: warehouseFilter || undefined }),
          api.listInventoryValuationHistory(tenantId, { warehouseId: warehouseFilter || undefined })
        ]);
        setCostLayers(layers);
        setValHistory(hist);
      }
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [api, tenantId, warehouseFilter, dashboard?.cost_visible]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'reconciliation' || tab === 'valuation') {
      void loadReconciliationAndCost();
    }
  }, [tab, loadReconciliationAndCost]);

  const lastImport = useRef(importRevision);
  useEffect(() => {
    if (lastImport.current === importRevision) return;
    lastImport.current = importRevision;
    void Promise.all([
      api.getInventoryDashboard(tenantId, warehouseFilter || undefined),
      api.listInventoryBalances(tenantId, { warehouseId: warehouseFilter || undefined, search: searchFilter || undefined, lowStockOnly, limit: 200 })
    ]).then(([dash, balance]) => { setDashboard(dash); setBalances(balance.items); })
      .catch(err => onMessageRef.current(err instanceof Error ? err.message : String(err), 'error'));
    if (tab === 'valuation' || tab === 'reconciliation') void loadReconciliationAndCost();
  }, [importRevision, api, tenantId, warehouseFilter, searchFilter, lowStockOnly, tab, loadReconciliationAndCost]);

  const listItems: ListRecord[] = useMemo(
    () =>
      balances.map((b) => ({
        id: b.id,
        name: `${b.product_code || ''} — ${b.product_name || b.product_id} (${b.warehouse_code || ''}/${b.location_code || ''}${b.batch_number ? ` · Batch ${b.batch_number}` : ''})`,
        status: `Avail ${b.available_qty} / OnHand ${b.on_hand_qty} · ${b.stock_status || 'IN_STOCK'}`
      })),
    [balances]
  );

  const selectedBalance = useMemo(
    () => balances.find((b) => b.id === selectedBalanceId) ?? null,
    [balances, selectedBalanceId]
  );

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.updateInventorySettings(tenantId, {
        defaultValuationMethod: dashboard?.settings.valuation_locked ? undefined : defaultMethod,
        allowNegativeStock: allowNegative,
        enforceFinancialYearOpening: enforceFy,
        defaultReservationExpiryHours: Number(resExpiryHrs) || 72,
        nearExpiryAlertDays: Number(nearExpiryDays) || 30
      });
      onMessageRef.current('Inventory policy settings saved.', 'success');
      await loadAll();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleMigrateValuation(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.migrateInventoryValuation(tenantId, {
        targetMethod: migrateMethod,
        reason: migrateReason
      });
      onMessageRef.current(
        `Valuation method migrated to ${res.settings.default_valuation_method} (${res.migratedBalances} balances reconciled).`,
        'success'
      );
      setMigrateReason('');
      await Promise.all([loadAll(), loadReconciliationAndCost()]);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle="Inventory Overview" error={blockedError} />;
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="subtabs">
        {onImport && <button type="button" onClick={onImport}>Import Opening Stock</button>}
        <button type="button" className={tab === 'balances' ? 'active' : ''} onClick={() => setTab('balances')}>
          Overview &amp; Balances
        </button>
        <button type="button" className={tab === 'alerts' ? 'active' : ''} onClick={() => setTab('alerts')}>
          Alerts ({(dashboard?.low_stock_alerts.length ?? 0) + (dashboard?.expiry_alerts.length ?? 0)})
        </button>
        <button type="button" className={tab === 'reconciliation' ? 'active' : ''} onClick={() => setTab('reconciliation')}>
          Balance Reconciliation
        </button>
        <button type="button" className={tab === 'valuation' ? 'active' : ''} onClick={() => setTab('valuation')}>
          Valuation &amp; Settings
        </button>
      </div>

      <section className="panel">
        <div className="rdms-kpi-grid" style={{ marginBottom: 14 }}>
          <div className="rdms-kpi">
            <span>On-Hand Qty</span>
            <strong>{dashboard?.summary.total_on_hand_qty ?? '0'}</strong>
          </div>
          <div className="rdms-kpi">
            <span>Available Qty</span>
            <strong>{dashboard?.summary.total_available_qty ?? '0'}</strong>
          </div>
          <div className="rdms-kpi">
            <span>Reserved / In-Transit</span>
            <strong>
              {dashboard?.summary.total_reserved_qty ?? '0'} / {dashboard?.summary.total_in_transit_qty ?? '0'}
            </strong>
          </div>
          <div className="rdms-kpi">
            <span>Damaged / Expired</span>
            <strong>
              {dashboard?.summary.total_damaged_qty ?? '0'} / {dashboard?.summary.total_expired_qty ?? '0'}
            </strong>
          </div>
          <div className="rdms-kpi">
            <span>Asset Valuation ({dashboard?.settings.default_valuation_method ?? 'MWA'})</span>
            <strong>{dashboard?.cost_visible ? `₹${dashboard?.summary.total_valuation ?? '0.0000'}` : 'Restricted'}</strong>
          </div>
        </div>

        <div style={formGridStyle}>
          <label>
            Filter by Warehouse
            <select value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}>
              <option value="">All Authorized Warehouses</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Search SKU / Product Name
            <input
              placeholder="Search SKU or product…"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
            <input
              type="checkbox"
              checked={lowStockOnly}
              onChange={(e) => setLowStockOnly(e.target.checked)}
            />
            Low / Reorder Stock Only
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button type="button" onClick={() => void loadAll()} disabled={loading}>
              Refresh Inventory
            </button>
          </div>
        </div>
      </section>

      {tab === 'balances' && (
        <div className="sv-responsive-split">
          <section className="panel">
            <h3>Real-Time Stock Balances ({balances.length})</h3>
            <RecordList
              records={listItems}
              loading={loading}
              onOpen={(item) => setSelectedBalanceId(item.id)}
            />
            {!loading && balances.length === 0 && (
              <p className="muted">No stock balances match your filters. Post Opening Stock in Stock Ledger to initialize.</p>
            )}
          </section>
          <div>
            {selectedBalance ? (
              <RecordDetail
                title={`${selectedBalance.product_code || ''} — ${selectedBalance.product_name || selectedBalance.product_id}`}
                highlights={[
                  { label: 'Warehouse / Location', value: `${selectedBalance.warehouse_name || ''} / ${selectedBalance.location_code || ''}` },
                  { label: 'Available (Sellable)', value: `${selectedBalance.available_qty} ${selectedBalance.base_uom_code || ''}` },
                  { label: 'On-Hand Physical', value: `${selectedBalance.on_hand_qty} ${selectedBalance.base_uom_code || ''}` },
                  { label: 'In-Transit', value: `${selectedBalance.in_transit_qty}` }
                ]}
                fields={{
                  'Location Type': selectedBalance.location_type || 'AVAILABLE',
                  Batch: selectedBalance.batch_number || 'Non-Batch / Standard',
                  'Batch Expiry': selectedBalance.batch_expiry_date || '—',
                  'Sellable Qty': selectedBalance.sellable_qty,
                  'Reserved Qty': selectedBalance.reserved_qty,
                  'Damaged Qty': selectedBalance.damaged_qty,
                  'Expired Qty': selectedBalance.expired_qty,
                  'Quarantined Qty': selectedBalance.quarantined_qty,
                  'Avg Unit Cost': selectedBalance.avg_unit_cost !== null ? `₹${selectedBalance.avg_unit_cost}` : 'Masked (inventory.cost.read required)',
                  'Total Asset Value': selectedBalance.valuation_total !== null ? `₹${selectedBalance.valuation_total}` : 'Masked',
                  'Alert Status': selectedBalance.stock_status || 'IN_STOCK',
                  'Last Movement': selectedBalance.last_movement_at ? selectedBalance.last_movement_at.slice(0, 19) : '—'
                }}
              />
            ) : (
              <section className="panel">
                <p className="muted">Select a balance record to inspect warehouse, batch, reservation, and valuation details.</p>
              </section>
            )}
          </div>
        </div>
      )}

      {tab === 'alerts' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <h3>Low-Stock, Reorder &amp; Out-of-Stock Alerts</h3>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Product</th>
                    <th>Available</th>
                    <th>Min Stock</th>
                    <th>Reorder Level</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(dashboard?.low_stock_alerts ?? []).length === 0 ? (
                    <tr><td colSpan={6} className="muted">No low-stock or out-of-stock alerts right now.</td></tr>
                  ) : (
                    dashboard?.low_stock_alerts.map((a) => (
                      <tr key={a.product_id}>
                        <td>{a.product_code}</td>
                        <td>{a.product_name}</td>
                        <td>{a.total_available_qty}</td>
                        <td>{a.min_stock_level}</td>
                        <td>{a.reorder_level}</td>
                        <td><span className="pill">{a.status}</span></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <h3>Near-Expiry &amp; Expired Batch Alerts</h3>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Batch</th>
                    <th>Expiry Date</th>
                    <th>Days Remaining</th>
                    <th>Available Qty</th>
                    <th>Flag</th>
                  </tr>
                </thead>
                <tbody>
                  {(dashboard?.expiry_alerts ?? []).length === 0 ? (
                    <tr><td colSpan={6} className="muted">No near-expiry or expired batches detected.</td></tr>
                  ) : (
                    dashboard?.expiry_alerts.map((e) => (
                      <tr key={e.batch_id}>
                        <td>{e.product_code} — {e.product_name}</td>
                        <td>{e.batch_number}</td>
                        <td>{e.expiry_date}</td>
                        <td>{e.days_remaining}</td>
                        <td>{e.available_qty}</td>
                        <td><span className="pill">{e.is_expired ? 'EXPIRED' : 'NEAR EXPIRY'}</span></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === 'reconciliation' && (
        <section className="panel">
          <h3>Stock Balance vs Authoritative Stock Ledger &amp; Cost Layer Reconciliation</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Warehouse / Location</th>
                  <th>Batch</th>
                  <th>Balance On-Hand</th>
                  <th>Ledger Sum</th>
                  <th>Qty Variance</th>
                  <th>Balance Value</th>
                  <th>FIFO Layers Value</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {reconciliation.map((r) => (
                  <tr key={r.balance_key}>
                    <td>{r.product_code} — {r.product_name}</td>
                    <td>{r.warehouse_name} / {r.location_code}</td>
                    <td>{r.batch_number || '—'}</td>
                    <td>{r.balance_on_hand_qty}</td>
                    <td>{r.ledger_sum_qty}</td>
                    <td>{r.qty_variance}</td>
                    <td>{r.balance_valuation_total ?? 'Restricted'}</td>
                    <td>{r.fifo_open_layers_total ?? '—'}</td>
                    <td><span className="pill">{r.reconciled ? 'RECONCILED' : 'VARIANCE'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'valuation' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <h3>Inventory Policy &amp; Valuation Method</h3>
            <form onSubmit={handleSaveSettings} style={formGridStyle}>
              <label>
                Default Valuation Method {dashboard?.settings.valuation_locked ? '(Locked after posted txs)' : ''}
                <select
                  value={defaultMethod}
                  disabled={Boolean(dashboard?.settings.valuation_locked)}
                  onChange={(e) => setDefaultMethod(e.target.value as ValuationMethod)}
                >
                  <option value="MOVING_WEIGHTED_AVERAGE">Moving Weighted Average</option>
                  <option value="FIFO">FIFO (Cost Layers)</option>
                </select>
              </label>
              <label>
                Reservation Default Expiry (hrs)
                <input type="number" min={1} max={8760} value={resExpiryHrs} onChange={(e) => setResExpiryHrs(e.target.value)} />
              </label>
              <label>
                Near-Expiry Alert Threshold (days)
                <input type="number" min={1} max={3650} value={nearExpiryDays} onChange={(e) => setNearExpiryDays(e.target.value)} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                <input type="checkbox" checked={enforceFy} onChange={(e) => setEnforceFy(e.target.checked)} />
                Enforce Open Financial Year on Opening Stock
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                <input type="checkbox" checked={allowNegative} onChange={(e) => setAllowNegative(e.target.checked)} />
                Allow Negative Stock (Not Recommended)
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">Save Policy (MFA Required)</button>
              </div>
            </form>
          </section>

          <section className="panel">
            <h3>Controlled Valuation Method Migration (FIFO ↔ Moving Weighted Average)</h3>
            <p className="muted">
              Once transactions are posted, valuation methods cannot be switched arbitrarily. Perform a controlled reconciliation migration here (requires MFA &amp; inventory.valuation.manage).
            </p>
            <form onSubmit={handleMigrateValuation} style={formGridStyle}>
              <label>
                Target Valuation Method
                <select value={migrateMethod} onChange={(e) => setMigrateMethod(e.target.value as ValuationMethod)}>
                  <option value="FIFO">FIFO</option>
                  <option value="MOVING_WEIGHTED_AVERAGE">Moving Weighted Average</option>
                </select>
              </label>
              <label>
                Audit Reason (min 5 chars)
                <input required minLength={5} value={migrateReason} onChange={(e) => setMigrateReason(e.target.value)} placeholder="e.g. Audit FY26 switch to FIFO" />
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">Migrate Valuation Policy</button>
              </div>
            </form>
          </section>

          {dashboard?.cost_visible && (
            <section className="panel">
              <h3>Open FIFO Cost Layers ({costLayers.length}) &amp; Valuation Events ({valHistory.length})</h3>
              <div className="scroll" style={{ marginBottom: 14 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Original Qty</th>
                      <th>Remaining Qty</th>
                      <th>Unit Cost</th>
                      <th>Received At</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costLayers.slice(0, 25).map((cl) => (
                      <tr key={cl.id}>
                        <td>{cl.product_code} — {cl.product_name}</td>
                        <td>{cl.original_qty}</td>
                        <td>{cl.remaining_qty}</td>
                        <td>₹{cl.unit_cost}</td>
                        <td>{cl.received_at.slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Method</th>
                      <th>Product</th>
                      <th>Qty</th>
                      <th>Unit Cost</th>
                      <th>Total Cost</th>
                      <th>Valuation After</th>
                      <th>Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {valHistory.slice(0, 30).map((vh) => (
                      <tr key={vh.id}>
                        <td>{vh.event_type}</td>
                        <td>{vh.valuation_method}</td>
                        <td>{vh.product_code ? `${vh.product_code} — ${vh.product_name}` : '—'}</td>
                        <td>{vh.quantity}</td>
                        <td>{vh.unit_cost !== null ? `₹${vh.unit_cost}` : '—'}</td>
                        <td>{vh.total_cost !== null ? `₹${vh.total_cost}` : '—'}</td>
                        <td>{vh.valuation_after !== null ? `₹${vh.valuation_after}` : '—'}</td>
                        <td>{vh.created_at.slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
