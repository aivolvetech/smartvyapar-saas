import { useEffect, useState } from 'react';
import { StandardCustomFieldsEditor } from '../master-data/masterDataShared.js';
import { downloadImportFile, encodeWorkbook } from '../components/m11-import-model.js';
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
  ,SalesOrderImportPreviewResponse,
  SalesOrderTemplateDetail,
  SalesQuoteResponseDto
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
  selectedSchemeIds?: string[];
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
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; status: 'ACTIVE' | 'ARCHIVED'; version: number; line_count: number }>>([]),
    [templateStatus, setTemplateStatus] = useState<'ACTIVE' | 'ARCHIVED'>('ACTIVE'),
    [templateId, setTemplateId] = useState(''),
    [importPreview, setImportPreview] = useState<SalesOrderImportPreviewResponse | null>(null),
    [importName, setImportName] = useState(''),
    [importBusy, setImportBusy] = useState(false),
    [quote, setQuote] = useState<SalesQuoteResponseDto | null>(null);
  const [lines, setLines] = useState<Line[]>(
      () => {
        const draftLines = Array.isArray(editing?.draft_input?.lines)
          ? (editing.draft_input.lines as Array<{ selectedSchemeIds?: string[] }>)
          : [];
        return (
          editing?.lines.map((l, idx) => ({
            row: l.id,
            productId: l.product_id,
            uomId: l.uom_id,
            quantity: l.quantity,
            unitPrice: l.unit_price ?? '',
            unitDiscount: l.unit_discount ?? '0',
            locationId: l.location_id ?? '',
            batchId: l.batch_id ?? '',
            serials: l.serial_numbers.join(','),
            name: String(l.product_snapshot.name ?? ''),
            selectedSchemeIds: draftLines[idx]?.selectedSchemeIds
          })) ?? []
        );
      }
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
  useEffect(() => {
    if (kind !== 'ORDER') return;
    void api.listSalesTemplates(tenantId, { status: templateStatus, customerId: customer || undefined, warehouseId: warehouse.id, limit: 100 })
      .then((result) => setTemplates(result.items))
      .catch(() => setTemplates([]));
  }, [api, tenantId, kind, customer, warehouse.id, templateStatus]);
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
        name: p.name,
        selectedSchemeIds: undefined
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
  async function loadTemplate(id: string) {
    if (!id) {
      setTemplateId('');
      return;
    }
    try {
      const template: SalesOrderTemplateDetail = await api.getSalesTemplate(tenantId, id);
      const next = template.lines.filter((line) => line.active && !line.archived).map((line) => ({
        row: crypto.randomUUID(), productId: line.product_id, uomId: line.uom_id, quantity: line.quantity,
        unitPrice: '', unitDiscount: '0', locationId: '', batchId: '', serials: '', name: line.product_name
      }));
      if (lines.length && !window.confirm('Replace the current unsaved products with this template?')) return;
      setLines(next);
      setTemplateId(id);
      setPreview('');
      setQuote(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load sales template');
    }
  }
  async function saveTemplate() {
    const name = window.prompt('Template name');
    if (!name?.trim() || !lines.length) return;
    setBusy(true);
    try {
      const created = await api.createSalesTemplate(tenantId, { name: name.trim(), customerId: customer || null, organizationId: warehouse.organization_id, branchId: warehouse.branch_id, warehouseId: warehouse.id, visibility: 'PERSONAL', lines: lines.map((line) => ({ productId: line.productId, uomId: line.uomId, quantity: line.quantity })) });
      setTemplateStatus('ACTIVE');
      const result = await api.listSalesTemplates(tenantId, { status: 'ACTIVE', customerId: customer || undefined, warehouseId: warehouse.id, limit: 100 });
      setTemplates(result.items);
      setTemplateId(created.id);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to create sales template');
    } finally {
      setBusy(false);
    }
  }
  async function manageTemplate(action: 'archive' | 'restore' | 'delete' | 'clone' | 'rename') {
    const current = templates.find((template) => template.id === templateId);
    if (!current) return;
    setBusy(true);
    try {
      if (action === 'archive' && !window.confirm(`Archive ${current.name}?`)) return;
      if (action === 'delete' && !window.confirm(`Permanently delete archived template ${current.name}?`)) return;
      if (action === 'archive') await api.archiveSalesTemplate(tenantId, current.id, current.version);
      if (action === 'restore') await api.restoreSalesTemplate(tenantId, current.id, current.version);
      if (action === 'delete') await api.deleteSalesTemplate(tenantId, current.id, current.version);
      if (action === 'clone') {
        const name = window.prompt('Cloned template name', `${current.name} copy`);
        if (!name?.trim()) return;
        await api.cloneSalesTemplate(tenantId, current.id, { name: name.trim(), visibility: 'PERSONAL' });
      }
      if (action === 'rename') {
        const name = window.prompt('New template name', current.name);
        if (!name?.trim()) return;
        const detail = await api.getSalesTemplate(tenantId, current.id);
        await api.editSalesTemplate(tenantId, current.id, { version: detail.version, name: name.trim(), description: detail.description, customerId: detail.customer_id, organizationId: detail.organization_id, branchId: detail.branch_id, warehouseId: detail.warehouse_id, visibility: detail.visibility, lines: detail.lines.map((line) => ({ productId: line.product_id, uomId: line.uom_id, quantity: line.quantity, notes: line.notes })) });
      }
      if (action === 'archive' || action === 'restore' || action === 'delete') setTemplateId('');
      const nextStatus = action === 'restore' ? 'ACTIVE' : templateStatus;
      setTemplateStatus(nextStatus);
      const result = await api.listSalesTemplates(tenantId, { status: nextStatus, customerId: customer || undefined, warehouseId: warehouse.id, limit: 100 });
      setTemplates(result.items);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to update sales template');
    } finally {
      setBusy(false);
    }
  }
  async function previewImport(file: File) {
    setImportBusy(true);
    try {
      const sourceFormat = /\.xlsx$/i.test(file.name) ? 'XLSX' as const : 'CSV' as const;
      const result = await api.previewSalesOrderImport(tenantId, { sourceFormat, ...(sourceFormat === 'XLSX' ? { xlsxBase64: encodeWorkbook(await file.arrayBuffer()) } : { csvText: await file.text() }), organizationId: warehouse.organization_id, branchId: warehouse.branch_id, warehouseId: warehouse.id, customerId: customer || undefined, documentDate: date, placeOfSupply: supply });
      setImportName(file.name);
      setImportPreview(result);
    } catch (error) { onError(error instanceof Error ? error.message : 'Sales import preview failed'); }
    finally { setImportBusy(false); }
  }
  function mergeImport(replace: boolean) {
    if (!importPreview) return;
    const imported = importPreview.validLines.map((line) => ({ row: crypto.randomUUID(), productId: line.productId, uomId: line.uomId, quantity: line.quantity, unitPrice: '', unitDiscount: line.unitDiscount ?? '0', locationId: '', batchId: '', serials: '', name: line.productName }));
    setLines((current) => replace ? imported : [...current, ...imported]);
    setImportPreview(null);
    setPreview('');
    setQuote(null);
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
      selectedSchemeIds: l.selectedSchemeIds,
      locationId: l.locationId || undefined,
      batchId: l.batchId || undefined,
      serialNumbers: l.serials ? l.serials.split(',').map((s) => s.trim()) : undefined
    }))
  });
  useEffect(() => {
    if (kind !== 'ORDER' || !customer || !lines.length || lines.some((line) => !line.productId || !line.uomId || Number(line.quantity) <= 0)) return;
    let active = true;
    const timer = setTimeout(() => {
      void api.quoteSale(tenantId, input())
        .then((result) => { if (active) { setQuote(result); setPreview(`${result.currency} ${result.total}`); } })
        .catch(() => { if (active) setQuote(null); });
    }, 650);
    return () => { active = false; clearTimeout(timer); };
  // `input` is an intentionally render-local serializer; its primitive inputs are listed here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, tenantId, kind, customer, warehouse.id, date, supply, discount, freight, charges, rounding, lines]);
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
        <button type="button" onClick={() => { if (window.confirm('Clear all unsaved products from this draft?')) { setLines([]); setPreview(''); setQuote(null); } }}>Clear all products</button>
      </div>}
      {kind === 'ORDER' && <div className="sales-order-toolbar" aria-label="Order tools">
        <label>Template status<select disabled={busy} value={templateStatus} onChange={(event) => { setTemplateStatus(event.target.value as 'ACTIVE' | 'ARCHIVED'); setTemplateId(''); }}><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></label>
        <label>Select template<select disabled={busy} value={templateId} onChange={(event) => { const id = event.target.value; if (templateStatus === 'ARCHIVED') setTemplateId(id); else void loadTemplate(id); }}><option value="">Choose saved template</option>{templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.line_count})</option>)}</select></label>
        <button type="button" onClick={() => void saveTemplate()} disabled={busy || !lines.length}>Create template</button>
        {templateId && <><button type="button" disabled={busy} onClick={() => void manageTemplate('rename')}>Rename</button><button type="button" disabled={busy} onClick={() => void manageTemplate('clone')}>Clone</button>{templates.find((template) => template.id === templateId)?.status === 'ACTIVE' ? <button type="button" disabled={busy} onClick={() => void manageTemplate('archive')}>Archive</button> : <><button type="button" disabled={busy} onClick={() => void manageTemplate('restore')}>Restore</button><button type="button" disabled={busy} onClick={() => void manageTemplate('delete')}>Delete</button></>}</>}
        <label className="sales-file-button">Upload CSV/XLSX<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={importBusy} onChange={(event) => { const file = event.target.files?.[0]; if (file) void previewImport(file); event.currentTarget.value = ''; }} /></label>
        <button type="button" onClick={() => void api.getSalesOrderImportTemplate(tenantId, 'CSV').then((file) => downloadImportFile(Uint8Array.from(atob(file.base64Content), (char) => char.charCodeAt(0)), file.filename, file.mimeType)).catch((e: Error) => onError(e.message))}>Download CSV template</button>
        <button type="button" onClick={() => void api.getSalesOrderImportTemplate(tenantId, 'XLSX').then((file) => downloadImportFile(Uint8Array.from(atob(file.base64Content), (char) => char.charCodeAt(0)), file.filename, file.mimeType)).catch((e: Error) => onError(e.message))}>Download Excel template</button>
      </div>}
      {importPreview && <section className="sales-import-preview" aria-label="Sales import preview"><strong>Import preview: {importName}</strong><span>{importPreview.validCount} valid / {importPreview.totalRows} rows</span>{importPreview.errors.slice(0, 8).map((error) => <p role="alert" key={`${error.rowNumber}-${error.field}`}>Row {error.rowNumber}: {error.message}</p>)}<div className="sales-actions"><button type="button" disabled={!importPreview.validCount} onClick={() => mergeImport(false)}>Merge valid rows</button><button type="button" disabled={!importPreview.validCount} onClick={() => mergeImport(true)}>Replace with valid rows</button><button type="button" onClick={() => setImportPreview(null)}>Cancel</button></div></section>}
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
            {kind === 'ORDER' && <label>Scheme
              <select value={l.selectedSchemeIds === undefined ? 'AUTO' : l.selectedSchemeIds[0] ?? 'NONE'} onChange={(event) => patch(l.row, { selectedSchemeIds: event.target.value === 'AUTO' ? undefined : event.target.value === 'NONE' ? [] : [event.target.value] })}>
                <option value="AUTO">Automatic</option><option value="NONE">No scheme</option>
                {(quote?.availableSchemes ?? []).filter((scheme) => scheme.lineIndex === i).map((scheme) => <option key={scheme.schemeId} value={scheme.schemeId} disabled={!scheme.eligible}>{scheme.name}{scheme.eligible ? '' : ` - ${scheme.ineligibleReason ?? 'Not eligible'}`}</option>)}
              </select>
            </label>}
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
              .then((q) => {
                setQuote(q);
                setPreview(`${q.currency} ${q.total}`);
              })
              .catch((e: Error) => onError(e.message));
          }}
        >
          Calculate total
        </button>
        <strong aria-live="polite">{preview}</strong>
        {quote && <span className="sales-quote-summary">Subtotal {quote.subtotal ?? 'Unavailable'} | Tax {quote.taxTotal ?? 'Unavailable'} | Schemes {quote.appliedSchemes?.length ?? 0}</span>}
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
            setQuote(null);
          }}
        >
          Clear cart
        </button>
      </div>
    </section>
  );
}
