import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiClientError, type createApiClient } from '@sv/api-client';
import {
  formatScaledDecimal,
  parseDecimalScaled,
  type ProductDto,
  type PurchaseDocumentDetail,
  type PurchaseOrderLineInput,
  type SupplierDto,
  type WarehouseDto
} from '@sv/shared-types';
import { formGridStyle } from '../master-data/masterDataShared.js';

type DraftLine = PurchaseOrderLineInput & {
  row: string;
  batchNumber: string;
  serials: string;
  manufacturingDate: string;
  expiryDate: string;
};
type Api = ReturnType<typeof createApiClient>;
const newLine = (): DraftLine => ({
  row: crypto.randomUUID(),
  productId: '',
  uomId: '',
  quantity: '1',
  unitPrice: '0',
  unitDiscount: '0',
  batchNumber: '',
  serials: '',
  manufacturingDate: '',
  expiryDate: ''
});

export function PurchaseOrderForm({
  api,
  tenantId,
  warehouse,
  editing,
  direct,
  onSaved,
  onError,
  onDirtyChange
}: {
  api: Api;
  tenantId: string;
  warehouse: WarehouseDto;
  direct: boolean;
  editing?: PurchaseDocumentDetail;
  onSaved: (id: string) => void;
  onError: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [supplierId, setSupplierId] = useState(editing?.supplier_id ?? '');
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [search, setSearch] = useState('');
  const [date, setDate] = useState(editing?.document_date ?? new Date().toISOString().slice(0, 10));
  const [delivery, setDelivery] = useState(editing?.expected_delivery_date ?? '');
  const [reference, setReference] = useState('');
  const [terms, setTerms] = useState(editing?.payment_terms ?? '');
  const [remarks, setRemarks] = useState(editing?.remarks ?? '');
  const [freight, setFreight] = useState(editing?.freight ?? '0');
  const [charges, setCharges] = useState(editing?.additional_charges ?? '0');
  const [lines, setLines] = useState<DraftLine[]>(() =>
    editing
      ? editing.lines.map((line) => ({
          row: line.id,
          productId: line.product_id,
          uomId: line.uom_id,
          quantity: line.quantity,
          unitPrice: line.unit_price ?? '',
          unitDiscount: line.unit_discount ?? '0',
          batchNumber: '',
          serials: '',
          manufacturingDate: '',
          expiryDate: ''
        }))
      : [newLine()]
  );
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [quote, setQuote] = useState<{ currency: string; tax: string; total: string } | null>(null);
  const draftSnapshot = JSON.stringify({
    supplierId, date, delivery, reference, terms, remarks, freight, charges, lines
  });
  const savedSnapshot = useRef(draftSnapshot);
  useEffect(() => {
    onDirtyChange?.(draftSnapshot !== savedSnapshot.current);
  }, [draftSnapshot, onDirtyChange]);
  const quoteInput = useMemo(
    () => ({
      organizationId: warehouse.organization_id,
      branchId: warehouse.branch_id,
      warehouseId: warehouse.id,
      supplierId,
      documentDate: date,
      paymentTerms: terms || undefined,
      freight,
      additionalCharges: charges,
      remarks,
      lines: lines.map(({ productId, uomId, quantity, unitPrice, unitDiscount }) => ({
        productId,
        uomId,
        quantity,
        unitPrice,
        unitDiscount
      }))
    }),
    [
      warehouse.id,
      warehouse.organization_id,
      warehouse.branch_id,
      supplierId,
      date,
      terms,
      freight,
      charges,
      remarks,
      lines
    ]
  );

  useEffect(() => {
    if (
      !supplierId ||
      !date ||
      lines.some(
        (line) =>
          !line.productId ||
          !line.uomId ||
          !/^\d{1,12}(\.\d{1,6})?$/.test(line.quantity) ||
          !/^\d{1,10}(\.\d{1,4})?$/.test(line.unitPrice)
      )
    )
      return;
    let active = true;
    const timer = setTimeout(() => {
      void api
        .quotePurchase(tenantId, direct ? 'INVOICE' : 'ORDER', quoteInput)
        .then((result) => {
          if (active) setQuote(result);
        })
        .catch(() => {
          if (active) setQuote(null);
        });
    }, 700);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, direct, quoteInput, supplierId, date, lines]);

  useEffect(() => {
    let active = true;
    void api
      .listSuppliers(tenantId, { activeOnly: true, limit: 100 })
      .then(({ items }) => {
        if (active) setSuppliers(items);
      })
      .catch((error: Error) => {
        if (active) setCatalogError(error.message);
      });
    return () => {
      active = false;
    };
  }, [api, tenantId]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void api
        .listProducts(tenantId, { activeOnly: true, productType: 'GOODS', search, limit: 50 })
        .then(({ items }) => {
          if (active)
            setProducts((previous) =>
              [
                ...items,
                ...previous.filter((product) => !items.some((item) => item.id === product.id))
              ].slice(0, 250)
            );
        })
        .catch((error: Error) => {
          if (active) setCatalogError(error.message);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, search]);

  function patch(row: string, change: Partial<DraftLine>) {
    setLines((previous) =>
      previous.map((line) => (line.row === row ? { ...line, ...change } : line))
    );
  }

  function loadPurchaseUnits(product: ProductDto) {
    if (product.product_uoms) return;
    void api
      .getProduct(tenantId, product.id)
      .then((detail) => {
        setProducts((previous) => previous.map((item) => (item.id === detail.id ? detail : item)));
      })
      .catch((error: Error) => onError(error.message));
  }

  function choose(line: DraftLine, product: ProductDto) {
    loadPurchaseUnits(product);
    patch(line.row, {
      productId: product.id,
      uomId: product.default_purchase_uom_id ?? product.base_uom_id,
      unitPrice: product.purchase_price ?? '',
      unitDiscount: '0'
    });
  }

  const [barcode, setBarcode] = useState('');
  const barcodeRef = useRef('');
  const barcodeRevision = useRef(0);
  const pendingBarcode = useRef<{ barcode: string; revision: number } | null>(null);
  const [barcodeMessage, setBarcodeMessage] = useState('');
  async function addByBarcode(rawBarcode: string) {
    const scanned = rawBarcode.trim();
    if (!scanned) {
      setBarcodeMessage('Enter or scan a barcode first.');
      return;
    }
    const revision = barcodeRevision.current;
    if (pendingBarcode.current?.barcode === scanned && pendingBarcode.current.revision === revision) return;
    pendingBarcode.current = { barcode: scanned, revision };
    setBarcodeMessage('Looking up barcode…');
    try {
      const product = await api.lookupProductByBarcode(tenantId, scanned);
      if (barcodeRevision.current !== revision || barcodeRef.current.trim() !== scanned) return;
      loadPurchaseUnits(product);
      setProducts((previous) =>
        previous.some((item) => item.id === product.id) ? previous : [product, ...previous]
      );
      const line = {
        ...newLine(),
        productId: product.id,
        uomId: product.default_purchase_uom_id ?? product.base_uom_id,
        unitPrice: product.purchase_price ?? ''
      };
      setLines((previous) =>
        previous.length === 1 && !previous[0]?.productId ? [line] : [...previous, line]
      );
      barcodeRef.current = '';
      barcodeRevision.current += 1;
      setBarcode('');
      setBarcodeMessage(`${product.name} added.`);
    } catch (error) {
      if (barcodeRevision.current !== revision || barcodeRef.current.trim() !== scanned) return;
      setBarcodeMessage(
        error instanceof ApiClientError && error.status === 404
          ? `Product not found for barcode ${scanned}. No item was added.`
          : `Barcode lookup failed for ${scanned}. No item was added; retry the scan.`
      );
    } finally {
      if (pendingBarcode.current?.revision === revision) pendingBarcode.current = null;
    }
  }

  let subtotal: string | null = null;
  try {
    subtotal = formatScaledDecimal(
      lines.reduce(
        (sum, line) =>
          sum +
          parseDecimalScaled(line.quantity, 6) *
            (parseDecimalScaled(line.unitPrice, 4) -
              parseDecimalScaled(line.unitDiscount ?? '0', 4)),
        0n
      ),
      10,
      2
    );
  } catch {
    // An incomplete amount has no preview.
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { lines: lineData, ...document } = quoteInput;
      if (direct) {
        const { id } = await api.postDirectPurchase(tenantId, {
          ...document,
          reference,
          idempotencyKey,
          lines: lineData.map((line, index) => ({
            ...line,
            batchNumber: lines[index]?.batchNumber || undefined,
            manufacturingDate: lines[index]?.manufacturingDate || undefined,
            expiryDate: lines[index]?.expiryDate || undefined,
            serialNumbers: lines[index]?.serials
              .split(',')
              .map((serial) => serial.trim())
              .filter(Boolean)
          }))
        });
        savedSnapshot.current = draftSnapshot;
        onDirtyChange?.(false);
        onSaved(id);
      } else {
        const input = { ...document, expectedDeliveryDate: delivery || undefined, lines: lineData };
        const { id } = editing
          ? await api.editPurchaseOrder(tenantId, editing.id, {
              ...input,
              version: editing.version
            })
          : await api.createPurchaseOrder(tenantId, { ...input, idempotencyKey });
        savedSnapshot.current = draftSnapshot;
        onDirtyChange?.(false);
        onSaved(id);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={(event) => void submit(event)}>
      <h3>{direct ? 'Direct purchase' : editing ? 'Edit draft order' : 'New purchase order'}</h3>
      {catalogError && <p role="alert">{catalogError}</p>}
      <div style={formGridStyle}>
        <label>
          Supplier
          <select
            aria-label="Supplier"
            required
            value={supplierId}
            onChange={(event) => setSupplierId(event.target.value)}
          >
            <option value="">Select supplier</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {direct ? 'Invoice date' : 'Purchase date'}
          <input
            type="date"
            required
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        {direct ? (
          <label>
            Supplier invoice reference
            <input
              required
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </label>
        ) : (
          <label>
            Expected delivery
            <input
              type="date"
              min={date}
              value={delivery}
              onChange={(event) => setDelivery(event.target.value)}
            />
          </label>
        )}
        <label>
          Payment terms
          <input value={terms} onChange={(event) => setTerms(event.target.value)} maxLength={200} />
        </label>
        <label>
          Freight
          <input
            inputMode="decimal"
            value={freight}
            onChange={(event) => setFreight(event.target.value)}
          />
        </label>
        <label>
          Additional charges
          <input
            inputMode="decimal"
            value={charges}
            onChange={(event) => setCharges(event.target.value)}
          />
        </label>
        <label>
          Remarks
          <input
            value={remarks}
            onChange={(event) => setRemarks(event.target.value)}
            maxLength={1000}
          />
        </label>
        <label>
          Search products
          <input value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label>
          Scan or enter barcode
          <input
            value={barcode}
            onChange={(event) => {
              barcodeRef.current = event.target.value;
              barcodeRevision.current += 1;
              pendingBarcode.current = null;
              setBarcode(event.target.value);
              setBarcodeMessage('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (!event.repeat) void addByBarcode(event.currentTarget.value);
              }
            }}
          />
        </label>
        <button type="button" disabled={!barcode.trim()} onClick={() => void addByBarcode(barcodeRef.current)}>
          Add barcode
        </button>
      </div>
      {barcodeMessage && <p role="status" aria-live="polite">{barcodeMessage}</p>}
      {lines.map((line, index) => {
        const product = products.find((item) => item.id === line.productId);
        const units = product
          ? [
              ...new Map([
                [product.base_uom_id, product.base_uom_code],
                ...(product.product_uoms ?? [])
                  .filter((u) => u.active && u.purchase_allowed)
                  .map((u) => [u.uom_id, u.uom_code] as const)
              ]).entries()
            ]
          : [];
        return (
          <fieldset key={line.row} style={formGridStyle}>
            <legend>Line {index + 1}</legend>
            <label>
              Product
              <select
                aria-label="Product"
                required
                value={line.productId}
                onChange={(event) => {
                  const next = products.find((item) => item.id === event.target.value);
                  if (next) choose(line, next);
                }}
              >
                <option value="">Select product</option>
                {products.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.product_code} · {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Purchase UOM
              <select
                value={line.uomId}
                required
                onChange={(event) => patch(line.row, { uomId: event.target.value })}
              >
                <option value="">Select unit</option>
                {units.map(([id, code]) => (
                  <option key={id} value={id}>
                    {code}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quantity
              <input
                required
                inputMode="decimal"
                value={line.quantity}
                onChange={(event) => patch(line.row, { quantity: event.target.value })}
              />
            </label>
            <label>
              Unit price
              <input
                required
                inputMode="decimal"
                value={line.unitPrice}
                onChange={(event) => patch(line.row, { unitPrice: event.target.value })}
              />
            </label>
            <label>
              Discount per unit
              <input
                inputMode="decimal"
                value={line.unitDiscount}
                onChange={(event) => patch(line.row, { unitDiscount: event.target.value })}
              />
            </label>
            {direct && product?.batch_tracking && (
              <label>
                Batch number
                <input
                  required
                  value={line.batchNumber}
                  onChange={(event) => patch(line.row, { batchNumber: event.target.value })}
                />
              </label>
            )}
            {direct && product?.expiry_tracking && (
              <>
                <label>
                  Manufacturing date
                  <input
                    type="date"
                    value={line.manufacturingDate}
                    onChange={(event) => patch(line.row, { manufacturingDate: event.target.value })}
                  />
                </label>
                <label>
                  Expiry date
                  <input
                    required
                    type="date"
                    value={line.expiryDate}
                    onChange={(event) => patch(line.row, { expiryDate: event.target.value })}
                  />
                </label>
              </>
            )}
            {direct && product?.serial_tracking && (
              <label>
                Serial numbers, comma separated
                <input
                  required
                  value={line.serials}
                  onChange={(event) => patch(line.row, { serials: event.target.value })}
                />
              </label>
            )}
            <button
              type="button"
              disabled={lines.length === 1}
              onClick={() =>
                setLines((previous) => previous.filter((item) => item.row !== line.row))
              }
            >
              Remove line
            </button>
          </fieldset>
        );
      })}
      <div className="actions">
        <button
          type="button"
          disabled={lines.length >= 100}
          onClick={() => setLines((previous) => [...previous, newLine()])}
        >
          Add line
        </button>
        <button type="submit" disabled={busy}>
          {direct ? 'Post direct purchase' : 'Save draft'}
        </button>
        {quote ? (
          <output>
            {quote.currency} {quote.total} including tax {quote.tax}
          </output>
        ) : (
          subtotal !== null && <output>Line subtotal before tax and charges {subtotal}</output>
        )}
      </div>
    </form>
  );
}
