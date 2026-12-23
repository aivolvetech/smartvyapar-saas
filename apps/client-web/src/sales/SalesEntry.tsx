import { useEffect, useId, useRef, useState } from 'react';
import { QuickOrderImport } from './QuickOrderImport.js';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import { StandardCustomFieldsEditor } from '../master-data/masterDataShared.js';
import type { createApiClient } from '@sv/api-client';
import type {
  DynamicObjectRuntimeBundleDto,
  InventoryBalanceDto,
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
  onError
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
    [search, setSearch] = useState(''),
    [customerSearch, setCustomerSearch] = useState('');
  const productSearchRef = useRef<HTMLInputElement>(null);
  const customerInputRef = useRef<HTMLInputElement>(null);
  const customerResultsId = useId();
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerError, setCustomerError] = useState('');
  const [productError, setProductError] = useState('');
  const [loadedCustomerSearch, setLoadedCustomerSearch] = useState<string | null>(null);
  const [loadedProductSearch, setLoadedProductSearch] = useState<string | null>(null);
  const [stockBalances, setStockBalances] = useState<Record<string, InventoryBalanceDto[]>>({});
  const [stock, setStock] = useState<Record<string, string>>({});
  const [stockRefresh, setStockRefresh] = useState(0);
  const selectedCustomerRef = useRef<CustomerDto | undefined>(undefined);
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
    [supply, setSupply] = useState(String(editing?.terms_snapshot.placeOfSupply ?? '')),
    [date, setDate] = useState(editing?.document_date ?? new Date().toISOString().slice(0, 10)),
    [discount, setDiscount] = useState(String(editing?.terms_snapshot.documentDiscount ?? '0')),
    [freight, setFreight] = useState(String(editing?.draft_input?.freight ?? '0')),
    [remarks, setRemarks] = useState(editing?.remarks ?? '');
  const [preview, setPreview] = useState<{
      fingerprint: string;
      total: string;
      lines: Array<{
        gross_amount: string;
        unit_price: string;
        product_id: string;
        quantity: string;
      }>;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [idempotencyKey, setKey] = useState(crypto.randomUUID());
  const [cash, setCash] = useState(''),
    [tender, setTender] = useState(''),
    [upi, setUpi] = useState(''),
    [upiRef, setUpiRef] = useState(''),
    [card, setCard] = useState(''),
    [cardRef, setCardRef] = useState('');
  useEffect(() => {
    if (kind === 'ORDER' && !search.trim()) {
      setProducts([]);
      setLoadedProductSearch(null);
      setProductError('');
      return;
    }
    let active = true;
    setProductError('');
    setLoadedProductSearch(null);
    const timer = setTimeout(() => {
      void api
        .listProducts(tenantId, { search, activeOnly: true, limit: 30 })
        .then((p) => {
          if (!active) return;
          setProducts(
            p.items.filter(
              (v) =>
                (!v.organization_id || v.organization_id === warehouse.organization_id) &&
                (!v.branch_id || v.branch_id === warehouse.branch_id)
            )
          );
          setLoadedProductSearch(search);
        })
        .catch((e: Error) => {
          if (active) {
            setProductError(e.message);
            onError(e.message);
          }
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, kind, search, warehouse.organization_id, warehouse.branch_id, onError]);
  useEffect(() => {
    let active = true;
    setCustomerError('');
    setLoadedCustomerSearch(null);
    const timer = setTimeout(() => {
      void api
        .listCustomers(tenantId, { search: customerSearch, activeOnly: true, limit: 100 })
        .then((c) => {
          if (!active) return;
          const scoped = c.items.filter(
            (v) =>
              (!v.organization_id || v.organization_id === warehouse.organization_id) &&
              (!v.branch_id || v.branch_id === warehouse.branch_id)
          );
          const selected = selectedCustomerRef.current;
          setCustomers(
            selected && !scoped.some((v) => v.id === selected.id) ? [selected, ...scoped] : scoped
          );
          setLoadedCustomerSearch(customerSearch);
        })
        .catch((e: Error) => {
          if (active) {
            setCustomerError(e.message);
            onError(e.message);
          }
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, customerSearch, warehouse.organization_id, warehouse.branch_id, onError]);
  // Keep selected draft customer visible even outside the first search page.
  useEffect(() => {
    if (!editing?.customer_id) return;
    let active = true;
    void api
      .getCustomer(tenantId, editing.customer_id)
      .then((c) => {
        if (active) {
          selectedCustomerRef.current = c;
          setCustomers((v) => (v.some((r) => r.id === c.id) ? v : [c, ...v]));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, tenantId, editing?.customer_id]);
  const productIds = [...new Set(lines.map((l) => l.productId))].sort().join(',');
  useEffect(() => {
    let active = true;
    setStock({});
    setStockBalances({});
    const ids = productIds ? productIds.split(',') : [];
    void (async () => {
      for (const id of ids) {
        try {
          const [product, balance] = await Promise.all([
            api.getProduct(tenantId, id),
            api
              .listInventoryBalances(tenantId, {
                warehouseId: warehouse.id,
                productId: id,
                limit: 500
              })
              .catch(() => null)
          ]);
          if (!active) return;
          setDetails((v) => ({ ...v, [id]: product }));
          const quantity =
            product.product_type === 'SERVICE'
              ? 'Service'
              : !balance || balance.items.length < balance.total
                ? 'Unavailable'
                : formatScaledDecimal(
                    balance.items.reduce(
                      (sum, b) => sum + parseDecimalScaled(b.available_qty, 6),
                      0n
                    ),
                    6,
                    6
                  ) +
                  ' ' +
                  (product.base_uom_code ?? 'base units');
          setStock((v) => ({ ...v, [id]: quantity }));
          if (balance && balance.items.length >= balance.total)
            setStockBalances((v) => ({ ...v, [id]: balance.items }));
        } catch {
          if (active) setStock((v) => ({ ...v, [id]: 'Unavailable' }));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [api, tenantId, warehouse.id, productIds, stockRefresh]);
  function addMany(items: Array<{ product: ProductDto; quantity: string; base?: boolean }>) {
    if (lines.length + items.length > 100) {
      onError('Maximum 100 sales lines');
      return;
    }
    if (
      items.some(
        ({ product: p }) =>
          !p.active ||
          p.archived ||
          (p.organization_id && p.organization_id !== warehouse.organization_id) ||
          (p.branch_id && p.branch_id !== warehouse.branch_id)
      )
    ) {
      onError('Product is outside selected warehouse scope');
      return;
    }
    setLines((ls) => [
      ...ls,
      ...items.map(({ product: p, quantity, base }) => ({
        row: crypto.randomUUID(),
        productId: p.id,
        uomId: base ? p.base_uom_id : (p.default_sales_uom_id ?? p.base_uom_id),
        quantity,
        unitPrice: '',
        unitDiscount: '0',
        locationId: '',
        batchId: '',
        serials: '',
        name: p.name
      }))
    ]);
    setDetails((v) => ({
      ...v,
      ...Object.fromEntries(items.map(({ product }) => [product.id, product]))
    }));
    setPreview(null);
  }
  function add(p: ProductDto) {
    addMany([{ product: p, quantity: '1' }]);
    if (kind === 'ORDER') setSearch('');
  }
  function selectCustomer(id: string) {
    setCustomer(id);
    selectedCustomerRef.current = customers.find((c) => c.id === id);
    setCustomerOpen(false);
    if (kind === 'ORDER') {
      setCustomerSearch('');
      setSupply('');
      setTerms('');
    }
    if (id)
      void api
        .getCustomer(tenantId, id)
        .then((c) => {
          if (selectedCustomerRef.current?.id !== id) return;
          const state =
            c.addresses?.find((a) => a.active && a.is_default && a.state_code)?.state_code ??
            c.gstin?.slice(0, 2);
          if (state) setSupply(state);
          if (c.payment_terms) setTerms(c.payment_terms);
        })
        .catch(() => {});
  }
  function patch(row: string, v: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.row === row ? { ...l, ...v } : l)));
    setPreview(null);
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
  const fingerprint = JSON.stringify(input());
  const currentPreview = preview?.fingerprint === fingerprint ? preview : null;
  const validHeader = Boolean(
    date && /^\d{2}$/.test(supply) && (customer || pos || kind === 'INVOICE')
  );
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
      {kind !== 'ORDER' && (
        <h3>
          {editing
            ? 'Edit draft ' + editing.number
            : pos
              ? 'Checkout'
              : 'New ' + kind.toLowerCase()}
        </h3>
      )}
      <div className={`sales-fields${kind === 'ORDER' ? ' sales-order-customer-fields' : ''}`}>
        {kind === 'ORDER' ? (
          <div
            className="sales-customer-picker"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setCustomerOpen(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                customerInputRef.current?.focus();
                setCustomerOpen(false);
              }
            }}
          >
            <label htmlFor={`customer-${customerResultsId}`}>Customer *</label>
            {customer ? (
              <div className="sales-selected-customer">
                <input
                  id={`customer-${customerResultsId}`}
                  readOnly
                  value={
                    customers.find((c) => c.id === customer)?.name ??
                    String(editing?.party_snapshot.name ?? 'Selected customer')
                  }
                />
                {!editing && (
                  <button
                    type="button"
                    onClick={() => {
                      selectCustomer('');
                      setCustomerOpen(true);
                      requestAnimationFrame(() => customerInputRef.current?.focus());
                    }}
                  >
                    Change
                  </button>
                )}
              </div>
            ) : (
              <>
                <input
                  id={`customer-${customerResultsId}`}
                  ref={customerInputRef}
                  autoFocus
                  aria-label="Search customers"
                  aria-expanded={customerOpen}
                  aria-controls={customerResultsId}
                  value={customerSearch}
                  placeholder="Search customer name or code"
                  disabled={!!editing}
                  onFocus={() => setCustomerOpen(true)}
                  onChange={(e) => {
                    setCustomerSearch(e.target.value);
                    setCustomerOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setCustomerOpen(true);
                      requestAnimationFrame(() =>
                        document.getElementById(customerResultsId)?.querySelector('button')?.focus()
                      );
                    }
                    if (
                      e.key === 'Enter' &&
                      customerOpen &&
                      loadedCustomerSearch === customerSearch &&
                      customers.length === 1
                    ) {
                      e.preventDefault();
                      selectCustomer(customers[0]!.id);
                    }
                  }}
                />
                {customerOpen && (
                  <div
                    id={customerResultsId}
                    className="sales-picker-results"
                    role="group"
                    aria-label="Matching customers"
                  >
                    {customerError ? (
                      <p role="alert">Could not load customers. Change the search to retry.</p>
                    ) : loadedCustomerSearch !== customerSearch ? (
                      <p role="status">Loading customers…</p>
                    ) : customers.length ? (
                      customers.map((c) => (
                        <button type="button" key={c.id} onClick={() => selectCustomer(c.id)}>
                          <strong>{c.name}</strong>
                          <small>{c.customer_code}</small>
                        </button>
                      ))
                    ) : (
                      <p role="status">No matching customers</p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            <label>
              Find customer
              <input
                aria-label="Search customers"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                disabled={!!editing}
                placeholder="Name or retailer code"
              />
            </label>
            <label>
              Customer
              <select
                aria-label="Sales customer"
                disabled={!!editing}
                value={customer}
                onChange={(e) => selectCustomer(e.target.value)}
              >
                <option value="">
                  {pos || kind === 'INVOICE' ? 'Walk-in customer' : 'Select retailer / customer'}
                </option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} · {c.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          {kind === 'ORDER' ? 'Order date *' : 'Date'}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Place of supply (state code){kind === 'ORDER' ? ' *' : ''}
          <input value={supply} maxLength={2} onChange={(e) => setSupply(e.target.value)} />
        </label>
      </div>
      {kind === 'ORDER' && (
        <div className="sales-order-items-heading">
          <h3>Order items</h3>
          {lines.length > 0 && <span>{lines.length} items</span>}
        </div>
      )}
      <div className={kind === 'ORDER' ? 'sales-order-product-controls' : ''}>
        <label>
          Search products / barcode
          <input
            autoFocus={kind !== 'ORDER'}
            placeholder="Product name, code or barcode"
            ref={productSearchRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void api
                  .lookupProductByBarcode(tenantId, search)
                  .then(add)
                  .catch(() => {
                    const exact = products.filter((p) =>
                      [p.product_code, p.sku, p.primary_barcode].some(
                        (code) => code?.toLowerCase() === search.trim().toLowerCase()
                      )
                    );
                    if (exact.length === 1) add(exact[0]!);
                    else
                      onError('No unique exact product match. Choose a product from the results.');
                  });
              }
            }}
          />
        </label>
        {kind === 'ORDER' && (
          <QuickOrderImport
            key={warehouse.id}
            api={api}
            tenantId={tenantId}
            warehouse={warehouse}
            remaining={100 - lines.length}
            onAdd={(rows) => addMany(rows.map((r) => ({ ...r, base: true })))}
          />
        )}
      </div>
      {(kind !== 'ORDER' || search.trim()) && (
        <div className="sales-product-results">
          {kind === 'ORDER' && productError ? (
            <p role="alert">Could not load products. Change the search to retry.</p>
          ) : kind === 'ORDER' && loadedProductSearch !== search ? (
            <p role="status">Searching products…</p>
          ) : kind === 'ORDER' && !products.length ? (
            <p role="status">No matching products</p>
          ) : (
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
          )}
        </div>
      )}
      {kind === 'ORDER' && !lines.length && (
        <div className="order-empty">Search a product or import CSV to add items.</div>
      )}
      {kind !== 'ORDER' && (
        <div className="sales-actions sales-item-summary">
          <strong>{lines.length} line items</strong>
          <button
            type="button"
            disabled={!lines.length}
            onClick={() => setStockRefresh((v) => v + 1)}
          >
            Refresh stock
          </button>
        </div>
      )}
      {!!lines.length && (
        <div className="sales-table sales-order-lines">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Available stock</th>
                <th>Quantity</th>
                <th>UOM</th>
                <th>Rate override</th>
                <th>Unit discount</th>
                <th>Line total</th>
                <th>Tracking</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const p = details[l.productId];
                const available =
                  l.locationId && stockBalances[l.productId]
                    ? formatScaledDecimal(
                        stockBalances[l.productId]!.filter(
                          (b) =>
                            b.location_id === l.locationId &&
                            (!l.batchId || b.batch_id === l.batchId)
                        ).reduce((sum, b) => sum + parseDecimalScaled(b.available_qty, 6), 0n),
                        6,
                        6
                      ) +
                      ' ' +
                      (p?.base_uom_code ?? 'base units')
                    : (stock[l.productId] ?? 'Checking…');
                const quoted =
                  currentPreview?.lines[i]?.product_id === l.productId &&
                  currentPreview.lines[i]?.quantity === l.quantity
                    ? currentPreview.lines[i]
                    : undefined;
                const uoms = [
                  ...new Map(
                    [
                      {
                        uom_id: p?.base_uom_id ?? l.uomId,
                        uom_code: p?.base_uom_code ?? 'Base unit'
                      },
                      ...(p?.product_uoms?.filter((u) => u.sales_allowed) ?? [])
                    ].map((u) => [u.uom_id, u])
                  ).values()
                ];
                if (!uoms.some((u) => u.uom_id === l.uomId))
                  uoms.push({ uom_id: l.uomId, uom_code: 'Selected unit' });
                return (
                  <tr key={l.row}>
                    <td>
                      <strong>{l.name}</strong>
                      <small>{p?.product_code ?? ''}</small>
                    </td>
                    <td>
                      <strong>{available}</strong>
                      <small>{l.locationId ? 'Selected location' : warehouse.name}</small>
                    </td>
                    <td>
                      <input
                        aria-label={`Quantity ${i + 1}`}
                        value={l.quantity}
                        inputMode="decimal"
                        onChange={(e) => patch(l.row, { quantity: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        aria-label={`Unit ${i + 1}`}
                        value={l.uomId}
                        onChange={(e) => patch(l.row, { uomId: e.target.value })}
                      >
                        {uoms.map((u) => (
                          <option key={u.uom_id} value={u.uom_id}>
                            {u.uom_code ?? u.uom_id}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label={`Price override ${i + 1}`}
                        placeholder={quoted?.unit_price ?? 'Price book'}
                        value={l.unitPrice}
                        inputMode="decimal"
                        onChange={(e) => patch(l.row, { unitPrice: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`Unit discount ${i + 1}`}
                        value={l.unitDiscount}
                        inputMode="decimal"
                        onChange={(e) => patch(l.row, { unitDiscount: e.target.value })}
                      />
                    </td>
                    <td>{quoted?.gross_amount ?? '—'}</td>
                    <td>
                      <details className="sales-line-tracking">
                        <summary>
                          {l.locationId || l.batchId || l.serials ? 'Selected' : 'Location / batch'}
                        </summary>
                        <label>
                          Location
                          <select
                            value={l.locationId}
                            onChange={(e) =>
                              patch(l.row, { locationId: e.target.value, batchId: '' })
                            }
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
                          <select
                            value={l.batchId}
                            onChange={(e) => patch(l.row, { batchId: e.target.value })}
                          >
                            <option value="">Select batch</option>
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
                          Serial numbers
                          <input
                            value={l.serials}
                            onChange={(e) => patch(l.row, { serials: e.target.value })}
                          />
                        </label>
                      </details>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => setLines((ls) => ls.filter((r) => r.row !== l.row))}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(kind !== 'ORDER' || lines.length > 0) && (
        <div className="sales-order-line-actions">
          <button
            type="button"
            disabled={lines.length >= 100}
            onClick={() => productSearchRef.current?.focus()}
          >
            + Add Line
          </button>
          {kind === 'ORDER' && (
            <button type="button" onClick={() => setStockRefresh((v) => v + 1)}>
              Refresh stock
            </button>
          )}
        </div>
      )}
      {kind === 'ORDER' && <h3 className="sales-entry-section-title">Charges & remarks</h3>}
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
      <div className="sales-actions sales-entry-footer">
        <button
          type="button"
          disabled={busy || !lines.length || !validHeader}
          onClick={() => {
            void api
              .quoteSale(
                tenantId,
                input(),
                kind === 'ORDER' || kind === 'QUOTATION' ? kind : 'INVOICE'
              )
              .then((q) =>
                setPreview({ fingerprint, total: `${q.currency} ${q.total}`, lines: q.lines })
              )
              .catch((e: Error) => onError(e.message));
          }}
        >
          Calculate total
        </button>
        <div className="sales-order-total" aria-live="polite">
          <small>Order total</small>
          <strong>{currentPreview?.total ?? '—'}</strong>
        </div>
        <button
          type="button"
          className="primary"
          disabled={busy || !lines.length || !validHeader}
          onClick={() => void save(false)}
        >
          {pos ? 'Hold cart' : 'Save draft'}
        </button>
        {pos && (
          <button
            type="button"
            className="primary"
            disabled={busy || !lines.length || !sessionId || !validHeader}
            onClick={() => void save(true)}
          >
            Confirm checkout
          </button>
        )}
        {(kind !== 'ORDER' || lines.length > 0) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setLines([]);
              setKey(crypto.randomUUID());
              setPreview(null);
            }}
          >
            {kind === 'ORDER' ? 'Clear items' : 'Clear cart'}
          </button>
        )}
      </div>
    </section>
  );
}
