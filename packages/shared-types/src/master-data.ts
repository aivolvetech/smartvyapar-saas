export type ProductType = 'GOODS' | 'SERVICE';
export type UnitCategory = 'COUNT' | 'WEIGHT' | 'VOLUME' | 'LENGTH' | 'OTHER';
export type BarcodeType = 'EAN13' | 'EAN8' | 'UPC' | 'CODE128' | 'CUSTOM';
export type CustomerType = 'RETAILER' | 'DISTRIBUTOR' | 'WHOLESALER' | 'INDIVIDUAL' | 'BUSINESS';
export type CustomerOutletType =
  | 'KIRANA'
  | 'GENERAL_TRADE'
  | 'MODERN_TRADE'
  | 'CHEMIST'
  | 'HORECA'
  | 'WHOLESALE'
  | 'SUPERMARKET'
  | 'INSTITUTIONAL'
  | 'OTHER';
export type AddressType = 'BILLING' | 'SHIPPING';
export type TaxType = 'GST' | 'EXEMPT' | 'ZERO_RATED' | 'NIL_RATED' | 'NON_GST';
export type TaxRoundingMode = 'HALF_UP' | 'HALF_EVEN' | 'CEILING' | 'FLOOR' | 'NEAREST_RUPEE';
export type PriceBookType = 'STANDARD' | 'RETAIL' | 'DISTRIBUTOR' | 'WHOLESALE' | 'CUSTOM';
export type SupplyType = 'INTRA_STATE' | 'INTER_STATE';

export type StandardMasterObjectApiName =
  | 'product'
  | 'customer'
  | 'supplier'
  | 'product_category'
  | 'brand'
  | 'tax_rate'
  | 'price_book'
  | 'warehouse_location'
  | 'inventory_transaction'
  | 'stock_transfer'
  | 'physical_stock_count'
  | 'sales_order'
  | 'sales_quotation'
  | 'sales_delivery'
  | 'sales_invoice'
  | 'sales_return'
  | 'sales_credit_note'
  | 'purchase_order'
  | 'goods_receipt'
  | 'purchase_invoice'
  | 'purchase_return'
  | 'supplier_debit_note';

export interface ProductCategoryDto {
  id: string;
  tenant_id: string;
  parent_category_id: string | null;
  code: string;
  name: string;
  description: string;
  sort_order: number;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface BrandDto {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  manufacturer: string;
  description: string;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface UnitOfMeasureDto {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  unit_category: UnitCategory;
  decimal_allowed: boolean;
  decimal_places: number;
  is_system: boolean;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ProductUomDto {
  id: string;
  tenant_id: string;
  product_id: string;
  uom_id: string;
  uom_code?: string;
  uom_name?: string;
  conversion_factor: string;
  is_base: boolean;
  sales_allowed: boolean;
  purchase_allowed: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductBarcodeDto {
  id: string;
  tenant_id: string;
  product_id: string;
  uom_id: string | null;
  uom_code?: string | null;
  barcode: string;
  barcode_type: BarcodeType;
  is_primary: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TaxRateDto {
  id: string;
  tenant_id: string;
  tax_code: string;
  name: string;
  tax_type: TaxType;
  rate_percent: string;
  cgst_percent: string;
  sgst_percent: string;
  igst_percent: string;
  cess_percent: string;
  rounding_mode: TaxRoundingMode;
  rounding_scale: number;
  effective_from: string;
  effective_to: string | null;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface TaxCalculationBreakdownDto {
  tax_rate_id: string;
  tax_code: string;
  tax_type: TaxType;
  supply_type: SupplyType;
  tax_inclusive: boolean;
  quantity: string;
  unit_price: string;
  taxable_amount: string;
  cgst_percent: string;
  cgst_amount: string;
  sgst_percent: string;
  sgst_amount: string;
  igst_percent: string;
  igst_amount: string;
  cess_percent: string;
  cess_amount: string;
  total_tax_amount: string;
  gross_amount: string;
  rounding_mode: TaxRoundingMode;
  rounding_scale: number;
  compliance_note: string;
}

export interface ProductDto {
  id: string;
  tenant_id: string;
  product_code: string;
  name: string;
  sku: string | null;
  primary_barcode: string | null;
  category_id: string | null;
  category_name?: string | null;
  subcategory_id: string | null;
  subcategory_name?: string | null;
  brand_id: string | null;
  brand_name?: string | null;
  manufacturer: string;
  hsn_sac_code: string | null;
  product_type: ProductType;
  base_uom_id: string;
  base_uom_code?: string;
  default_sales_uom_id: string | null;
  default_purchase_uom_id: string | null;
  tax_rate_id: string | null;
  tax_rate_name?: string | null;
  tax_inclusive: boolean;
  purchase_price: string | null;
  selling_price: string | null;
  mrp: string | null;
  min_selling_price: string | null;
  batch_tracking: boolean;
  expiry_tracking: boolean;
  serial_tracking: boolean;
  min_stock_level: string;
  max_stock_level: string | null;
  reorder_level: string;
  image_url: string | null;
  description: string;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  barcodes?: ProductBarcodeDto[];
  product_uoms?: ProductUomDto[];
}

export interface CustomerAddressDto {
  id: string;
  tenant_id: string;
  customer_id: string;
  address_type: AddressType;
  label: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  state_code: string | null;
  postal_code: string;
  country: string;
  is_default: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CustomerDto {
  id: string;
  tenant_id: string;
  customer_code: string;
  name: string;
  customer_type: CustomerType;
  outlet_type?: CustomerOutletType | null;
  parent_distributor_id: string | null;
  primary_territory_id?: string | null;
  primary_territory_name?: string | null;
  primary_route_id?: string | null;
  primary_route_name?: string | null;
  primary_sales_rep_user_id?: string | null;
  contact_person: string;
  mobile: string | null;
  email: string | null;
  gstin: string | null;
  pan: string | null;
  credit_limit: string | null;
  credit_period_days: number;
  payment_terms: string;
  assigned_price_book_id: string | null;
  assigned_price_book_name?: string | null;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  addresses?: CustomerAddressDto[];
}

export interface SupplierProductDto {
  id: string;
  tenant_id: string;
  supplier_id: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  supplier_sku: string | null;
  last_quoted_price: string | null;
  lead_time_days: number;
  is_preferred: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SupplierDto {
  id: string;
  tenant_id: string;
  supplier_code: string;
  name: string;
  contact_person: string;
  gstin: string | null;
  pan: string | null;
  phone: string | null;
  email: string | null;
  billing_address_json: Record<string, unknown>;
  shipping_address_json: Record<string, unknown>;
  payment_terms: string;
  credit_period_days: number;
  bank_account_holder: string | null;
  bank_name: string | null;
  bank_account_number: string | null;
  bank_account_masked?: string | null;
  bank_ifsc: string | null;
  bank_branch: string | null;
  organization_id: string | null;
  branch_id: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  supplied_products?: SupplierProductDto[];
}

export interface PriceBookDto {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  book_type: PriceBookType;
  description: string;
  currency: string;
  organization_id: string | null;
  branch_id: string | null;
  effective_from: string | null;
  effective_to: string | null;
  priority: number;
  is_default: boolean;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  archived: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface PriceBookTierDto {
  id: string;
  tenant_id: string;
  price_book_entry_id: string;
  min_qty: string;
  max_qty: string | null;
  unit_price: string;
  discount_percent: string | null;
  created_at: string;
  updated_at: string;
}

export interface PriceBookEntryDto {
  id: string;
  tenant_id: string;
  price_book_id: string;
  price_book_code?: string;
  price_book_name?: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  uom_id: string | null;
  uom_code?: string | null;
  purchase_price: string | null;
  selling_price: string;
  mrp: string;
  min_selling_price: string | null;
  wholesale_price: string | null;
  max_discount_percent: string;
  tax_inclusive: boolean;
  effective_from: string;
  effective_to: string | null;
  active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  tiers?: PriceBookTierDto[];
}

export interface PriceRevisionHistoryDto {
  id: string;
  tenant_id: string;
  price_book_id: string;
  price_book_entry_id: string | null;
  product_id: string;
  uom_id: string | null;
  action: 'CREATED' | 'UPDATED' | 'TIER_UPDATED' | 'DEACTIVATED';
  old_values_json: Record<string, unknown> | null;
  new_values_json: Record<string, unknown>;
  actor_user_id: string;
  reason: string;
  created_at: string;
}

export type PriceResolutionSource =
  | 'CUSTOMER_PRICE_BOOK'
  | 'BRANCH_PRICE_BOOK'
  | 'ORG_PRICE_BOOK'
  | 'TYPE_PRICE_BOOK'
  | 'DEFAULT_PRICE_BOOK'
  | 'PRODUCT_MASTER_FALLBACK';

export interface ResolvedPriceDto {
  product_id: string;
  product_code: string;
  product_name: string;
  uom_id: string;
  uom_code: string;
  quantity: string;
  price_book_id: string | null;
  price_book_code: string | null;
  price_book_name: string | null;
  price_book_entry_id: string | null;
  resolution_source: PriceResolutionSource;
  derivation_mode: 'EXPLICIT_UOM' | 'DERIVED_FROM_BASE_UOM' | 'MASTER_DEFAULT';
  conversion_factor: string;
  applied_tier_id: string | null;
  unit_selling_price: string;
  mrp: string;
  min_selling_price: string | null;
  wholesale_price: string | null;
  purchase_price: string | null;
  tax_inclusive: boolean;
  currency: string;
  effective_as_of: string;
  tax_breakdown?: TaxCalculationBreakdownDto | null;
}

// =====================================================================
// Exact Fixed-Point Decimal, UOM Conversion, Indian GST & Validator Engine
// =====================================================================

const DECIMAL_INPUT_RE = /^-?[0-9]+(\.[0-9]{1,12})?$/;
const POW10_CACHE: bigint[] = Array.from({ length: 19 }, (_, idx) => 10n ** BigInt(idx));

function pow10(n: number): bigint {
  if (n >= 0 && n < POW10_CACHE.length) return POW10_CACHE[n]!;
  return 10n ** BigInt(n);
}

export function parseExactDecimalStrict(value: string | number, maxScale = 6): bigint {
  const raw =
    typeof value === 'number'
      ? Number.isFinite(value)
        ? value.toString()
        : ''
      : String(value ?? '').trim();
  if (!DECIMAL_INPUT_RE.test(raw)) {
    throw new Error(`Invalid exact decimal value: ${String(value)}`);
  }
  const neg = raw.startsWith('-');
  const unsigned = neg ? raw.slice(1) : raw;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const trimmedFrac = fracPart.replace(/0+$/, '');
  if (trimmedFrac.length > maxScale) {
    throw new Error(
      `Decimal precision (${trimmedFrac.length}) exceeds maximum supported scale (${maxScale})`
    );
  }
  const paddedFrac = (fracPart + '0'.repeat(maxScale)).slice(0, maxScale);
  const scaled = BigInt(intPart) * pow10(maxScale) + BigInt(paddedFrac || '0');
  return neg ? -scaled : scaled;
}

export function assertQuantityMatchesUomPrecision(
  value: string | number,
  decimalAllowed: boolean,
  decimalPlaces: number,
  uomLabel?: string
): void {
  const raw =
    typeof value === 'number'
      ? Number.isFinite(value)
        ? value.toString()
        : ''
      : String(value ?? '').trim();
  if (!DECIMAL_INPUT_RE.test(raw)) {
    throw new Error(`Invalid quantity value: ${String(value)}`);
  }
  const unsigned = raw.startsWith('-') ? raw.slice(1) : raw;
  const [, fracPart = ''] = unsigned.split('.');
  const nonZeroDecimals = fracPart.replace(/0+$/, '').length;
  const allowedDecimals = decimalAllowed ? Math.min(Math.max(Math.trunc(decimalPlaces), 0), 6) : 0;
  const targetDesc = uomLabel ? ` for UOM ${uomLabel}` : '';
  if (!decimalAllowed && nonZeroDecimals > 0) {
    throw new Error(
      `Fractional quantity (${raw}) is not permitted${targetDesc} (integer-only UOM)`
    );
  }
  if (nonZeroDecimals > allowedDecimals) {
    throw new Error(
      `Quantity (${raw}) has ${nonZeroDecimals} decimal places, exceeding configured precision (${allowedDecimals})${targetDesc}`
    );
  }
}

export function formatExactScaledMinimum(
  scaled: bigint,
  inputScale: number,
  minOutputScale = 3
): string {
  let outScale = inputScale;
  while (outScale > minOutputScale && scaled % pow10(inputScale - outScale + 1) === 0n) {
    outScale -= 1;
  }
  const divisor = pow10(inputScale - outScale);
  const adjusted = scaled / divisor;
  return formatScaledDecimal(adjusted, outScale, outScale);
}

/**
 * Parses an exact decimal string/integer into a BigInt scaled by `10^scale`.
 * Never uses binary IEEE-754 floating-point arithmetic for calculations.
 */
export function parseDecimalScaled(value: string | number, scale = 6): bigint {
  const raw =
    typeof value === 'number'
      ? Number.isFinite(value)
        ? value.toString()
        : ''
      : String(value ?? '').trim();
  if (!DECIMAL_INPUT_RE.test(raw)) {
    throw new Error(`Invalid exact decimal value: ${String(value)}`);
  }
  const neg = raw.startsWith('-');
  const unsigned = neg ? raw.slice(1) : raw;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '0'.repeat(scale)).slice(0, scale);
  const roundedTail = fracPart.length > scale ? fracPart[scale] : undefined;
  let scaled = BigInt(intPart) * pow10(scale) + BigInt(paddedFrac || '0');
  if (roundedTail && roundedTail >= '5') {
    scaled += 1n;
  }
  return neg ? -scaled : scaled;
}

export function formatScaledDecimal(scaled: bigint, inputScale = 6, outputScale = 2): string {
  const adjusted =
    inputScale === outputScale
      ? scaled
      : rescaleAndRound(scaled, inputScale, outputScale, 'HALF_UP');
  const neg = adjusted < 0n;
  const abs = neg ? -adjusted : adjusted;
  if (outputScale === 0) {
    return `${neg ? '-' : ''}${abs.toString()}`;
  }
  const divisor = pow10(outputScale);
  const intPart = abs / divisor;
  const fracPart = (abs % divisor).toString().padStart(outputScale, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function divideBigIntWithRounding(
  numerator: bigint,
  denominator: bigint,
  roundingMode: TaxRoundingMode
): bigint {
  if (denominator === 0n) {
    throw new Error('Division by zero in decimal calculation');
  }
  if (roundingMode === 'NEAREST_RUPEE') {
    // Callers using NEAREST_RUPEE pass scale=0 to round whole rupees via HALF_UP.
    roundingMode = 'HALF_UP';
  }
  const sameSign = (numerator >= 0n && denominator > 0n) || (numerator < 0n && denominator < 0n);
  const numAbs = numerator < 0n ? -numerator : numerator;
  const denAbs = denominator < 0n ? -denominator : denominator;
  const q = numAbs / denAbs;
  const rem = numAbs % denAbs;
  if (rem === 0n) {
    return sameSign ? q : -q;
  }

  let increment = false;
  const twiceRem = rem * 2n;
  if (roundingMode === 'CEILING') {
    increment = sameSign;
  } else if (roundingMode === 'FLOOR') {
    increment = !sameSign;
  } else if (roundingMode === 'HALF_UP') {
    increment = twiceRem >= denAbs;
  } else if (roundingMode === 'HALF_EVEN') {
    if (twiceRem > denAbs) {
      increment = true;
    } else if (twiceRem === denAbs) {
      increment = q % 2n === 1n;
    }
  }

  const mag = increment ? q + 1n : q;
  return sameSign ? mag : -mag;
}

export function rescaleAndRound(
  scaled: bigint,
  fromScale: number,
  toScale: number,
  roundingMode: TaxRoundingMode = 'HALF_UP'
): bigint {
  if (fromScale === toScale) return scaled;
  if (fromScale < toScale) {
    return scaled * pow10(toScale - fromScale);
  }
  const factor = pow10(fromScale - toScale);
  return divideBigIntWithRounding(scaled, factor, roundingMode);
}

export function applyTaxRounding(
  valueScaled8: bigint,
  roundingMode: TaxRoundingMode,
  roundingScale: number
): { roundedScaled4: bigint; formatted: string } {
  if (roundingMode === 'NEAREST_RUPEE') {
    const wholeRupees = divideBigIntWithRounding(valueScaled8, pow10(8), 'HALF_UP');
    return {
      roundedScaled4: wholeRupees * pow10(4),
      formatted: formatScaledDecimal(wholeRupees * pow10(2), 2, 2)
    };
  }
  const effScale = Math.min(Math.max(Math.trunc(roundingScale), 0), 4);
  const roundedOut = rescaleAndRound(valueScaled8, 8, effScale, roundingMode);
  const scaled4 = roundedOut * pow10(4 - effScale);
  return {
    roundedScaled4: scaled4,
    formatted: formatScaledDecimal(roundedOut, effScale, Math.max(2, effScale))
  };
}

export function calculateGstTaxBreakdown(params: {
  taxRateId: string;
  taxCode: string;
  taxType: TaxType;
  ratePercent: string | number;
  cgstPercent: string | number;
  sgstPercent: string | number;
  igstPercent: string | number;
  cessPercent?: string | number;
  roundingMode?: TaxRoundingMode;
  roundingScale?: number;
  unitPrice: string | number;
  quantity?: string | number;
  taxInclusive: boolean;
  supplyType: SupplyType;
}): TaxCalculationBreakdownDto {
  const mode: TaxRoundingMode = params.roundingMode ?? 'HALF_UP';
  const scale = params.roundingScale ?? 2;
  const qtyScaled6 = parseDecimalScaled(params.quantity ?? '1', 6);
  const unitPriceScaled4 = parseDecimalScaled(params.unitPrice, 4);
  if (qtyScaled6 < 0n || unitPriceScaled4 < 0n) {
    throw new Error('Unit price and quantity cannot be negative');
  }

  // Raw extended price at scale 10 -> scale 8
  const lineScaled8 = (unitPriceScaled4 * qtyScaled6) / 100n;
  const zeroFmt = formatScaledDecimal(0n, 2, Math.max(2, scale));

  if (params.taxType !== 'GST') {
    const baseOut = applyTaxRounding(lineScaled8, mode, scale);
    return {
      tax_rate_id: params.taxRateId,
      tax_code: params.taxCode,
      tax_type: params.taxType,
      supply_type: params.supplyType,
      tax_inclusive: params.taxInclusive,
      quantity: formatScaledDecimal(qtyScaled6, 6, 3),
      unit_price: formatScaledDecimal(unitPriceScaled4, 4, 2),
      taxable_amount: baseOut.formatted,
      cgst_percent: '0.00',
      cgst_amount: zeroFmt,
      sgst_percent: '0.00',
      sgst_amount: zeroFmt,
      igst_percent: '0.00',
      igst_amount: zeroFmt,
      cess_percent: '0.00',
      cess_amount: zeroFmt,
      total_tax_amount: zeroFmt,
      gross_amount: baseOut.formatted,
      rounding_mode: mode,
      rounding_scale: scale,
      compliance_note:
        'Tax breakdown engine uses tenant-configured rates. Statutory GST filing & e-invoicing require Accounting/Compliance integration.'
    };
  }

  const ratePct4 = parseDecimalScaled(params.ratePercent, 4);
  const cgstPct4 = parseDecimalScaled(params.cgstPercent, 4);
  const sgstPct4 = parseDecimalScaled(params.sgstPercent, 4);
  const igstPct4 = parseDecimalScaled(params.igstPercent, 4);
  const cessPct4 = parseDecimalScaled(params.cessPercent ?? '0', 4);
  const combinedPct4 = ratePct4 + cessPct4;

  let taxableScaled8: bigint;
  let grossTargetScaled4: bigint | null = null;

  if (params.taxInclusive && combinedPct4 > 0n) {
    const grossRounded = applyTaxRounding(lineScaled8, mode, scale);
    grossTargetScaled4 = grossRounded.roundedScaled4;
    // taxable = gross * 100 / (100 + combinedRate) -> keep 8 decimal working digits
    const hundredPct4 = 100n * pow10(4);
    const num = grossTargetScaled4 * hundredPct4 * pow10(4); // scale 4 + 4 + 4 = 12
    const den = hundredPct4 + combinedPct4; // scale 4 => result scale 8
    taxableScaled8 = divideBigIntWithRounding(num, den, mode);
  } else {
    taxableScaled8 = lineScaled8;
  }

  const taxableOut = applyTaxRounding(taxableScaled8, mode, scale);
  const effCgstPct4 = params.supplyType === 'INTRA_STATE' ? cgstPct4 : 0n;
  const effSgstPct4 = params.supplyType === 'INTRA_STATE' ? sgstPct4 : 0n;
  const effIgstPct4 = params.supplyType === 'INTER_STATE' ? igstPct4 : 0n;

  // Component tax = taxable * pct / 100.
  // pct is scale 4, /100 = scale 6. Use unrounded taxableScaled8 * pct4 / 10^6 -> scale 6 * 10^2 = scale 8, OR rounded taxable * pct4 -> scale 8
  const taxBase4 = taxableOut.roundedScaled4;
  const calcComp = (pct4: bigint): { roundedScaled4: bigint; formatted: string } => {
    if (pct4 === 0n) return { roundedScaled4: 0n, formatted: zeroFmt };
    const exactScaled8 = divideBigIntWithRounding(taxBase4 * pct4, 100n, mode);
    return applyTaxRounding(exactScaled8, mode, scale);
  };

  const cgstRes = calcComp(effCgstPct4);
  let sgstRes = calcComp(effSgstPct4);
  let igstRes = calcComp(effIgstPct4);
  const cessRes = calcComp(cessPct4);

  let totalTaxScaled4 =
    cgstRes.roundedScaled4 +
    sgstRes.roundedScaled4 +
    igstRes.roundedScaled4 +
    cessRes.roundedScaled4;
  let grossScaled4 = taxableOut.roundedScaled4 + totalTaxScaled4;

  // Reconcile 1-unit rounding penny diff for tax-inclusive billing when gross was fixed beforehand
  if (grossTargetScaled4 !== null && grossScaled4 !== grossTargetScaled4) {
    const diff4 = grossTargetScaled4 - grossScaled4;
    if (params.supplyType === 'INTER_STATE' && effIgstPct4 > 0n) {
      const adj = igstRes.roundedScaled4 + diff4;
      igstRes = {
        roundedScaled4: adj,
        formatted: formatScaledDecimal(adj, 4, Math.max(2, scale))
      };
    } else if (params.supplyType === 'INTRA_STATE' && effSgstPct4 > 0n) {
      const adj = sgstRes.roundedScaled4 + diff4;
      sgstRes = {
        roundedScaled4: adj,
        formatted: formatScaledDecimal(adj, 4, Math.max(2, scale))
      };
    }
    totalTaxScaled4 =
      cgstRes.roundedScaled4 +
      sgstRes.roundedScaled4 +
      igstRes.roundedScaled4 +
      cessRes.roundedScaled4;
    grossScaled4 = taxableOut.roundedScaled4 + totalTaxScaled4;
  }

  const outDigits = Math.max(2, scale);
  return {
    tax_rate_id: params.taxRateId,
    tax_code: params.taxCode,
    tax_type: params.taxType,
    supply_type: params.supplyType,
    tax_inclusive: params.taxInclusive,
    quantity: formatScaledDecimal(qtyScaled6, 6, 3),
    unit_price: formatScaledDecimal(unitPriceScaled4, 4, 2),
    taxable_amount: taxableOut.formatted,
    cgst_percent: formatScaledDecimal(effCgstPct4, 4, 2),
    cgst_amount: cgstRes.formatted,
    sgst_percent: formatScaledDecimal(effSgstPct4, 4, 2),
    sgst_amount: sgstRes.formatted,
    igst_percent: formatScaledDecimal(effIgstPct4, 4, 2),
    igst_amount: igstRes.formatted,
    cess_percent: formatScaledDecimal(cessPct4, 4, 2),
    cess_amount: cessRes.formatted,
    total_tax_amount: formatScaledDecimal(totalTaxScaled4, 4, outDigits),
    gross_amount: formatScaledDecimal(grossScaled4, 4, outDigits),
    rounding_mode: mode,
    rounding_scale: scale,
    compliance_note:
      'Tax breakdown engine uses tenant-configured rates. Statutory GST filing & e-invoicing require Accounting/Compliance integration.'
  };
}

/**
 * Exact UOM quantity conversion using full scaled BigInt rational arithmetic (intermediate scale 12).
 * Rejects quantities incompatible with source or target UOM decimal precision instead of truncating.
 */
export function convertUomQuantityExact(params: {
  quantity: string | number;
  fromConversionFactorToBase: string | number;
  toConversionFactorToBase: string | number;
  toDecimalAllowed: boolean;
  toDecimalPlaces: number;
  fromDecimalAllowed?: boolean;
  fromDecimalPlaces?: number;
  fromUomCode?: string;
  toUomCode?: string;
}): { convertedQuantity: string; baseQuantity: string } {
  if (params.fromDecimalAllowed !== undefined) {
    assertQuantityMatchesUomPrecision(
      params.quantity,
      params.fromDecimalAllowed,
      params.fromDecimalPlaces ?? 0,
      params.fromUomCode
    );
  }
  const qty6 = parseExactDecimalStrict(params.quantity, 6);
  const from6 = parseExactDecimalStrict(params.fromConversionFactorToBase, 6);
  const to6 = parseExactDecimalStrict(params.toConversionFactorToBase, 6);
  if (qty6 <= 0n) throw new Error('Quantity must be greater than zero');
  if (from6 <= 0n || to6 <= 0n) {
    throw new Error('Conversion factors must be strictly positive');
  }

  // Exact base quantity at scale 12 (zero intermediate rounding or precision loss)
  const baseQty12 = qty6 * from6;
  const outScale = params.toDecimalAllowed
    ? Math.min(Math.max(Math.trunc(params.toDecimalPlaces), 0), 6)
    : 0;

  const num = baseQty12 * pow10(outScale);
  const den = to6 * pow10(6);
  if (num % den !== 0n) {
    if (!params.toDecimalAllowed) {
      throw new Error(
        `Converted quantity has a fraction not permitted for target integer-only UOM${params.toUomCode ? ` ${params.toUomCode}` : ''}`
      );
    }
    throw new Error(
      `Converted quantity is incompatible with target UOM${params.toUomCode ? ` ${params.toUomCode}` : ''} decimal precision (${outScale} places)`
    );
  }
  const targetOut = num / den;
  return {
    convertedQuantity: formatScaledDecimal(targetOut, outScale, outScale),
    baseQuantity: formatExactScaledMinimum(baseQty12, 12, 3)
  };
}

const VALID_GST_STATE_CODES = new Set([
  '01',
  '02',
  '03',
  '04',
  '05',
  '06',
  '07',
  '08',
  '09',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
  '21',
  '22',
  '23',
  '24',
  '25',
  '26',
  '27',
  '28',
  '29',
  '30',
  '31',
  '32',
  '33',
  '34',
  '35',
  '36',
  '37',
  '38',
  '97',
  '99'
]);

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const HSN_SAC_REGEX = /^[0-9]{4}([0-9]{2}([0-9]{2})?)?$/;

export function validateIndianGstinAndPan(
  gstin?: string | null,
  pan?: string | null
): {
  valid: boolean;
  error?: string;
  normalizedGstin: string | null;
  normalizedPan: string | null;
} {
  const g = gstin ? gstin.trim().toUpperCase() : null;
  const p = pan ? pan.trim().toUpperCase() : null;

  if (g) {
    if (!GSTIN_REGEX.test(g) || !VALID_GST_STATE_CODES.has(g.slice(0, 2))) {
      return {
        valid: false,
        error: 'Invalid 15-character Indian GSTIN or state code',
        normalizedGstin: g,
        normalizedPan: p
      };
    }
  }
  if (p && !PAN_REGEX.test(p)) {
    return {
      valid: false,
      error: 'Invalid 10-character Indian PAN format',
      normalizedGstin: g,
      normalizedPan: p
    };
  }
  if (g && p && g.slice(2, 12) !== p) {
    return {
      valid: false,
      error: 'PAN does not match digits 3-12 of supplied GSTIN',
      normalizedGstin: g,
      normalizedPan: p
    };
  }
  return { valid: true, normalizedGstin: g, normalizedPan: p };
}

export function validateHsnSacCode(code?: string | null): boolean {
  if (!code) return true;
  return HSN_SAC_REGEX.test(code.trim());
}

export function detectCategoryHierarchyCycle(
  edges: Array<{ id: string; parent_category_id: string | null }>,
  categoryId: string,
  newParentId: string | null
): boolean {
  if (!newParentId) return false;
  if (categoryId === newParentId) return true;
  const parentMap = new Map<string, string | null>(edges.map((e) => [e.id, e.parent_category_id]));
  parentMap.set(categoryId, newParentId);

  const visited = new Set<string>([categoryId]);
  let curr: string | null | undefined = newParentId;
  while (curr) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = parentMap.get(curr) ?? null;
  }
  return false;
}

export function maskSensitiveBankAccount(accountNumber?: string | null): string | null {
  if (!accountNumber) return null;
  const trimmed = accountNumber.trim();
  if (trimmed.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

const RASTER_DATA_URI_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]{16,350000}$/i;

export function validateSafeImageUrl(value?: string | null): {
  valid: boolean;
  sanitized: string | null;
  error?: string;
} {
  if (value === undefined || value === null || value.trim() === '') {
    return { valid: true, sanitized: null };
  }
  const trimmed = value.trim();
  if (/javascript:|data:image\/svg|<svg|<script/i.test(trimmed)) {
    return { valid: false, error: 'SVG and script image payloads are blocked', sanitized: null };
  }
  if (RASTER_DATA_URI_RE.test(trimmed)) {
    return { valid: true, sanitized: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    const isHttpLocal =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (parsed.protocol !== 'https:' && !isHttpLocal) {
      return {
        valid: false,
        error: 'Product image URL must use HTTPS or safe raster data URI',
        sanitized: null
      };
    }
    return { valid: true, sanitized: parsed.toString() };
  } catch {
    return { valid: false, error: 'Invalid image URL format', sanitized: null };
  }
}
