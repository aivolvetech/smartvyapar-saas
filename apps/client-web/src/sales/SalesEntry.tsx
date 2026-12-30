import { useEffect, useRef, useState } from 'react';
import { StandardCustomFieldsEditor } from '../master-data/masterDataShared.js';
import { ApiClientError, type createApiClient } from '@sv/api-client';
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
  onSaved,
  onError,
  onDirtyChange
}: {
  api: Api;
  tenantId: string;
  warehouse: WarehouseDto;
  kind: SalesDocumentKind;
  pos?: boolean;
  sessionId?: string;
  editing?: SalesDocumentDetail;
  onSaved: (id: string) => void;
  onError: (s: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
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
    [customer, setCustomer] = useState(editing?.customer_id ?? ''),
    [search, setSearch] = useState('');
  const searchRef = useRef('');
  const barcodeRevision = useRef(0);
  const pendingBarcode = useRef<{ barcode: string; revision: number } | null>(null);
  const [barcodeMessage, setBarcodeMessage] = useState('');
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
  const [preview, setPreview] = useState(''),
    [previewSignature, setPreviewSignature] = useState(''),
    [busy, setBusy] = useState(false),
    [idempotencyKey, setKey] = useState(crypto.randomUUID());
  const [cash, setCash] = useState(''),
    [tender, setTender] = useState(''),
    [upi, setUpi] = useState(''),
    [upiRef, setUpiRef] = useState(''),
    [card, setCard] = useState(''),
    [cardRef, setCardRef] = useState('');
  const draftSnapshot = JSON.stringify({
    customData, recordType, reference, delivery, terms, dueDate, charges, rounding,
    customer, lines, supply, date, discount, freight, remarks,
    cash, tender, upi, upiRef, card, cardRef
  });
  const savedSnapshot = useRef(draftSnapshot);
  useEffect(() => {
    onDirtyChange?.(draftSnapshot !== savedSnapshot.current);
  }, [draftSnapshot, onDirtyChange]);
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
  function add(p: ProductDto) {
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
        quantity: '1',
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
  async function scanBarcode(rawBarcode: string) {
    const barcode = rawBarcode.trim();
    if (!barcode) {
      setBarcodeMessage('Enter or scan a barcode first.');
      return;
    }
    const revision = barcodeRevision.current;
    if (pendingBarcode.current?.barcode === barcode && pendingBarcode.current.revision === revision) return;
    pendingBarcode.current = { barcode, revision };
    setBarcodeMessage('Looking up barcode…');
    try {
      const product = await api.lookupProductByBarcode(tenantId, barcode);
      if (barcodeRevision.current !== revision || searchRef.current.trim() !== barcode) return;
      add(product);
      setBarcodeMessage(`${product.name} added.`);
    } catch (error) {
      if (barcodeRevision.current !== revision || searchRef.current.trim() !== barcode) return;
      setBarcodeMessage(
        error instanceof ApiClientError && error.status === 404
          ? `Product not found for barcode ${barcode}. No item was added.`
          : `Barcode lookup failed for ${barcode}. No item was added; retry the scan.`
      );
    } finally {
      if (pendingBarcode.current?.revision === revision) pendingBarcode.current = null;
    }
  }
  function patch(row: string, v: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.row === row ? { ...l, ...v } : l)));
    setPreview('');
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
  const quoteSignature = JSON.stringify(input());
  const latestQuoteSignature = useRef(quoteSignature);
  const quoteRevision = useRef(0);
  latestQuoteSignature.current = quoteSignature;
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
      savedSnapshot.current = draftSnapshot;
      onDirtyChange?.(false);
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
        <label>
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Place of supply (state code)
          <input value={supply} maxLength={2} onChange={(e) => setSupply(e.target.value)} />
        </label>
      </div>
      <label>
        Search products / barcode
        <input
          autoFocus
          value={search}
          onChange={(e) => {
            searchRef.current = e.target.value;
            barcodeRevision.current += 1;
            pendingBarcode.current = null;
            setSearch(e.target.value);
            setProducts([]);
            setBarcodeMessage('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) void scanBarcode(e.currentTarget.value);
            }
          }}
        />
      </label>
      {barcodeMessage && <p role="status" aria-live="polite">{barcodeMessage}</p>}
      <div className="sales-product-grid">
        {products.map((p) => (
          <button type="button" key={p.id} onClick={() => add(p)}>
            {p.name}
            <small>
              {p.product_code} · {p.selling_price ?? 'Price on selection'}
            </small>
          </button>
        ))}
      </div>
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
            const body = input();
            const signature = JSON.stringify(body);
            const revision = ++quoteRevision.current;
            setPreview('');
            void api
              .quoteSale(tenantId, body)
              .then((q) => {
                if (revision !== quoteRevision.current || signature !== latestQuoteSignature.current) return;
                setPreviewSignature(signature);
                setPreview(`${q.currency} ${q.total}`);
              })
              .catch((e: Error) => {
                if (revision === quoteRevision.current && signature === latestQuoteSignature.current) onError(e.message);
              });
          }}
        >
          Calculate total
        </button>
        <strong aria-live="polite">{previewSignature === quoteSignature ? preview : ''}</strong>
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
