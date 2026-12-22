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
  unitDiscount: money.optional()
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
  source: z.enum(['MANUAL', 'POS', 'PORTAL', 'INTEGRATION']).optional(),
  fromDate: z.iso.date().optional(),
  toDate: z.iso.date().optional(),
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
