// Reviewed against SmartImportService. Auxiliary counters are not persistence.
export const importEntities = [
  {
    key: 'UNIT_OF_MEASURE',
    label: 'Units of measurement',
    group: 'Catalog',
    description: 'Quantity units such as PCS, KG and BOX.',
    required: ['code', 'name'],
    fields: ['code', 'name', 'decimal_allowed', 'decimal_places'],
    prerequisites: 'No master-data dependencies.'
  },
  {
    key: 'CATEGORY',
    label: 'Product categories',
    group: 'Catalog',
    description: 'Group products for easier browsing.',
    required: ['code', 'name'],
    fields: ['code', 'name', 'description'],
    prerequisites: 'No master-data dependencies.'
  },
  {
    key: 'BRAND',
    label: 'Brands',
    group: 'Catalog',
    description: 'Product brands and manufacturers.',
    required: ['code', 'name'],
    fields: ['code', 'name', 'manufacturer', 'description'],
    prerequisites: 'No master-data dependencies.'
  },
  {
    key: 'TAX_RATE',
    label: 'Tax rates',
    group: 'Catalog',
    description: 'Explicitly reviewed GST rate definitions.',
    required: ['tax_code', 'name', 'rate_percent'],
    fields: ['tax_code', 'name', 'rate_percent', 'effective_from'],
    prerequisites: 'Review effective dates and rates with your accountant.'
  },
  {
    key: 'PRODUCT',
    label: 'Products',
    group: 'Business masters',
    description: 'Your product catalog, barcodes and prices.',
    required: ['product_code', 'name', 'base_uom_code'],
    fields: [
      'product_code',
      'name',
      'sku',
      'primary_barcode',
      'category_code',
      'brand_code',
      'hsn_sac_code',
      'base_uom_code',
      'tax_rate_code',
      'tax_inclusive',
      'purchase_price',
      'selling_price',
      'mrp',
      'min_selling_price',
      'description',
      'batch_tracking',
      'expiry_tracking',
      'serial_tracking',
      'reorder_level'
    ],
    prerequisites: 'Active units; categories, brands and tax rates when referenced.'
  },
  {
    key: 'CUSTOMER',
    label: 'Customers',
    group: 'Business masters',
    description: 'Customer contact and credit settings.',
    required: ['customer_code', 'name'],
    fields: [
      'customer_code',
      'name',
      'customer_type',
      'contact_person',
      'mobile',
      'email',
      'gstin',
      'pan',
      'credit_limit',
      'credit_period_days',
      'payment_terms'
    ],
    prerequisites: 'Choose the organization and branch for these customers.'
  },
  {
    key: 'SUPPLIER',
    label: 'Suppliers',
    group: 'Business masters',
    description: 'Supplier contacts and payment terms.',
    required: ['supplier_code', 'name'],
    fields: [
      'supplier_code',
      'name',
      'contact_person',
      'phone',
      'email',
      'gstin',
      'pan',
      'payment_terms',
      'credit_period_days'
    ],
    prerequisites: 'Choose the organization and branch for these suppliers.'
  },
  ...[
    ['CUSTOMER_ADDRESS', 'Customer addresses', 'Customers must exist first.'],
    ['SUPPLIER_PRODUCT', 'Supplier products', 'Suppliers and products must exist first.'],
    ['PRICE_BOOK', 'Price books', 'Products and units must exist first.'],
    ['DISTRIBUTION_MASTER', 'Distribution masters', 'Distribution setup is required.']
  ].map(([key, label, prerequisites]) => ({
    key,
    label,
    prerequisites,
    group: 'Additional data',
    description: 'Unavailable: backend row persistence is incomplete.',
    required: [] as string[],
    fields: [] as string[],
    unavailable: 'Backend persistence must be completed and verified.'
  })),
  ...[
    ['OPENING_STOCK', 'Opening stock', 'Products, warehouse, branch and financial year.'],
    [
      'OPENING_CUSTOMER_BALANCE',
      'Opening customer balances',
      'Customers, accounting book, open period and control accounts.'
    ],
    [
      'OPENING_SUPPLIER_BALANCE',
      'Opening supplier balances',
      'Suppliers, accounting book, open period and control accounts.'
    ]
  ].map(([key, label, prerequisites]) => ({
    key,
    label,
    prerequisites,
    group: 'Opening balances',
    description: 'Use the existing stock workflow or accountant-reviewed journals.',
    required: [] as string[],
    fields: [] as string[],
    unavailable:
      'Pending backend verification of stock location/UOM and balance direction. Use the existing secured workspace.'
  }))
] as const;

export type MappingSuggestion = {
  sourceHeader: string;
  targetField: string | null;
  requiresConfirmation: boolean;
  confidence: number;
  reason: string;
};
export type ImportPreview = {
  headers: string[];
  sheetNames: string[];
  selectedSheet: string | null;
  totalRows: number;
  mappingSuggestions: MappingSuggestion[];
  sampleRows: Array<{ rowNumber: number; values: Record<string, string> }>;
};
export type ImportResult = {
  jobId: string;
  mode: 'VALIDATE' | 'COMMIT';
  totalRows: number;
  validCount: number;
  errorCount: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errors: Array<{
    rowNumber: number;
    field: string;
    message: string;
    suggestedCorrection: string;
    setupRoute?: string;
  }>;
  missingDependencies: {
    units: string[];
    categories: string[];
    brands: string[];
    taxRates: string[];
  };
  rejectedRowsCsv?: string | null;
};

export function validReview(result: ImportResult | null) {
  return Boolean(
    result &&
    result.mode === 'VALIDATE' &&
    result.totalRows > 0 &&
    result.validCount === result.totalRows &&
    result.errorCount === 0 &&
    result.errors.length === 0 &&
    Object.values(result.missingDependencies).every((values) => values.length === 0)
  );
}

export function encodeWorkbook(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    let part = '';
    for (const byte of bytes.subarray(offset, offset + 8192)) part += String.fromCharCode(byte);
    parts.push(part);
  }
  return btoa(parts.join(''));
}

export function previewValue(values: Record<string, string> | undefined, header: string) {
  const normalized = header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return values?.[header] ?? values?.[normalized] ?? '';
}

export function downloadImportFile(
  content: BlobPart,
  name: string,
  type = 'text/csv;charset=utf-8'
) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
