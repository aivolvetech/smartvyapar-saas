import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InventoryTransactionDto,
  InventoryTransactionType,
  PhysicalStockCountDto,
  ProductDto,
  StockBatchDto,
  StockLedgerDto,
  StockReservationDto,
  StockSerialDto,
  StockSerialHistoryDto,
  UnitOfMeasureDto,
  WarehouseDto,
  WarehouseLocationDto
} from '@sv/shared-types';
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';
import {
  AccessBlockedNotice,
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient
} from '../master-data/masterDataShared.js';

export function InventoryOperationsPanel({
  mode,
  api,
  tenantId,
  warehouses,
  initialRecordId,
  onOpenRecordTab,
  onMessage
}: {
  mode: 'stock-ledger' | 'stock-adjustments';
  api: MasterDataApiClient;
  tenantId: string;
  warehouses: WarehouseDto[];
  initialRecordId?: string;
  onOpenRecordTab?: (objectApiName: string, recordId: string, title: string) => void;
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const [subTab, setSubTab] = useState<'primary' | 'secondary' | 'tertiary' | 'quaternary'>('primary');
  const [loading, setLoading] = useState(true);
  const [blockedError, setBlockedError] = useState<string | null>(null);

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [units, setUnits] = useState<UnitOfMeasureDto[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]);
  const [loadedWarehouses, setLoadedWarehouses] = useState<WarehouseDto[]>(warehouses);

  // Stock Ledger / Transactions / Batches / Serials
  const [ledgerRows, setLedgerRows] = useState<StockLedgerDto[]>([]);
  const [transactions, setTransactions] = useState<InventoryTransactionDto[]>([]);
  const [selectedTxId, setSelectedTxId] = useState(mode === 'stock-ledger' ? initialRecordId ?? '' : '');
  const [selectedTxDetail, setSelectedTxDetail] = useState<InventoryTransactionDto | null>(null);
  const [batches, setBatches] = useState<StockBatchDto[]>([]);
  const [serials, setSerials] = useState<StockSerialDto[]>([]);
  const [selectedSerialId, setSelectedSerialId] = useState('');
  const [serialHistory, setSerialHistory] = useState<StockSerialHistoryDto[]>([]);

  // Reservations & Physical Counts
  const [reservations, setReservations] = useState<StockReservationDto[]>([]);
  const [counts, setCounts] = useState<PhysicalStockCountDto[]>([]);
  const [selectedCountId, setSelectedCountId] = useState(mode === 'stock-adjustments' ? initialRecordId ?? '' : '');
  const [selectedCountDetail, setSelectedCountDetail] = useState<PhysicalStockCountDto | null>(null);
  const [countLineInputs, setCountLineInputs] = useState<Record<string, string>>({});

  // Shared transaction entry form
  const [txType, setTxType] = useState<InventoryTransactionType>(
    mode === 'stock-ledger' ? 'OPENING_STOCK' : 'STOCK_ADJUSTMENT'
  );
  const [txSubType, setTxSubType] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [locationId, setLocationId] = useState('');
  const [productId, setProductId] = useState('');
  const [uomId, setUomId] = useState('');
  const [quantity, setQuantity] = useState('10');
  const [direction, setDirection] = useState<1 | -1>(mode === 'stock-ledger' ? 1 : -1);
  const [unitCost, setUnitCost] = useState('100.00');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [serialCsv, setSerialCsv] = useState('');
  const [reason, setReason] = useState('');
  const [postNow, setPostNow] = useState(true);
  const [reverseReason, setReverseReason] = useState('');

  // Reservation creation form
  const [resQty, setResQty] = useState('5');
  const [resRefType, setResRefType] = useState('MANUAL_HOLD');
  const [resRefNum, setResRefNum] = useState('');

  // Physical count creation form
  const [countNotes, setCountNotes] = useState('');

  useEffect(() => {
    if (warehouses.length > 0) {
      setLoadedWarehouses(warehouses);
    } else {
      void api.listWarehouses(tenantId).then(setLoadedWarehouses).catch(() => undefined);
    }
  }, [api, tenantId, warehouses]);

  useEffect(() => {
    if (!warehouseId && loadedWarehouses[0]) setWarehouseId(loadedWarehouses[0].id);
  }, [loadedWarehouses, warehouseId]);

  useEffect(() => {
    setSubTab('primary');
    setTxType(mode === 'stock-ledger' ? 'OPENING_STOCK' : 'STOCK_ADJUSTMENT');
    setDirection(mode === 'stock-ledger' ? 1 : -1);
  }, [mode]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const [prodRes, uoms, locs, ledgers, txs, bs, ss, resvs, cnts] = await Promise.all([
        api.listProducts(tenantId, { activeOnly: true, limit: 200 }),
        api.listUnits(tenantId, true),
        api.listWarehouseLocations(tenantId, { activeOnly: true }),
        api.listStockLedger(tenantId),
        api.listInventoryTransactions(tenantId),
        api.listStockBatches(tenantId),
        api.listStockSerials(tenantId),
        api.listStockReservations(tenantId),
        api.listPhysicalCounts(tenantId)
      ]);
      setProducts(prodRes.items);
      setUnits(uoms);
      setLocations(locs);
      setLedgerRows(ledgers);
      setTransactions(txs);
      setBatches(bs);
      setSerials(ss);
      setReservations(resvs);
      setCounts(cnts);

      if (prodRes.items[0] && !productId) {
        setProductId(prodRes.items[0].id);
        setUomId(prodRes.items[0].base_uom_id);
      }
      if (txs.length > 0) {
        setSelectedTxId((prev) => (prev && txs.some((t) => t.id === prev) ? prev : txs[0]!.id));
      } else {
        setSelectedTxId('');
        setSelectedTxDetail(null);
      }
      if (cnts.length > 0) {
        setSelectedCountId((prev) => (prev && cnts.some((c) => c.id === prev) ? prev : cnts[0]!.id));
      } else {
        setSelectedCountId('');
        setSelectedCountDetail(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, productId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!selectedTxId) {
      setSelectedTxDetail(null);
      return;
    }
    void api.getInventoryTransaction(tenantId, selectedTxId).then(setSelectedTxDetail).catch(() => undefined);
  }, [api, tenantId, selectedTxId]);

  useEffect(() => {
    if (!selectedSerialId) {
      setSerialHistory([]);
      return;
    }
    void api.getSerialHistory(tenantId, selectedSerialId).then(setSerialHistory).catch(() => undefined);
  }, [api, tenantId, selectedSerialId]);

  useEffect(() => {
    if (!selectedCountId) {
      setSelectedCountDetail(null);
      return;
    }
    void api
      .getPhysicalCount(tenantId, selectedCountId)
      .then((c) => {
        setSelectedCountDetail(c);
        const map: Record<string, string> = {};
        for (const l of c.lines ?? []) {
          map[l.id] = l.counted_qty ?? l.expected_qty;
        }
        setCountLineInputs(map);
      })
      .catch(() => undefined);
  }, [api, tenantId, selectedCountId]);

  async function handleCreateTransaction(e: React.FormEvent) {
    e.preventDefault();
    try {
      const prod = products.find((p) => p.id === productId);
      const created = await api.createInventoryTransaction(tenantId, {
        idempotencyKey: `TX-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        transactionType: txType,
        subType: txSubType || null,
        warehouseId,
        effectiveDate,
        reason: reason || (txType === 'OPENING_STOCK' ? 'Opening stock initialization' : 'Inventory movement'),
        postImmediately: postNow,
        lines: [
          {
            productId,
            locationId: locationId || null,
            batchNumber: batchNumber || null,
            expiryDate: expiryDate || null,
            inputUomId: uomId || prod?.base_uom_id || '',
            inputQuantity: quantity,
            direction: txType === 'STOCK_ADJUSTMENT' ? direction : undefined,
            unitCost,
            serialNumbers: serialCsv
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          }
        ]
      });
      onMessageRef.current(`Transaction ${created.transaction_number} (${created.status}) saved.`, 'success');
      setBatchNumber('');
      setExpiryDate('');
      setSerialCsv('');
      setReason('');
      await loadAll();
      setSelectedTxId(created.id);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleTxAction(action: 'submit' | 'approve' | 'post' | 'cancel') {
    if (!selectedTxDetail) return;
    try {
      if (action === 'submit') await api.submitInventoryTransaction(tenantId, selectedTxDetail.id);
      if (action === 'approve') await api.approveInventoryTransaction(tenantId, selectedTxDetail.id);
      if (action === 'post') await api.postInventoryTransaction(tenantId, selectedTxDetail.id);
      if (action === 'cancel') await api.cancelInventoryTransaction(tenantId, selectedTxDetail.id);
      onMessageRef.current(`Transaction ${selectedTxDetail.transaction_number} ${action}ed.`, 'success');
      await loadAll();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleReverseTx(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTxDetail) return;
    try {
      const res = await api.reverseInventoryTransaction(tenantId, selectedTxDetail.id, reverseReason);
      onMessageRef.current(`Reversed via ${res.reversal.transaction_number}.`, 'success');
      setReverseReason('');
      await loadAll();
      setSelectedTxId(res.reversal.id);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleCreateReservation(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api.createStockReservation(tenantId, {
        warehouseId,
        locationId: locationId || null,
        productId,
        inputUomId: uomId || null,
        quantity: resQty,
        referenceType: resRefType,
        referenceNumber: resRefNum || null
      });
      onMessageRef.current(`Stock reserved (${r.reservation_number}).`, 'success');
      setResRefNum('');
      await loadAll();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleCreateCount(e: React.FormEvent) {
    e.preventDefault();
    try {
      const c = await api.createPhysicalCount(tenantId, {
        warehouseId,
        locationId: locationId || null,
        notes: countNotes
      });
      onMessageRef.current(`Physical count ${c.count_number} started (${c.lines?.length ?? 0} lines).`, 'success');
      setCountNotes('');
      await loadAll();
      setSelectedCountId(c.id);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleSaveCountLines() {
    if (!selectedCountDetail) return;
    try {
      await api.recordPhysicalCountLines(
        tenantId,
        selectedCountDetail.id,
        (selectedCountDetail.lines ?? []).map((l) => ({
          lineId: l.id,
          countedQty: countLineInputs[l.id] ?? l.expected_qty
        }))
      );
      onMessageRef.current(`Counted quantities recorded for ${selectedCountDetail.count_number}.`, 'success');
      await loadAll();
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  const whLocations = locations.filter((l) => l.warehouse_id === warehouseId);

  const txListItems: ListRecord[] = useMemo(
    () =>
      transactions
        .filter((t) =>
          mode === 'stock-adjustments'
            ? ['STOCK_ADJUSTMENT', 'DAMAGE', 'EXPIRY', 'LOSS', 'REVERSAL'].includes(t.transaction_type)
            : true
        )
        .map((t) => ({
          id: t.id,
          name: `${t.transaction_number} · ${t.transaction_type} (${t.warehouse_name || ''})`,
          status: `${t.status} · ${t.effective_date}`
        })),
    [transactions, mode]
  );

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle={mode === 'stock-ledger' ? 'Stock Ledger' : 'Stock Adjustments'} error={blockedError} />;
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="subtabs">
        {mode === 'stock-ledger' ? (
          <>
            <button type="button" className={subTab === 'primary' ? 'active' : ''} onClick={() => setSubTab('primary')}>
              Stock Ledger ({ledgerRows.length})
            </button>
            <button type="button" className={subTab === 'secondary' ? 'active' : ''} onClick={() => setSubTab('secondary')}>
              Opening Stock &amp; Transactions ({transactions.length})
            </button>
            <button type="button" className={subTab === 'tertiary' ? 'active' : ''} onClick={() => setSubTab('tertiary')}>
              Batches &amp; Expiry ({batches.length})
            </button>
            <button type="button" className={subTab === 'quaternary' ? 'active' : ''} onClick={() => setSubTab('quaternary')}>
              Serial Traceability ({serials.length})
            </button>
          </>
        ) : (
          <>
            <button type="button" className={subTab === 'primary' ? 'active' : ''} onClick={() => setSubTab('primary')}>
              Adjustments, Damage &amp; Loss
            </button>
            <button type="button" className={subTab === 'secondary' ? 'active' : ''} onClick={() => setSubTab('secondary')}>
              Stock Reservations ({reservations.length})
            </button>
            <button type="button" className={subTab === 'tertiary' ? 'active' : ''} onClick={() => setSubTab('tertiary')}>
              Physical Stock Counts ({counts.length})
            </button>
          </>
        )}
      </div>

      {/* Ledger Table */}
      {mode === 'stock-ledger' && subTab === 'primary' && (
        <section className="panel">
          <h3>Authoritative Immutable Stock Ledger</h3>
          {loading ? (
            <p className="muted">Loading stock ledger…</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Doc #</th>
                    <th>Type</th>
                    <th>Product</th>
                    <th>Warehouse / Bin</th>
                    <th>Batch</th>
                    <th>Bucket</th>
                    <th>Delta</th>
                    <th>Balance After</th>
                    <th>Unit Cost</th>
                    <th>Effective</th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerRows.map((l) => (
                    <tr key={l.id}>
                      <td>{l.transaction_number}</td>
                      <td>{l.transaction_type}</td>
                      <td>{l.product_code} — {l.product_name}</td>
                      <td>{l.warehouse_name} / {l.location_code}</td>
                      <td>{l.batch_number || '—'}</td>
                      <td><span className="pill">{l.bucket}</span></td>
                      <td>{l.quantity_delta}</td>
                      <td>{l.balance_after}</td>
                      <td>{l.unit_cost !== null ? `₹${l.unit_cost}` : 'Masked'}</td>
                      <td>{l.effective_date}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Transaction Creation & Approval/Posting/Reversal */}
      {((mode === 'stock-ledger' && subTab === 'secondary') || (mode === 'stock-adjustments' && subTab === 'primary')) && (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <h3>
              {mode === 'stock-ledger'
                ? 'Post Opening Stock / Manual Inventory Receipt or Issue'
                : 'Create Stock Adjustment / Damage / Expiry / Loss'}
            </h3>
            <form onSubmit={handleCreateTransaction} style={formGridStyle}>
              <label>
                Transaction Type
                <select value={txType} onChange={(e) => setTxType(e.target.value as InventoryTransactionType)}>
                  {mode === 'stock-ledger' ? (
                    <>
                      <option value="OPENING_STOCK">OPENING_STOCK</option>
                      <option value="GOODS_RECEIPT">GOODS_RECEIPT</option>
                      <option value="GOODS_ISSUE">GOODS_ISSUE</option>
                    </>
                  ) : (
                    <>
                      <option value="STOCK_ADJUSTMENT">STOCK_ADJUSTMENT</option>
                      <option value="DAMAGE">DAMAGE (Sellable → Damaged)</option>
                      <option value="EXPIRY">EXPIRY (Sellable → Expired)</option>
                      <option value="LOSS">LOSS (Write-Off)</option>
                    </>
                  )}
                </select>
              </label>
              {txType === 'STOCK_ADJUSTMENT' && (
                <label>
                  Direction
                  <select value={direction} onChange={(e) => setDirection(Number(e.target.value) as 1 | -1)}>
                    <option value={1}>Excess / Positive (+1)</option>
                    <option value={-1}>Shortage / Negative (-1)</option>
                  </select>
                </label>
              )}
              {(txType === 'DAMAGE' || txType === 'EXPIRY') && (
                <label>
                  Mode
                  <select value={txSubType} onChange={(e) => setTxSubType(e.target.value)}>
                    <option value="">Reclassify bucket (preserve on-hand)</option>
                    <option value="WRITE_OFF">Direct Write-Off</option>
                  </select>
                </label>
              )}
              <label>
                Warehouse
                <select required value={warehouseId} onChange={(e) => { setWarehouseId(e.target.value); setLocationId(''); }}>
                  <option value="">Select warehouse…</option>
                  {loadedWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                </select>
              </label>
              <label>
                Storage Location
                <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                  <option value="">Warehouse Default Location</option>
                  {whLocations.map((l) => <option key={l.id} value={l.id}>{l.code} ({l.location_type})</option>)}
                </select>
              </label>
              <label>
                Product
                <select
                  required
                  value={productId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setProductId(pid);
                    const p = products.find((x) => x.id === pid);
                    if (p) setUomId(p.base_uom_id);
                  }}
                >
                  <option value="">Select product…</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.product_code} — {p.name}</option>)}
                </select>
              </label>
              <label>
                Input UOM
                <select required value={uomId} onChange={(e) => setUomId(e.target.value)}>
                  {units.map((u) => <option key={u.id} value={u.id}>{u.code} — {u.name}</option>)}
                </select>
              </label>
              <label>
                Quantity
                <input required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </label>
              {(txType === 'OPENING_STOCK' || txType === 'GOODS_RECEIPT' || (txType === 'STOCK_ADJUSTMENT' && direction === 1)) && (
                <label>
                  Unit Cost (per Input UOM)
                  <input required value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
                </label>
              )}
              <label>
                Effective Date
                <input type="date" required value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
              </label>
              <label>
                Batch # (if batch-tracked)
                <input value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} placeholder="BATCH-2026-01" />
              </label>
              <label>
                Expiry Date (if expiry-tracked)
                <input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
              </label>
              <label>
                Serial Numbers (comma-separated)
                <input value={serialCsv} onChange={(e) => setSerialCsv(e.target.value)} placeholder="SN-101, SN-102" />
              </label>
              <label>
                Reason / Remarks
                <input
                  required={mode === 'stock-adjustments'}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Required for adjustments/damage/loss"
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                <input type="checkbox" checked={postNow} onChange={(e) => setPostNow(e.target.checked)} />
                Post Immediately
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">Save Transaction</button>
              </div>
            </form>
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(290px, 1fr) minmax(360px, 1.4fr)', gap: 16 }}>
            <section className="panel">
              <h3>Transactions ({txListItems.length})</h3>
              <RecordList records={txListItems} objectApiName="inventory_transaction" loading={loading} onOpen={(item) => onOpenRecordTab ? onOpenRecordTab('inventory_transaction', item.id, item.name) : setSelectedTxId(item.id)} />
            </section>
            <div>
              {selectedTxDetail ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  <RecordDetail
                    title={`${selectedTxDetail.transaction_number} · ${selectedTxDetail.transaction_type}`}
                    highlights={[
                      { label: 'Status', value: selectedTxDetail.status },
                      { label: 'Warehouse', value: selectedTxDetail.warehouse_name || '' },
                      { label: 'Effective Date', value: selectedTxDetail.effective_date },
                      { label: 'Reason', value: selectedTxDetail.reason || '—' }
                    ]}
                    fields={{
                      'Posted At': selectedTxDetail.posted_at ? selectedTxDetail.posted_at.slice(0, 19) : 'Not posted',
                      'Reversal Of': selectedTxDetail.reversed_transaction_id || '—'
                    }}
                    actions={
                      <div className="actions">
                        {selectedTxDetail.status === 'DRAFT' && (
                          <button type="button" onClick={() => void handleTxAction('submit')}>Submit Approval</button>
                        )}
                        {(selectedTxDetail.status === 'DRAFT' || selectedTxDetail.status === 'PENDING_APPROVAL') && (
                          <button type="button" onClick={() => void handleTxAction('approve')}>Approve</button>
                        )}
                        {(selectedTxDetail.status === 'DRAFT' || selectedTxDetail.status === 'APPROVED') && (
                          <>
                            <button type="button" className="primary" onClick={() => void handleTxAction('post')}>Post Now</button>
                            <button type="button" onClick={() => void handleTxAction('cancel')}>Cancel</button>
                          </>
                        )}
                      </div>
                    }
                    related={
                      <div className="scroll">
                        <table>
                          <thead>
                            <tr>
                              <th>Product</th>
                              <th>Bin</th>
                              <th>Batch</th>
                              <th>Input Qty</th>
                              <th>Base Qty</th>
                              <th>Dir</th>
                              <th>Unit Cost</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(selectedTxDetail.lines ?? []).map((l) => (
                              <tr key={l.id}>
                                <td>{l.product_code} — {l.product_name}</td>
                                <td>{l.location_code}</td>
                                <td>{l.batch_number || '—'}</td>
                                <td>{l.input_quantity} {l.input_uom_code}</td>
                                <td>{l.base_quantity}</td>
                                <td>{l.direction === 1 ? '+IN' : '-OUT'}</td>
                                <td>{l.unit_cost !== null ? `₹${l.unit_cost}` : 'Masked'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    }
                  />
                  {selectedTxDetail.status === 'POSTED' && selectedTxDetail.transaction_type !== 'REVERSAL' && (
                    <section className="panel">
                      <h4>Reverse Posted Transaction</h4>
                      <form onSubmit={handleReverseTx} style={formGridStyle}>
                        <label>
                          Reversal Reason (min 3 chars)
                          <input required minLength={3} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} placeholder="Audit correction reason" />
                        </label>
                        <div style={{ alignSelf: 'end' }}>
                          <button type="submit">Post Reversal</button>
                        </div>
                      </form>
                    </section>
                  )}
                </div>
              ) : (
                <section className="panel"><p className="muted">Select a transaction to inspect or post.</p></section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Batches Tab */}
      {mode === 'stock-ledger' && subTab === 'tertiary' && (
        <section className="panel">
          <h3>Batch Master &amp; Expiry Tracking</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Batch #</th>
                  <th>Mfg Date</th>
                  <th>Expiry Date</th>
                  <th>Status</th>
                  <th>Available Qty</th>
                  <th>On-Hand Qty</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td>{b.product_code} — {b.product_name}</td>
                    <td>{b.batch_number}</td>
                    <td>{b.manufacturing_date || '—'}</td>
                    <td>{b.expiry_date || '—'}</td>
                    <td><span className="pill">{b.status}</span></td>
                    <td>{b.available_qty ?? '0'}</td>
                    <td>{b.on_hand_qty ?? '0'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Serials Tab */}
      {mode === 'stock-ledger' && subTab === 'quaternary' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(290px, 1fr) minmax(340px, 1.3fr)', gap: 16 }}>
          <section className="panel">
            <h3>Serialized Inventory ({serials.length})</h3>
            <RecordList
              records={serials.map((s) => ({
                id: s.id,
                name: `${s.serial_number} · ${s.product_code || ''}`,
                status: `${s.status} · ${s.warehouse_name || 'Unassigned'}`
              }))}
              loading={loading}
              onOpen={(i) => setSelectedSerialId(i.id)}
            />
            {!loading && serials.length === 0 && <p className="muted">No serialized units recorded.</p>}
          </section>
          <section className="panel">
            <h3>Serial Movement History</h3>
            {serialHistory.length === 0 ? (
              <p className="muted">Select a serial number to trace movement history across warehouses.</p>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Document #</th>
                      <th>From Status → To Status</th>
                      <th>Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serialHistory.map((h) => (
                      <tr key={h.id}>
                        <td>{h.transaction_number}</td>
                        <td>{h.from_status || 'NEW'} → {h.to_status}</td>
                        <td>{h.created_at.slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Stock Reservations Tab */}
      {mode === 'stock-adjustments' && subTab === 'secondary' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>Reserve Available Stock</h3>
              <button
                type="button"
                onClick={() => void api.expireStaleReservations(tenantId).then(() => loadAll())}
              >
                Expire Stale Reservations
              </button>
            </div>
            <form onSubmit={handleCreateReservation} style={{ ...formGridStyle, marginTop: 10 }}>
              <label>
                Warehouse
                <select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  {loadedWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                </select>
              </label>
              <label>
                Product
                <select required value={productId} onChange={(e) => setProductId(e.target.value)}>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.product_code} — {p.name}</option>)}
                </select>
              </label>
              <label>
                Quantity
                <input required value={resQty} onChange={(e) => setResQty(e.target.value)} />
              </label>
              <label>
                Reference Type
                <input required value={resRefType} onChange={(e) => setResRefType(e.target.value)} />
              </label>
              <label>
                Reference Number
                <input value={resRefNum} onChange={(e) => setResRefNum(e.target.value)} placeholder="SO-1001" />
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">Reserve Stock</button>
              </div>
            </form>
          </section>

          <section className="panel">
            <h3>Reservations</h3>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Res #</th>
                    <th>Product</th>
                    <th>Warehouse</th>
                    <th>Reserved</th>
                    <th>Remaining</th>
                    <th>Status</th>
                    <th>Expires At</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {reservations.map((r) => (
                    <tr key={r.id}>
                      <td>{r.reservation_number}</td>
                      <td>{r.product_code} — {r.product_name}</td>
                      <td>{r.warehouse_name} ({r.location_code})</td>
                      <td>{r.reserved_qty}</td>
                      <td>{r.remaining_qty}</td>
                      <td><span className="pill">{r.status}</span></td>
                      <td>{r.expires_at.slice(0, 19)}</td>
                      <td>
                        {(r.status === 'ACTIVE' || r.status === 'PARTIALLY_CONSUMED') && (
                          <button
                            type="button"
                            onClick={() => void api.releaseStockReservation(tenantId, r.id).then(() => loadAll())}
                          >
                            Release
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Physical Stock Counts Tab */}
      {mode === 'stock-adjustments' && subTab === 'tertiary' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <h3>Start Physical Stock Count (Snapshot)</h3>
            <form onSubmit={handleCreateCount} style={formGridStyle}>
              <label>
                Warehouse
                <select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  {loadedWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
                </select>
              </label>
              <label>
                Optional Location Filter
                <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                  <option value="">All Warehouse Bins</option>
                  {whLocations.map((l) => <option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}
                </select>
              </label>
              <label>
                Notes
                <input value={countNotes} onChange={(e) => setCountNotes(e.target.value)} placeholder="Monthly cycle count" />
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">Start Count Sheet</button>
              </div>
            </form>
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(270px, 1fr) minmax(380px, 1.5fr)', gap: 16 }}>
            <section className="panel">
              <h3>Count Sheets ({counts.length})</h3>
              <RecordList
                objectApiName="physical_stock_count"
                records={counts.map((c) => ({
                  id: c.id,
                  name: `${c.count_number} · ${c.warehouse_name || ''}`,
                  status: c.status
                }))}
                loading={loading}
                onOpen={(item) => onOpenRecordTab ? onOpenRecordTab('physical_stock_count', item.id, item.name) : setSelectedCountId(item.id)}
              />
            </section>
            <section className="panel">
              {selectedCountDetail ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h4 style={{ margin: 0 }}>{selectedCountDetail.count_number} ({selectedCountDetail.status})</h4>
                    <div className="actions">
                      {selectedCountDetail.status === 'COUNTING' && (
                        <>
                          <button type="button" onClick={() => void handleSaveCountLines()}>Save Counts</button>
                          <button type="button" onClick={() => void api.approvePhysicalCount(tenantId, selectedCountDetail.id).then(() => loadAll())}>
                            Approve Count
                          </button>
                        </>
                      )}
                      {selectedCountDetail.status === 'APPROVED' && (
                        <button
                          type="button"
                          className="primary"
                          onClick={() => void api.postPhysicalCountAdjustment(tenantId, selectedCountDetail.id).then(() => loadAll())}
                        >
                          Post Variance Adjustment
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Product</th>
                          <th>Location</th>
                          <th>Expected</th>
                          <th>Counted Qty</th>
                          <th>Variance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedCountDetail.lines ?? []).map((l) => (
                          <tr key={l.id}>
                            <td>{l.product_code} — {l.product_name}</td>
                            <td>{l.location_code}</td>
                            <td>{l.expected_qty}</td>
                            <td>
                              {selectedCountDetail.status === 'COUNTING' ? (
                                <input
                                  value={countLineInputs[l.id] ?? ''}
                                  onChange={(e) => setCountLineInputs((p) => ({ ...p, [l.id]: e.target.value }))}
                                />
                              ) : (
                                l.counted_qty ?? '—'
                              )}
                            </td>
                            <td>{l.variance_qty}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="muted">Select a physical stock count sheet.</p>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
