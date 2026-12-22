import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ProductDto,
  StockBatchDto,
  StockTransferDto,
  UnitOfMeasureDto,
  WarehouseDto,
  WarehouseLocationDto
} from '@sv/shared-types';
import {
  RecordDetail,
  RecordList,
  WorkspacePageHeader,
  RecordFormLayout,
  type ListRecord
} from '@sv/ui';
import {
  AccessBlockedNotice,
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient
} from '../master-data/masterDataShared.js';

export function StockTransfersPanel({
  api,
  tenantId,
  warehouses,
  onMessage
}: {
  api: MasterDataApiClient;
  tenantId: string;
  warehouses: WarehouseDto[];
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const [loading, setLoading] = useState(true);
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<StockTransferDto[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [view, setView] = useState<'list' | 'create' | 'detail'>('list');
  const [detail, setDetail] = useState<StockTransferDto | null>(null);

  const [products, setProducts] = useState<ProductDto[]>([]);
  const [units, setUnits] = useState<UnitOfMeasureDto[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]);
  const [batches, setBatches] = useState<StockBatchDto[]>([]);
  const [loadedWarehouses, setLoadedWarehouses] = useState<WarehouseDto[]>(warehouses);

  // Create Transfer Form
  const [srcWarehouseId, setSrcWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [destWarehouseId, setDestWarehouseId] = useState(
    warehouses[1]?.id ?? warehouses[0]?.id ?? ''
  );
  const [srcLocationId, setSrcLocationId] = useState('');
  const [destLocationId, setDestLocationId] = useState('');
  const [productId, setProductId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [inputUomId, setInputUomId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [serialCsv, setSerialCsv] = useState('');
  const [notes, setNotes] = useState('');

  // Partial/Complete Receipt Inputs
  const [recvLineId, setRecvLineId] = useState('');
  const [recvQty, setRecvQty] = useState('');
  const [shortQty, setShortQty] = useState('0');
  const [dmgQty, setDmgQty] = useState('0');
  const [recvSerialCsv, setRecvSerialCsv] = useState('');
  const [reverseReason, setReverseReason] = useState('');

  useEffect(() => {
    if (warehouses.length > 0) {
      setLoadedWarehouses(warehouses);
    } else {
      void api
        .listWarehouses(tenantId)
        .then(setLoadedWarehouses)
        .catch(() => undefined);
    }
  }, [api, tenantId, warehouses]);

  useEffect(() => {
    if (!srcWarehouseId && loadedWarehouses[0]) setSrcWarehouseId(loadedWarehouses[0].id);
    if (!destWarehouseId && loadedWarehouses[1]) setDestWarehouseId(loadedWarehouses[1].id);
  }, [loadedWarehouses, srcWarehouseId, destWarehouseId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const [trs, prodRes, uoms, locs, bs] = await Promise.all([
        api.listStockTransfers(tenantId),
        api.listProducts(tenantId, { activeOnly: true, limit: 200 }),
        api.listUnits(tenantId, true),
        api.listWarehouseLocations(tenantId, { activeOnly: true }),
        api.listStockBatches(tenantId)
      ]);
      setTransfers(trs);
      setProducts(prodRes.items);
      setUnits(uoms);
      setLocations(locs);
      setBatches(bs);
      if (prodRes.items[0] && !productId) {
        setProductId(prodRes.items[0].id);
        setInputUomId(prodRes.items[0].base_uom_id);
      }
      if (trs.length > 0) {
        setSelectedId((prev) => (prev && trs.some((t) => t.id === prev) ? prev : trs[0]!.id));
      } else {
        setSelectedId('');
        setDetail(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, productId]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    try {
      const d = await api.getStockTransfer(tenantId, selectedId);
      setDetail(d);
      const firstLine = d.lines?.[0];
      if (firstLine) {
        setRecvLineId(firstLine.id);
        const rem = Math.max(
          0,
          Number(firstLine.dispatched_base_qty) -
            Number(firstLine.received_base_qty) -
            Number(firstLine.shortage_base_qty) -
            Number(firstLine.damaged_base_qty)
        );
        setRecvQty(rem > 0 ? String(rem) : '0');
      }
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [api, tenantId, selectedId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const listItems: ListRecord[] = useMemo(
    () =>
      transfers.map((t) => ({
        id: t.id,
        name: `${t.transfer_number} · ${t.source_warehouse_name || ''} → ${t.dest_warehouse_name || ''}`,
        status: t.status
      })),
    [transfers]
  );

  async function handleCreateTransfer(e: React.FormEvent) {
    e.preventDefault();
    try {
      const prod = products.find((p) => p.id === productId);
      const uomToUse = inputUomId || prod?.base_uom_id || '';
      const created = await api.createStockTransfer(tenantId, {
        idempotencyKey: `TRF-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sourceWarehouseId: srcWarehouseId,
        destWarehouseId: destWarehouseId,
        notes,
        lines: [
          {
            productId,
            sourceLocationId: srcLocationId || null,
            destLocationId: destLocationId || null,
            batchId: batchId || null,
            inputUomId: uomToUse,
            quantity,
            serialNumbers: serialCsv
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          }
        ]
      });
      onMessageRef.current(`Transfer ${created.transfer_number} created.`, 'success');
      setSerialCsv('');
      setNotes('');
      await loadAll();
      setSelectedId(created.id);
      setView('detail');
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleAction(action: 'approve' | 'dispatch' | 'cancel') {
    if (!detail) return;
    try {
      if (action === 'approve') await api.approveStockTransfer(tenantId, detail.id);
      if (action === 'dispatch') await api.dispatchStockTransfer(tenantId, detail.id);
      if (action === 'cancel') await api.cancelStockTransfer(tenantId, detail.id);
      onMessageRef.current(`Transfer ${detail.transfer_number} updated (${action}).`, 'success');
      await Promise.all([loadAll(), loadDetail()]);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleReceive(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !recvLineId) return;
    try {
      await api.receiveStockTransfer(tenantId, detail.id, {
        lines: [
          {
            lineId: recvLineId,
            receiveQty: recvQty || '0',
            shortageQty: shortQty || '0',
            damagedQty: dmgQty || '0',
            serialNumbers: recvSerialCsv
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          }
        ]
      });
      onMessageRef.current(`Receipt recorded on ${detail.transfer_number}.`, 'success');
      setRecvSerialCsv('');
      await Promise.all([loadAll(), loadDetail()]);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  async function handleReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    try {
      await api.reverseStockTransfer(tenantId, detail.id, reverseReason);
      onMessageRef.current(`Transfer ${detail.transfer_number} reversed.`, 'success');
      setReverseReason('');
      await Promise.all([loadAll(), loadDetail()]);
    } catch (err) {
      onMessageRef.current(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle="Stock Transfers" error={blockedError} />;
  }

  const srcLocations = locations.filter((l) => l.warehouse_id === srcWarehouseId);
  const destLocations = locations.filter(
    (l) => l.warehouse_id === destWarehouseId && l.location_type === 'AVAILABLE'
  );
  const productBatches = batches.filter((b) => b.product_id === productId);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {view === 'list' && (
        <section className="panel">
          <WorkspacePageHeader
            title="Stock Transfers"
            actions={
              <button type="button" className="primary" onClick={() => setView('create')}>
                + New Transfer
              </button>
            }
          />
          <RecordList
            records={listItems}
            loading={loading}
            showSelection={false}
            onOpen={(item) => {
              setSelectedId(item.id);
              setView('detail');
            }}
          />
          {!loading && transfers.length === 0 && (
            <p className="muted">No stock transfers created yet.</p>
          )}
        </section>
      )}
      {view === 'create' && (
        <>
          <button type="button" className="sv-back-link" onClick={() => setView('list')}>
            ← Back to list
          </button>
          <RecordFormLayout label="New Transfer" title="New Transfer">
            <form onSubmit={handleCreateTransfer} style={formGridStyle}>
              <label>
                Source Warehouse
                <select
                  required
                  value={srcWarehouseId}
                  onChange={(e) => {
                    setSrcWarehouseId(e.target.value);
                    setSrcLocationId('');
                  }}
                >
                  <option value="">Select source…</option>
                  {loadedWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Source Location
                <select value={srcLocationId} onChange={(e) => setSrcLocationId(e.target.value)}>
                  <option value="">Warehouse Default Location</option>
                  {srcLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Destination Warehouse
                <select
                  required
                  value={destWarehouseId}
                  onChange={(e) => {
                    setDestWarehouseId(e.target.value);
                    setDestLocationId('');
                  }}
                >
                  <option value="">Select destination…</option>
                  {loadedWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Destination Available Bin
                <select value={destLocationId} onChange={(e) => setDestLocationId(e.target.value)}>
                  <option value="">Warehouse Default Location</option>
                  {destLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name}
                    </option>
                  ))}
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
                    setBatchId('');
                    const p = products.find((x) => x.id === pid);
                    if (p) setInputUomId(p.base_uom_id);
                  }}
                >
                  <option value="">Select product…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.product_code} — {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                UOM
                <select required value={inputUomId} onChange={(e) => setInputUomId(e.target.value)}>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {u.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quantity
                <input required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </label>
              <label>
                Batch (if batch-tracked)
                <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                  <option value="">None / Standard</option>
                  {productBatches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.batch_number} {b.expiry_date ? `(Exp ${b.expiry_date})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Serial Numbers (comma-separated)
                <input
                  value={serialCsv}
                  onChange={(e) => setSerialCsv(e.target.value)}
                  placeholder="SN-001, SN-002"
                />
              </label>
              <label>
                Notes
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Transfer remarks"
                />
              </label>
              <div style={{ alignSelf: 'end' }}>
                <button type="submit" className="primary">
                  Create Transfer Request
                </button>
              </div>
            </form>
          </RecordFormLayout>
        </>
      )}
      {view === 'detail' && (
        <div className="sv-detail-view">
          <button type="button" className="sv-back-link" onClick={() => setView('list')}>
            ← Back to Stock Transfers
          </button>
          {detail?.id === selectedId ? (
            <div style={{ display: 'grid', gap: 14 }}>
              <RecordDetail
                title={`${detail.transfer_number} (${detail.status})`}
                highlights={[
                  {
                    label: 'Source',
                    value: detail.source_warehouse_name || detail.source_warehouse_id
                  },
                  {
                    label: 'Destination',
                    value: detail.dest_warehouse_name || detail.dest_warehouse_id
                  },
                  {
                    label: 'Dispatched At',
                    value: detail.dispatched_at ? detail.dispatched_at.slice(0, 19) : 'Pending'
                  },
                  {
                    label: 'Received At',
                    value: detail.received_at ? detail.received_at.slice(0, 19) : 'Pending'
                  }
                ]}
                fields={{
                  Status: detail.status,
                  Notes: detail.notes || '—'
                }}
                actions={
                  <div className="actions">
                    {(detail.status === 'DRAFT' || detail.status === 'PENDING_APPROVAL') && (
                      <button type="button" onClick={() => void handleAction('approve')}>
                        Approve
                      </button>
                    )}
                    {(detail.status === 'DRAFT' || detail.status === 'APPROVED') && (
                      <>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => void handleAction('dispatch')}
                        >
                          Dispatch to In-Transit
                        </button>
                        <button type="button" onClick={() => void handleAction('cancel')}>
                          Cancel
                        </button>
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
                          <th>Batch</th>
                          <th>Requested</th>
                          <th>Dispatched</th>
                          <th>Received</th>
                          <th>Short / Damaged</th>
                          <th>Unit Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(detail.lines ?? []).map((l) => (
                          <tr key={l.id}>
                            <td>
                              {l.product_code} — {l.product_name}
                            </td>
                            <td>{l.batch_number || '—'}</td>
                            <td>{l.requested_base_qty}</td>
                            <td>{l.dispatched_base_qty}</td>
                            <td>{l.received_base_qty}</td>
                            <td>
                              {l.shortage_base_qty} / {l.damaged_base_qty}
                            </td>
                            <td>{l.unit_cost !== null ? `₹${l.unit_cost}` : 'Masked'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                }
              />

              {(detail.status === 'DISPATCHED' || detail.status === 'PARTIALLY_RECEIVED') && (
                <section className="panel">
                  <h4>Record Partial or Complete Receipt</h4>
                  <form onSubmit={handleReceive} style={formGridStyle}>
                    <label>
                      Transfer Line
                      <select
                        required
                        value={recvLineId}
                        onChange={(e) => setRecvLineId(e.target.value)}
                      >
                        {(detail.lines ?? []).map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.product_code} — {l.product_name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Receive Good Qty
                      <input
                        required
                        value={recvQty}
                        onChange={(e) => setRecvQty(e.target.value)}
                      />
                    </label>
                    <label>
                      Shortage Qty
                      <input value={shortQty} onChange={(e) => setShortQty(e.target.value)} />
                    </label>
                    <label>
                      Damaged Qty
                      <input value={dmgQty} onChange={(e) => setDmgQty(e.target.value)} />
                    </label>
                    <label>
                      Received Serials (if tracked)
                      <input
                        value={recvSerialCsv}
                        onChange={(e) => setRecvSerialCsv(e.target.value)}
                        placeholder="SN-001, …"
                      />
                    </label>
                    <div style={{ alignSelf: 'end' }}>
                      <button type="submit" className="primary">
                        Post Receipt
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {(detail.status === 'DISPATCHED' ||
                detail.status === 'PARTIALLY_RECEIVED' ||
                detail.status === 'RECEIVED') && (
                <section className="panel">
                  <h4>Controlled Transfer Reversal</h4>
                  <form onSubmit={handleReverse} style={formGridStyle}>
                    <label>
                      Reversal Reason
                      <input
                        required
                        minLength={3}
                        value={reverseReason}
                        onChange={(e) => setReverseReason(e.target.value)}
                        placeholder="Reason for reversing transfer"
                      />
                    </label>
                    <div style={{ alignSelf: 'end' }}>
                      <button type="submit">Reverse Transfer</button>
                    </div>
                  </form>
                </section>
              )}
            </div>
          ) : (
            <section className="panel">
              <p className="muted">
                Select a stock transfer to inspect lines, dispatch, or receive stock.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
