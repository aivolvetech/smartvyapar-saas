import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AddressType,
  BranchDto,
  CustomerDto,
  CustomerType,
  DynamicObjectRuntimeBundleDto,
  OrganizationDto,
  PriceBookDto,
  ProductDto,
  SupplierDto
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

export function PartyMasterPanel({
  mode,
  api,
  tenantId,
  orgs,
  branches,
  selectedOrgId,
  selectedBranchId,
  initialSelectedId,
  initialCreate = false,
  onImport,
  importRevision = 0,
  onDirtyChange,
  onMessage
}: {
  mode: 'customers' | 'suppliers';
  api: MasterDataApiClient;
  tenantId: string;
  orgs: OrganizationDto[];
  branches: BranchDto[];
  selectedOrgId: string;
  selectedBranchId: string;
  initialSelectedId?: string;
  initialCreate?: boolean;
  onImport?: () => void;
  importRevision?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const [loading, setLoading] = useState(true);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [customerTypeFilter, setCustomerTypeFilter] = useState<'' | CustomerType>('');
  const [includeArchived, setIncludeArchived] = useState(false);

  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDto[]>([]);
  const [priceBooks, setPriceBooks] = useState<PriceBookDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [metaBundle, setMetaBundle] = useState<DynamicObjectRuntimeBundleDto | null>(null);

  const [selectedId, setSelectedId] = useState(initialSelectedId ?? '');
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDto | null>(null);
  const [selectedSupplier, setSelectedSupplier] = useState<SupplierDto | null>(null);
  const [showDetail, setShowDetail] = useState(Boolean(initialSelectedId));
  const [formMode, setFormMode] = useState<'none' | 'create' | 'edit'>(initialCreate ? 'create' : 'none');

  // Common form state
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');
  const [creditLimit, setCreditLimit] = useState('0.00');
  const [creditPeriodDays, setCreditPeriodDays] = useState('0');
  const [paymentTerms, setPaymentTerms] = useState('');
  const [customerType, setCustomerType] = useState<CustomerType>('RETAILER');
  const [parentDistributorId, setParentDistributorId] = useState('');
  const [assignedPriceBookId, setAssignedPriceBookId] = useState('');
  const [activeFlag, setActiveFlag] = useState(true);
  const [scopeOrgId, setScopeOrgId] = useState(selectedOrgId);
  const [scopeBranchId, setScopeBranchId] = useState(selectedBranchId);
  const [recordTypeId, setRecordTypeId] = useState('');
  const [customData, setCustomData] = useState<Record<string, unknown>>({});

  // Initial billing address (customer create) or supplier json
  const [billLine1, setBillLine1] = useState('');
  const [billCity, setBillCity] = useState('');
  const [billState, setBillState] = useState('');
  const [billPostal, setBillPostal] = useState('');

  // Customer additional address form
  const [addrType, setAddrType] = useState<AddressType>('SHIPPING');
  const [addrLabel, setAddrLabel] = useState('');
  const [addrLine1, setAddrLine1] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('');
  const [addrPostal, setAddrPostal] = useState('');

  // Supplier banking details
  const [bankHolder, setBankHolder] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankBranch, setBankBranch] = useState('');

  // Supplied product link
  const [supProdId, setSupProdId] = useState('');
  const [supProdSku, setSupProdSku] = useState('');
  const [supQuote, setSupQuote] = useState('');
  const [supLeadDays, setSupLeadDays] = useState('3');
  const [supPreferred, setSupPreferred] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      if (mode === 'customers') {
        const [res, books, bundle] = await Promise.all([
          api.listCustomers(tenantId, {
            search: search.trim() || undefined,
            customerType: customerTypeFilter || undefined,
            includeArchived,
            limit: 50
          }),
          api.listPriceBooks(tenantId, { activeOnly: true }).catch(() => []),
          api.getStandardObjectMetadata(tenantId, 'customer').catch(() => null)
        ]);
        setCustomers(res.items);
        setPriceBooks(books);
        setMetaBundle(bundle);
        setSelectedId((prev) => prev || initialSelectedId || '');
      } else {
        const [res, prods, bundle] = await Promise.all([
          api.listSuppliers(tenantId, {
            search: search.trim() || undefined,
            includeArchived,
            limit: 50
          }),
          api
            .listProducts(tenantId, { activeOnly: true, limit: 100 })
            .catch(() => ({ items: [], total: 0 })),
          api.getStandardObjectMetadata(tenantId, 'supplier').catch(() => null)
        ]);
        setSuppliers(res.items);
        setProducts(prods.items);
        setMetaBundle(bundle);
        setSelectedId((prev) => prev || initialSelectedId || '');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Unable to load ${mode}.`;
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, mode, search, customerTypeFilter, includeArchived, initialSelectedId]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setSelectedCustomer(null);
      setSelectedSupplier(null);
      return;
    }
    try {
      if (mode === 'customers') {
        setSelectedCustomer(await api.getCustomer(tenantId, selectedId));
      } else {
        setSelectedSupplier(await api.getSupplier(tenantId, selectedId));
      }
    } catch {
      setSelectedCustomer(null);
      setSelectedSupplier(null);
    }
  }, [api, tenantId, mode, selectedId]);

  useEffect(() => {
    setFormMode(initialCreate ? 'create' : 'none');
    setSelectedId(initialSelectedId ?? '');
    setShowDetail(Boolean(initialSelectedId));
    onDirtyRef.current?.(initialCreate);
  }, [mode, tenantId, initialSelectedId, initialCreate]);

  useEffect(() => {
    void loadList();
  }, [loadList, importRevision]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const listRecords: ListRecord[] = useMemo(() => {
    if (mode === 'customers') {
      return customers.map((c) => ({
        id: c.id,
        name: `${c.customer_code} — ${c.name} [${c.customer_type}]`,
        status: c.archived ? 'ARCHIVED' : c.active ? 'ACTIVE' : 'INACTIVE'
      }));
    }
    return suppliers.map((s) => ({
      id: s.id,
      name: `${s.supplier_code} — ${s.name}`,
      status: s.archived ? 'ARCHIVED' : s.active ? 'ACTIVE' : 'INACTIVE'
    }));
  }, [mode, customers, suppliers]);

  function openCreate() {
    setFormMode('create');
    setCode('');
    setName('');
    setContactPerson('');
    setPhone('');
    setEmail('');
    setGstin('');
    setPan('');
    setCreditLimit('0.00');
    setCreditPeriodDays('0');
    setPaymentTerms('');
    setCustomerType('RETAILER');
    setParentDistributorId('');
    setAssignedPriceBookId('');
    setActiveFlag(true);
    setScopeOrgId(selectedOrgId);
    setScopeBranchId(selectedBranchId);
    setRecordTypeId('');
    setCustomData({});
    setBillLine1('');
    setBillCity('');
    setBillState('');
    setBillPostal('');
    setBankHolder('');
    setBankName('');
    setBankAccountNumber('');
    setBankIfsc('');
    setBankBranch('');
    onDirtyChange?.(true);
  }

  function openEdit() {
    if (mode === 'customers' && selectedCustomer) {
      setFormMode('edit');
      setCode(selectedCustomer.customer_code);
      setName(selectedCustomer.name);
      setCustomerType(selectedCustomer.customer_type);
      setParentDistributorId(selectedCustomer.parent_distributor_id ?? '');
      setContactPerson(selectedCustomer.contact_person);
      setPhone(selectedCustomer.mobile ?? '');
      setEmail(selectedCustomer.email ?? '');
      setGstin(selectedCustomer.gstin ?? '');
      setPan(selectedCustomer.pan ?? '');
      setCreditLimit(selectedCustomer.credit_limit ?? '0.00');
      setCreditPeriodDays(String(selectedCustomer.credit_period_days));
      setPaymentTerms(selectedCustomer.payment_terms);
      setAssignedPriceBookId(selectedCustomer.assigned_price_book_id ?? '');
      setActiveFlag(selectedCustomer.active);
      setRecordTypeId(selectedCustomer.record_type_id ?? '');
      setCustomData(selectedCustomer.custom_data_json ?? {});
      onDirtyChange?.(true);
    } else if (mode === 'suppliers' && selectedSupplier) {
      setFormMode('edit');
      setCode(selectedSupplier.supplier_code);
      setName(selectedSupplier.name);
      setContactPerson(selectedSupplier.contact_person);
      setPhone(selectedSupplier.phone ?? '');
      setEmail(selectedSupplier.email ?? '');
      setGstin(selectedSupplier.gstin ?? '');
      setPan(selectedSupplier.pan ?? '');
      setCreditPeriodDays(String(selectedSupplier.credit_period_days));
      setPaymentTerms(selectedSupplier.payment_terms);
      setBankHolder(selectedSupplier.bank_account_holder ?? '');
      setBankName(selectedSupplier.bank_name ?? '');
      setBankAccountNumber('');
      setBankIfsc(selectedSupplier.bank_ifsc ?? '');
      setBankBranch(selectedSupplier.bank_branch ?? '');
      setActiveFlag(selectedSupplier.active);
      setRecordTypeId(selectedSupplier.record_type_id ?? '');
      setCustomData(selectedSupplier.custom_data_json ?? {});
      onDirtyChange?.(true);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (mode === 'customers') {
        if (formMode === 'create') {
          const created = await api.createCustomer(tenantId, {
            customerCode: code.trim(),
            name: name.trim(),
            customerType,
            parentDistributorId: parentDistributorId || null,
            contactPerson: contactPerson.trim(),
            mobile: phone.trim() || null,
            email: email.trim() || null,
            gstin: gstin.trim() || null,
            pan: pan.trim() || null,
            creditLimit: creditLimit.trim() || '0.00',
            creditPeriodDays: Number(creditPeriodDays) || 0,
            paymentTerms: paymentTerms.trim(),
            assignedPriceBookId: assignedPriceBookId || null,
            organizationId: scopeOrgId || null,
            branchId: scopeBranchId || null,
            recordTypeId: recordTypeId || null,
            customData,
            ...(billLine1.trim()
              ? {
                  billingAddress: {
                    label: 'Primary Billing',
                    line1: billLine1.trim(),
                    city: billCity.trim(),
                    state: billState.trim(),
                    postalCode: billPostal.trim(),
                    country: 'IN',
                    isDefault: true
                  }
                }
              : {})
          });
          setSelectedId(created.id);
          onMessage(`Customer ${created.customer_code} created.`, 'success');
        } else if (formMode === 'edit' && selectedCustomer) {
          await api.updateCustomer(tenantId, selectedCustomer.id, {
            version: selectedCustomer.version,
            customerCode: code.trim(),
            name: name.trim(),
            customerType,
            parentDistributorId: parentDistributorId || null,
            contactPerson: contactPerson.trim(),
            mobile: phone.trim() || null,
            email: email.trim() || null,
            gstin: gstin.trim() || null,
            pan: pan.trim() || null,
            creditLimit: creditLimit.trim() || '0.00',
            creditPeriodDays: Number(creditPeriodDays) || 0,
            paymentTerms: paymentTerms.trim(),
            assignedPriceBookId: assignedPriceBookId || null,
            active: activeFlag,
            recordTypeId: recordTypeId || null,
            customData
          });
          onMessage(`Customer ${name} updated.`, 'success');
        }
      } else {
        if (formMode === 'create') {
          const created = await api.createSupplier(tenantId, {
            supplierCode: code.trim(),
            name: name.trim(),
            contactPerson: contactPerson.trim(),
            gstin: gstin.trim() || null,
            pan: pan.trim() || null,
            phone: phone.trim() || null,
            email: email.trim() || null,
            paymentTerms: paymentTerms.trim(),
            creditPeriodDays: Number(creditPeriodDays) || 0,
            billingAddressJson: billLine1.trim()
              ? {
                  line1: billLine1.trim(),
                  city: billCity.trim(),
                  state: billState.trim(),
                  postalCode: billPostal.trim()
                }
              : {},
            ...(bankHolder || bankName || bankAccountNumber || bankIfsc
              ? {
                  bankAccountHolder: bankHolder.trim() || null,
                  bankName: bankName.trim() || null,
                  bankAccountNumber: bankAccountNumber.trim() || null,
                  bankIfsc: bankIfsc.trim() || null,
                  bankBranch: bankBranch.trim() || null
                }
              : {}),
            organizationId: scopeOrgId || null,
            branchId: scopeBranchId || null,
            recordTypeId: recordTypeId || null,
            customData
          });
          setSelectedId(created.id);
          onMessage(`Supplier ${created.supplier_code} created.`, 'success');
        } else if (formMode === 'edit' && selectedSupplier) {
          await api.updateSupplier(tenantId, selectedSupplier.id, {
            version: selectedSupplier.version,
            supplierCode: code.trim(),
            name: name.trim(),
            contactPerson: contactPerson.trim(),
            gstin: gstin.trim() || null,
            pan: pan.trim() || null,
            phone: phone.trim() || null,
            email: email.trim() || null,
            paymentTerms: paymentTerms.trim(),
            creditPeriodDays: Number(creditPeriodDays) || 0,
            ...(bankAccountNumber.trim()
              ? {
                  bankAccountHolder: bankHolder.trim() || null,
                  bankName: bankName.trim() || null,
                  bankAccountNumber: bankAccountNumber.trim(),
                  bankIfsc: bankIfsc.trim() || null,
                  bankBranch: bankBranch.trim() || null
                }
              : {}),
            active: activeFlag,
            recordTypeId: recordTypeId || null,
            customData
          });
          onMessage(`Supplier ${name} updated.`, 'success');
        }
      }
      setFormMode('none');
      setShowDetail(true);
      onDirtyChange?.(false);
      await loadList();
      await loadDetail();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save record.', 'error');
    }
  }

  async function handleArchiveRestore(archive: boolean) {
    try {
      if (mode === 'customers' && selectedCustomer) {
        if (archive) await api.archiveCustomer(tenantId, selectedCustomer.id);
        else await api.restoreCustomer(tenantId, selectedCustomer.id);
      } else if (mode === 'suppliers' && selectedSupplier) {
        if (archive) await api.archiveSupplier(tenantId, selectedSupplier.id);
        else await api.restoreSupplier(tenantId, selectedSupplier.id);
      }
      onMessage(archive ? 'Record archived.' : 'Record restored.', 'success');
      await loadList();
      await loadDetail();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.', 'error');
    }
  }

  async function handleAddCustomerAddress(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCustomer) return;
    try {
      await api.addCustomerAddress(tenantId, selectedCustomer.id, {
        addressType: addrType,
        label:
          addrLabel.trim() || (addrType === 'SHIPPING' ? 'Shipping Address' : 'Billing Address'),
        line1: addrLine1.trim(),
        city: addrCity.trim(),
        state: addrState.trim(),
        postalCode: addrPostal.trim(),
        country: 'IN',
        isDefault: (selectedCustomer.addresses?.length ?? 0) === 0
      });
      setAddrLabel('');
      setAddrLine1('');
      setAddrCity('');
      setAddrState('');
      setAddrPostal('');
      onMessage('Address added.', 'success');
      await loadDetail();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to add address.', 'error');
    }
  }

  async function handleAddSuppliedProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSupplier || !supProdId) return;
    try {
      await api.upsertSuppliedProduct(tenantId, selectedSupplier.id, supProdId, {
        supplierSku: supProdSku.trim() || null,
        lastQuotedPrice: supQuote.trim() || null,
        leadTimeDays: Number(supLeadDays) || 0,
        isPreferred: supPreferred
      });
      setSupProdSku('');
      setSupQuote('');
      onMessage('Supplied product mapping saved.', 'success');
      await loadDetail();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save supplied product.', 'error');
    }
  }

  if (blockedError) {
    return (
      <AccessBlockedNotice
        moduleTitle={mode === 'customers' ? 'Customer Master' : 'Supplier Master'}
        error={blockedError}
      />
    );
  }

  const detailFields: Record<string, string> = {};
  if (mode === 'customers' && selectedCustomer) {
    detailFields['Customer Code'] = selectedCustomer.customer_code;
    detailFields['Customer Type'] = selectedCustomer.customer_type;
    detailFields['Contact Person'] = selectedCustomer.contact_person || '—';
    detailFields['Mobile / Email'] =
      `${selectedCustomer.mobile || '—'} · ${selectedCustomer.email || '—'}`;
    detailFields['GSTIN / PAN'] =
      `${selectedCustomer.gstin || 'Unregistered'} / ${selectedCustomer.pan || '—'}`;
    detailFields['Assigned Price Book'] =
      selectedCustomer.assigned_price_book_name || 'Standard Fallback';
    detailFields['Credit Limit & Period'] =
      `₹${selectedCustomer.credit_limit ?? '0.00'} (${selectedCustomer.credit_period_days} days)`;
    detailFields['Payment Terms'] = selectedCustomer.payment_terms || '—';
    detailFields['Ledger / Outstanding'] = 'Pending M10.4 (No live AR ledger balances in M10.1)';
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedCustomer.custom_data_json);
  } else if (mode === 'suppliers' && selectedSupplier) {
    detailFields['Supplier Code'] = selectedSupplier.supplier_code;
    detailFields['Contact Person'] = selectedSupplier.contact_person || '—';
    detailFields['Phone / Email'] =
      `${selectedSupplier.phone || '—'} · ${selectedSupplier.email || '—'}`;
    detailFields['GSTIN / PAN'] =
      `${selectedSupplier.gstin || '—'} / ${selectedSupplier.pan || '—'}`;
    detailFields['Payment Terms & Credit'] =
      `${selectedSupplier.payment_terms || '—'} (${selectedSupplier.credit_period_days} days)`;
    detailFields['Bank Account Holder'] = selectedSupplier.bank_account_holder || '—';
    detailFields['Bank & Branch'] =
      `${selectedSupplier.bank_name || '—'} (${selectedSupplier.bank_branch || '—'})`;
    detailFields['Bank IFSC'] = selectedSupplier.bank_ifsc || '—';
    detailFields['Bank Account (Protected)'] =
      selectedSupplier.bank_account_number ??
      (selectedSupplier.bank_account_masked
        ? `${selectedSupplier.bank_account_masked} (Masked — requires bank_details.read)`
        : '—');
    detailFields['Ledger / Payable Balance'] =
      'Pending M10.4 (No live AP ledger balances in M10.1)';
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedSupplier.custom_data_json);
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {formMode === 'none' && !showDetail && (
        <section className="panel">
          <WorkspacePageHeader
            title={mode === 'customers' ? 'Customers' : 'Suppliers'}
            actions={
              <><button type="button" className="primary" onClick={openCreate}>
                + New {mode === 'customers' ? 'Customer' : 'Supplier'}
              </button>{onImport && <button type="button" onClick={onImport}>Import CSV</button>}</>
            }
          />

          <div className="sv-filter-grid">
            <label>
              Search Name, Code or GSTIN
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search…"
              />
            </label>
            {mode === 'customers' && (
              <label>
                Customer Type
                <select
                  value={customerTypeFilter}
                  onChange={(e) => setCustomerTypeFilter(e.target.value as '' | CustomerType)}
                >
                  <option value="">All Classifications</option>
                  <option value="RETAILER">RETAILER</option>
                  <option value="DISTRIBUTOR">DISTRIBUTOR</option>
                  <option value="WHOLESALER">WHOLESALER</option>
                  <option value="BUSINESS">BUSINESS</option>
                  <option value="INDIVIDUAL">INDIVIDUAL</option>
                </select>
              </label>
            )}
            <label className="sv-check-filter">
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              Show Archived
            </label>
          </div>
          <RecordList
            records={listRecords}
            showSelection={false}
            searchable={false}
            showFilters={false}
            loading={loading}
            onOpen={(rec) => {
              setSelectedId(rec.id);
              setShowDetail(true);
              setFormMode('none');
              onDirtyChange?.(false);
            }}
          />
        </section>
      )}

      {formMode !== 'none' && (
        <RecordFormLayout
          label="Record editor"
          title={
            <>
              {formMode === 'create' ? 'Create' : 'Edit'}{' '}
              {mode === 'customers' ? 'Customer' : 'Supplier'}
            </>
          }
        >
          <form onSubmit={handleSave} style={{ display: 'grid', gap: 12 }}>
            <div style={formGridStyle}>
              <label>
                Code *
                <input required value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
              <label>
                Legal / Trade Name *
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              {mode === 'customers' && (
                <>
                  <label>
                    Customer Type
                    <select
                      value={customerType}
                      onChange={(e) => setCustomerType(e.target.value as CustomerType)}
                    >
                      <option value="RETAILER">RETAILER</option>
                      <option value="DISTRIBUTOR">DISTRIBUTOR</option>
                      <option value="WHOLESALER">WHOLESALER</option>
                      <option value="BUSINESS">BUSINESS</option>
                      <option value="INDIVIDUAL">INDIVIDUAL</option>
                    </select>
                  </label>
                  <label>
                    Parent Distributor (Optional)
                    <select
                      value={parentDistributorId}
                      onChange={(e) => setParentDistributorId(e.target.value)}
                    >
                      <option value="">Direct Account</option>
                      {customers
                        .filter(
                          (c) => c.customer_type === 'DISTRIBUTOR' && c.id !== selectedCustomer?.id
                        )
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.customer_code} — {c.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Assigned Price Book
                    <select
                      value={assignedPriceBookId}
                      onChange={(e) => setAssignedPriceBookId(e.target.value)}
                    >
                      <option value="">Default Book Resolution</option>
                      {priceBooks.map((pb) => (
                        <option key={pb.id} value={pb.id}>
                          {pb.code} — {pb.name} ({pb.book_type})
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <label>
                Contact Person
                <input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} />
              </label>
              <label>
                {mode === 'customers' ? 'Mobile' : 'Phone'}
                <input value={phone} onChange={(e) => setPhone(e.target.value)} />
              </label>
              <label>
                Email
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label>
                GSTIN (15-char)
                <input
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                />
              </label>
              <label>
                PAN (10-char)
                <input
                  maxLength={10}
                  value={pan}
                  onChange={(e) => setPan(e.target.value.toUpperCase())}
                />
              </label>
              {mode === 'customers' && (
                <label>
                  Credit Limit (Commercial Cap)
                  <input value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
                </label>
              )}
              <label>
                Credit Period (Days)
                <input
                  type="number"
                  min={0}
                  value={creditPeriodDays}
                  onChange={(e) => setCreditPeriodDays(e.target.value)}
                />
              </label>
              <label>
                Payment Terms
                <input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
              </label>
              {formMode === 'create' && (
                <>
                  <ScopeSelectors
                    orgs={orgs}
                    branches={branches}
                    organizationId={scopeOrgId}
                    branchId={scopeBranchId}
                    onOrganizationChange={setScopeOrgId}
                    onBranchChange={setScopeBranchId}
                  />
                  <label>
                    Billing Address Line 1
                    <input value={billLine1} onChange={(e) => setBillLine1(e.target.value)} />
                  </label>
                  <label>
                    City
                    <input value={billCity} onChange={(e) => setBillCity(e.target.value)} />
                  </label>
                  <label>
                    State
                    <input value={billState} onChange={(e) => setBillState(e.target.value)} />
                  </label>
                  <label>
                    Postal Code
                    <input value={billPostal} onChange={(e) => setBillPostal(e.target.value)} />
                  </label>
                </>
              )}
            </div>

            {mode === 'suppliers' && (
              <div style={{ paddingTop: 10, borderTop: '1px solid var(--rdms-border, #dbe3eb)' }}>
                <p className="eyebrow">
                  Restricted Banking Details (Requires suppliers.bank_details.edit)
                </p>
                <div style={formGridStyle}>
                  <label>
                    Account Holder Name
                    <input value={bankHolder} onChange={(e) => setBankHolder(e.target.value)} />
                  </label>
                  <label>
                    Bank Name
                    <input value={bankName} onChange={(e) => setBankName(e.target.value)} />
                  </label>
                  <label>
                    Account Number {formMode === 'edit' ? '(leave blank to keep existing)' : ''}
                    <input
                      value={bankAccountNumber}
                      onChange={(e) => setBankAccountNumber(e.target.value)}
                      placeholder={formMode === 'edit' ? 'Unchanged unless entered' : 'Account no'}
                    />
                  </label>
                  <label>
                    IFSC Code
                    <input
                      value={bankIfsc}
                      onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                    />
                  </label>
                  <label>
                    Bank Branch
                    <input value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} />
                  </label>
                </div>
              </div>
            )}

            {formMode === 'edit' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={activeFlag}
                  onChange={(e) => setActiveFlag(e.target.checked)}
                />
                Active
              </label>
            )}

            <StandardCustomFieldsEditor
              bundle={metaBundle}
              recordTypeId={recordTypeId}
              onRecordTypeChange={setRecordTypeId}
              customData={customData}
              onCustomDataChange={setCustomData}
            />

            <div className="actions sv-form-actions">
              <button type="submit" className="primary">
                Save {mode === 'customers' ? 'Customer' : 'Supplier'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormMode('none');
                  onDirtyChange?.(false);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </RecordFormLayout>
      )}

      {formMode === 'none' && showDetail && (
        <div className="sv-detail-view">
          <button type="button" className="sv-back-link" onClick={() => setShowDetail(false)}>
            ← Back to List
          </button>
          {mode === 'customers' && selectedCustomer?.id === selectedId ? (
            <RecordDetail
              title={`${selectedCustomer.customer_code} — ${selectedCustomer.name}`}
              highlights={[
                { label: 'Type', value: selectedCustomer.customer_type },
                { label: 'GSTIN', value: selectedCustomer.gstin || 'Unregistered' },
                {
                  label: 'Price Book',
                  value: selectedCustomer.assigned_price_book_name || 'Standard'
                },
                { label: 'Credit Cap', value: `₹${selectedCustomer.credit_limit ?? '0.00'}` }
              ]}
              fields={detailFields}
              actions={
                <div className="actions">
                  <button type="button" onClick={openEdit}>
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleArchiveRestore(!selectedCustomer.archived)}
                  >
                    {selectedCustomer.archived ? 'Restore' : 'Archive'}
                  </button>
                </div>
              }
              related={
                <div style={{ display: 'grid', gap: 12 }}>
                  <h4>Billing &amp; Shipping Addresses</h4>
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Label</th>
                          <th>Address</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedCustomer.addresses ?? []).map((a) => (
                          <tr key={a.id}>
                            <td>{a.address_type}</td>
                            <td>{a.label}</td>
                            <td>
                              {a.line1} {a.city ? `, ${a.city}` : ''}{' '}
                              {a.state ? `, ${a.state}` : ''} {a.postal_code}
                            </td>
                            <td>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.removeCustomerAddress(
                                    tenantId,
                                    selectedCustomer.id,
                                    a.id
                                  );
                                  await loadDetail();
                                }}
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <form onSubmit={handleAddCustomerAddress} style={formGridStyle}>
                    <label>
                      Address Type
                      <select
                        value={addrType}
                        onChange={(e) => setAddrType(e.target.value as AddressType)}
                      >
                        <option value="SHIPPING">SHIPPING</option>
                        <option value="BILLING">BILLING</option>
                      </select>
                    </label>
                    <label>
                      Label
                      <input
                        value={addrLabel}
                        onChange={(e) => setAddrLabel(e.target.value)}
                        placeholder="Warehouse B"
                      />
                    </label>
                    <label>
                      Address Line 1 *
                      <input
                        required
                        value={addrLine1}
                        onChange={(e) => setAddrLine1(e.target.value)}
                      />
                    </label>
                    <label>
                      City
                      <input value={addrCity} onChange={(e) => setAddrCity(e.target.value)} />
                    </label>
                    <label>
                      State
                      <input value={addrState} onChange={(e) => setAddrState(e.target.value)} />
                    </label>
                    <label>
                      Postal Code
                      <input value={addrPostal} onChange={(e) => setAddrPostal(e.target.value)} />
                    </label>
                    <div style={{ alignSelf: 'end' }}>
                      <button type="submit" className="primary">
                        Add Address
                      </button>
                    </div>
                  </form>
                </div>
              }
              history={
                <p>
                  Version {selectedCustomer.version} · Created{' '}
                  {formatRecordDate(selectedCustomer.created_at)}
                </p>
              }
            />
          ) : mode === 'suppliers' && selectedSupplier?.id === selectedId ? (
            <RecordDetail
              title={`${selectedSupplier.supplier_code} — ${selectedSupplier.name}`}
              highlights={[
                { label: 'GSTIN', value: selectedSupplier.gstin || '—' },
                { label: 'Credit Period', value: `${selectedSupplier.credit_period_days} days` },
                { label: 'Bank Account', value: selectedSupplier.bank_account_masked || 'Not Set' }
              ]}
              fields={detailFields}
              actions={
                <div className="actions">
                  <button type="button" onClick={openEdit}>
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleArchiveRestore(!selectedSupplier.archived)}
                  >
                    {selectedSupplier.archived ? 'Restore' : 'Archive'}
                  </button>
                </div>
              }
              related={
                <div style={{ display: 'grid', gap: 12 }}>
                  <h4>Supplied Products &amp; Quotes</h4>
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Product</th>
                          <th>Supplier SKU</th>
                          <th>Quoted Price</th>
                          <th>Lead Days</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedSupplier.supplied_products ?? []).map((sp) => (
                          <tr key={sp.id}>
                            <td>
                              {sp.product_code
                                ? `${sp.product_code} — ${sp.product_name}`
                                : sp.product_id}
                            </td>
                            <td>{sp.supplier_sku || '—'}</td>
                            <td>{sp.last_quoted_price ?? '—'}</td>
                            <td>{sp.lead_time_days}d</td>
                            <td>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.removeSuppliedProduct(
                                    tenantId,
                                    selectedSupplier.id,
                                    sp.product_id
                                  );
                                  await loadDetail();
                                }}
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <form onSubmit={handleAddSuppliedProduct} style={formGridStyle}>
                    <label>
                      Product *
                      <select
                        required
                        value={supProdId}
                        onChange={(e) => setSupProdId(e.target.value)}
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
                      Supplier SKU
                      <input value={supProdSku} onChange={(e) => setSupProdSku(e.target.value)} />
                    </label>
                    <label>
                      Quoted Price
                      <input value={supQuote} onChange={(e) => setSupQuote(e.target.value)} />
                    </label>
                    <label>
                      Lead Time (Days)
                      <input
                        type="number"
                        min={0}
                        value={supLeadDays}
                        onChange={(e) => setSupLeadDays(e.target.value)}
                      />
                    </label>
                    <label
                      style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 22 }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={supPreferred}
                        onChange={(e) => setSupPreferred(e.target.checked)}
                      />
                      Preferred Supplier
                    </label>
                    <div style={{ alignSelf: 'end' }}>
                      <button type="submit" className="primary">
                        Save Link
                      </button>
                    </div>
                  </form>
                </div>
              }
              history={
                <p>
                  Version {selectedSupplier.version} · Created{' '}
                  {formatRecordDate(selectedSupplier.created_at)}
                </p>
              }
            />
          ) : (
            <section className="panel">
              <p className="rdms-muted">
                Record not available. Return to the list to select another record.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
