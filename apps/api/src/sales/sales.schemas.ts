import { z } from 'zod';
import { uuidSchema as uuid } from '../common/validation.js';
export const quantity = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
export const money = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
export const key = z.string().trim().min(8).max(96);
export const reason = z.string().trim().min(3).max(300);
export const kinds = z.enum(['ORDER', 'QUOTATION', 'DELIVERY', 'INVOICE', 'RETURN', 'CREDIT_NOTE']);
export type SalesKind = z.infer<typeof kinds>;
export const address = z.strictObject({
  line1: z.string().trim().min(1).max(240),
  line2: z.string().max(240).default(''),
  city: z.string().max(100),
  state: z.string().max(100),
  state_code: z.string().regex(/^\d{2}$/),
  postal_code: z.string().regex(/^\d{6}$/),
  country: z.literal('IN').default('IN')
});
export const tracking = z.strictObject({
  locationId: uuid.optional(),
  batchId: uuid.optional(),
  serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
  reservationId: uuid.optional()
});
export const line = tracking.extend({
  productId: uuid,
  uomId: uuid,
  quantity,
  unitPrice: money.optional(),
  unitDiscount: money.optional(),
  selectedSchemeIds: z.array(uuid).max(10).optional()
});
export const saleInput = z.strictObject({
  organizationId: uuid,
  branchId: uuid,
  warehouseId: uuid,
  customerId: uuid.optional(),
  documentDate: z.iso.date(),
  financialYearId: uuid.optional(),
  expectedDeliveryDate: z.iso.date().optional(),
  reference: z.string().trim().max(120).optional(),
  salespersonId: uuid.optional(),
  source: z.enum(['MANUAL', 'POS', 'PORTAL', 'INTEGRATION']).default('MANUAL'),
  billingAddress: address.optional(),
  shippingAddress: address.optional(),
  placeOfSupply: z.string().regex(/^\d{2}$/),
  paymentTerms: z.string().max(200).optional(),
  dueDate: z.iso.date().optional(),
  documentDiscount: money.default('0'),
  freight: money.default('0'),
  additionalCharges: money.default('0'),
  rounding: z
    .string()
    .regex(/^-?0(?:\.\d{1,2})?$/)
    .default('0'),
  remarks: z.string().max(1000).default(''),
  recordTypeId: uuid.optional(),
  customData: z.record(z.string(), z.unknown()).optional(),
  applySchemes: z.boolean().optional(),
  lines: z.array(line).min(1).max(100)
});
export const createSale = saleInput.extend({ idempotencyKey: key });
export type SaleInput = z.infer<typeof saleInput>;
export const selectedLines = z
  .array(tracking.extend({ sourceLineId: uuid, quantity }))
  .min(1)
  .max(100);
export const derive = z.strictObject({
  idempotencyKey: key,
  documentDate: z.iso.date(),
  reference: z.string().max(120).optional(),
  lines: selectedLines,
  remarks: z.string().max(1000).default('')
});
export type DeriveInput = z.infer<typeof derive>;
export const returnSale = derive.extend({
  reason,
  disposition: z.enum(['SELLABLE', 'DAMAGED', 'EXPIRED']).default('SELLABLE')
});
export const payment = z
  .strictObject({
    method: z.enum(['CASH', 'UPI', 'CARD']),
    amount: money,
    tendered: money.optional(),
    reference: z.string().trim().min(1).max(120).optional()
  })
  .superRefine((p, ctx) => {
    if (p.method === 'CARD' && p.reference && /^[\d -]{13,25}$/.test(p.reference))
      ctx.addIssue({
        code: 'custom',
        message: 'Use a processor reference, never a card number',
        path: ['reference']
      });
  });
export const checkout = createSale.extend({
  sessionId: uuid,
  payments: z.array(payment).max(10),
  creditOverrideReason: reason.optional()
});
export const postInvoice = z.strictObject({
  version: z.number().int().positive(),
  payments: z.array(payment).max(10).default([]),
  creditOverrideReason: reason.optional()
});
export const transition = z.strictObject({
  version: z.number().int().positive(),
  reason: reason.optional()
});
export const listQuery = z.object({
  kind: kinds.default('ORDER'),
  warehouseId: uuid,
  search: z.string().max(80).default(''),
  status: z.string().max(30).optional(),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(['DATE_DESC', 'DATE_ASC', 'NUMBER']).default('DATE_DESC')
});
export const salesCatalog = {
  ORDER: { object: 'sales_order', feature: 'sales_orders' },
  QUOTATION: { object: 'sales_quotation', feature: 'sales_orders' },
  DELIVERY: { object: 'sales_delivery', feature: 'sales_orders' },
  INVOICE: { object: 'sales_invoice', feature: 'sales_invoices' },
  RETURN: { object: 'sales_return', feature: 'sales_returns' },
  CREDIT_NOTE: { object: 'sales_credit_note', feature: 'sales_returns' }
} as const;

export const salesTemplateLineInput = z.strictObject({
  productId: uuid,
  uomId: uuid,
  quantity,
  notes: z.string().trim().max(300).default('')
});

export const salesTemplateCreate = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(''),
  customerId: uuid.nullable().optional(),
  organizationId: uuid.nullable().optional(),
  branchId: uuid.nullable().optional(),
  warehouseId: uuid.nullable().optional(),
  visibility: z.enum(['PERSONAL', 'SHARED']).default('PERSONAL'),
  lines: z.array(salesTemplateLineInput).min(1).max(100)
});

export const salesTemplateEdit = salesTemplateCreate.extend({
  version: z.number().int().positive()
});

export const salesTemplateClone = z.strictObject({
  name: z.string().trim().min(1).max(120),
  visibility: z.enum(['PERSONAL', 'SHARED']).default('PERSONAL')
});

export const salesTemplateListQuery = z.object({
  search: z.string().trim().max(80).default(''),
  status: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
  customerId: uuid.optional(),
  warehouseId: uuid.optional(),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

export const salesImportTemplateQuery = z.object({
  format: z.enum(['CSV', 'XLSX']).default('XLSX')
});

export const salesImportPreview = z.strictObject({
  sourceFormat: z.enum(['CSV', 'XLSX']),
  csvText: z.string().max(1_600_000).optional(),
  xlsxBase64: z.string().max(6_000_000).optional(),
  organizationId: uuid,
  branchId: uuid,
  warehouseId: uuid,
  customerId: uuid.optional(),
  documentDate: z.iso.date(),
  placeOfSupply: z.string().regex(/^\d{2}$/),
  freight: money.default('0'),
  additionalCharges: money.default('0'),
  idempotencyKey: z.string().trim().min(8).max(96).optional()
});

export type SalesTemplateCreateInput = z.infer<typeof salesTemplateCreate>;
export type SalesTemplateEditInput = z.infer<typeof salesTemplateEdit>;
export type SalesImportPreviewInput = z.infer<typeof salesImportPreview>;
