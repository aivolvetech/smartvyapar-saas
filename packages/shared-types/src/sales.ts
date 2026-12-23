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
  customer_name?: string | null;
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
  history: Array<{ action: string; status: string; reason: string | null; created_at: string }>;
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

/** Calendar month in the requested year, scoped to one authorized warehouse. */
export interface SalesOrderMonth {
  month: number;
  states: Array<{ status: string; count: number }>;
  orderAmount: string | null;
  linkedPostedInvoiceAmount: string | null;
}
export interface SalesOrderMonthlySummary {
  year: number;
  months: SalesOrderMonth[];
}
