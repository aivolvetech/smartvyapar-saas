import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BranchDto,
  BrandDto,
  DynamicObjectRuntimeBundleDto,
  OrganizationDto,
  ProductCategoryDto,
  ProductDto,
  SupplyType,
  TaxCalculationBreakdownDto,
  TaxRateDto,
  TaxRoundingMode,
  TaxType,
  UnitCategory,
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
  formGridStyle,
  isAccessDeniedMessage,
  type MasterDataApiClient,
  ScopeSelectors,
  StandardCustomFieldsEditor
} from './masterDataShared.js';

export function CatalogMastersPanel({
  mode,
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
  mode: 'categories' | 'brands' | 'units' | 'tax';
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
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [categories, setCategories] = useState<ProductCategoryDto[]>([]);
  const [brands, setBrands] = useState<BrandDto[]>([]);
  const [units, setUnits] = useState<UnitOfMeasureDto[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRateDto[]>([]);
  const [productsForConv, setProductsForConv] = useState<ProductDto[]>([]);
  const [metaBundle, setMetaBundle] = useState<DynamicObjectRuntimeBundleDto | null>(null);

  const [selectedId, setSelectedId] = useState<string>(initialSelectedId ?? '');
  const [showDetail, setShowDetail] = useState(Boolean(initialSelectedId));
  const [formMode, setFormMode] = useState<'none' | 'create' | 'edit'>('none');

  // Category / Brand shared & specific form fields
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [parentCatId, setParentCatId] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [manufacturer, setManufacturer] = useState('');
  const [description, setDescription] = useState('');
  const [activeFlag, setActiveFlag] = useState(true);
  const [scopeOrgId, setScopeOrgId] = useState(selectedOrgId);
  const [scopeBranchId, setScopeBranchId] = useState(selectedBranchId);
  const [recordTypeId, setRecordTypeId] = useState('');
  const [customData, setCustomData] = useState<Record<string, unknown>>({});

  // Unit form fields
  const [unitCategory, setUnitCategory] = useState<UnitCategory>('COUNT');
  const [decimalAllowed, setDecimalAllowed] = useState(false);
  const [decimalPlaces, setDecimalPlaces] = useState('0');

  // Unit conversion tester
  const [convProdId, setConvProdId] = useState('');
  const [convFromId, setConvFromId] = useState('');
  const [convToId, setConvToId] = useState('');
  const [convQty, setConvQty] = useState('5');
  const [convResult, setConvResult] = useState<{
    convertedQuantity: string;
    baseQuantity: string;
  } | null>(null);

  // Tax form fields
  const [taxType, setTaxType] = useState<TaxType>('GST');
  const [ratePercent, setRatePercent] = useState('18.00');
  const [cgstPercent, setCgstPercent] = useState('9.00');
  const [sgstPercent, setSgstPercent] = useState('9.00');
  const [igstPercent, setIgstPercent] = useState('18.00');
  const [cessPercent, setCessPercent] = useState('0.00');
  const [roundingMode, setRoundingMode] = useState<TaxRoundingMode>('HALF_UP');
  const [roundingScale, setRoundingScale] = useState('2');
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [effectiveTo, setEffectiveTo] = useState('');

  // Tax breakdown tester
  const [calcTaxId, setCalcTaxId] = useState('');
  const [calcUnitPrice, setCalcUnitPrice] = useState('1000.00');
  const [calcQty, setCalcQty] = useState('2');
  const [calcInclusive, setCalcInclusive] = useState(false);
  const [calcSupplyType, setCalcSupplyType] = useState<SupplyType>('INTRA_STATE');
  const [calcOutput, setCalcOutput] = useState<TaxCalculationBreakdownDto | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      if (mode === 'categories') {
        const [rows, bundle] = await Promise.all([
          api.listProductCategories(tenantId, { includeArchived }),
          api.getStandardObjectMetadata(tenantId, 'product_category').catch(() => null)
        ]);
        setCategories(rows);
        setMetaBundle(bundle);
        setSelectedId((prev) => prev || initialSelectedId || rows[0]?.id || '');
      } else if (mode === 'brands') {
        const [rows, bundle] = await Promise.all([
          api.listBrands(tenantId, { includeArchived }),
          api.getStandardObjectMetadata(tenantId, 'brand').catch(() => null)
        ]);
        setBrands(rows);
        setMetaBundle(bundle);
        setSelectedId((prev) => prev || initialSelectedId || rows[0]?.id || '');
      } else if (mode === 'units') {
        const [rows, prodRes] = await Promise.all([
          api.listUnits(tenantId, false),
          api.listProducts(tenantId, { limit: 100 }).catch(() => ({ items: [], total: 0 }))
        ]);
        setUnits(rows);
        setProductsForConv(prodRes.items);
        setSelectedId((prev) => prev || rows[0]?.id || '');
        setConvFromId((prev) => prev || rows[0]?.id || '');
        setConvToId((prev) => prev || rows[1]?.id || '');
        setConvProdId((prev) => prev || prodRes.items[0]?.id || '');
      } else {
        const [rows, bundle] = await Promise.all([
          api.listTaxRates(tenantId, false),
          api.getStandardObjectMetadata(tenantId, 'tax_rate').catch(() => null)
        ]);
        setTaxRates(rows);
        setMetaBundle(bundle);
        setSelectedId((prev) => prev || initialSelectedId || rows[0]?.id || '');
        setCalcTaxId((prev) => prev || rows[0]?.id || '');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load catalog master data.';
      if (isAccessDeniedMessage(msg)) {
        setBlockedError(msg);
      } else {
        onMessageRef.current(msg, 'error');
      }
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, mode, includeArchived, initialSelectedId]);

  useEffect(() => {
    setFormMode('none');
    setSelectedId(initialSelectedId ?? '');
    setShowDetail(Boolean(initialSelectedId));
    onDirtyRef.current?.(false);
  }, [mode, tenantId, initialSelectedId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const listRecords: ListRecord[] = useMemo(() => {
    if (mode === 'categories') {
      return categories.map((c) => ({
        id: c.id,
        name: `${c.code} — ${c.name}`,
        status: c.archived ? 'ARCHIVED' : c.active ? 'ACTIVE' : 'INACTIVE'
      }));
    }
    if (mode === 'brands') {
      return brands.map((b) => ({
        id: b.id,
        name: `${b.code} — ${b.name}${b.manufacturer ? ` (${b.manufacturer})` : ''}`,
        status: b.archived ? 'ARCHIVED' : b.active ? 'ACTIVE' : 'INACTIVE'
      }));
    }
    if (mode === 'units') {
      return units.map((u) => ({
        id: u.id,
        name: `${u.code} — ${u.name} [${u.unit_category}]`,
        status: u.active ? 'ACTIVE' : 'INACTIVE'
      }));
    }
    return taxRates.map((t) => ({
      id: t.id,
      name: `${t.tax_code} — ${t.name} (${t.rate_percent}%)`,
      status: `${t.tax_type} · ${t.active ? 'ACTIVE' : 'INACTIVE'}`
    }));
  }, [mode, categories, brands, units, taxRates]);

  const selectedCategory = categories.find((c) => c.id === selectedId) ?? null;
  const selectedBrand = brands.find((b) => b.id === selectedId) ?? null;
  const selectedUnit = units.find((u) => u.id === selectedId) ?? null;
  const selectedTax = taxRates.find((t) => t.id === selectedId) ?? null;

  function openCreate() {
    setFormMode('create');
    setCode('');
    setName('');
    setParentCatId('');
    setSortOrder('0');
    setManufacturer('');
    setDescription('');
    setActiveFlag(true);
    setScopeOrgId(selectedOrgId);
    setScopeBranchId(selectedBranchId);
    setRecordTypeId('');
    setCustomData({});
    setUnitCategory('COUNT');
    setDecimalAllowed(false);
    setDecimalPlaces('0');
    setTaxType('GST');
    setRatePercent('18.00');
    setCgstPercent('9.00');
    setSgstPercent('9.00');
    setIgstPercent('18.00');
    setCessPercent('0.00');
    setRoundingMode('HALF_UP');
    setRoundingScale('2');
    setEffectiveFrom(new Date().toISOString().slice(0, 10));
    setEffectiveTo('');
    onDirtyChange?.(true);
  }

  function openEdit() {
    if (mode === 'categories' && selectedCategory) {
      setFormMode('edit');
      setCode(selectedCategory.code);
      setName(selectedCategory.name);
      setParentCatId(selectedCategory.parent_category_id ?? '');
      setSortOrder(String(selectedCategory.sort_order));
      setDescription(selectedCategory.description);
      setActiveFlag(selectedCategory.active);
      setRecordTypeId(selectedCategory.record_type_id ?? '');
      setCustomData(selectedCategory.custom_data_json ?? {});
      onDirtyChange?.(true);
    } else if (mode === 'brands' && selectedBrand) {
      setFormMode('edit');
      setCode(selectedBrand.code);
      setName(selectedBrand.name);
      setManufacturer(selectedBrand.manufacturer);
      setDescription(selectedBrand.description);
      setActiveFlag(selectedBrand.active);
      setRecordTypeId(selectedBrand.record_type_id ?? '');
      setCustomData(selectedBrand.custom_data_json ?? {});
      onDirtyChange?.(true);
    } else if (mode === 'units' && selectedUnit) {
      setFormMode('edit');
      setCode(selectedUnit.code);
      setName(selectedUnit.name);
      setUnitCategory(selectedUnit.unit_category);
      setDecimalAllowed(selectedUnit.decimal_allowed);
      setDecimalPlaces(String(selectedUnit.decimal_places));
      setActiveFlag(selectedUnit.active);
      onDirtyChange?.(true);
    } else if (mode === 'tax' && selectedTax) {
      setFormMode('edit');
      setCode(selectedTax.tax_code);
      setName(selectedTax.name);
      setRoundingMode(selectedTax.rounding_mode);
      setRoundingScale(String(selectedTax.rounding_scale));
      setEffectiveTo(selectedTax.effective_to ?? '');
      setActiveFlag(selectedTax.active);
      onDirtyChange?.(true);
    }
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (mode === 'categories') {
        if (formMode === 'create') {
          const created = await api.createProductCategory(tenantId, {
            code: code.trim(),
            name: name.trim(),
            parentCategoryId: parentCatId || null,
            sortOrder: Number(sortOrder) || 0,
            description: description.trim(),
            active: activeFlag,
            organizationId: scopeOrgId || null,
            branchId: scopeBranchId || null,
            recordTypeId: recordTypeId || null,
            customData
          });
          setSelectedId(created.id);
          onMessage(`Category ${created.name} created.`, 'success');
        } else if (formMode === 'edit' && selectedCategory) {
          await api.updateProductCategory(tenantId, selectedCategory.id, {
            version: selectedCategory.version,
            code: code.trim(),
            name: name.trim(),
            parentCategoryId: parentCatId || null,
            sortOrder: Number(sortOrder) || 0,
            description: description.trim(),
            active: activeFlag,
            recordTypeId: recordTypeId || null,
            customData
          });
          onMessage(`Category ${name} updated.`, 'success');
        }
      } else if (mode === 'brands') {
        if (formMode === 'create') {
          const created = await api.createBrand(tenantId, {
            code: code.trim(),
            name: name.trim(),
            manufacturer: manufacturer.trim(),
            description: description.trim(),
            active: activeFlag,
            organizationId: scopeOrgId || null,
            branchId: scopeBranchId || null,
            recordTypeId: recordTypeId || null,
            customData
          });
          setSelectedId(created.id);
          onMessage(`Brand ${created.name} created.`, 'success');
        } else if (formMode === 'edit' && selectedBrand) {
          await api.updateBrand(tenantId, selectedBrand.id, {
            version: selectedBrand.version,
            code: code.trim(),
            name: name.trim(),
            manufacturer: manufacturer.trim(),
            description: description.trim(),
            active: activeFlag,
            recordTypeId: recordTypeId || null,
            customData
          });
          onMessage(`Brand ${name} updated.`, 'success');
        }
      } else if (mode === 'units') {
        if (formMode === 'create') {
          const created = await api.createUnit(tenantId, {
            code: code.trim(),
            name: name.trim(),
            unitCategory,
            decimalAllowed,
            decimalPlaces: decimalAllowed ? Number(decimalPlaces) || 0 : 0
          });
          setSelectedId(created.id);
          onMessage(`Unit ${created.code} created.`, 'success');
        } else if (formMode === 'edit' && selectedUnit) {
          await api.updateUnit(tenantId, selectedUnit.id, {
            version: selectedUnit.version,
            name: name.trim(),
            decimalAllowed,
            decimalPlaces: decimalAllowed ? Number(decimalPlaces) || 0 : 0,
            active: activeFlag
          });
          onMessage(`Unit ${selectedUnit.code} updated.`, 'success');
        }
      } else if (mode === 'tax') {
        if (formMode === 'create') {
          const created = await api.createTaxRate(tenantId, {
            taxCode: code.trim(),
            name: name.trim(),
            taxType,
            ratePercent: ratePercent.trim(),
            cgstPercent: cgstPercent.trim(),
            sgstPercent: sgstPercent.trim(),
            igstPercent: igstPercent.trim(),
            cessPercent: cessPercent.trim(),
            roundingMode,
            roundingScale: Number(roundingScale) || 2,
            effectiveFrom,
            effectiveTo: effectiveTo || null,
            organizationId: scopeOrgId || null,
            branchId: scopeBranchId || null,
            recordTypeId: recordTypeId || null,
            customData
          });
          setSelectedId(created.id);
          onMessage(`Tax rate ${created.tax_code} created.`, 'success');
        } else if (formMode === 'edit' && selectedTax) {
          await api.updateTaxRate(tenantId, selectedTax.id, {
            version: selectedTax.version,
            name: name.trim(),
            effectiveTo: effectiveTo || null,
            active: activeFlag,
            roundingMode,
            roundingScale: Number(roundingScale) || 2
          });
          onMessage(`Tax rate ${selectedTax.tax_code} updated.`, 'success');
        }
      }
      setFormMode('none');
      setShowDetail(true);
      onDirtyChange?.(false);
      await loadData();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save record.', 'error');
    }
  }

  async function handleArchiveRestore(archive: boolean) {
    try {
      if (mode === 'categories' && selectedCategory) {
        if (archive) await api.archiveProductCategory(tenantId, selectedCategory.id);
        else await api.restoreProductCategory(tenantId, selectedCategory.id);
      } else if (mode === 'brands' && selectedBrand) {
        if (archive) await api.archiveBrand(tenantId, selectedBrand.id);
        else await api.restoreBrand(tenantId, selectedBrand.id);
      }
      onMessage(archive ? 'Record archived.' : 'Record restored.', 'success');
      await loadData();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.', 'error');
    }
  }

  async function handleSeedDefaultUnits() {
    try {
      const seeded = await api.seedDefaultUnits(tenantId);
      onMessage(`Seeded/verified ${seeded.length} standard units of measure.`, 'success');
      await loadData();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to seed standard units.', 'error');
    }
  }

  async function handleConvertUnits(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.convertProductQuantity(tenantId, {
        productId: convProdId,
        fromUomId: convFromId,
        toUomId: convToId,
        quantity: convQty.trim()
      });
      setConvResult({ convertedQuantity: res.convertedQuantity, baseQuantity: res.baseQuantity });
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Conversion failed.', 'error');
    }
  }

  async function handleCalculateTax(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.calculateTax(tenantId, {
        taxRateId: calcTaxId,
        unitPrice: calcUnitPrice.trim(),
        quantity: calcQty.trim(),
        taxInclusive: calcInclusive,
        supplyType: calcSupplyType
      });
      setCalcOutput(res);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Tax calculation failed.', 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle={`Master Data (${mode})`} error={blockedError} />;
  }

  const titleLabel =
    mode === 'categories'
      ? 'Product Categories'
      : mode === 'brands'
        ? 'Brands'
        : mode === 'units'
          ? 'Units of Measure'
          : 'Tax Configuration (GST Engine)';

  const detailFields: Record<string, string> = {};
  const highlights: Array<{ label: string; value: string }> = [];

  if (mode === 'categories' && selectedCategory) {
    const parent = categories.find((c) => c.id === selectedCategory.parent_category_id);
    highlights.push(
      { label: 'Code', value: selectedCategory.code },
      {
        label: 'Status',
        value: selectedCategory.archived
          ? 'Archived'
          : selectedCategory.active
            ? 'Active'
            : 'Inactive'
      },
      { label: 'Parent Category', value: parent ? parent.name : 'Root' }
    );
    detailFields['Code'] = selectedCategory.code;
    detailFields['Name'] = selectedCategory.name;
    detailFields['Parent Category'] = parent ? `${parent.code} — ${parent.name}` : 'None (Root)';
    detailFields['Sort Order'] = String(selectedCategory.sort_order);
    detailFields['Description'] = selectedCategory.description || '—';
    detailFields['Version'] = String(selectedCategory.version);
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedCategory.custom_data_json);
  } else if (mode === 'brands' && selectedBrand) {
    highlights.push(
      { label: 'Code', value: selectedBrand.code },
      { label: 'Manufacturer', value: selectedBrand.manufacturer || '—' },
      {
        label: 'Status',
        value: selectedBrand.archived ? 'Archived' : selectedBrand.active ? 'Active' : 'Inactive'
      }
    );
    detailFields['Code'] = selectedBrand.code;
    detailFields['Name'] = selectedBrand.name;
    detailFields['Manufacturer'] = selectedBrand.manufacturer || '—';
    detailFields['Description'] = selectedBrand.description || '—';
    detailFields['Version'] = String(selectedBrand.version);
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedBrand.custom_data_json);
  } else if (mode === 'units' && selectedUnit) {
    highlights.push(
      { label: 'Unit Code', value: selectedUnit.code },
      { label: 'Category', value: selectedUnit.unit_category },
      {
        label: 'Decimal Precision',
        value: selectedUnit.decimal_allowed
          ? `${selectedUnit.decimal_places} decimals`
          : 'Integer only'
      }
    );
    detailFields['Code'] = selectedUnit.code;
    detailFields['Name'] = selectedUnit.name;
    detailFields['Category'] = selectedUnit.unit_category;
    detailFields['Decimals Allowed'] = selectedUnit.decimal_allowed ? 'Yes' : 'No';
    detailFields['Decimal Places'] = String(selectedUnit.decimal_places);
    detailFields['System Standard'] = selectedUnit.is_system ? 'Yes' : 'Custom';
    detailFields['Version'] = String(selectedUnit.version);
  } else if (mode === 'tax' && selectedTax) {
    highlights.push(
      { label: 'Tax Code', value: selectedTax.tax_code },
      { label: 'Classification', value: selectedTax.tax_type },
      { label: 'Total Rate', value: `${selectedTax.rate_percent}%` },
      {
        label: 'Rounding',
        value: `${selectedTax.rounding_mode} (scale ${selectedTax.rounding_scale})`
      }
    );
    detailFields['Tax Code'] = selectedTax.tax_code;
    detailFields['Name'] = selectedTax.name;
    detailFields['Tax Type'] = selectedTax.tax_type;
    detailFields['Rate (%)'] = `${selectedTax.rate_percent}%`;
    detailFields['CGST / SGST (%)'] = `${selectedTax.cgst_percent}% + ${selectedTax.sgst_percent}%`;
    detailFields['IGST (%)'] = `${selectedTax.igst_percent}%`;
    detailFields['Cess (%)'] = `${selectedTax.cess_percent}%`;
    detailFields['Effective Window'] =
      `${selectedTax.effective_from} → ${selectedTax.effective_to ?? 'Open-ended'}`;
    detailFields['Rounding Rule'] =
      `${selectedTax.rounding_mode} (scale ${selectedTax.rounding_scale})`;
    detailFields['Version'] = String(selectedTax.version);
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedTax.custom_data_json);
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {formMode === 'none' && !showDetail && (
        <section className="panel">
          <WorkspacePageHeader
            title={titleLabel}
            actions={
              <div className="actions">
                {(mode === 'categories' || mode === 'brands') && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={includeArchived}
                      onChange={(e) => setIncludeArchived(e.target.checked)}
                    />
                    Show Archived
                  </label>
                )}
                {mode === 'units' && (
                  <button type="button" onClick={handleSeedDefaultUnits}>
                    Seed Standard 8 Units
                  </button>
                )}
                <button type="button" className="primary" onClick={openCreate}>
                  + New{' '}
                  {mode === 'categories'
                    ? 'Category'
                    : mode === 'brands'
                      ? 'Brand'
                      : mode === 'units'
                        ? 'Unit'
                        : 'Tax Rate'}
                </button>
              </div>
            }
          />

          {mode === 'tax' && (
            <p className="note" style={{ marginTop: 10 }}>
              Exact fixed-point GST &amp; tax calculation engine (CGST/SGST vs IGST, Exempt vs
              Zero-Rated vs Nil-Rated vs Non-GST, inclusive &amp; exclusive pricing). Statutory GST
              return filing / e-Invoicing / e-Way Bill remain disabled outside accounting
              milestones.
            </p>
          )}
          <RecordList
            records={listRecords}
            showSelection={false}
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
              {formMode === 'create' ? 'Create New' : 'Edit'}{' '}
              {mode === 'categories'
                ? 'Category'
                : mode === 'brands'
                  ? 'Brand'
                  : mode === 'units'
                    ? 'Unit'
                    : 'Tax Rate'}
            </>
          }
        >
          <form onSubmit={handleSaveForm} style={{ display: 'grid', gap: 12 }}>
            <div style={formGridStyle}>
              <label>
                Code *
                <input
                  required
                  disabled={formMode === 'edit' && (mode === 'units' || mode === 'tax')}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={mode === 'tax' ? 'GST18' : mode === 'units' ? 'BOX' : 'BEV'}
                />
              </label>
              <label>
                Name *
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </label>

              {mode === 'categories' && (
                <>
                  <label>
                    Parent Category
                    <select value={parentCatId} onChange={(e) => setParentCatId(e.target.value)}>
                      <option value="">None (Top Level)</option>
                      {categories
                        .filter((c) => c.id !== selectedCategory?.id && !c.archived)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.code} — {c.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Sort Order
                    <input
                      type="number"
                      min={0}
                      value={sortOrder}
                      onChange={(e) => setSortOrder(e.target.value)}
                    />
                  </label>
                </>
              )}

              {mode === 'brands' && (
                <label>
                  Manufacturer
                  <input value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} />
                </label>
              )}

              {(mode === 'categories' || mode === 'brands') && (
                <label>
                  Description
                  <input value={description} onChange={(e) => setDescription(e.target.value)} />
                </label>
              )}

              {mode === 'units' && (
                <>
                  <label>
                    Unit Category
                    <select
                      disabled={formMode === 'edit'}
                      value={unitCategory}
                      onChange={(e) => setUnitCategory(e.target.value as UnitCategory)}
                    >
                      <option value="COUNT">COUNT</option>
                      <option value="WEIGHT">WEIGHT</option>
                      <option value="VOLUME">VOLUME</option>
                      <option value="LENGTH">LENGTH</option>
                      <option value="OTHER">OTHER</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={decimalAllowed}
                      onChange={(e) => setDecimalAllowed(e.target.checked)}
                    />
                    Allow Decimal Quantities
                  </label>
                  {decimalAllowed && (
                    <label>
                      Decimal Places (0–6)
                      <input
                        type="number"
                        min={0}
                        max={6}
                        value={decimalPlaces}
                        onChange={(e) => setDecimalPlaces(e.target.value)}
                      />
                    </label>
                  )}
                </>
              )}

              {mode === 'tax' && (
                <>
                  <label>
                    Tax Classification
                    <select
                      disabled={formMode === 'edit'}
                      value={taxType}
                      onChange={(e) => setTaxType(e.target.value as TaxType)}
                    >
                      <option value="GST">GST (Taxable Supply)</option>
                      <option value="EXEMPT">EXEMPT (Sec 2(47) CGST)</option>
                      <option value="ZERO_RATED">ZERO_RATED (IGST Sec 16 Exports/SEZ)</option>
                      <option value="NIL_RATED">NIL_RATED (0% Tariff Schedule)</option>
                      <option value="NON_GST">NON_GST (Out of GST Scope)</option>
                    </select>
                  </label>
                  {formMode === 'create' && (
                    <>
                      <label>
                        Total Rate (%)
                        <input
                          required
                          value={ratePercent}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRatePercent(val);
                            const num = Number(val);
                            if (Number.isFinite(num)) {
                              setIgstPercent(num.toFixed(2));
                              setCgstPercent((num / 2).toFixed(2));
                              setSgstPercent((num / 2).toFixed(2));
                            }
                          }}
                        />
                      </label>
                      <label>
                        CGST (%)
                        <input
                          value={cgstPercent}
                          onChange={(e) => setCgstPercent(e.target.value)}
                        />
                      </label>
                      <label>
                        SGST (%)
                        <input
                          value={sgstPercent}
                          onChange={(e) => setSgstPercent(e.target.value)}
                        />
                      </label>
                      <label>
                        IGST (%)
                        <input
                          value={igstPercent}
                          onChange={(e) => setIgstPercent(e.target.value)}
                        />
                      </label>
                      <label>
                        Cess (%)
                        <input
                          value={cessPercent}
                          onChange={(e) => setCessPercent(e.target.value)}
                        />
                      </label>
                      <label>
                        Effective From *
                        <input
                          type="date"
                          required
                          value={effectiveFrom}
                          onChange={(e) => setEffectiveFrom(e.target.value)}
                        />
                      </label>
                    </>
                  )}
                  <label>
                    Effective To
                    <input
                      type="date"
                      value={effectiveTo}
                      onChange={(e) => setEffectiveTo(e.target.value)}
                    />
                  </label>
                  <label>
                    Rounding Mode
                    <select
                      value={roundingMode}
                      onChange={(e) => setRoundingMode(e.target.value as TaxRoundingMode)}
                    >
                      <option value="HALF_UP">HALF_UP (Standard)</option>
                      <option value="HALF_EVEN">HALF_EVEN (Bankers)</option>
                      <option value="NEAREST_RUPEE">NEAREST_RUPEE (CGST Sec 170)</option>
                      <option value="CEILING">CEILING</option>
                      <option value="FLOOR">FLOOR</option>
                    </select>
                  </label>
                  <label>
                    Rounding Scale (0–4)
                    <input
                      type="number"
                      min={0}
                      max={4}
                      value={roundingScale}
                      onChange={(e) => setRoundingScale(e.target.value)}
                    />
                  </label>
                </>
              )}

              {formMode === 'create' && mode !== 'units' && (
                <ScopeSelectors
                  orgs={orgs}
                  branches={branches}
                  organizationId={scopeOrgId}
                  branchId={scopeBranchId}
                  onOrganizationChange={setScopeOrgId}
                  onBranchChange={setScopeBranchId}
                />
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={activeFlag}
                  onChange={(e) => setActiveFlag(e.target.checked)}
                />
                Active
              </label>
            </div>

            {mode !== 'units' && (
              <StandardCustomFieldsEditor
                bundle={metaBundle}
                recordTypeId={recordTypeId}
                onRecordTypeChange={
                  formMode === 'create' || mode !== 'tax' ? setRecordTypeId : undefined
                }
                customData={customData}
                onCustomDataChange={setCustomData}
              />
            )}

            <div className="actions sv-form-actions">
              <button type="submit" className="primary">
                Save{' '}
                {mode === 'categories'
                  ? 'Category'
                  : mode === 'brands'
                    ? 'Brand'
                    : mode === 'units'
                      ? 'Unit'
                      : 'Tax Rate'}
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
            ← Back to Master records
          </button>
          {Object.keys(detailFields).length > 0 ? (
            <RecordDetail
              title={
                selectedCategory?.name ||
                selectedBrand?.name ||
                selectedUnit?.name ||
                selectedTax?.name ||
                'Record Details'
              }
              highlights={highlights}
              fields={detailFields}
              actions={
                <div className="actions">
                  <button type="button" onClick={openEdit}>
                    Edit
                  </button>
                  {mode === 'categories' && selectedCategory && (
                    <button
                      type="button"
                      onClick={() => handleArchiveRestore(!selectedCategory.archived)}
                    >
                      {selectedCategory.archived ? 'Restore' : 'Archive'}
                    </button>
                  )}
                  {mode === 'brands' && selectedBrand && (
                    <button
                      type="button"
                      onClick={() => handleArchiveRestore(!selectedBrand.archived)}
                    >
                      {selectedBrand.archived ? 'Restore' : 'Archive'}
                    </button>
                  )}
                </div>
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

      {formMode === 'none' && !showDetail && mode === 'units' && (
        <section className="panel">
          <p className="eyebrow">DECIMAL UOM CONVERSION VERIFIER</p>
          <h3>Product Quantity Converter</h3>
          <form onSubmit={handleConvertUnits} style={formGridStyle}>
            <label>
              Product *
              <select required value={convProdId} onChange={(e) => setConvProdId(e.target.value)}>
                <option value="">Select product…</option>
                {productsForConv.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.product_code} — {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From Unit *
              <select required value={convFromId} onChange={(e) => setConvFromId(e.target.value)}>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({u.name})
                  </option>
                ))}
              </select>
            </label>
            <label>
              To Unit *
              <select required value={convToId} onChange={(e) => setConvToId(e.target.value)}>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({u.name})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quantity *
              <input required value={convQty} onChange={(e) => setConvQty(e.target.value)} />
            </label>
            <div style={{ alignSelf: 'end' }}>
              <button type="submit" className="primary">
                Convert Quantity
              </button>
            </div>
          </form>
          {convResult && (
            <p className="message" style={{ marginTop: 12 }}>
              Converted Result: <strong>{convResult.convertedQuantity}</strong> (Base UOM
              equivalent: <strong>{convResult.baseQuantity}</strong>)
            </p>
          )}
        </section>
      )}

      {formMode === 'none' && !showDetail && mode === 'tax' && (
        <section className="panel">
          <p className="eyebrow">EXACT DECIMAL TAX PREVIEW</p>
          <h3>GST Tax Calculation Simulator</h3>
          <form onSubmit={handleCalculateTax} style={formGridStyle}>
            <label>
              Tax Rate *
              <select required value={calcTaxId} onChange={(e) => setCalcTaxId(e.target.value)}>
                <option value="">Select tax rule…</option>
                {taxRates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.tax_code} — {t.name} ({t.rate_percent}%)
                  </option>
                ))}
              </select>
            </label>
            <label>
              Unit Price *
              <input
                required
                value={calcUnitPrice}
                onChange={(e) => setCalcUnitPrice(e.target.value)}
              />
            </label>
            <label>
              Quantity *
              <input required value={calcQty} onChange={(e) => setCalcQty(e.target.value)} />
            </label>
            <label>
              Supply Type
              <select
                value={calcSupplyType}
                onChange={(e) => setCalcSupplyType(e.target.value as SupplyType)}
              >
                <option value="INTRA_STATE">Intra-State (CGST + SGST)</option>
                <option value="INTER_STATE">Inter-State (IGST)</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 22 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={calcInclusive}
                onChange={(e) => setCalcInclusive(e.target.checked)}
              />
              Price is Tax-Inclusive
            </label>
            <div style={{ alignSelf: 'end' }}>
              <button type="submit" className="primary">
                Calculate Breakdown
              </button>
            </div>
          </form>
          {calcOutput && (
            <div className="rdms-highlights" style={{ marginTop: 12 }}>
              <div className="rdms-highlight-item">
                <small>Taxable Value</small>
                <strong>{calcOutput.taxable_amount}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>CGST ({calcOutput.cgst_percent}%)</small>
                <strong>{calcOutput.cgst_amount}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>SGST ({calcOutput.sgst_percent}%)</small>
                <strong>{calcOutput.sgst_amount}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>IGST ({calcOutput.igst_percent}%)</small>
                <strong>{calcOutput.igst_amount}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>Total Tax</small>
                <strong>{calcOutput.total_tax_amount}</strong>
              </div>
              <div className="rdms-highlight-item">
                <small>Gross Invoice Total</small>
                <strong>{calcOutput.gross_amount}</strong>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
