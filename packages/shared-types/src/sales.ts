export type SalesDocumentKind =
  'ORDER' | 'QUOTATION' | 'DELIVERY' | 'INVOICE' | 'RETURN' | 'CREDIT_NOTE';
export interface SalesDocumentSummary {
  id: string;
  kind: SalesDocumentKind;
  number: string;
  status: string;
  document_date: string;
  total: string | null;
  version: number;
  customer_id: string | null;
}
export interface SalesDocumentDetail extends SalesDocumentSummary {
  draft_input: Record<string, unknown> | null;
  source_document_id: string | null;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  currency: string;
  remarks: string;
  party_snapshot: Record<string, unknown>;
  organization_snapshot: Record<string, unknown>;
  terms_snapshot: Record<string, unknown>;
  balance: {
    amount: string;
    allocated: string;
    paid: string;
    remaining: string;
    basis: string;
  } | null;
  lines: Array<{
    id: string;
    product_id: string;
    uom_id: string;
    quantity: string;
    base_quantity: string;
    unit_price: string | null;
    unit_discount: string | null;
    gross_amount: string | null;
    product_snapshot: Record<string, unknown>;
    tax_snapshot: Record<string, string> | null;
    location_id: string | null;
    batch_id: string | null;
    serial_numbers: string[];
    issue_cost: string | null;
  }>;
  payments: Array<{
    method: string;
    amount: string;
    tendered: string;
    reference: string | null;
    verification_status: string;
  }>;
  applied_schemes?: SalesAppliedSchemeSummaryDto[];
  history: Array<{ action: string; status: string; reason: string | null; created_at: string }>;
}

export type SalesTemplateVisibility = 'PERSONAL' | 'SHARED';
export type SalesTemplateStatus = 'ACTIVE' | 'ARCHIVED';

export interface SalesOrderTemplateLineDto {
  id: string;
  line_number: number;
  product_id: string;
  product_code: string;
  product_name: string;
  uom_id: string;
  uom_code: string;
  quantity: string;
  notes: string;
  current_selling_price: string | null;
  active: boolean;
  archived: boolean;
}

export interface SalesOrderTemplateSummary {
  id: string;
  name: string;
  description: string;
  customer_id: string | null;
  customer_name?: string | null;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  visibility: SalesTemplateVisibility;
  status: SalesTemplateStatus;
  owner_user_id: string;
  version: number;
  line_count: number;
  created_at: string;
  updated_at: string;
}

export interface SalesOrderTemplateDetail extends SalesOrderTemplateSummary {
  lines: SalesOrderTemplateLineDto[];
}

export interface SalesOrderImportPreviewRowError {
  rowNumber: number;
  productCode?: string;
  field: string;
  message: string;
}

export interface SalesOrderImportValidatedLine {
  rowNumber: number;
  productId: string;
  productCode: string;
  productName: string;
  uomId: string;
  uomCode: string;
  quantity: string;
  baseQuantity: string;
  unitPrice: string | null;
  unitDiscount: string | null;
  rateSource: 'IMPORTED' | 'CUSTOMER_PRICE_BOOK' | 'CATALOG_DEFAULT' | 'RESTRICTED';
  remarks: string;
  requestedSchemeCode: string | null;
  eligibleSchemeId: string | null;
  eligibleSchemeName: string | null;
  eligibleSchemeBenefitPreview: string | null;
  eligibleFreeQuantityPreview: string | null;
  lineTaxAmount: string | null;
  lineGrossAmount: string | null;
}

export interface SalesOrderImportPreviewRequest {
  sourceFormat: 'CSV' | 'XLSX';
  csvText?: string;
  xlsxBase64?: string;
  organizationId: string;
  branchId: string;
  warehouseId: string;
  customerId?: string;
  documentDate: string;
  placeOfSupply: string;
  freight?: string;
  additionalCharges?: string;
  idempotencyKey?: string;
}

export interface SalesOrderImportPreviewResponse {
  sourceFormat: 'CSV' | 'XLSX';
  requestHash: string;
  mutatedDatabase: false;
  totalRows: number;
  validCount: number;
  errorCount: number;
  headers: string[];
  validLines: SalesOrderImportValidatedLine[];
  errors: SalesOrderImportPreviewRowError[];
  authoritativeQuote: {
    currency: string;
    tax: string | null;
    total: string | null;
    appliedSchemes: SalesAppliedSchemeSummaryDto[];
  } | null;
}

export interface SalesAvailableSchemeDto {
  lineIndex: number;
  paidLine: number;
  productId: string;
  schemeId: string;
  code: string;
  name: string;
  schemeType: string;
  channel: 'PRIMARY' | 'SECONDARY' | 'BOTH';
  priority: number;
  exclusive: boolean;
  stackable: boolean;
  eligible: boolean;
  ineligibleReason: string | null;
  applied: boolean;
  previewMonetaryBenefit: string;
  previewDiscountPerUnit: string;
  previewFreeQuantity: string;
  previewFreeProductId: string | null;
  remainingBudget: string | null;
  startsOn: string;
  endsOn: string;
}

export interface SalesAppliedSchemeSummaryDto {
  id: string;
  code: string;
  name: string;
  schemeType?: string;
  channel?: string;
  paidLine: number;
  freeLine: number | null;
  monetaryBenefit: string;
  freeQuantity: string;
  freeProductId?: string | null;
}

export interface SalesQuoteResponseDto {
  total: string;
  currency: string;
  subtotal?: string;
  taxTotal?: string;
  discountTotal?: string;
  lines: Array<{
    product_id: string;
    uom_id: string;
    quantity: string;
    base_quantity: string;
    unit_price: string;
    unit_discount: string;
    gross_amount: string;
    tax_snapshot: Record<string, string>;
    product_snapshot: Record<string, unknown>;
  }>;
  appliedSchemes?: SalesAppliedSchemeSummaryDto[];
  availableSchemes?: SalesAvailableSchemeDto[];
}

export interface SalesRetailerFilterOptionsDto {
  territories: Array<{ id: string; code: string; name: string; organization_id: string; branch_id: string }>;
  routes: Array<{
    id: string;
    territory_id: string;
    code: string;
    name: string;
    day_of_week: number | null;
    assigned_user_id: string | null;
  }>;
  beatPlans: Array<{
    id: string;
    territory_id: string;
    route_id: string;
    user_id: string;
    plan_date: string;
    status: string;
  }>;
  salesReps: Array<{
    user_id: string;
    display_name: string;
    territory_id: string | null;
  }>;
  outletTypes: Array<{ code: string; label: string }>;
}
export interface PosSession {
  id: string;
  register_id: string;
  name: string;
  status: string;
  version: number;
  opening_cash: string;
  expected_cash: string;
  declared_cash: string | null;
  variance: string | null;
  totals?: Array<{ method: string; amount: string; change: string }>;
}
