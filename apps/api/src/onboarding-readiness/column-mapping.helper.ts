export interface ColumnMappingSuggestion {
  sourceHeader: string;
  targetField: string | null;
  confidence: number;
  requiresConfirmation: boolean;
  reason: string;
}

const ENTITY_FIELD_ALIASES: Record<string, Record<string, { target: string; confidence: number; confirm?: boolean; reason: string }>> = {
  PRODUCT: {
    product_code: { target: 'product_code', confidence: 1.0, reason: 'Exact schema header match' },
    item_code: { target: 'product_code', confidence: 0.96, reason: 'Standard Indian trade alias for product_code' },
    sku_code: { target: 'product_code', confidence: 0.92, reason: 'Alias for product_code' },
    name: { target: 'name', confidence: 1.0, reason: 'Exact schema header match' },
    item_name: { target: 'name', confidence: 0.97, reason: 'Standard trade alias for product name' },
    product_name: { target: 'name', confidence: 0.98, reason: 'Alias for product name' },
    sku: { target: 'sku', confidence: 1.0, reason: 'Exact schema header match' },
    barcode: { target: 'primary_barcode', confidence: 0.94, reason: 'Alias for primary_barcode' },
    primary_barcode: { target: 'primary_barcode', confidence: 1.0, reason: 'Exact schema header match' },
    category: { target: 'category_code', confidence: 0.9, confirm: true, reason: 'Maps category name/code to category_code' },
    category_code: { target: 'category_code', confidence: 1.0, reason: 'Exact schema header match' },
    brand: { target: 'brand_code', confidence: 0.9, confirm: true, reason: 'Maps brand name/code to brand_code' },
    company: { target: 'brand_code', confidence: 0.78, confirm: true, reason: 'Often represents Brand/Manufacturer; confirm before import' },
    brand_code: { target: 'brand_code', confidence: 1.0, reason: 'Exact schema header match' },
    hsn: { target: 'hsn_sac_code', confidence: 0.96, reason: 'Alias for hsn_sac_code' },
    hsn_code: { target: 'hsn_sac_code', confidence: 0.98, reason: 'Alias for hsn_sac_code' },
    hsn_sac_code: { target: 'hsn_sac_code', confidence: 1.0, reason: 'Exact schema header match' },
    unit: { target: 'base_uom_code', confidence: 0.95, reason: 'Alias for base_uom_code' },
    uom: { target: 'base_uom_code', confidence: 0.95, reason: 'Alias for base_uom_code' },
    packing: { target: 'base_uom_code', confidence: 0.76, confirm: true, reason: 'Packing often maps to base unit; confirm unit code' },
    base_uom_code: { target: 'base_uom_code', confidence: 1.0, reason: 'Exact schema header match' },
    gst: { target: 'tax_rate_code', confidence: 0.9, confirm: true, reason: 'Maps GST % or code to configured tax_rate_code' },
    'gst_%': { target: 'tax_rate_code', confidence: 0.92, confirm: true, reason: 'Maps GST % to configured tax_rate_code' },
    gst_percent: { target: 'tax_rate_code', confidence: 0.92, confirm: true, reason: 'Maps GST % to configured tax_rate_code' },
    tax_rate: { target: 'tax_rate_code', confidence: 0.93, reason: 'Alias for tax_rate_code' },
    tax_rate_code: { target: 'tax_rate_code', confidence: 1.0, reason: 'Exact schema header match' },
    purchase_rate: { target: 'purchase_price', confidence: 0.96, reason: 'Alias for purchase_price' },
    cost_price: { target: 'purchase_price', confidence: 0.94, reason: 'Alias for purchase_price' },
    purchase_price: { target: 'purchase_price', confidence: 1.0, reason: 'Exact schema header match' },
    sale_rate: { target: 'selling_price', confidence: 0.96, reason: 'Alias for selling_price' },
    selling_rate: { target: 'selling_price', confidence: 0.96, reason: 'Alias for selling_price' },
    selling_price: { target: 'selling_price', confidence: 1.0, reason: 'Exact schema header match' },
    mrp: { target: 'mrp', confidence: 1.0, reason: 'Exact schema header match' },
    min_selling_price: { target: 'min_selling_price', confidence: 1.0, reason: 'Exact schema header match' },
    reorder_level: { target: 'reorder_level', confidence: 1.0, reason: 'Exact schema header match' },
    description: { target: 'description', confidence: 1.0, reason: 'Exact schema header match' }
  },
  CUSTOMER: {
    customer_code: { target: 'customer_code', confidence: 1.0, reason: 'Exact schema header match' },
    party_code: { target: 'customer_code', confidence: 0.9, confirm: true, reason: 'Alias for customer_code' },
    name: { target: 'name', confidence: 1.0, reason: 'Exact schema header match' },
    party_name: { target: 'name', confidence: 0.95, reason: 'Alias for customer name' },
    customer_name: { target: 'name', confidence: 0.98, reason: 'Alias for customer name' },
    customer_type: { target: 'customer_type', confidence: 1.0, reason: 'Exact schema header match' },
    mobile: { target: 'mobile', confidence: 1.0, reason: 'Exact schema header match' },
    mobile_no: { target: 'mobile', confidence: 0.96, reason: 'Alias for mobile' },
    phone: { target: 'mobile', confidence: 0.93, reason: 'Alias for mobile' },
    email: { target: 'email', confidence: 1.0, reason: 'Exact schema header match' },
    gstin: { target: 'gstin', confidence: 1.0, reason: 'Exact schema header match' },
    gst_no: { target: 'gstin', confidence: 0.95, reason: 'Alias for gstin' },
    pan: { target: 'pan', confidence: 1.0, reason: 'Exact schema header match' },
    credit_limit: { target: 'credit_limit', confidence: 1.0, reason: 'Exact schema header match' },
    credit_period_days: { target: 'credit_period_days', confidence: 1.0, reason: 'Exact schema header match' },
    credit_days: { target: 'credit_period_days', confidence: 0.95, reason: 'Alias for credit_period_days' },
    city: { target: 'billing_city', confidence: 0.92, reason: 'Alias for billing_city' },
    state: { target: 'billing_state', confidence: 0.92, reason: 'Alias for billing_state' }
  },
  SUPPLIER: {
    supplier_code: { target: 'supplier_code', confidence: 1.0, reason: 'Exact schema header match' },
    vendor_code: { target: 'supplier_code', confidence: 0.95, reason: 'Alias for supplier_code' },
    name: { target: 'name', confidence: 1.0, reason: 'Exact schema header match' },
    party_name: { target: 'name', confidence: 0.95, reason: 'Alias for supplier name' },
    supplier_name: { target: 'name', confidence: 0.98, reason: 'Alias for supplier name' },
    phone: { target: 'phone', confidence: 1.0, reason: 'Exact schema header match' },
    mobile_no: { target: 'phone', confidence: 0.95, reason: 'Alias for phone' },
    email: { target: 'email', confidence: 1.0, reason: 'Exact schema header match' },
    gstin: { target: 'gstin', confidence: 1.0, reason: 'Exact schema header match' },
    pan: { target: 'pan', confidence: 1.0, reason: 'Exact schema header match' },
    credit_period_days: { target: 'credit_period_days', confidence: 1.0, reason: 'Exact schema header match' }
  }
};

export function suggestColumnMappings(entity: string, sourceHeaders: string[]): ColumnMappingSuggestion[] {
  const dict = ENTITY_FIELD_ALIASES[entity.toUpperCase()] ?? {};
  return sourceHeaders.map((raw) => {
    const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const hit = dict[normalized];
    if (hit) {
      return {
        sourceHeader: raw,
        targetField: hit.target,
        confidence: hit.confidence,
        requiresConfirmation: Boolean(hit.confirm || hit.confidence < 0.95),
        reason: hit.reason
      };
    }
    return {
      sourceHeader: raw,
      targetField: normalized,
      confidence: 0.5,
      requiresConfirmation: true,
      reason: 'Unrecognized header; verify mapping before committing'
    };
  });
}

export function applyColumnMapping(
  rows: Array<{ rowNumber: number; values: Record<string, string> }>,
  mapping?: Record<string, string>
): Array<{ rowNumber: number; values: Record<string, string> }> {
  if (!mapping || Object.keys(mapping).length === 0) return rows;
  const normalizedMap: Record<string, string> = {};
  for (const [rawKey, target] of Object.entries(mapping)) {
    const norm = rawKey.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (target) normalizedMap[norm] = target;
    if (target) normalizedMap[rawKey] = target;
  }
  return rows.map((row) => {
    const mapped: Record<string, string> = {};
    for (const [k, v] of Object.entries(row.values)) {
      const target = normalizedMap[k] ?? normalizedMap[k.trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? k;
      if (target) mapped[target] = v;
    }
    return { rowNumber: row.rowNumber, values: mapped };
  });
}
