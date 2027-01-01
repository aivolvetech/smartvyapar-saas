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
