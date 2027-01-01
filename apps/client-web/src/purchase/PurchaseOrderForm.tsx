import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { createApiClient } from '@sv/api-client';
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
import { downloadImportFile, encodeWorkbook } from '../components/m11-import-model.js';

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
  onError
}: {
  api: Api;
  tenantId: string;
  warehouse: WarehouseDto;
  direct: boolean;
  editing?: PurchaseDocumentDetail;
  onSaved: (id: string) => void;
  onError: (message: string) => void;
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
  const [entryMode, setEntryMode] = useState<'QUICK' | 'BULK'>('QUICK');
  const [bulkSearch, setBulkSearch] = useState('');
  const [bulkProducts, setBulkProducts] = useState<ProductDto[]>([]);
  const [bulkQuantities, setBulkQuantities] = useState<Record<string, string>>({});
  const [bulkLoading, setBulkLoading] = useState(false);
  const [importPreview, setImportPreview] = useState<Array<{ product: ProductDto; quantity: string; uomId: string; rate?: string; error?: string }>>([]);
  const [importName, setImportName] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; status: 'ACTIVE' | 'ARCHIVED'; version: number; line_count: number }>>([]);
  const [templateStatus, setTemplateStatus] = useState<'ACTIVE' | 'ARCHIVED'>('ACTIVE');
  const [templateId, setTemplateId] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [quote, setQuote] = useState<{ currency: string; tax: string; total: string } | null>(null);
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
    void api.listPurchaseTemplates(tenantId, { status: templateStatus, limit: 100 })
      .then((res) => { if (active) setTemplates(Array.isArray(res?.items) ? res.items : []); })
      .catch(() => { if (active) setTemplates([]); });
    return () => { active = false; };
  }, [api, tenantId, templateStatus]);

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

  useEffect(() => {
    if (entryMode !== 'BULK') return;
    let active = true;
    const timer = setTimeout(() => {
      setBulkLoading(true);
      void api
        .listProducts(tenantId, { activeOnly: true, productType: 'GOODS', search: bulkSearch, limit: 500 })
        .then(({ items }) => {
          if (active) setBulkProducts(items);
        })
        .catch((error: Error) => {
          if (active) setCatalogError(error.message);
        })
        .finally(() => {
          if (active) setBulkLoading(false);
        });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, entryMode, bulkSearch]);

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
  async function addByBarcode() {
    try {
      const product = await api.lookupProductByBarcode(tenantId, barcode.trim());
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
      setBarcode('');
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function addProducts(selected: Array<{ product: ProductDto; quantity: string; uomId?: string; rate?: string }>) {
    setLines((previous) => {
      const next = [...previous];
      for (const item of selected) {
        if (!item.quantity || item.quantity === '0') continue;
        const uomId = item.uomId ?? item.product.default_purchase_uom_id ?? item.product.base_uom_id;
        const existing = next.find((line) => line.productId === item.product.id && line.uomId === uomId);
        if (existing) {
          const sum = Number(existing.quantity) + Number(item.quantity);
          existing.quantity = Number.isFinite(sum) ? String(sum) : existing.quantity;
          continue;
        }
        next.push({
          ...newLine(),
          productId: item.product.id,
          uomId,
          quantity: item.quantity,
          unitPrice: item.rate ?? item.product.purchase_price ?? ''
        });
      }
      return next.length === 1 && !next[0]?.productId ? next.slice(1) : next;
    });
  }

  function downloadPurchaseTemplate() {
    downloadImportFile(
      'Product Code,Product Name,Quantity,UOM,Purchase Rate,Discount,Scheme Code,Remarks\nSKU-001,Example product,10,PCS,,,,',
      'purchase-order-template.csv'
    );
  }

  async function downloadPurchaseXlsxTemplate() {
    try {
      const file = await api.downloadPurchaseTemplateXlsx(tenantId);
      const bytes = Uint8Array.from(atob(file.base64Content), (char) => char.charCodeAt(0));
      downloadImportFile(bytes, file.filename, file.mimeType);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function previewPurchaseFile(file: File) {
    setImportBusy(true);
    setImportName(file.name);
    setImportPreview([]);
    try {
      if (!/\.(csv|xlsx)$/i.test(file.name)) throw new Error('Upload a CSV or XLSX purchase template.');
      if (file.size > 5 * 1024 * 1024) throw new Error('Import file must be 5 MB or smaller.');
      const sourceFormat = /\.xlsx$/i.test(file.name) ? 'XLSX' as const : 'CSV' as const;
      const parsed = sourceFormat === 'XLSX'
        ? await api.previewPurchaseImport(tenantId, { sourceFormat, xlsxBase64: encodeWorkbook(await file.arrayBuffer()) })
        : await api.previewPurchaseImport(tenantId, { sourceFormat, csvText: await file.text() });
      const rows = [parsed.headers, ...parsed.rows.map((row) => parsed.headers.map((header) => row[header] ?? ''))];
      if (rows.length < 2) throw new Error('The import file has no product rows.');
      const headers = rows[0]!.map((header) => header.toLowerCase().replace(/\s+/g, '_'));
      const codeIndex = headers.indexOf('product_code');
      const nameIndex = headers.indexOf('product_name');
      const quantityIndex = headers.indexOf('quantity');
      const uomIndex = headers.indexOf('uom');
      const rateIndex = headers.indexOf('purchase_rate');
      if (codeIndex < 0 || quantityIndex < 0) throw new Error('Required columns are Product Code and Quantity.');
      const seen = new Set<string>();
      const productsForImport = bulkProducts.length
        ? bulkProducts
        : (await api.listProducts(tenantId, { activeOnly: true, productType: 'GOODS', limit: 500 })).items;
      const preview = rows.slice(1, 501).map((row) => {
        const code = row[codeIndex] ?? '';
        const name = nameIndex >= 0 ? row[nameIndex] ?? '' : '';
        const quantity = row[quantityIndex] ?? '';
        const product = productsForImport.find((item) => item.product_code === code || (name && item.name.toLowerCase() === name.toLowerCase()));
        const duplicate = seen.has(code);
        seen.add(code);
        const validQuantity = /^\d{1,12}(\.\d{1,6})?$/.test(quantity) && Number(quantity) > 0;
        return {
          product: product ?? ({ id: `missing-${code}`, product_code: code, name: name || 'Unknown product' } as ProductDto),
          quantity,
          uomId: product?.product_uoms?.find((unit) => unit.active && unit.purchase_allowed && unit.uom_code === row[uomIndex])?.uom_id ?? product?.default_purchase_uom_id ?? product?.base_uom_id ?? '',
          rate: rateIndex >= 0 ? row[rateIndex] || undefined : undefined,
          error: !product ? `Product ${code || name || '(blank)'} is not an active product in this tenant` : duplicate ? 'Duplicate product row' : !validQuantity ? 'Quantity must be a positive decimal' : undefined
        };
      });
      setImportPreview(preview);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setImportBusy(false);
    }
  }

  async function loadTemplate(id: string) {
    if (!id) return;
    try {
      const detail = await api.getPurchaseTemplate(tenantId, id);
      const loadedProducts = await Promise.all(detail.lines.map((line) => api.getProduct(tenantId, line.product_id)));
      setProducts((previous) => [...loadedProducts, ...previous.filter((product) => !loadedProducts.some((loaded) => loaded.id === product.id))]);
      setSupplierId(detail.supplier_id ?? '');
      setTemplateId(id);
      setTemplateName(detail.name);
      setLines(detail.lines.map((line, index) => ({
        ...newLine(), row: line.id || `${id}-${index}`, productId: line.product_id, uomId: line.uom_id,
        quantity: line.quantity, unitPrice: line.current_purchase_price ?? ''
      })));
      onError('');
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveTemplate() {
    const name = templateName.trim();
    const validLines = lines.filter((line) => line.productId && line.uomId && /^\d{1,12}(\.\d{1,6})?$/.test(line.quantity) && Number(line.quantity) > 0);
    if (!name) return onError('Enter a template name.');
    if (!validLines.length) return onError('Add at least one valid product line before saving a template.');
    const input = {
      name, supplierId: supplierId || null, organizationId: warehouse.organization_id, branchId: warehouse.branch_id,
      warehouseId: warehouse.id, lines: validLines.map((line) => ({ productId: line.productId, uomId: line.uomId, quantity: line.quantity }))
    };
    try {
      const result = templateId
        ? await api.editPurchaseTemplate(tenantId, templateId, { ...input, version: templates.find((item) => item.id === templateId)?.version ?? 1 })
        : await api.createPurchaseTemplate(tenantId, input);
      setTemplateId(result.id);
      const refreshed = await api.listPurchaseTemplates(tenantId, { status: templateStatus, limit: 100 });
      setTemplates(refreshed.items);
      onError('');
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function changeTemplateStatus(id: string, status: 'ACTIVE' | 'ARCHIVED', version: number) {
    try {
      if (status === 'ACTIVE') await api.archivePurchaseTemplate(tenantId, id, version);
      else await api.restorePurchaseTemplate(tenantId, id, version);
      const refreshed = await api.listPurchaseTemplates(tenantId, { status: templateStatus, limit: 100 });
      setTemplates(refreshed.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function cloneTemplate() {
    const selected = templates.find((item) => item.id === templateId);
    const name = templateName.trim();
    if (!selected || !name) return onError('Select a template and enter the cloned template name.');
    try {
      await api.clonePurchaseTemplate(tenantId, selected.id, name);
      const refreshed = await api.listPurchaseTemplates(tenantId, { status: templateStatus, limit: 100 });
      setTemplates(refreshed.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function deleteTemplate() {
    const selected = templates.find((item) => item.id === templateId);
    if (!selected || selected.status !== 'ARCHIVED') return onError('Only archived templates can be deleted.');
    if (!window.confirm(`Delete archived template "${selected.name}"?`)) return;
    try {
      await api.deletePurchaseTemplate(tenantId, selected.id, selected.version);
      setTemplateId('');
      const refreshed = await api.listPurchaseTemplates(tenantId, { status: templateStatus, limit: 100 });
      setTemplates(refreshed.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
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
        onSaved(id);
      } else {
        const input = { ...document, expectedDeliveryDate: delivery || undefined, lines: lineData };
        const { id } = editing
          ? await api.editPurchaseOrder(tenantId, editing.id, {
              ...input,
              version: editing.version
            })
          : await api.createPurchaseOrder(tenantId, { ...input, idempotencyKey });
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
            onChange={(event) => setBarcode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void addByBarcode();
              }
            }}
          />
        </label>
        <button type="button" disabled={!barcode.trim()} onClick={() => void addByBarcode()}>
          Add barcode
        </button>
      </div>
      <div className="purchase-entry-toolbar" role="toolbar" aria-label="Purchase product entry modes">
        <div className="purchase-entry-tabs" role="tablist" aria-label="Product entry mode">
          <button type="button" role="tab" aria-selected={entryMode === 'QUICK'} onClick={() => setEntryMode('QUICK')}>Quick entry</button>
          <button type="button" role="tab" aria-selected={entryMode === 'BULK'} onClick={() => setEntryMode('BULK')}>Bulk catalogue</button>
        </div>
        <button type="button" onClick={downloadPurchaseTemplate}>Download CSV template</button>
        <button type="button" onClick={() => void downloadPurchaseXlsxTemplate()}>Download Excel template</button>
        <label className="purchase-upload-button">
          Upload CSV
          <input type="file" accept=".csv,text/csv" disabled={importBusy} onChange={(event) => { const file = event.target.files?.[0]; if (file) void previewPurchaseFile(file); event.currentTarget.value = ''; }} />
        </label>
      </div>
      <section className="purchase-template-toolbar" aria-label="Purchase order templates">
        <label>Saved template
          <select value={templateId} onChange={(event) => { setTemplateId(event.target.value); if (event.target.value) void loadTemplate(event.target.value); }}>
            <option value="">Select a saved template</option>
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.line_count} lines)</option>)}
          </select>
        </label>
        <label>Template name<input value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="e.g. Weekly FMCG replenishment" maxLength={120} /></label>
        <label>View<select value={templateStatus} onChange={(event) => { setTemplateStatus(event.target.value as 'ACTIVE' | 'ARCHIVED'); setTemplateId(''); }}><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></label>
        <div className="actions">
          <button type="button" onClick={() => void saveTemplate()}>Create / update template</button>
          {templateId && <button type="button" onClick={() => { const selected = templates.find((item) => item.id === templateId); if (selected) void changeTemplateStatus(selected.id, selected.status, selected.version); }}> {templateStatus === 'ACTIVE' ? 'Archive' : 'Restore'} template</button>}
          {templateId && templateStatus === 'ACTIVE' && <button type="button" onClick={() => void cloneTemplate()}>Clone template</button>}
          {templateId && templateStatus === 'ARCHIVED' && <button type="button" onClick={() => void deleteTemplate()}>Delete archived template</button>}
        </div>
      </section>
      {entryMode === 'BULK' && (
        <section className="purchase-bulk-panel" aria-label="Bulk product catalogue">
          <div className="purchase-bulk-toolbar">
            <label>Search catalogue<input value={bulkSearch} onChange={(event) => setBulkSearch(event.target.value)} placeholder="Code, name, SKU or barcode" /></label>
            <span>{bulkLoading ? 'Loading catalogue…' : `${bulkProducts.length} products loaded`}</span>
          </div>
          <div className="purchase-bulk-table-wrap">
            <table className="purchase-bulk-table">
              <thead><tr><th>Product</th><th>Code / UOM</th><th>Purchase rate</th><th>Order quantity</th><th /></tr></thead>
              <tbody>
                {bulkProducts.map((product) => <tr key={product.id}>
                  <td><strong>{product.name}</strong><small>{product.sku || product.primary_barcode || '—'}</small></td>
                  <td>{product.product_code}<small>{product.base_uom_code || '—'}</small></td>
                  <td>{product.purchase_price || '—'}</td>
                  <td><input aria-label={`Quantity for ${product.name}`} inputMode="decimal" value={bulkQuantities[product.id] ?? ''} onChange={(event) => setBulkQuantities((current) => ({ ...current, [product.id]: event.target.value }))} /></td>
                  <td><button type="button" disabled={!bulkQuantities[product.id]} onClick={() => { addProducts([{ product, quantity: bulkQuantities[product.id] ?? '' }]); setBulkQuantities((current) => ({ ...current, [product.id]: '' })); }}>Add</button></td>
                </tr>)}
              </tbody>
            </table>
            {!bulkLoading && !bulkProducts.length && <p className="purchase-empty">No active products match this search.</p>}
          </div>
          <button type="button" onClick={() => { addProducts(bulkProducts.filter((product) => bulkQuantities[product.id]).map((product) => ({ product, quantity: bulkQuantities[product.id] ?? '' }))); setBulkQuantities({}); }}>Add selected products</button>
        </section>
      )}
      {importPreview.length > 0 && (
        <section className="purchase-import-preview" aria-label="Purchase import preview">
          <div className="purchase-bulk-toolbar"><strong>Import preview: {importName}</strong><span>{importPreview.filter((row) => !row.error).length} valid / {importPreview.length} rows</span></div>
          <div className="purchase-import-errors">{importPreview.filter((row) => row.error).slice(0, 8).map((row, index) => <p key={`${row.product.id}-${index}`} role="alert">{row.product.product_code || row.product.name}: {row.error}</p>)}</div>
          <div className="actions">
            <button type="button" disabled={importPreview.every((row) => row.error)} onClick={() => addProducts(importPreview.filter((row) => !row.error))}>Merge valid rows</button>
            <button type="button" disabled={importPreview.every((row) => row.error)} onClick={() => { setLines([newLine()]); addProducts(importPreview.filter((row) => !row.error)); }}>Replace with valid rows</button>
            <button type="button" onClick={() => setImportPreview([])}>Cancel import</button>
          </div>
        </section>
      )}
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
