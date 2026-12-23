import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BarcodeType,
  BranchDto,
  BrandDto,
  DynamicObjectRuntimeBundleDto,
  InventoryBalanceDto,
  OrganizationDto,
  ProductCategoryDto,
  ProductDto,
  ProductType,
  StockAlertStatus,
  TaxRateDto,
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
  StandardCustomFieldsEditor
} from './masterDataShared.js';
import { ProductSupplierLookup } from './ProductSupplierLookup.js';
import './product-master.css';

export function ProductMasterPanel({
  api,
  tenantId,
  orgs,
  selectedOrgId,
  initialSelectedId,
  initialCreate = false,
  onImport,
  importRevision = 0,
  inventoryEntitled,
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
  initialCreate?: boolean;
  onImport?: () => void;
  importRevision?: number;
  inventoryEntitled: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onMessage: (text: string, type: 'success' | 'error') => void;
}) {
  const [loading, setLoading] = useState(true);
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  useEffect(() => {
    if (initialCreate) onDirtyRef.current?.(true);
  }, [initialCreate]);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const pageLimit = 25;

  const [searchFilter, setSearchFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<'' | ProductType>('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [barcodeLookup, setBarcodeLookup] = useState('');

  const [categories, setCategories] = useState<ProductCategoryDto[]>([]);
  const [brands, setBrands] = useState<BrandDto[]>([]);
  const [units, setUnits] = useState<UnitOfMeasureDto[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRateDto[]>([]);
  const [metaBundle, setMetaBundle] = useState<DynamicObjectRuntimeBundleDto | null>(null);

  const [selectedId, setSelectedId] = useState<string>(initialSelectedId ?? '');
  const [selectedDetail, setSelectedDetail] = useState<ProductDto | null>(null);
  const [stockSummary, setStockSummary] = useState<{
    total_available_qty: string;
    total_on_hand_qty: string;
    total_reserved_qty: string;
    total_in_transit_qty: string;
    total_valuation: string | null;
    stock_status: StockAlertStatus;
    alternate_equivalents: Array<{
      uom_id: string;
      uom_code: string;
      converted_available_qty: string;
    }>;
    by_warehouse: InventoryBalanceDto[];
  } | null>(null);
  const [showDetail, setShowDetail] = useState(Boolean(initialSelectedId));
  const [formMode, setFormMode] = useState<'none' | 'create' | 'edit' | 'clone'>(
    initialCreate ? 'create' : 'none'
  );

  // Product form fields
  const [productCode, setProductCode] = useState('');
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [primaryBarcode, setPrimaryBarcode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [hsnSacCode, setHsnSacCode] = useState('');
  const [productType, setProductType] = useState<ProductType>('GOODS');
  const [baseUomId, setBaseUomId] = useState('');
  const [defaultSalesUomId, setDefaultSalesUomId] = useState('');
  const [defaultPurchaseUomId, setDefaultPurchaseUomId] = useState('');
  const [taxRateId, setTaxRateId] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [purchasePrice, setPurchasePrice] = useState('0.00');
  const [sellingPrice, setSellingPrice] = useState('0.00');
  const [mrp, setMrp] = useState('0.00');
  const [minSellingPrice, setMinSellingPrice] = useState('');
  const [batchTracking, setBatchTracking] = useState(false);
  const [expiryTracking, setExpiryTracking] = useState(false);
  const [serialTracking, setSerialTracking] = useState(false);
  const [minStockLevel, setMinStockLevel] = useState('0');
  const [maxStockLevel, setMaxStockLevel] = useState('');
  const [reorderLevel, setReorderLevel] = useState('0');
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [activeFlag, setActiveFlag] = useState(true);
  const [scopeOrgId, setScopeOrgId] = useState(
    selectedOrgId || orgs.find((o) => o.active)?.id || ''
  );
  const [supplierId, setSupplierId] = useState('');
  const [supplierTouched, setSupplierTouched] = useState(false);
  const [schemeValue, setSchemeValue] = useState('');
  const [schemeTouched, setSchemeTouched] = useState(false);
  const [detailSupplierName, setDetailSupplierName] = useState('');
  useEffect(() => {
    setDetailSupplierName('');
    if (!selectedDetail?.primary_supplier_id) return;
    let live = true;
    void api
      .getSupplier(tenantId, selectedDetail.primary_supplier_id)
      .then((s) => {
        if (live) setDetailSupplierName(s.name);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, tenantId, selectedDetail?.primary_supplier_id]);
  const [recordTypeId, setRecordTypeId] = useState('');
  const [customData, setCustomData] = useState<Record<string, unknown>>({});

  // Clone fields
  const [cloneCode, setCloneCode] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [cloneBarcode, setCloneBarcode] = useState('');

  // Alternate UOM / Barcode editors inside Related tab
  const [altUomId, setAltUomId] = useState('');
  const [altFactor, setAltFactor] = useState('12');
  const [newBarcode, setNewBarcode] = useState('');
  const [newBarcodeType, setNewBarcodeType] = useState<BarcodeType>('CODE128');
  const [newBarcodeUomId, setNewBarcodeUomId] = useState('');

  const loadReferenceData = useCallback(async () => {
    const [cats, brs, uoms, taxes, bundle] = await Promise.all([
      api.listProductCategories(tenantId, { activeOnly: true }).catch(() => []),
      api.listBrands(tenantId, { activeOnly: true }).catch(() => []),
      api.listUnits(tenantId, true).catch(() => []),
      api.listTaxRates(tenantId, true).catch(() => []),
      api.getStandardObjectMetadata(tenantId, 'product').catch(() => null)
    ]);
    setCategories(cats);
    setBrands(brs);
    setUnits(uoms);
    setTaxRates(taxes);
    setMetaBundle(bundle);
  }, [api, tenantId]);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setBlockedError(null);
    try {
      const res = await api.listProducts(tenantId, {
        search: searchFilter.trim() || undefined,
        categoryId: categoryFilter || undefined,
        brandId: brandFilter || undefined,
        productType: typeFilter || undefined,
        includeArchived,
        limit: pageLimit,
        offset
      });
      setProducts(res.items);
      setTotal(res.total);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load products.';
      if (isAccessDeniedMessage(msg)) setBlockedError(msg);
      else onMessageRef.current(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [
    api,
    tenantId,
    searchFilter,
    categoryFilter,
    brandFilter,
    typeFilter,
    includeArchived,
    offset
  ]);

  const detailRequest = useRef(0);
  const loadSelectedProduct = useCallback(async () => {
    const request = ++detailRequest.current;
    if (!selectedId) {
      setSelectedDetail(null);
      setStockSummary(null);
      return;
    }
    try {
      const [detail, stock] = await Promise.all([
        api.getProduct(tenantId, selectedId),
        inventoryEntitled
          ? api.getProductStockSummary(tenantId, selectedId).catch(() => null)
          : Promise.resolve(null)
      ]);
      if (request !== detailRequest.current) return;
      setSelectedDetail(detail);
      setStockSummary(stock);
    } catch {
      if (request !== detailRequest.current) return;
      setSelectedDetail(null);
      setStockSummary(null);
    }
  }, [api, tenantId, selectedId, inventoryEntitled]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData, importRevision]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts, importRevision]);

  useEffect(() => {
    void loadSelectedProduct();
  }, [loadSelectedProduct]);

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
      setShowDetail(true);
    }
  }, [initialSelectedId]);

  const listRecords: ListRecord[] = useMemo(
    () =>
      products.map((p) => ({
        id: p.id,
        name: `${p.product_code} — ${p.name}${p.base_uom_code ? ` (${p.base_uom_code})` : ''}`,
        status: p.archived ? 'ARCHIVED' : p.active ? 'ACTIVE' : 'INACTIVE',
        values: {
          category: p.category_name ?? '—',
          brand: p.brand_name ?? '—',
          price: p.selling_price == null ? '—' : `₹${p.selling_price}`
        }
      })),
    [products]
  );

  function openCreateForm() {
    setFormMode('create');
    setProductCode('');
    setName('');
    setSku('');
    setPrimaryBarcode('');
    setCategoryId('');
    setSubcategoryId('');
    setBrandId('');
    setManufacturer('');
    setHsnSacCode('');
    setProductType('GOODS');
    setBaseUomId(units[0]?.id ?? '');
    setDefaultSalesUomId('');
    setDefaultPurchaseUomId('');
    setTaxRateId('');
    setTaxInclusive(false);
    setPurchasePrice('0.00');
    setSellingPrice('0.00');
    setMrp('0.00');
    setMinSellingPrice('');
    setBatchTracking(false);
    setExpiryTracking(false);
    setSerialTracking(false);
    setMinStockLevel('0');
    setMaxStockLevel('');
    setReorderLevel('0');
    setImageUrl('');
    setDescription('');
    setActiveFlag(true);
    setScopeOrgId(selectedOrgId || orgs.find((o) => o.active)?.id || '');
    setSupplierId('');
    setSupplierTouched(false);
    setSchemeValue('');
    setSchemeTouched(false);
    setRecordTypeId('');
    setCustomData({});
    onDirtyChange?.(true);
  }

  function openEditForm() {
    if (!selectedDetail) return;
    setFormMode('edit');
    setProductCode(selectedDetail.product_code);
    setName(selectedDetail.name);
    setSku(selectedDetail.sku ?? '');
    setPrimaryBarcode(selectedDetail.primary_barcode ?? '');
    setCategoryId(selectedDetail.category_id ?? '');
    setSubcategoryId(selectedDetail.subcategory_id ?? '');
    setBrandId(selectedDetail.brand_id ?? '');
    setManufacturer(selectedDetail.manufacturer);
    setScopeOrgId(selectedDetail.organization_id ?? '');
    setSupplierId(selectedDetail.primary_supplier_id ?? '');
    setSupplierTouched(false);
    setSchemeValue(selectedDetail.product_scheme_value ?? '');
    setSchemeTouched(false);
    setHsnSacCode(selectedDetail.hsn_sac_code ?? '');
    setProductType(selectedDetail.product_type);
    setBaseUomId(selectedDetail.base_uom_id);
    setDefaultSalesUomId(selectedDetail.default_sales_uom_id ?? '');
    setDefaultPurchaseUomId(selectedDetail.default_purchase_uom_id ?? '');
    setTaxRateId(selectedDetail.tax_rate_id ?? '');
    setTaxInclusive(selectedDetail.tax_inclusive);
    setPurchasePrice(selectedDetail.purchase_price ?? '0.00');
    setSellingPrice(selectedDetail.selling_price ?? '0.00');
    setMrp(selectedDetail.mrp ?? '0.00');
    setMinSellingPrice(selectedDetail.min_selling_price ?? '');
    setBatchTracking(selectedDetail.batch_tracking);
    setExpiryTracking(selectedDetail.expiry_tracking);
    setSerialTracking(selectedDetail.serial_tracking);
    setMinStockLevel(selectedDetail.min_stock_level);
    setMaxStockLevel(selectedDetail.max_stock_level ?? '');
    setReorderLevel(selectedDetail.reorder_level);
    setImageUrl(selectedDetail.image_url ?? '');
    setDescription(selectedDetail.description);
    setActiveFlag(selectedDetail.active);
    setRecordTypeId(selectedDetail.record_type_id ?? '');
    setCustomData(selectedDetail.custom_data_json ?? {});
    onDirtyChange?.(true);
  }

  function openCloneForm() {
    if (!selectedDetail) return;
    setFormMode('clone');
    setCloneCode(`${selectedDetail.product_code}-COPY`);
    setCloneName(`${selectedDetail.name} (Copy)`);
    setCloneBarcode('');
    onDirtyChange?.(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (formMode === 'clone' && selectedDetail) {
        const cloned = await api.cloneProduct(tenantId, selectedDetail.id, {
          newProductCode: cloneCode.trim(),
          newName: cloneName.trim(),
          newPrimaryBarcode: cloneBarcode.trim() || null
        });
        setSelectedId(cloned.id);
        onMessage(`Cloned product as ${cloned.product_code}.`, 'success');
      } else if (formMode === 'create') {
        const created = await api.createProduct(tenantId, {
          productCode: productCode.trim(),
          name: name.trim(),
          sku: sku.trim() || null,
          primaryBarcode: primaryBarcode.trim() || null,
          categoryId: categoryId || null,
          subcategoryId: subcategoryId || null,
          brandId: brandId || null,
          manufacturer: manufacturer.trim(),
          ...(supplierTouched ? { primarySupplierId: supplierId || null } : {}),
          ...(schemeTouched ? { productSchemeValue: schemeValue.trim() } : {}),
          hsnSacCode: hsnSacCode.trim() || null,
          productType,
          baseUomId,
          defaultSalesUomId: defaultSalesUomId || null,
          defaultPurchaseUomId: defaultPurchaseUomId || null,
          taxRateId: taxRateId || null,
          taxInclusive,
          purchasePrice: purchasePrice.trim(),
          sellingPrice: sellingPrice.trim(),
          mrp: mrp.trim(),
          minSellingPrice: minSellingPrice.trim() || null,
          batchTracking,
          expiryTracking,
          serialTracking,
          minStockLevel: minStockLevel.trim() || '0',
          maxStockLevel: maxStockLevel.trim() || null,
          reorderLevel: reorderLevel.trim() || '0',
          imageUrl: imageUrl.trim() || null,
          description: description.trim(),
          organizationId: scopeOrgId || null,
          branchId: null,
          recordTypeId: recordTypeId || null,
          customData
        });
        setSelectedId(created.id);
        onMessage(`Product ${created.product_code} created.`, 'success');
      } else if (formMode === 'edit' && selectedDetail) {
        await api.updateProduct(tenantId, selectedDetail.id, {
          version: selectedDetail.version,
          productCode: productCode.trim(),
          name: name.trim(),
          sku: sku.trim() || null,
          primaryBarcode: primaryBarcode.trim() || null,
          categoryId: categoryId || null,
          subcategoryId: subcategoryId || null,
          brandId: brandId || null,
          manufacturer: manufacturer.trim(),
          ...(supplierTouched ? { primarySupplierId: supplierId || null } : {}),
          ...(schemeTouched ? { productSchemeValue: schemeValue.trim() } : {}),
          hsnSacCode: hsnSacCode.trim() || null,
          productType,
          defaultSalesUomId: defaultSalesUomId || null,
          defaultPurchaseUomId: defaultPurchaseUomId || null,
          taxRateId: taxRateId || null,
          taxInclusive,
          purchasePrice: purchasePrice.trim(),
          sellingPrice: sellingPrice.trim(),
          mrp: mrp.trim(),
          minSellingPrice: minSellingPrice.trim() || null,
          batchTracking,
          expiryTracking,
          serialTracking,
          minStockLevel: minStockLevel.trim() || '0',
          maxStockLevel: maxStockLevel.trim() || null,
          reorderLevel: reorderLevel.trim() || '0',
          imageUrl: imageUrl.trim() || null,
          description: description.trim(),
          active: activeFlag,
          recordTypeId: recordTypeId || null,
          customData
        });
        onMessage(`Product ${productCode} updated.`, 'success');
      }
      setFormMode('none');
      setShowDetail(true);
      onDirtyChange?.(false);
      await loadProducts();
      if (formMode === 'edit') await loadSelectedProduct();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save product.', 'error');
    }
  }

  async function handleBarcodeSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!barcodeLookup.trim()) return;
    try {
      const found = await api.lookupProductByBarcode(tenantId, barcodeLookup.trim());
      setSelectedId(found.id);
      setShowDetail(true);
      onMessage(`Matched barcode ${barcodeLookup.trim()} -> ${found.product_code}`, 'success');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Barcode not found.', 'error');
    }
  }

  async function handleAddAlternateUom(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail || !altUomId) return;
    try {
      const existingAlts = (selectedDetail.product_uoms ?? [])
        .filter((u) => !u.is_base && u.uom_id !== altUomId)
        .map((u) => ({
          uomId: u.uom_id,
          conversionFactor: u.conversion_factor,
          salesAllowed: u.sales_allowed,
          purchaseAllowed: u.purchase_allowed
        }));
      await api.replaceProductUoms(tenantId, selectedDetail.id, [
        ...existingAlts,
        {
          uomId: altUomId,
          conversionFactor: altFactor.trim(),
          salesAllowed: true,
          purchaseAllowed: true
        }
      ]);
      onMessage('Alternate unit conversion saved.', 'success');
      await loadSelectedProduct();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save unit conversion.', 'error');
    }
  }

  async function handleRemoveAlternateUom(uomIdToRemove: string) {
    if (!selectedDetail) return;
    try {
      const next = (selectedDetail.product_uoms ?? [])
        .filter((u) => !u.is_base && u.uom_id !== uomIdToRemove)
        .map((u) => ({
          uomId: u.uom_id,
          conversionFactor: u.conversion_factor,
          salesAllowed: u.sales_allowed,
          purchaseAllowed: u.purchase_allowed
        }));
      await api.replaceProductUoms(tenantId, selectedDetail.id, next);
      onMessage('Alternate unit removed.', 'success');
      await loadSelectedProduct();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to remove alternate unit.', 'error');
    }
  }

  async function handleAddExtraBarcode(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail || !newBarcode.trim()) return;
    try {
      const existing = (selectedDetail.barcodes ?? []).map((b) => ({
        barcode: b.barcode,
        uomId: b.uom_id,
        barcodeType: b.barcode_type,
        isPrimary: b.is_primary
      }));
      await api.replaceProductBarcodes(tenantId, selectedDetail.id, [
        ...existing,
        {
          barcode: newBarcode.trim(),
          uomId: newBarcodeUomId || null,
          barcodeType: newBarcodeType,
          isPrimary: existing.length === 0
        }
      ]);
      setNewBarcode('');
      onMessage('Barcode added.', 'success');
      await loadSelectedProduct();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to add barcode.', 'error');
    }
  }

  async function handleArchiveOrRestore(archive: boolean) {
    if (!selectedDetail) return;
    try {
      if (archive) await api.archiveProduct(tenantId, selectedDetail.id);
      else await api.restoreProduct(tenantId, selectedDetail.id);
      onMessage(archive ? 'Product archived.' : 'Product restored.', 'success');
      await loadProducts();
      await loadSelectedProduct();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.', 'error');
    }
  }

  if (blockedError) {
    return <AccessBlockedNotice moduleTitle="Product Master" error={blockedError} />;
  }

  const rootCategories = categories.filter((c) => !c.parent_category_id);
  const subCategories = categories.filter((c) => c.parent_category_id === categoryId);

  const detailFields: Record<string, string> = {};
  if (selectedDetail) {
    detailFields['Product Code'] = selectedDetail.product_code;
    detailFields['SKU'] = selectedDetail.sku || '—';
    detailFields['Primary Barcode'] = selectedDetail.primary_barcode || '—';
    detailFields['Product Type'] = selectedDetail.product_type;
    detailFields['Category / Subcategory'] = `${selectedDetail.category_name || '—'}${
      selectedDetail.subcategory_name ? ` / ${selectedDetail.subcategory_name}` : ''
    }`;
    detailFields['Brand & Manufacturer'] = `${selectedDetail.brand_name || '—'}${
      selectedDetail.manufacturer ? ` (${selectedDetail.manufacturer})` : ''
    }`;
    detailFields['Primary Supplier'] =
      detailSupplierName || (selectedDetail.primary_supplier_id ? 'Unavailable' : '—');
    detailFields['Product Scheme Value'] = selectedDetail.product_scheme_value || '—';
    detailFields['HSN / SAC Code'] = selectedDetail.hsn_sac_code || '—';
    detailFields['Base UOM'] = selectedDetail.base_uom_code || selectedDetail.base_uom_id;
    detailFields['Tax Rate'] = selectedDetail.tax_rate_name || '—';
    detailFields['Tax Inclusive Pricing'] = selectedDetail.tax_inclusive ? 'Yes' : 'No';
    detailFields['Purchase Price'] = selectedDetail.purchase_price ?? '—';
    detailFields['Selling Price'] = selectedDetail.selling_price ?? '—';
    detailFields['MRP'] = selectedDetail.mrp ?? '—';
    detailFields['Min Selling Price Floor'] = selectedDetail.min_selling_price ?? '—';
    detailFields['Tracking Rules'] =
      [
        selectedDetail.batch_tracking ? 'Batch' : '',
        selectedDetail.expiry_tracking ? 'Expiry' : '',
        selectedDetail.serial_tracking ? 'Serial No' : ''
      ]
        .filter(Boolean)
        .join(', ') || 'None';
    detailFields['Min / Reorder / Max Levels'] =
      `${selectedDetail.min_stock_level} / ${selectedDetail.reorder_level} / ${
        selectedDetail.max_stock_level ?? '∞'
      } `;
    detailFields['Description'] = selectedDetail.description || '—';
    appendCustomFieldsToRecordDetail(detailFields, metaBundle, selectedDetail.custom_data_json);
  }

  return (
    <div className="client-product-master" style={{ display: 'grid', gap: 16 }}>
      {formMode === 'none' && !showDetail && (
        <section className="panel">
          <WorkspacePageHeader
            title="Products"
            description="Manage catalog, prices and inventory."
            actions={
              <>
                <button type="button" className="primary" onClick={openCreateForm}>
                  + New Product
                </button>
                {onImport && (
                  <button type="button" onClick={onImport}>
                    Import CSV
                  </button>
                )}
              </>
            }
          />

          <div className="sv-filter-grid">
            <label>
              Search products
              <input
                placeholder="Search products…"
                value={searchFilter}
                onChange={(e) => {
                  setSearchFilter(e.target.value);
                  setOffset(0);
                }}
              />
            </label>
            <label>
              Category
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setOffset(0);
                }}
              >
                <option value="">All Categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Brand
              <select
                value={brandFilter}
                onChange={(e) => {
                  setBrandFilter(e.target.value);
                  setOffset(0);
                }}
              >
                <option value="">All Brands</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Type
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value as '' | ProductType);
                  setOffset(0);
                }}
              >
                <option value="">Goods &amp; Services</option>
                <option value="GOODS">GOODS</option>
                <option value="SERVICE">SERVICE</option>
              </select>
            </label>
            <form onSubmit={handleBarcodeSearch} className="sv-inline-search">
              <label style={{ flex: 1 }}>
                Exact barcode
                <input
                  placeholder="890..."
                  value={barcodeLookup}
                  onChange={(e) => setBarcodeLookup(e.target.value)}
                />
              </label>
              <button type="submit">Find</button>
            </form>
            <label className="sv-check-filter">
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={includeArchived}
                onChange={(e) => {
                  setIncludeArchived(e.target.checked);
                  setOffset(0);
                }}
              />
              Show Archived
            </label>
          </div>
          <RecordList
            records={listRecords}
            columns={[
              { key: 'category', label: 'Category' },
              { key: 'brand', label: 'Brand' },
              { key: 'price', label: 'Selling Price' }
            ]}
            paginate={false}
            searchable={false}
            showFilters={false}
            showSelection={false}
            loading={loading}
            onOpen={(rec) => {
              setSelectedId(rec.id);
              setShowDetail(true);
              setFormMode('none');
              onDirtyChange?.(false);
            }}
          />
          <div className="actions sv-list-pagination">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - pageLimit))}
            >
              Previous page
            </button>
            <span className="rdms-muted">
              {products.length === 0
                ? `0 of ${total} products`
                : `${offset + 1}–${offset + products.length} of ${total} products`}
            </span>
            <button
              type="button"
              disabled={offset + pageLimit >= total}
              onClick={() => setOffset((o) => o + pageLimit)}
            >
              Next page
            </button>
          </div>
        </section>
      )}

      {formMode !== 'none' && (
        <RecordFormLayout
          label="Product Form"
          title={
            formMode === 'create'
              ? 'New Product'
              : formMode === 'clone'
                ? `Clone Product: ${selectedDetail?.product_code}`
                : `Edit Product: ${selectedDetail?.product_code}`
          }
          description={undefined}
        >
          <form onSubmit={handleSaveProduct} className="product-master-form">
            {formMode === 'clone' ? (
              <div style={formGridStyle}>
                <label>
                  New Product Code *
                  <input
                    required
                    value={cloneCode}
                    onChange={(e) => setCloneCode(e.target.value)}
                  />
                </label>
                <label>
                  New Product Name *
                  <input
                    required
                    value={cloneName}
                    onChange={(e) => setCloneName(e.target.value)}
                  />
                </label>
                <label>
                  New Primary Barcode
                  <input value={cloneBarcode} onChange={(e) => setCloneBarcode(e.target.value)} />
                </label>
              </div>
            ) : (
              <>
                <div className="product-form-grid">
                  <label>
                    Product Code *
                    <input
                      required
                      value={productCode}
                      onChange={(e) => setProductCode(e.target.value)}
                    />
                  </label>
                  <label>
                    Product Name *
                    <input required value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    SKU
                    <input value={sku} onChange={(e) => setSku(e.target.value)} />
                  </label>
                  <label>
                    Primary Barcode
                    <input
                      value={primaryBarcode}
                      onChange={(e) => setPrimaryBarcode(e.target.value)}
                    />
                  </label>
                  <label>
                    Product Type
                    <select
                      value={productType}
                      onChange={(e) => setProductType(e.target.value as ProductType)}
                    >
                      <option value="GOODS">GOODS</option>
                      <option value="SERVICE">SERVICE</option>
                    </select>
                  </label>
                  <label>
                    Base UOM *
                    <select
                      required
                      disabled={formMode === 'edit'}
                      value={baseUomId}
                      onChange={(e) => setBaseUomId(e.target.value)}
                    >
                      <option value="">Select unit…</option>
                      {units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.code} — {u.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Default Sales UOM
                    <select
                      value={defaultSalesUomId}
                      onChange={(e) => setDefaultSalesUomId(e.target.value)}
                    >
                      <option value="">Same as Base UOM</option>
                      {units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.code} — {u.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Default Purchase UOM
                    <select
                      value={defaultPurchaseUomId}
                      onChange={(e) => setDefaultPurchaseUomId(e.target.value)}
                    >
                      <option value="">Same as Base UOM</option>
                      {units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.code} — {u.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <h3>Classification & supplier</h3>
                <div className="product-form-grid">
                  <label>
                    Category
                    <select
                      value={categoryId}
                      onChange={(e) => {
                        setCategoryId(e.target.value);
                        setSubcategoryId('');
                      }}
                    >
                      <option value="">Uncategorized</option>
                      {rootCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Subcategory
                    <select
                      value={subcategoryId}
                      onChange={(e) => setSubcategoryId(e.target.value)}
                    >
                      <option value="">None</option>
                      {subCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Brand
                    <select value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                      <option value="">No Brand</option>
                      {brands.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Manufacturer
                    <input value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} />
                  </label>
                  <ProductSupplierLookup
                    api={api}
                    tenantId={tenantId}
                    organizationId={scopeOrgId}
                    branchId={formMode === 'edit' ? selectedDetail?.branch_id : null}
                    value={supplierId}
                    onChange={(id) => {
                      setSupplierId(id);
                      setSupplierTouched(true);
                    }}
                  />
                  {formMode === 'create' && (
                    <label>
                      Organization
                      <select
                        required
                        value={scopeOrgId}
                        onChange={(e) => {
                          setScopeOrgId(e.target.value);
                          setSupplierId('');
                          setSupplierTouched(true);
                        }}
                      >
                        <option value="">Select organization</option>
                        {orgs
                          .filter((o) => o.active)
                          .map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <label>
                    HSN / SAC Code
                    <input
                      value={hsnSacCode}
                      onChange={(e) => setHsnSacCode(e.target.value)}
                      placeholder="e.g. 2201"
                    />
                  </label>
                  <label>
                    GST Tax Rule
                    <select value={taxRateId} onChange={(e) => setTaxRateId(e.target.value)}>
                      <option value="">Unassigned</option>
                      {taxRates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.tax_code} — {t.name} ({t.rate_percent}%)
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <h3>Pricing</h3>
                <div className="product-form-grid">
                  <label>
                    Purchase Price
                    <input
                      value={purchasePrice}
                      onChange={(e) => setPurchasePrice(e.target.value)}
                    />
                  </label>
                  <label>
                    Selling Price
                    <input value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} />
                  </label>
                  <label>
                    MRP
                    <input value={mrp} onChange={(e) => setMrp(e.target.value)} />
                  </label>
                  <label>
                    Min Selling Price Floor
                    <input
                      value={minSellingPrice}
                      onChange={(e) => setMinSellingPrice(e.target.value)}
                    />
                  </label>
                  <label>
                    Product Scheme Value
                    <input
                      maxLength={120}
                      value={schemeValue}
                      placeholder="e.g. 10+1 or 5%"
                      onChange={(e) => {
                        setSchemeValue(e.target.value);
                        setSchemeTouched(true);
                      }}
                    />
                  </label>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={taxInclusive}
                    onChange={(e) => setTaxInclusive(e.target.checked)}
                  />
                  Tax Inclusive Pricing
                </label>
                <details className="product-form-options">
                  <summary>Stock levels & other options</summary>
                  <div className="product-form-grid">
                    <label>
                      Min Stock Level
                      <input
                        value={minStockLevel}
                        onChange={(e) => setMinStockLevel(e.target.value)}
                      />
                    </label>
                    <label>
                      Reorder Level
                      <input
                        value={reorderLevel}
                        onChange={(e) => setReorderLevel(e.target.value)}
                      />
                    </label>
                    <label>
                      Max Stock Level
                      <input
                        value={maxStockLevel}
                        onChange={(e) => setMaxStockLevel(e.target.value)}
                      />
                    </label>
                    <label>
                      Safe HTTPS Image URL
                      <input
                        type="url"
                        placeholder="https://…"
                        value={imageUrl}
                        onChange={(e) => setImageUrl(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="actions" style={{ flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={batchTracking}
                        onChange={(e) => setBatchTracking(e.target.checked)}
                      />
                      Batch Tracking
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={expiryTracking}
                        onChange={(e) => setExpiryTracking(e.target.checked)}
                      />
                      Expiry Tracking
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={serialTracking}
                        onChange={(e) => setSerialTracking(e.target.checked)}
                      />
                      Serial Tracking
                    </label>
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
                  </div>

                  <label>
                    Description
                    <input value={description} onChange={(e) => setDescription(e.target.value)} />
                  </label>
                </details>
                <StandardCustomFieldsEditor
                  bundle={metaBundle}
                  recordTypeId={recordTypeId}
                  onRecordTypeChange={setRecordTypeId}
                  customData={customData}
                  onCustomDataChange={setCustomData}
                />
              </>
            )}

            <div className="actions sv-form-actions">
              <button type="submit" className="primary">
                {formMode === 'clone' ? 'Clone Product' : 'Save Product'}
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
        <div>
          <button type="button" className="sv-product-back" onClick={() => setShowDetail(false)}>
            ← Back to Products
          </button>
          {selectedDetail && selectedDetail.id === selectedId ? (
            <RecordDetail
              title={`${selectedDetail.product_code} — ${selectedDetail.name}`}
              highlights={[
                { label: 'Base UOM', value: selectedDetail.base_uom_code || '—' },
                {
                  label: 'Selling / MRP',
                  value: `₹${selectedDetail.selling_price ?? '0'} / ₹${selectedDetail.mrp ?? '0'}`
                },
                { label: 'Tax Rule', value: selectedDetail.tax_rate_name || 'Unassigned' },
                {
                  label: 'Live Stock',
                  value: stockSummary
                    ? `${stockSummary.total_available_qty} Avail / ${stockSummary.total_on_hand_qty} On-Hand (${stockSummary.stock_status})`
                    : 'Unavailable'
                }
              ]}
              fields={detailFields}
              actions={
                <div className="actions">
                  <button type="button" onClick={openEditForm}>
                    Edit
                  </button>
                  <button type="button" onClick={openCloneForm}>
                    Clone
                  </button>
                  <button
                    type="button"
                    onClick={() => handleArchiveOrRestore(!selectedDetail.archived)}
                  >
                    {selectedDetail.archived ? 'Restore' : 'Archive'}
                  </button>
                </div>
              }
              related={
                <div style={{ display: 'grid', gap: 16 }}>
                  {selectedDetail.image_url && (
                    <div>
                      <img
                        src={selectedDetail.image_url}
                        alt={selectedDetail.name}
                        style={{ maxHeight: 120, borderRadius: 8, objectFit: 'contain' }}
                      />
                    </div>
                  )}

                  <div>
                    <h4>Live Warehouse Stock Breakdown</h4>
                    {stockSummary ? (
                      <div style={{ display: 'grid', gap: 8 }}>
                        <p className="muted" style={{ margin: 0 }}>
                          Reserved: {stockSummary.total_reserved_qty} · In-Transit:{' '}
                          {stockSummary.total_in_transit_qty}
                          {stockSummary.total_valuation !== null
                            ? ` · Asset Value: ₹${stockSummary.total_valuation}`
                            : ''}
                          {stockSummary.alternate_equivalents.length > 0
                            ? ` · Alt UOMs: ${stockSummary.alternate_equivalents.map((a) => `${a.converted_available_qty} ${a.uom_code}`).join(', ')}`
                            : ''}
                        </p>
                        {stockSummary.by_warehouse.length > 0 ? (
                          <div className="scroll">
                            <table>
                              <thead>
                                <tr>
                                  <th>Warehouse / Bin</th>
                                  <th>Batch</th>
                                  <th>Available</th>
                                  <th>Reserved</th>
                                  <th>On-Hand</th>
                                  <th>In-Transit</th>
                                </tr>
                              </thead>
                              <tbody>
                                {stockSummary.by_warehouse.map((b) => (
                                  <tr key={b.id}>
                                    <td>
                                      {b.warehouse_name} / {b.location_code}
                                    </td>
                                    <td>{b.batch_number || '—'}</td>
                                    <td>{b.available_qty}</td>
                                    <td>{b.reserved_qty}</td>
                                    <td>{b.on_hand_qty}</td>
                                    <td>{b.in_transit_qty}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="muted" style={{ margin: 0 }}>
                            No warehouse balances posted yet for this product.
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="muted" style={{ margin: 0 }}>
                        Live stock unavailable for current role or module entitlement.
                      </p>
                    )}
                  </div>

                  <div>
                    <h4>Alternate Units of Measure</h4>
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Unit</th>
                            <th>Factor (Base UOM per 1 Unit)</th>
                            <th>Base?</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(selectedDetail.product_uoms ?? []).map((pu) => (
                            <tr key={pu.id}>
                              <td>{pu.uom_code || pu.uom_id}</td>
                              <td>{pu.conversion_factor}</td>
                              <td>{pu.is_base ? 'Base' : 'Alternate'}</td>
                              <td>
                                {!pu.is_base && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveAlternateUom(pu.uom_id)}
                                  >
                                    Remove
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <form
                      onSubmit={handleAddAlternateUom}
                      style={{ ...formGridStyle, marginTop: 10 }}
                    >
                      <label>
                        Alternate Unit
                        <select
                          required
                          value={altUomId}
                          onChange={(e) => setAltUomId(e.target.value)}
                        >
                          <option value="">Choose UOM…</option>
                          {units
                            .filter((u) => u.id !== selectedDetail.base_uom_id)
                            .map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.code} — {u.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Base Units per 1 Alternate Unit
                        <input
                          required
                          value={altFactor}
                          onChange={(e) => setAltFactor(e.target.value)}
                        />
                      </label>
                      <div style={{ alignSelf: 'end' }}>
                        <button type="submit" className="primary">
                          Add / Update Unit
                        </button>
                      </div>
                    </form>
                  </div>

                  <div>
                    <h4>Assigned Barcodes</h4>
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Barcode</th>
                            <th>Type</th>
                            <th>Unit</th>
                            <th>Primary</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(selectedDetail.barcodes ?? []).map((b) => (
                            <tr key={b.id}>
                              <td>
                                <code>{b.barcode}</code>
                              </td>
                              <td>{b.barcode_type}</td>
                              <td>{b.uom_code || 'Base'}</td>
                              <td>{b.is_primary ? 'Yes' : 'No'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <form
                      onSubmit={handleAddExtraBarcode}
                      style={{ ...formGridStyle, marginTop: 10 }}
                    >
                      <label>
                        Barcode Value *
                        <input
                          required
                          value={newBarcode}
                          onChange={(e) => setNewBarcode(e.target.value)}
                        />
                      </label>
                      <label>
                        Symbology
                        <select
                          value={newBarcodeType}
                          onChange={(e) => setNewBarcodeType(e.target.value as BarcodeType)}
                        >
                          <option value="CODE128">CODE128</option>
                          <option value="EAN13">EAN13</option>
                          <option value="EAN8">EAN8</option>
                          <option value="UPC">UPC</option>
                          <option value="CUSTOM">CUSTOM</option>
                        </select>
                      </label>
                      <label>
                        Linked UOM
                        <select
                          value={newBarcodeUomId}
                          onChange={(e) => setNewBarcodeUomId(e.target.value)}
                        >
                          <option value="">Base UOM</option>
                          {units.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.code}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div style={{ alignSelf: 'end' }}>
                        <button type="submit" className="primary">
                          Add Barcode
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              }
              history={
                <div>
                  <p>
                    <strong>Version:</strong> {selectedDetail.version} · <strong>Created:</strong>{' '}
                    {formatRecordDate(selectedDetail.created_at)} · <strong>Updated:</strong>{' '}
                    {formatRecordDate(selectedDetail.updated_at)}
                  </p>
                  <p className="rdms-muted">
                    Full field change auditing is recorded immutably in tenant security audit logs.
                  </p>
                </div>
              }
            />
          ) : (
            <section className="panel">
              <p className="rdms-muted" role="status">
                Product details are loading or unavailable for your current access.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
