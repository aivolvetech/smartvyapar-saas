export type PurchaseDocumentKind = 'ORDER' | 'RECEIPT' | 'INVOICE' | 'RETURN' | 'DEBIT_NOTE';

export interface PurchaseDocumentSummary {
  id: string;
  kind: PurchaseDocumentKind;
  number: string;
  status: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  document_date: string;
  expected_delivery_date: string | null;
  reference: string | null;
  payment_terms: string;
  remarks: string;
  currency: string;
  freight: string | null;
  additional_charges: string | null;
  total: string | null;
  version: number;
  order_id: string | null;
  source_document_id: string | null;
}

export interface PurchaseDocumentLine {
  id: string;
  line_number: number;
  product_id: string;
  uom_id: string;
  quantity: string;
  base_quantity: string;
  outstanding_base_quantity?: string;
  unit_price: string | null;
  unit_discount: string | null;
  gross_amount: string | null;
  location_id: string | null;
  batch_id: string | null;
  serial_numbers: string[];
}

export interface PurchaseDocumentDetail extends PurchaseDocumentSummary {
  lines: PurchaseDocumentLine[];
  history: Array<{
    version: number;
    action: string;
    status: string;
    reason: string | null;
    created_at: string;
  }>;
}

export interface PurchaseOrderLineInput {
  productId: string;
  uomId: string;
  quantity: string;
  unitPrice: string;
  unitDiscount?: string;
}

export interface PurchaseOrderData {
  organizationId: string;
  branchId: string;
  warehouseId: string;
  supplierId: string;
  documentDate: string;
  expectedDeliveryDate?: string;
  paymentTerms?: string;
  freight?: string;
  additionalCharges?: string;
  remarks?: string;
  lines: PurchaseOrderLineInput[];
}

export type PurchaseTemplateVisibility = 'PERSONAL' | 'SHARED';
export type PurchaseTemplateStatus = 'ACTIVE' | 'ARCHIVED';
export interface PurchaseTemplateLineDto {
  id: string;
  line_number: number;
  product_id: string;
  product_code: string;
  product_name: string;
  uom_id: string;
  uom_code: string;
  quantity: string;
  current_purchase_price: string | null;
  active: boolean;
  archived: boolean;
}
export interface PurchaseTemplateSummary {
  id: string;
  name: string;
  description: string;
  supplier_id: string | null;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  visibility: PurchaseTemplateVisibility;
  status: PurchaseTemplateStatus;
  owner_user_id: string;
  version: number;
  line_count: number;
  created_at: string;
  updated_at: string;
}
export interface PurchaseTemplateDetail extends PurchaseTemplateSummary {
  lines: PurchaseTemplateLineDto[];
}

export interface PurchasePostingRequest {
  idempotencyKey: string;
  documentDate: string;
  reference: string;
  remarks?: string;
}

export interface PurchaseStockTracking {
  locationId?: string;
  batchNumber?: string;
  manufacturingDate?: string;
  expiryDate?: string;
  serialNumbers?: string[];
}

export interface PurchaseReceiptRequest extends PurchasePostingRequest {
  lines: Array<
    PurchaseStockTracking & {
      orderLineId: string;
      quantity: string;
      rejectedQuantity?: string;
      damaged?: boolean;
    }
  >;
}

export interface PurchaseInvoiceRequest extends PurchasePostingRequest {
  matching: 'TWO_WAY' | 'THREE_WAY';
  lines: Array<{ sourceLineId: string; quantity: string; unitPrice?: string }>;
  freight?: string;
  additionalCharges?: string;
  rounding?: string;
}

export interface PurchaseReturnRequest extends PurchasePostingRequest {
  invoiceId?: string;
  reason: string;
  lines: Array<{ receiptLineId: string; quantity: string; serialNumbers?: string[] }>;
}

export interface PurchaseOrderImportPreviewRowError {
  rowNumber: number;
  productCode?: string;
  field: string;
  message: string;
}

export interface PurchaseOrderImportValidatedLine {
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
  rateSource: 'IMPORTED' | 'SUPPLIER_LAST_QUOTED' | 'CATALOG_DEFAULT' | 'RESTRICTED';
  remarks: string;
  requestedSchemeCode: string | null;
  eligibleSchemeId: string | null;
  eligibleSchemeName: string | null;
  eligibleSchemeBenefitPreview: string | null;
  eligibleFreeQuantityPreview: string | null;
  lineTaxAmount: string | null;
  lineGrossAmount: string | null;
}

export interface PurchaseOrderImportPreviewRequest {
  sourceFormat: 'CSV' | 'XLSX';
  csvText?: string;
  xlsxBase64?: string;
  organizationId: string;
  branchId: string;
  warehouseId: string;
  supplierId: string;
  documentDate: string;
  freight?: string;
  additionalCharges?: string;
  idempotencyKey?: string;
}

export interface PurchaseOrderImportPreviewResponse {
  sourceFormat: 'CSV' | 'XLSX';
  requestHash: string;
  mutatedDatabase: false;
  totalRows: number;
  validCount: number;
  errorCount: number;
  headers: string[];
  validLines: PurchaseOrderImportValidatedLine[];
  errors: PurchaseOrderImportPreviewRowError[];
  authoritativeQuote: {
    currency: string;
    tax: string | null;
    total: string | null;
  } | null;
}

export type PurchaseSchemeType =
  | 'PERCENT'
  | 'FIXED'
  | 'PER_UNIT'
  | 'QUANTITY_SLAB'
  | 'VALUE_SLAB'
  | 'BUY_X_GET_Y'
  | 'FREE_PRODUCT'
  | 'PROMOTIONAL_PRICE'
  | 'SUPPLIER_PRODUCT_OFFER';

export type PurchaseSchemeCommercialMode = 'INTERNAL_OFFER' | 'SUPPLIER_CONFIRMED';
export type PurchaseSchemeApprovalStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
export type PurchaseSchemeLifecycleStatus = 'INACTIVE' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED';

export interface PurchaseSchemeSlabRule {
  minThreshold: string;
  discountPercent?: string;
  discountAmount?: string;
  perUnitDiscount?: string;
  freeQuantity?: string;
}

export interface PurchaseSchemeDto {
  id: string;
  organizationId: string;
  branchId: string | null;
  supplierId: string;
  productId: string | null;
  categoryId: string | null;
  brandId: string | null;
  uomId: string | null;
  code: string;
  name: string;
  description: string;
  schemeType: PurchaseSchemeType;
  commercialMode: PurchaseSchemeCommercialMode;
  supplierAgreementRef: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  startsOn: string;
  endsOn: string;
  minQuantity: string;
  minValue: string;
  discountPercent: string;
  discountAmount: string;
  perUnitDiscount: string;
  promotionalUnitPrice: string | null;
  slabs: PurchaseSchemeSlabRule[];
  buyQuantity: string | null;
  freeQuantity: string | null;
  freeProductId: string | null;
  freeUomId: string | null;
  maximumBenefit: string | null;
  budgetCap: string | null;
  reservedBenefit: string;
  priority: number;
  stackable: boolean;
  exclusive: boolean;
  status: PurchaseSchemeApprovalStatus;
  lifecycleStatus: PurchaseSchemeLifecycleStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseSchemePreviewBenefitDto {
  schemeId: string;
  schemeCode: string;
  schemeName: string;
  schemeType: PurchaseSchemeType;
  commercialMode: PurchaseSchemeCommercialMode;
  eligible: boolean;
  reason?: string;
  previewDiscountAmount: string;
  previewFreeQuantity: string;
  previewFreeProductId: string | null;
  previewNetUnitPrice: string;
  financialSettlementStatus: 'PENDING_FINANCIAL_APPROVAL';
  affectsPostedValuationOrGst: false;
}

export interface PurchaseAppliedSchemeDto {
  id: string;
  purchaseOrderId: string;
  purchaseLineId: string;
  schemeId: string;
  schemeCode: string;
  schemeName: string;
  schemeType: PurchaseSchemeType;
  commercialMode: PurchaseSchemeCommercialMode;
  status: 'APPLIED' | 'REMOVED';
  financialSettlementStatus: 'PENDING_FINANCIAL_APPROVAL' | 'SETTLED';
  previewDiscountAmount: string;
  previewFreeQuantity: string;
  previewFreeProductId: string | null;
  previewNetUnitPrice: string;
  version: number;
  appliedAt: string;
}

export interface PurchaseAppliedSchemeHistoryDto {
  id: string;
  purchaseOrderId: string;
  purchaseLineId: string;
  schemeId: string;
  schemeCode: string;
  eventType: 'APPLIED' | 'RECALCULATED' | 'REMOVED' | 'REJECTED';
  previewDiscountAmount: string;
  previewFreeQuantity: string;
  reason: string;
  actorUserId: string;
  happenedAt: string;
}
