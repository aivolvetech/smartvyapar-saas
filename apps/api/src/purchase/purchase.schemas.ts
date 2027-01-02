import { z } from 'zod';
import { uuidSchema } from '../common/validation.js';

const quantity = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const money = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
const date = z.iso.date();
export const purchaseKinds = ['ORDER', 'RECEIPT', 'INVOICE', 'RETURN', 'DEBIT_NOTE'] as const;
export const purchaseKind = z.enum(purchaseKinds);
export type PurchaseKind = z.infer<typeof purchaseKind>;
export const purchaseActions = z.enum(['SUBMIT', 'APPROVE', 'CONFIRM', 'CLOSE', 'CANCEL']);
export type PurchaseAction = z.infer<typeof purchaseActions>;

export const orderInput = z.strictObject({
  organizationId: uuidSchema,
  branchId: uuidSchema,
  warehouseId: uuidSchema,
  supplierId: uuidSchema,
  documentDate: date,
  financialYearId: uuidSchema.optional(),
  expectedDeliveryDate: date.optional(),
  paymentTerms: z.string().trim().max(200).optional(),
  freight: money.optional(),
  additionalCharges: money.optional(),
  remarks: z.string().trim().max(1000).optional(),
  customData: z.record(z.string(), z.unknown()).optional(),
  recordTypeId: uuidSchema.optional(),
  lines: z
    .array(
      z.strictObject({
        productId: uuidSchema,
        uomId: uuidSchema,
        quantity,
        unitPrice: money,
        unitDiscount: money.optional()
      })
    )
    .min(1)
    .max(100)
});
export type OrderInput = z.infer<typeof orderInput>;

export const createOrder = orderInput.extend({
  idempotencyKey: z.string().trim().min(8).max(96)
});
export const editOrder = orderInput.extend({ version: z.number().int().positive() });
export const orderTransition = z.strictObject({
  version: z.number().int().positive(),
  reason: z.string().trim().min(3).max(300).optional()
});
export const purchaseList = z.object({
  kind: purchaseKind.default('ORDER'),
  warehouseId: uuidSchema,
  search: z.string().trim().max(80).optional(),
  orderId: uuidSchema.optional(),
  needsInvoiceMatching: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  status: z
    .string()
    .regex(/^[A-Z_]{1,24}$/)
    .optional(),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25)
});

const postingInput = z.strictObject({
  idempotencyKey: z.string().trim().min(8).max(96),
  documentDate: date,
  reference: z.string().trim().min(1).max(120),
  remarks: z.string().trim().max(1000).optional()
});
export const receiptInput = postingInput.extend({
  lines: z
    .array(
      z.strictObject({
        orderLineId: uuidSchema,
        quantity,
        rejectedQuantity: quantity.optional(),
        locationId: uuidSchema.optional(),
        batchNumber: z.string().trim().min(1).max(80).optional(),
        manufacturingDate: date.optional(),
        expiryDate: date.optional(),
        serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
        damaged: z.boolean().optional()
      })
    )
    .min(1)
    .max(100)
});
export type ReceiptInput = z.infer<typeof receiptInput>;

export const invoiceInput = postingInput.extend({
  matching: z.enum(['TWO_WAY', 'THREE_WAY']).default('THREE_WAY'),
  freight: money.optional(),
  additionalCharges: money.optional(),
  rounding: z
    .string()
    .regex(/^-?\d{1,2}(\.\d{1,4})?$/)
    .optional(),
  lines: z
    .array(
      z.strictObject({
        sourceLineId: uuidSchema,
        quantity,
        unitPrice: money.optional()
      })
    )
    .min(1)
    .max(100)
});
export type InvoiceInput = z.infer<typeof invoiceInput>;

export const returnInput = postingInput.extend({
  invoiceId: uuidSchema.optional(),
  reason: z.string().trim().min(3).max(300),
  lines: z
    .array(
      z.strictObject({
        receiptLineId: uuidSchema,
        quantity,
        serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).optional()
      })
    )
    .min(1)
    .max(100)
});
export type ReturnInput = z.infer<typeof returnInput>;
export const debitNoteInput = postingInput;
export type DebitNoteInput = z.infer<typeof debitNoteInput>;

export const purchaseReversal = z.strictObject({
  version: z.number().int().positive(),
  reason: z.string().trim().min(3).max(300)
});

const templateLine = z.strictObject({
  productId: uuidSchema,
  uomId: uuidSchema,
  quantity
});
export const purchaseTemplateCreate = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional(),
  supplierId: uuidSchema.nullable().optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema.nullable().optional(),
  visibility: z.enum(['PERSONAL', 'SHARED']).default('PERSONAL'),
  lines: z.array(templateLine).min(1).max(500)
});
export type PurchaseTemplateCreate = z.infer<typeof purchaseTemplateCreate>;
export const purchaseTemplateEdit = purchaseTemplateCreate.extend({
  version: z.number().int().positive()
});
export type PurchaseTemplateEdit = z.infer<typeof purchaseTemplateEdit>;
export const purchaseTemplateList = z.object({
  search: z.string().trim().max(80).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25)
});

const directLine = orderInput.shape.lines.element.extend({
  locationId: uuidSchema.optional(),
  batchNumber: z.string().trim().min(1).max(80).optional(),
  manufacturingDate: date.optional(),
  expiryDate: date.optional(),
  serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).optional()
});
export const directPurchase = createOrder
  .omit({
    expectedDeliveryDate: true,
    recordTypeId: true,
    customData: true
  })
  .extend({
    reference: z.string().trim().min(1).max(120),
    lines: z.array(directLine).min(1).max(100)
  });
export type DirectPurchaseInput = z.infer<typeof directPurchase>;

export const purchaseOrderImportPreviewSchema = z.strictObject({
  sourceFormat: z.enum(['CSV', 'XLSX']),
  csvText: z.string().max(1_500_000).optional(),
  xlsxBase64: z.string().max(6_000_000).optional(),
  organizationId: uuidSchema,
  branchId: uuidSchema,
  warehouseId: uuidSchema,
  supplierId: uuidSchema,
  documentDate: date,
  freight: money.optional(),
  additionalCharges: money.optional(),
  idempotencyKey: z.string().trim().min(8).max(96).optional()
});
export type PurchaseOrderImportPreviewInput = z.infer<typeof purchaseOrderImportPreviewSchema>;

export const purchaseSchemeTypes = [
  'PERCENT',
  'FIXED',
  'PER_UNIT',
  'QUANTITY_SLAB',
  'VALUE_SLAB',
  'BUY_X_GET_Y',
  'FREE_PRODUCT',
  'PROMOTIONAL_PRICE',
  'SUPPLIER_PRODUCT_OFFER'
] as const;

const slabRuleSchema = z.strictObject({
  minThreshold: quantity,
  discountPercent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).optional(),
  discountAmount: money.optional(),
  perUnitDiscount: money.optional(),
  freeQuantity: quantity.optional()
});

export const purchaseSchemeCreateSchema = z.strictObject({
  organizationId: uuidSchema,
  branchId: uuidSchema.nullable().optional(),
  supplierId: uuidSchema,
  productId: uuidSchema.nullable().optional(),
  categoryId: uuidSchema.nullable().optional(),
  brandId: uuidSchema.nullable().optional(),
  uomId: uuidSchema.nullable().optional(),
  code: z.string().trim().regex(/^[A-Z0-9_-]{2,32}$/),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional(),
  schemeType: z.enum(purchaseSchemeTypes),
  commercialMode: z.enum(['INTERNAL_OFFER', 'SUPPLIER_CONFIRMED']).default('INTERNAL_OFFER'),
  supplierAgreementRef: z.string().trim().min(2).max(120).nullable().optional(),
  confirmedByName: z.string().trim().min(2).max(120).nullable().optional(),
  startsOn: date,
  endsOn: date,
  minQuantity: quantity.optional(),
  minValue: money.optional(),
  discountPercent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).optional(),
  discountAmount: money.optional(),
  perUnitDiscount: money.optional(),
  promotionalUnitPrice: money.nullable().optional(),
  slabs: z.array(slabRuleSchema).max(20).optional(),
  buyQuantity: quantity.nullable().optional(),
  freeQuantity: quantity.nullable().optional(),
  freeProductId: uuidSchema.nullable().optional(),
  freeUomId: uuidSchema.nullable().optional(),
  maximumBenefit: money.nullable().optional(),
  budgetCap: money.nullable().optional(),
  priority: z.number().int().min(0).max(10000).default(100),
  stackable: z.boolean().default(false),
  exclusive: z.boolean().default(false)
});
export type PurchaseSchemeCreateInput = z.infer<typeof purchaseSchemeCreateSchema>;

export const purchaseSchemeEditSchema = purchaseSchemeCreateSchema.extend({
  version: z.number().int().positive(),
  reason: z.string().trim().min(3).max(500).optional()
});
export type PurchaseSchemeEditInput = z.infer<typeof purchaseSchemeEditSchema>;

export const purchaseSchemeListSchema = z.object({
  supplierId: uuidSchema.optional(),
  organizationId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  productId: uuidSchema.optional(),
  status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED']).optional(),
  lifecycleStatus: z.enum(['INACTIVE', 'ACTIVE', 'EXPIRED', 'CANCELLED']).optional(),
  search: z.string().trim().max(80).optional(),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25)
});

export const purchaseSchemeTransitionSchema = z.strictObject({
  version: z.number().int().positive(),
  reason: z.string().trim().min(3).max(500)
});

export const purchaseSchemeEligibleQuerySchema = z.strictObject({
  organizationId: uuidSchema,
  branchId: uuidSchema.optional(),
  supplierId: uuidSchema,
  productId: uuidSchema,
  uomId: uuidSchema,
  quantity,
  unitPrice: money,
  documentDate: date
});

export const purchaseSchemePreviewSchema = purchaseSchemeEligibleQuerySchema.extend({
  schemeId: uuidSchema
});

export const purchaseApplyLineSchemeSchema = z.strictObject({
  schemeId: uuidSchema,
  reason: z.string().trim().min(2).max(500).optional()
});

export const purchaseRemoveLineSchemeSchema = z.strictObject({
  schemeId: uuidSchema.optional(),
  reason: z.string().trim().min(2).max(500).default('Removed by procurement user')
});
