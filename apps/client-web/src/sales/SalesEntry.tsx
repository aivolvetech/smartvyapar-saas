import { useEffect, useState } from 'react';
import { StandardCustomFieldsEditor } from '../master-data/masterDataShared.js';
import type { createApiClient } from '@sv/api-client';
import type {
  DynamicObjectRuntimeBundleDto,
  CustomerDto,
  SalesDocumentDetail,
  ProductDto,
  SalesDocumentKind,
  WarehouseDto,
  StockBatchDto,
  WarehouseLocationDto
} from '@sv/shared-types';
type Api = ReturnType<typeof createApiClient>;
type Line = {
  row: string;
  productId: string;
  uomId: string;
  quantity: string;
  unitPrice: string;
  unitDiscount: string;
  locationId: string;
  batchId: string;
  serials: string;
  name: string;
};
export function SalesEntry({
  api,
  tenantId,
  warehouse,
  kind,
  pos,
  sessionId,
  editing,
  initialCustomerId,
  onSaved,
  onError
}: {
  api: Api;
  tenantId: string;
  warehouse: WarehouseDto;
  kind: SalesDocumentKind;
  pos?: boolean;
  sessionId?: string;
  editing?: SalesDocumentDetail;
  initialCustomerId?: string;
  onSaved: (id: string) => void;
  onError: (s: string) => void;
}) {
  const [metadata, setMetadata] = useState<DynamicObjectRuntimeBundleDto | null>(null);
  const [customData, setCustomData] = useState<Record<string, unknown>>(
    (editing?.draft_input?.customData as Record<string, unknown>) ?? {}
  );
  const [recordType, setRecordType] = useState(String(editing?.draft_input?.recordTypeId ?? ''));
  const [reference, setReference] = useState(String(editing?.draft_input?.reference ?? ''));
  const [delivery, setDelivery] = useState(
    String(editing?.draft_input?.expectedDeliveryDate ?? '')
  );
  const [terms, setTerms] = useState(String(editing?.draft_input?.paymentTerms ?? ''));
  const [dueDate, setDueDate] = useState(String(editing?.draft_input?.dueDate ?? ''));
  const [charges, setCharges] = useState(String(editing?.draft_input?.additionalCharges ?? '0'));
  const [rounding, setRounding] = useState(String(editing?.draft_input?.rounding ?? '0'));
  useEffect(() => {
    void api
      .getStandardObjectMetadata(
        tenantId,
        kind === 'ORDER'
          ? 'sales_order'
          : kind === 'QUOTATION'
            ? 'sales_quotation'
            : 'sales_invoice'
      )
      .then(setMetadata)
      .catch((e: Error) => onError(e.message));
  }, [api, tenantId, kind, onError]);
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]),
    [batches, setBatches] = useState<StockBatchDto[]>([]),
    [details, setDetails] = useState<Record<string, ProductDto>>({});
  useEffect(() => {
    void api
      .listWarehouseLocations(tenantId, { warehouseId: warehouse.id, activeOnly: true })
      .then(setLocations)
      .catch(() => setLocations([]));
    void api
      .listStockBatches(tenantId, { warehouseId: warehouse.id })
      .then(setBatches)
      .catch(() => setBatches([]));
  }, [api, tenantId, warehouse.id]);
  const [products, setProducts] = useState<ProductDto[]>([]),
    [customers, setCustomers] = useState<CustomerDto[]>([]),
    [customer, setCustomer] = useState(editing?.customer_id ?? initialCustomerId ?? ''),
    [search, setSearch] = useState(''),
    [entryMode, setEntryMode] = useState<'QUICK' | 'BULK'>('QUICK'),
    [bulkProducts, setBulkProducts] = useState<ProductDto[]>([]),
    [bulkQuantities, setBulkQuantities] = useState<Record<string, string>>({}),
    [bulkSearch, setBulkSearch] = useState(''),
    [bulkLoading, setBulkLoading] = useState(false);
  const [lines, setLines] = useState<Line[]>(
      () =>
        editing?.lines.map((l) => ({
          row: l.id,
          productId: l.product_id,
          uomId: l.uom_id,
          quantity: l.quantity,
          unitPrice: l.unit_price ?? '',
          unitDiscount: l.unit_discount ?? '0',
          locationId: l.location_id ?? '',
          batchId: l.batch_id ?? '',
          serials: l.serial_numbers.join(','),
          name: String(l.product_snapshot.name ?? '')
        })) ?? []
    ),
    [supply, setSupply] = useState(String(editing?.terms_snapshot.placeOfSupply ?? '27')),
    [date, setDate] = useState(editing?.document_date ?? new Date().toISOString().slice(0, 10)),
    [discount, setDiscount] = useState(String(editing?.terms_snapshot.documentDiscount ?? '0')),
    [freight, setFreight] = useState(String(editing?.draft_input?.freight ?? '0')),
    [remarks, setRemarks] = useState(editing?.remarks ?? '');
  useEffect(() => {
    if (initialCustomerId && !editing) setCustomer(initialCustomerId);
  }, [initialCustomerId, editing]);
  const [preview, setPreview] = useState(''),
    [busy, setBusy] = useState(false),
    [idempotencyKey, setKey] = useState(crypto.randomUUID());
  const [cash, setCash] = useState(''),
    [tender, setTender] = useState(''),
    [upi, setUpi] = useState(''),
    [upiRef, setUpiRef] = useState(''),
    [card, setCard] = useState(''),
    [cardRef, setCardRef] = useState('');
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void Promise.all([
        api.listProducts(tenantId, { search, activeOnly: true, limit: 30 }),
        api.listCustomers(tenantId, { activeOnly: true, limit: 100 })
      ])
        .then(([p, c]) => {
          if (active) {
            setProducts(p.items);
            setCustomers(c.items);
          }
        })
        .catch((e: Error) => onError(e.message));
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, search, onError]);
  useEffect(() => {
    if (entryMode !== 'BULK') return;
    let active = true;
    const timer = setTimeout(() => {
      setBulkLoading(true);
      void api.listProducts(tenantId, { search: bulkSearch, activeOnly: true, productType: 'GOODS', limit: 200 })
        .then((result) => { if (active) setBulkProducts(result.items); })
        .catch((error: Error) => { if (active) onError(error.message); })
        .finally(() => { if (active) setBulkLoading(false); });
    }, 220);
    return () => { active = false; clearTimeout(timer); };
  }, [api, tenantId, entryMode, bulkSearch, onError]);
  function add(p: ProductDto, quantity = '1') {
    void api
      .getProduct(tenantId, p.id)
      .then((d) => setDetails((v) => ({ ...v, [p.id]: d })))
      .catch((e: Error) => onError(e.message));
    setLines((ls) => [
      ...ls,
      {
        row: crypto.randomUUID(),
        productId: p.id,
        uomId: p.default_sales_uom_id ?? p.base_uom_id,
        quantity,
        unitPrice: '',
        unitDiscount: '0',
        locationId: '',
        batchId: '',
        serials: '',
        name: p.name
      }
    ]);
    setPreview('');
  }
  function patch(row: string, v: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.row === row ? { ...l, ...v } : l)));
    setPreview('');
  }
  function addBulkLines() {
    for (const product of bulkProducts) {
      const quantity = bulkQuantities[product.id];
      if (quantity && Number(quantity) > 0) add(product, quantity);
    }
    setBulkQuantities({});
  }
  const input = () => ({
    ...editing?.draft_input,
    customData,
    recordTypeId: recordType || undefined,
    reference: reference || undefined,
    expectedDeliveryDate: delivery || undefined,
    paymentTerms: terms || undefined,
    dueDate: dueDate || undefined,
    additionalCharges: charges,
    rounding,
    organizationId: warehouse.organization_id,
    branchId: warehouse.branch_id,
    warehouseId: warehouse.id,
    customerId: customer || undefined,
    documentDate: date,
    placeOfSupply: supply,
    documentDiscount: discount,
    freight,
    remarks,
    lines: lines.map((l) => ({
      productId: l.productId,
      uomId: l.uomId,
      quantity: l.quantity,
      unitPrice: l.unitPrice || undefined,
      unitDiscount: l.unitDiscount,
      locationId: l.locationId || undefined,
      batchId: l.batchId || undefined,
      serialNumbers: l.serials ? l.serials.split(',').map((s) => s.trim()) : undefined
    }))
  });
  async function save(checkout: boolean) {
    setBusy(true);
    try {
      const body = input();
      const payments = [
        ...(cash ? [{ method: 'CASH', amount: cash, tendered: tender || cash }] : []),
        ...(upi ? [{ method: 'UPI', amount: upi, reference: upiRef }] : []),
        ...(card ? [{ method: 'CARD', amount: card, reference: cardRef }] : [])
      ];
      const result = await api.salesCommand(
        tenantId,
        editing
          ? `documents/${editing.kind}/${editing.id}`
          : checkout
            ? 'pos/checkout'
            : `documents/${pos ? 'INVOICE' : kind}`,
        editing
          ? { ...body, version: editing.version }
          : checkout
            ? { ...body, sessionId, idempotencyKey, payments }
            : { ...body, source: pos ? 'POS' : 'MANUAL', idempotencyKey },
        editing ? 'PATCH' : 'POST'
      );
      onSaved(result.id);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Sale failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={`sales-entry ${kind === 'ORDER' ? 'client-order-entry' : ''}`}>
      <h3>
        {editing ? 'Edit draft ' + editing.number : pos ? 'Checkout' : 'New ' + kind.toLowerCase()}
      </h3>
      <div className="sales-fields">
        <label>
          Customer
          <select
            aria-label="Sales customer"
            disabled={!!editing}
            value={customer}
            onChange={(e) => setCustomer(e.target.value)}
          >
            <option value="">Walk-in customer</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {initialCustomerId && !editing && <p className="sales-customer-strip">Retailer selected. Current price, GST and credit controls will be revalidated by the secured Sales API.</p>}
        <label>
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Place of supply (state code)
          <input value={supply} maxLength={2} onChange={(e) => setSupply(e.target.value)} />
        </label>
      </div>
      {kind === 'ORDER' && <div className="sales-entry-toolbar" role="tablist" aria-label="Product entry mode">
        <button type="button" role="tab" aria-selected={entryMode === 'QUICK'} onClick={() => setEntryMode('QUICK')}>Quick entry</button>
        <button type="button" role="tab" aria-selected={entryMode === 'BULK'} onClick={() => setEntryMode('BULK')}>Bulk catalogue</button>
        <button type="button" onClick={() => { if (window.confirm('Clear all unsaved products from this draft?')) { setLines([]); setPreview(''); } }}>Clear all products</button>
      </div>}
      {entryMode === 'QUICK' && <label>
        Search products / barcode
        <input
          autoFocus
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void api
                .lookupProductByBarcode(tenantId, search)
                .then(add)
                .catch(() => onError('No active product matches that barcode.'));
            }
          }}
        />
      </label>}
      {entryMode === 'QUICK' && <div className="sales-product-grid">
        {products.map((p) => (
          <button type="button" key={p.id} onClick={() => add(p)}>
            {p.name}
            <small>
              {p.product_code} · {p.selling_price ?? 'Price on selection'}
            </small>
          </button>
        ))}
      </div>}
      {entryMode === 'BULK' && <section className="sales-bulk-panel" aria-label="Bulk product catalogue">
        <div className="sales-retailer-toolbar">
          <label>Search catalogue<input value={bulkSearch} onChange={(e) => setBulkSearch(e.target.value)} placeholder="Code, name, SKU or barcode" /></label>
          <span>{bulkLoading ? 'Loading catalogue...' : `${bulkProducts.length} active products`}</span>
        </div>
        <div className="sales-table sales-bulk-table-wrap"><table><thead><tr><th>Code</th><th>Product</th><th>Price</th><th>Order quantity</th></tr></thead><tbody>
          {bulkProducts.map((p) => <tr key={p.id}><td>{p.product_code}</td><td>{p.name}</td><td>{p.selling_price ?? 'Revalidated on quote'}</td><td><input aria-label={`Quantity for ${p.name}`} inputMode="decimal" value={bulkQuantities[p.id] ?? ''} onChange={(e) => setBulkQuantities((current) => ({ ...current, [p.id]: e.target.value }))} /></td></tr>)}
        </tbody></table>{!bulkLoading && !bulkProducts.length && <p className="sales-empty">No active products match this search.</p>}</div>
        <button type="button" onClick={addBulkLines} disabled={!Object.values(bulkQuantities).some((value) => Number(value) > 0)}>Add selected products</button>
      </section>}
      {kind === 'ORDER' && <p className="entry-hint">Search or scan a product, then press Enter to add it. Quantities and prices remain editable before saving.</p>}
      {kind === 'ORDER' && !lines.length && <div className="order-empty">No items yet. Select a product above to start this order.</div>}
      {lines.map((l, i) => (
        <fieldset key={l.row}>
          <legend>
            {i + 1}. {l.name}
          </legend>
          <div className="sales-fields">
            <label>
              Quantity
              <input
                aria-label={`Quantity ${i + 1}`}
                value={l.quantity}
                onChange={(e) => patch(l.row, { quantity: e.target.value })}
              />
            </label>
            <label>
              Unit
              <select value={l.uomId} onChange={(e) => patch(l.row, { uomId: e.target.value })}>
                <option value={details[l.productId]?.base_uom_id ?? l.uomId}>
                  {details[l.productId]?.base_uom_code ?? 'Base unit'}
                </option>
                {details[l.productId]?.product_uoms
                  ?.filter((u) => u.sales_allowed)
                  .map((u) => (
                    <option key={u.uom_id} value={u.uom_id}>
                      {u.uom_code ?? u.uom_id}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Price override
              <input
                placeholder="Price book"
                value={l.unitPrice}
                onChange={(e) => patch(l.row, { unitPrice: e.target.value })}
              />
            </label>
            <label>
              Unit discount
              <input
                value={l.unitDiscount}
                onChange={(e) => patch(l.row, { unitDiscount: e.target.value })}
              />
            </label>
            <label>
              Location
              <select
                value={l.locationId}
                onChange={(e) => patch(l.row, { locationId: e.target.value })}
              >
                <option value="">Default available location</option>
                {locations
                  .filter((a) => a.location_type === 'AVAILABLE')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Batch
              <select value={l.batchId} onChange={(e) => patch(l.row, { batchId: e.target.value })}>
                <option value="">Select tracked batch</option>
                {batches
                  .filter((b) => b.product_id === l.productId)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.batch_number} · {b.expiry_date ?? 'No expiry'}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Serials (comma-separated)
              <input
                value={l.serials}
                onChange={(e) => patch(l.row, { serials: e.target.value })}
              />
            </label>
            <button
              type="button"
              onClick={() => setLines((ls) => ls.filter((v) => v.row !== l.row))}
            >
              Remove
            </button>
          </div>
        </fieldset>
      ))}
      <div className="sales-fields">
        <label>
          Document discount
          <input value={discount} onChange={(e) => setDiscount(e.target.value)} />
        </label>
        <label>
          Freight
          <input value={freight} onChange={(e) => setFreight(e.target.value)} />
        </label>
        <label>
          Remarks
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </label>
      </div>
      <details>
        <summary>Delivery and payment terms</summary>
        <div className="sales-fields">
          <label>
            Customer PO / reference
            <input value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
          <label>
            Expected delivery
            <input type="date" value={delivery} onChange={(e) => setDelivery(e.target.value)} />
          </label>
          <label>
            Payment terms
            <input value={terms} onChange={(e) => setTerms(e.target.value)} />
          </label>
          <label>
            Due date
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </label>
          <label>
            Additional charges
            <input value={charges} onChange={(e) => setCharges(e.target.value)} />
          </label>
          <label>
            Rounding adjustment
            <input value={rounding} onChange={(e) => setRounding(e.target.value)} />
          </label>
        </div>
      </details>
      <StandardCustomFieldsEditor
        bundle={metadata}
        recordTypeId={recordType}
        onRecordTypeChange={setRecordType}
        customData={customData}
        onCustomDataChange={setCustomData}
      />
      {pos && (
        <fieldset>
          <legend>Payments</legend>
          <p>UPI and card references record a cashier declaration; settlement is unverified.</p>
          <div className="sales-fields">
            {[
              ['Cash amount', cash, setCash],
              ['Cash tendered', tender, setTender],
              ['UPI amount', upi, setUpi],
              ['UPI reference', upiRef, setUpiRef],
              ['Card amount', card, setCard],
              ['Card reference', cardRef, setCardRef]
            ].map(([label, value, set]) => (
              <label key={String(label)}>
                {String(label)}
                <input
                  value={String(value)}
                  onChange={(e) => (set as (s: string) => void)(e.target.value)}
                />
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="sales-actions">
        <button
          type="button"
          disabled={busy || !lines.length}
          onClick={() => {
            void api
              .quoteSale(tenantId, input())
              .then((q) => setPreview(`${q.currency} ${q.total}`))
              .catch((e: Error) => onError(e.message));
          }}
        >
          Calculate total
        </button>
        <strong aria-live="polite">{preview}</strong>
        <button type="button" className="primary" disabled={busy || !lines.length} onClick={() => void save(false)}>
          {pos ? 'Hold cart' : 'Save draft'}
        </button>
        {pos && (
          <button
            type="button"
            className="primary"
            disabled={busy || !lines.length || !sessionId}
            onClick={() => void save(true)}
          >
            Confirm checkout
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setLines([]);
            setKey(crypto.randomUUID());
            setPreview('');
          }}
        >
          Clear cart
        </button>
      </div>
    </section>
  );
}
