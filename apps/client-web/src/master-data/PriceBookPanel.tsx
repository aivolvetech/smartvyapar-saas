import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BranchDto,
  CustomerDto,
  DynamicObjectRuntimeBundleDto,
  OrganizationDto,
  PriceBookDto,
  PriceBookEntryDto,
  PriceBookType,
  PriceRevisionHistoryDto,
  ProductDto,
  ResolvedPriceDto,
  SupplyType,
  UnitOfMeasureDto
} from '@sv/shared-types';
import {
  RecordDetail,
  RecordList,
  RecordFormLayout,
  WorkspacePageHeader,
  type ListRecord
} from '@sv/ui';
import {
  AccessBlockedNotice,
  appendCustomFieldsToRecordDetail,
  formatRecordDate,
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient,
  ScopeSelectors,
  StandardCustomFieldsEditor
} from './masterDataShared.js';

export function PriceBookPanel({
  api,
  tenantId,
  orgs,
  branches,
  selectedOrgId,
  selectedBranchId,
  initialSelectedId,
  onDirtyChange,
  onMessage
}: {
  api: MasterDataApiClient;
  tenantId: string;
  orgs: OrganizationDto[];
  branches: BranchDto[];
  selectedOrgId: string;
  selectedBranchId: string;
  initialSelectedId?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const [loading, setLoading] = useState(true);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [books, setBooks] = useState<PriceBookDto[]>([]);
  const [entries, setEntries] = useState<PriceBookEntryDto[]>([]);
  const [revisions, setRevisions] = useState<PriceRevisionHistoryDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [units, setUnits] = useState<UnitOfMeasureDto[]>([]);
  const [metaBundle, setMetaBundle] = useState<DynamicObjectRuntimeBundleDto | null>(null);

  const [selectedBookId, setSelectedBookId] = useState(initialSelectedId ?? '');
  const [showDetail, setShowDetail] = useState(Boolean(initialSelectedId));
  const [bookFormMode, setBookFormMode] = useState<'none' | 'create' | 'edit' | 'clone'>('none');

  // Price Book form state
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [bookType, setBookType] = useState<PriceBookType>('RETAIL');
  const [description, setDescription] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [priority, setPriority] = useState('100');
  const [isDefault, setIsDefault] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [scopeOrgId, setScopeOrgId] = useState(selectedOrgId);
  const [scopeBranchId, setScopeBranchId] = useState(selectedBranchId);
  const [recordTypeId, setRecordTypeId] = useState('');
  const [customData, setCustomData] = useState<Record<string, unknown>>({});

  // Clone book
  const [cloneCode, setCloneCode] = useState('');
  const [cloneName, setCloneName] = useState('');

  // Add price book entry
  const [entryProductId, setEntryProductId] = useState('');
  const [entryUomId, setEntryUomId] = useState('');
  const [entryPurchase, setEntryPurchase] = useState('0.00');
  const [entrySelling, setEntrySelling] = useState('100.00');
  const [entryMrp, setEntryMrp] = useState('120.00');
  const [entryMinSelling, setEntryMinSelling] = useState('');
  const [entryEffectiveFrom, setEntryEffectiveFrom] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [entryEffectiveTo, setEntryEffectiveTo] = useState('');
  const [entryReason, setEntryReason] = useState('Catalog pricing setup');

  // Tier editor
  const [tierEntryId, setTierEntryId] = useState('');
  const [tierMinQty, setTierMinQty] = useState('10');
  const [tierMaxQty, setTierMaxQty] = useState('');
  const [tierUnitPrice, setTierUnitPrice] = useState('90.00');

  // Deterministic Price Resolver
  const [resProdId, setResProdId] = useState('');
  const [resCustomerId, setResCustomerId] = useState('');
  const [resUomId, setResUomId] = useState('');
  const [resQty, setResQty] = useState('1');
  const [resDate, setResDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [resSupplyType, setResSupplyType] = useState<SupplyType>('INTRA_STATE');
  const [resolvedResult, setResolvedResult] = useState<ResolvedPriceDto | null>(null);

  const loadBooksAndRefs = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const [bookRows, prodRes, custRes, uomRows, bundle] = await Promise.all([
        api.listPriceBooks(tenantId, { includeArchived }),
        api
          .listProducts(tenantId, { activeOnly: true, limit: 100 })
          .catch(() => ({ items: [], total: 0 })),
        api
          .listCustomers(tenantId, { activeOnly: true, limit: 100 })
          .catch(() => ({ items: [], total: 0 })),
        api.listUnits(tenantId, true).catch(() => []),
        api.getStandardObjectMetadata(tenantId, 'price_book').catch(() => null)
      ]);
      setBooks(bookRows);
      setProducts(prodRes.items);
      setCustomers(custRes.items);
      setUnits(uomRows);
      setMetaBundle(bundle);
      setSelectedBookId((prev) => prev || initialSelectedId || '');
      setEntryProductId((prev) => prev || prodRes.items[0]?.id || '');
      setResProdId((prev) => prev || prodRes.items[0]?.id || '');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load price books.';
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, includeArchived, initialSelectedId]);

  const loadSelectedBookEntries = useCallback(async () => {
    if (!selectedBookId) {
      setEntries([]);
      setRevisions([]);
      return;
    }
    try {
      const [entryRows, revRows] = await Promise.all([
        api.listPriceEntries(tenantId, selectedBookId, {}),
        api.listPriceRevisions(tenantId, { priceBookId: selectedBookId, limit: 30 }).catch(() => [])
      ]);
      setEntries(entryRows);
      setRevisions(revRows);
      setTierEntryId((prev) => prev || entryRows[0]?.id || '');
    } catch {
      setEntries([]);
      setRevisions([]);
    }
  }, [api, tenantId, selectedBookId]);

  useEffect(() => {
    void loadBooksAndRefs();
  }, [loadBooksAndRefs]);

  useEffect(() => {
    void loadSelectedBookEntries();
  }, [loadSelectedBookEntries]);

  const selectedBook = books.find((b) => b.id === selectedBookId) ?? null;

  const listRecords: ListRecord[] = useMemo(
    () =>
      books.map((b) => ({
        id: b.id,
        name: `${b.code} — ${b.name} [${b.book_type}${b.is_default ? ' · DEFAULT' : ''}]`,
        status: b.archived ? 'ARCHIVED' : b.active ? 'ACTIVE' : 'INACTIVE'
      })),
    [books]
  );

  async function handleSaveBook(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (bookFormMode === 'clone' && selectedBook) {
        const cloned = await api.clonePriceBook(tenantId, selectedBook.id, {
          code: cloneCode.trim(),
          name: cloneName.trim()
        });
        setSelectedBookId(cloned.id);
        onMessage(`Cloned price book as ${cloned.code}.`, 'success');
      } else if (bookFormMode === 'create') {
        const created = await api.createPriceBook(tenantId, {
          code: code.trim(),
          name: name.trim(),
          bookType,
          description: description.trim(),
          currency: currency.trim() || 'INR',
          priority: Number(priority) || 100,
          isDefault,
          effectiveFrom: effectiveFrom || null,
          effectiveTo: effectiveTo || null,
          organizationId: scopeOrgId || null,
          branchId: scopeBranchId || null,
          recordTypeId: recordTypeId || null,
          customData
        });
        setSelectedBookId(created.id);
        onMessage(`Price book ${created.code} created.`, 'success');
      } else if (bookFormMode === 'edit' && selectedBook) {
        await api.updatePriceBook(tenantId, selectedBook.id, {
          version: selectedBook.version,
          name: name.trim(),
          description: description.trim(),
          priority: Number(priority) || 100,
          isDefault,
          effectiveFrom: effectiveFrom || null,
          effectiveTo: effectiveTo || null
        });
        onMessage(`Price book ${selectedBook.code} updated.`, 'success');
      }
      setBookFormMode('none');
      setShowDetail(true);
      onDirtyChange?.(false);
      await loadBooksAndRefs();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save price book.', 'error');
    }
  }

  async function handleAddEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBook || !entryProductId) return;
    try {
      const created = await api.createPriceEntry(tenantId, selectedBook.id, {
        productId: entryProductId,
        uomId: entryUomId || null,
        purchasePrice: entryPurchase.trim(),
        sellingPrice: entrySelling.trim(),
        mrp: entryMrp.trim(),
        minSellingPrice: entryMinSelling.trim() || null,
        effectiveFrom: entryEffectiveFrom,
        effectiveTo: entryEffectiveTo || null,
        reason: entryReason.trim()
      });
      setTierEntryId(created.id);
      onMessage('Price book entry added (audit revision recorded).', 'success');
      await loadSelectedBookEntries();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create price entry.', 'error');
    }
  }

  async function handleAddTier(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBook || !tierEntryId) return;
    const entry = entries.find((item) => item.id === tierEntryId);
    if (!entry) return;
    try {
      const existing = (entry.tiers ?? []).map((t) => ({
        minQty: t.min_qty,
        maxQty: t.max_qty,
        unitPrice: t.unit_price,
        discountPercent: t.discount_percent
      }));
      await api.replaceEntryTiers(tenantId, selectedBook.id, entry.id, [
        ...existing,
        {
          minQty: tierMinQty.trim(),
          maxQty: tierMaxQty.trim() || null,
          unitPrice: tierUnitPrice.trim()
        }
      ]);
      onMessage('Quantity tier pricing saved.', 'success');
      await loadSelectedBookEntries();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save tier.', 'error');
    }
  }

  async function handleResolvePrice(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.resolvePrice(tenantId, {
        productId: resProdId,
        customerId: resCustomerId || null,
        uomId: resUomId || null,
        quantity: resQty.trim() || '1',
        asOfDate: resDate,
        organizationId: selectedOrgId || null,
        branchId: selectedBranchId || null,
        supplyType: resSupplyType,
        includeTaxBreakdown: true
      });
      setResolvedResult(res);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to resolve price.', 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle="Price Books & Pricing Engine" error={blockedError} />;
  }

  const detailFields: Record<string, string> = {};
  if (selectedBook) {
    detailFields['Code'] = selectedBook.code;
    detailFields['Book Type'] = selectedBook.book_type;
    detailFields['Priority'] = String(selectedBook.priority);
    detailFields['Currency'] = selectedBook.currency;
    detailFields['Default Book'] = selectedBook.is_default ? 'Yes' : 'No';
    detailFields['Effective Dates'] =
      `${selectedBook.effective_from || 'Always'} → ${selectedBook.effective_to || 'Open-ended'}`;
    detailFields['Description'] = selectedBook.description || '—';
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedBook.custom_data_json);
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {bookFormMode === 'none' && !showDetail && (
        <section className="panel">
          <WorkspacePageHeader
            title="Price Lists"
            actions={
              <div className="actions">
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={includeArchived}
                    onChange={(e) => setIncludeArchived(e.target.checked)}
                  />
                  Show Archived
                </label>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setBookFormMode('create');
                    setCode('');
                    setName('');
                    setBookType('RETAIL');
                    setDescription('');
                    setCurrency('INR');
                    setPriority('100');
                    setIsDefault(false);
                    setEffectiveFrom('');
                    setEffectiveTo('');
                    setScopeOrgId(selectedOrgId);
                    setScopeBranchId(selectedBranchId);
                    onDirtyChange?.(true);
                  }}
                >
                  + New Price Book
                </button>
              </div>
            }
          />
          <RecordList
            records={listRecords}
            showSelection={false}
            loading={loading}
            onOpen={(rec) => {
              setSelectedBookId(rec.id);
              setShowDetail(true);
              setBookFormMode('none');
              onDirtyChange?.(false);
            }}
          />
        </section>
      )}

      {bookFormMode !== 'none' && (
        <RecordFormLayout
          label="Record editor"
          title={
            <>
              {bookFormMode === 'create'
                ? 'New Price Book'
                : bookFormMode === 'clone'
                  ? `Clone ${selectedBook?.code}`
                  : `Edit ${selectedBook?.code}`}
            </>
          }
        >
          <form onSubmit={handleSaveBook} style={{ display: 'grid', gap: 12 }}>
            {bookFormMode === 'clone' ? (
              <div style={formGridStyle}>
                <label>
                  New Book Code *
                  <input
                    required
                    value={cloneCode}
                    onChange={(e) => setCloneCode(e.target.value)}
                  />
                </label>
                <label>
                  New Book Name *
                  <input
                    required
                    value={cloneName}
                    onChange={(e) => setCloneName(e.target.value)}
                  />
                </label>
              </div>
            ) : (
              <>
                <div style={formGridStyle}>
                  <label>
                    Code *
                    <input
                      required
                      disabled={bookFormMode === 'edit'}
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  </label>
                  <label>
                    Name *
                    <input required value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    Book Type
                    <select
                      disabled={bookFormMode === 'edit'}
                      value={bookType}
                      onChange={(e) => setBookType(e.target.value as PriceBookType)}
                    >
                      <option value="STANDARD">STANDARD</option>
                      <option value="RETAIL">RETAIL</option>
                      <option value="DISTRIBUTOR">DISTRIBUTOR</option>
                      <option value="WHOLESALE">WHOLESALE</option>
                      <option value="CUSTOM">CUSTOM</option>
                    </select>
                  </label>
                  <label>
                    Priority (Lower = Higher)
                    <input
                      type="number"
                      min={1}
                      value={priority}
                      onChange={(e) => setPriority(e.target.value)}
                    />
                  </label>
                  <label>
                    Currency
                    <input
                      maxLength={3}
                      disabled={bookFormMode === 'edit'}
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                    />
                  </label>
                  <label>
                    Effective From
                    <input
                      type="date"
                      value={effectiveFrom}
                      onChange={(e) => setEffectiveFrom(e.target.value)}
                    />
                  </label>
                  <label>
                    Effective To
                    <input
                      type="date"
                      value={effectiveTo}
                      onChange={(e) => setEffectiveTo(e.target.value)}
                    />
                  </label>
                  {bookFormMode === 'create' && (
                    <ScopeSelectors
                      orgs={orgs}
                      branches={branches}
                      organizationId={scopeOrgId}
                      branchId={scopeBranchId}
                      onOrganizationChange={setScopeOrgId}
                      onBranchChange={setScopeBranchId}
                    />
                  )}
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 22 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={isDefault}
                      onChange={(e) => setIsDefault(e.target.checked)}
                    />
                    Tenant Default Book
                  </label>
                </div>
                <label>
                  Description
                  <input value={description} onChange={(e) => setDescription(e.target.value)} />
                </label>
                {bookFormMode === 'create' && (
                  <StandardCustomFieldsEditor
                    bundle={metaBundle}
                    recordTypeId={recordTypeId}
                    onRecordTypeChange={setRecordTypeId}
                    customData={customData}
                    onCustomDataChange={setCustomData}
                  />
                )}
              </>
            )}
            <div className="actions sv-form-actions">
              <button type="submit" className="primary">
                Save Price Book
              </button>
              <button
                type="button"
                onClick={() => {
                  setBookFormMode('none');
                  onDirtyChange?.(false);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </RecordFormLayout>
      )}

      {bookFormMode === 'none' && showDetail && (
        <div className="sv-detail-view">
          <button type="button" className="sv-back-link" onClick={() => setShowDetail(false)}>
            ← Back to Price Books
          </button>
          {selectedBook ? (
            <RecordDetail
              title={`${selectedBook.code} — ${selectedBook.name}`}
              highlights={[
                { label: 'Type', value: selectedBook.book_type },
                { label: 'Priority', value: String(selectedBook.priority) },
                { label: 'Entries', value: String(entries.length) },
                { label: 'Default', value: selectedBook.is_default ? 'Yes' : 'No' }
              ]}
              fields={detailFields}
              actions={
                <div className="actions">
                  <button
                    type="button"
                    onClick={() => {
                      setBookFormMode('edit');
                      setCode(selectedBook.code);
                      setName(selectedBook.name);
                      setDescription(selectedBook.description);
                      setPriority(String(selectedBook.priority));
                      setIsDefault(selectedBook.is_default);
                      setEffectiveFrom(selectedBook.effective_from ?? '');
                      setEffectiveTo(selectedBook.effective_to ?? '');
                      onDirtyChange?.(true);
                    }}
                  >
                    Edit Book
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBookFormMode('clone');
                      setCloneCode(`${selectedBook.code}-COPY`);
                      setCloneName(`${selectedBook.name} (Copy)`);
                      onDirtyChange?.(true);
                    }}
                  >
                    Clone Book
                  </button>
                  {!selectedBook.archived && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.archivePriceBook(tenantId, selectedBook.id);
                        onMessage('Price book archived.', 'success');
                        await loadBooksAndRefs();
                      }}
                    >
                      Archive
                    </button>
                  )}
                </div>
              }
              related={
                <div style={{ display: 'grid', gap: 16 }}>
                  <div>
                    <h4>Price Entries &amp; Tiers</h4>
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Product</th>
                            <th>UOM</th>
                            <th>Selling</th>
                            <th>MRP</th>
                            <th>Min Floor</th>
                            <th>Window</th>
                            <th>Tiers</th>
                          </tr>
                        </thead>
                        <tbody>
                          {entries.map((e) => (
                            <tr key={e.id}>
                              <td>
                                {e.product_code
                                  ? `${e.product_code} — ${e.product_name}`
                                  : e.product_id}
                              </td>
                              <td>{e.uom_code || 'Base UOM'}</td>
                              <td>{e.selling_price}</td>
                              <td>{e.mrp}</td>
                              <td>{e.min_selling_price ?? '—'}</td>
                              <td>
                                {e.effective_from} → {e.effective_to ?? '∞'}
                              </td>
                              <td>
                                {(e.tiers ?? []).length
                                  ? (e.tiers ?? [])
                                      .map((t) => `${t.min_qty}+ @ ₹${t.unit_price}`)
                                      .join(', ')
                                  : 'None'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <form onSubmit={handleAddEntry} style={{ ...formGridStyle, marginTop: 12 }}>
                      <label>
                        Product *
                        <select
                          required
                          value={entryProductId}
                          onChange={(e) => setEntryProductId(e.target.value)}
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
                        UOM (Blank = Base)
                        <select value={entryUomId} onChange={(e) => setEntryUomId(e.target.value)}>
                          <option value="">Base UOM</option>
                          {units.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.code}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Purchase Price
                        <input
                          value={entryPurchase}
                          onChange={(e) => setEntryPurchase(e.target.value)}
                        />
                      </label>
                      <label>
                        Selling Price *
                        <input
                          required
                          value={entrySelling}
                          onChange={(e) => setEntrySelling(e.target.value)}
                        />
                      </label>
                      <label>
                        MRP
                        <input value={entryMrp} onChange={(e) => setEntryMrp(e.target.value)} />
                      </label>
                      <label>
                        Min Floor
                        <input
                          value={entryMinSelling}
                          onChange={(e) => setEntryMinSelling(e.target.value)}
                        />
                      </label>
                      <label>
                        Effective From *
                        <input
                          type="date"
                          required
                          value={entryEffectiveFrom}
                          onChange={(e) => setEntryEffectiveFrom(e.target.value)}
                        />
                      </label>
                      <label>
                        Effective To
                        <input
                          type="date"
                          value={entryEffectiveTo}
                          onChange={(e) => setEntryEffectiveTo(e.target.value)}
                        />
                      </label>
                      <label>
                        Revision Reason
                        <input
                          value={entryReason}
                          onChange={(e) => setEntryReason(e.target.value)}
                        />
                      </label>
                      <div style={{ alignSelf: 'end' }}>
                        <button type="submit" className="primary">
                          Add Price Entry
                        </button>
                      </div>
                    </form>
                  </div>

                  {entries.length > 0 && (
                    <div
                      style={{ paddingTop: 10, borderTop: '1px solid var(--rdms-border, #dbe3eb)' }}
                    >
                      <h4>Append Quantity Break Tier</h4>
                      <form onSubmit={handleAddTier} style={formGridStyle}>
                        <label>
                          Target Entry *
                          <select
                            required
                            value={tierEntryId}
                            onChange={(e) => setTierEntryId(e.target.value)}
                          >
                            {entries.map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.product_code} ({e.uom_code || 'Base'}) — ₹{e.selling_price}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Min Qty *
                          <input
                            required
                            value={tierMinQty}
                            onChange={(e) => setTierMinQty(e.target.value)}
                          />
                        </label>
                        <label>
                          Max Qty (Optional)
                          <input
                            value={tierMaxQty}
                            onChange={(e) => setTierMaxQty(e.target.value)}
                          />
                        </label>
                        <label>
                          Tier Unit Price *
                          <input
                            required
                            value={tierUnitPrice}
                            onChange={(e) => setTierUnitPrice(e.target.value)}
                          />
                        </label>
                        <div style={{ alignSelf: 'end' }}>
                          <button type="submit" className="primary">
                            Save Tier
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              }
              history={
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Action</th>
                        <th>Reason</th>
                        <th>Actor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {revisions.map((r) => (
                        <tr key={r.id}>
                          <td>{formatRecordDate(r.created_at)}</td>
                          <td>{r.action}</td>
                          <td>{r.reason || '—'}</td>
                          <td>
                            <code>{r.actor_user_id}</code>
                          </td>
                        </tr>
                      ))}
                      {revisions.length === 0 && (
                        <tr>
                          <td colSpan={4}>
                            No immutable price revisions recorded yet for this book.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              }
            />
          ) : (
            <section className="panel">
              <p className="rdms-muted">
                Price book not available. Return to the list to select another record.
              </p>
            </section>
          )}
        </div>
      )}

      {bookFormMode === 'none' && !showDetail && (
        <section className="panel">
          <p className="eyebrow">6-STEP PRECEDENCE PRICE &amp; GST RESOLUTION ENGINE</p>
          <h3>
            Deterministic Price Resolver (Customer → Branch → Org → Book Type → Default → Product
            Fallback)
          </h3>
          <form onSubmit={handleResolvePrice} style={formGridStyle}>
            <label>
              Product *
              <select required value={resProdId} onChange={(e) => setResProdId(e.target.value)}>
                <option value="">Select product…</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.product_code} — {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Customer (Optional)
              <select value={resCustomerId} onChange={(e) => setResCustomerId(e.target.value)}>
                <option value="">Walk-in / General</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} — {c.name} ({c.customer_type})
                  </option>
                ))}
              </select>
            </label>
            <label>
              UOM (Optional)
              <select value={resUomId} onChange={(e) => setResUomId(e.target.value)}>
                <option value="">Product Base UOM</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({u.name})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quantity *
              <input required value={resQty} onChange={(e) => setResQty(e.target.value)} />
            </label>
            <label>
              As-Of Date *
              <input
                type="date"
                required
                value={resDate}
                onChange={(e) => setResDate(e.target.value)}
              />
            </label>
            <label>
              Supply Type
              <select
                value={resSupplyType}
                onChange={(e) => setResSupplyType(e.target.value as SupplyType)}
              >
                <option value="INTRA_STATE">Intra-State (CGST+SGST)</option>
                <option value="INTER_STATE">Inter-State (IGST)</option>
              </select>
            </label>
            <div style={{ alignSelf: 'end' }}>
              <button type="submit" className="primary">
                Resolve Price
              </button>
            </div>
          </form>

          {resolvedResult && (
            <div className="rdms-highlights" style={{ marginTop: 12 }}>
              <div className="rdms-highlight-item">
                <small>Resolution Source</small>
                <strong>{resolvedResult.resolution_source}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>Unit Rate ({resolvedResult.uom_code})</small>
                <strong>
                  {resolvedResult.currency} {resolvedResult.unit_selling_price}
                </strong>
              </div>
              <div className="rdms-highlight-item">
                <small>Derivation</small>
                <strong>{resolvedResult.derivation_mode}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>MRP / Floor</small>
                <strong>
                  {resolvedResult.mrp} / {resolvedResult.min_selling_price ?? '—'}
                </strong>
              </div>
              {resolvedResult.tax_breakdown && (
                <>
                  <div className="rdms-highlight-item">
                    <small>Total Tax ({resolvedResult.tax_breakdown.tax_code})</small>
                    <strong>{resolvedResult.tax_breakdown.total_tax_amount}</strong>
                  </div>
                  <div className="rdms-highlight-item">
                    <small>Gross Invoice Amount</small>
                    <strong>{resolvedResult.tax_breakdown.gross_amount}</strong>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
