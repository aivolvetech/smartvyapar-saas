/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from 'zod';
import type { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import type { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import type { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import type { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import type { PricingService } from '../master-data/pricing.service.js';
import type { PurchaseOrderService } from '../purchase/purchase-order.service.js';
import type { PurchasePostingService } from '../purchase/purchase-posting.service.js';
import type { SalesDocumentService } from '../sales/sales-document.service.js';
import type { SalesPostingService } from '../sales/sales-posting.service.js';
import type { SalesSettlementService } from '../sales/sales-settlement.service.js';
import {
  resolveActionOrgBranchWarehouse,
  resolvePartyRef,
  resolveProductRef,
  resolveUomId
} from './action-entity-resolver.helper.js';
import type { BusinessActionDefinition } from './action-registry.types.js';

export interface ExtendedDomainHandlerDeps {
  catalog: MasterDataCatalogService;
  party: MasterDataPartyService;
  pricing: PricingService;
  salesDocs: SalesDocumentService;
  salesPosting: SalesPostingService;
  salesSettlement: SalesSettlementService;
  purchaseOrders: PurchaseOrderService;
  purchasePosting: PurchasePostingService;
  inventoryTx: InventoryTransactionService;
  inventoryOps: InventoryOperationsService;
}

function defaultExpiresAt(): string {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const linePatchSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1),
  uom: z.string().trim().max(40).optional(),
  uomId: z.string().uuid().optional(),
  unitPrice: z.string().trim().optional(),
  unitDiscount: z.string().trim().optional()
});

const updateDraftSalesOrderSchema = z.object({
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().trim().max(80).optional(),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(linePatchSchema).min(1).max(25)
});

const salesReturnSchema = z.object({
  invoiceId: z.string().uuid().optional(),
  invoiceNumber: z.string().trim().max(80).optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  disposition: z.enum(['SELLABLE', 'DAMAGED', 'QUARANTINE']).default('SELLABLE'),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(z.object({
    sourceLineId: z.string().uuid().optional(),
    productRef: z.string().trim().optional(),
    quantity: z.string().trim().min(1)
  })).min(1).max(25)
});

const salesCreditNoteSchema = z.object({
  returnId: z.string().uuid().optional(),
  returnNumber: z.string().trim().max(80).optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  remarks: z.string().trim().max(400).optional(),
  postImmediately: z.boolean().default(true)
});

const salesDeliverySchema = z.object({
  orderId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(80).optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  remarks: z.string().trim().max(400).optional(),
  postImmediately: z.boolean().default(true)
});

const reverseSalesDocSchema = z.object({
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().trim().max(80).optional(),
  reason: z.string().trim().min(3).max(300)
});

const updateDraftPurchaseOrderSchema = z.object({
  orderId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(80).optional(),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(linePatchSchema).min(1).max(25)
});

const purchaseInvoiceSchema = z.object({
  orderId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(80).optional(),
  receiptId: z.string().uuid().optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().min(1).max(80).optional(),
  remarks: z.string().trim().max(400).optional(),
  draft: z.boolean().default(false)
});

const purchaseReturnSchema = z.object({
  receiptId: z.string().uuid().optional(),
  receiptNumber: z.string().trim().max(80).optional(),
  invoiceId: z.string().uuid().optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().max(80).optional(),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(z.object({
    receiptLineId: z.string().uuid().optional(),
    productRef: z.string().trim().optional(),
    quantity: z.string().trim().min(1)
  })).min(1).max(25)
});

const purchaseDebitNoteSchema = z.object({
  returnId: z.string().uuid().optional(),
  returnNumber: z.string().trim().max(80).optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().max(80).optional(),
  remarks: z.string().trim().max(400).optional()
});

const reversePurchaseDocSchema = z.object({
  kind: z.enum(['RECEIPT', 'INVOICE', 'RETURN', 'DEBIT_NOTE']),
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().trim().max(80).optional(),
  reason: z.string().trim().min(3).max(300)
});

const createUomSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(80),
  unitCategory: z.enum(['COUNT', 'WEIGHT', 'VOLUME', 'LENGTH', 'AREA', 'TIME', 'PACKAGING']).default('COUNT'),
  decimalAllowed: z.boolean().default(false),
  decimalPlaces: z.number().int().min(0).max(6).default(0)
});

const createTaxRateSchema = z.object({
  taxCode: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(100),
  taxType: z.enum(['GST', 'EXEMPT', 'NIL_RATED', 'ZERO_RATED', 'NON_GST']).default('GST'),
  ratePercent: z.string().trim(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});

const addCustomerAddressSchema = z.object({
  customerRef: z.string().trim().min(1).max(160).optional(),
  customerId: z.string().uuid().optional(),
  addressType: z.enum(['BILLING', 'SHIPPING']).default('SHIPPING'),
  label: z.string().trim().max(80).optional(),
  line1: z.string().trim().min(2).max(200),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  stateCode: z.string().trim().length(2).optional(),
  postalCode: z.string().trim().max(20).optional(),
  isDefault: z.boolean().default(true)
});

const createPriceBookSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(140),
  bookType: z.enum(['STANDARD', 'RETAIL', 'WHOLESALE', 'DISTRIBUTOR', 'SPECIAL', 'CONTRACT']).default('STANDARD'),
  currency: z.string().trim().length(3).default('INR')
});

const deleteUnusedMasterSchema = z.object({
  entityType: z.enum(['PRODUCT', 'CUSTOMER', 'SUPPLIER', 'CATEGORY', 'BRAND']),
  recordId: z.string().uuid(),
  reason: z.string().trim().min(3).max(300)
});

const goodsReceiptOrIssueSchema = z.object({
  transactionType: z.enum(['GOODS_RECEIPT', 'GOODS_ISSUE']),
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1),
  unitCost: z.string().trim().optional(),
  warehouseId: z.string().uuid().optional(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reason: z.string().trim().max(300).optional()
});

const reverseInventoryTxSchema = z.object({
  transactionId: z.string().uuid().optional(),
  transactionNumber: z.string().trim().max(80).optional(),
  reason: z.string().trim().min(3).max(300)
});

const transitionTransferSchema = z.object({
  transferId: z.string().uuid(),
  action: z.enum(['APPROVE', 'DISPATCH', 'RECEIVE', 'CANCEL']),
  reason: z.string().trim().max(300).optional()
});

const releaseReservationSchema = z.object({
  reservationId: z.string().uuid(),
  reason: z.string().trim().max(300).optional()
});

const stockCountSchema = z.object({
  warehouseId: z.string().uuid().optional(),
  countDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(300).optional()
});

export function buildExtendedDomainActionDefinitions(deps: ExtendedDomainHandlerDeps): BusinessActionDefinition<any>[] {
  return [
    // ================= SALES EXTENSIONS =================
    {
      actionId: 'sales.update_draft_order',
      version: '1.0.0',
      category: 'SALES',
      title: 'Update Draft Sales Order',
      description: 'Update line quantities or remarks of an existing DRAFT sales order.',
      supportedIntents: ['update sales order', 'edit sales order', 'change order quantity'],
      inputSchema: updateDraftSalesOrderSchema,
      requiredFields: ['documentNumber', 'lines'],
      requiredPermissions: ['sales.order.edit'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = updateDraftSalesOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let docId = parsed.data.documentId;
        if (!docId && parsed.data.documentNumber) {
          docId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.documentNumber]
            )
          ).rows[0]?.id;
        }
        if (!docId) return { valid: false, missingFields: ['documentNumber'], clarificationPrompt: 'Specify the draft sales order number or ID to update.' };
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, docId);
        if (doc.kind !== 'ORDER' || doc.status !== 'DRAFT') {
          return { valid: false, validationErrors: [`Sales order ${doc.number} is ${doc.status}; only DRAFT orders can be edited.`] };
        }
        const resolvedLines: Array<{ productId: string; uomId: string; quantity: string; unitPrice?: string; unitDiscount?: string }> = [];
        for (const l of parsed.data.lines) {
          const p = await resolveProductRef(runtime.client, runtime.ctx.tenantId, (l.productId ?? l.productRef)!);
          if (p.status !== 'FOUND') return { valid: false, missingFields: ['lines.productRef'], clarificationPrompt: `Could not resolve product "${l.productRef ?? l.productId}".` };
          const u = await resolveUomId(runtime.client, runtime.ctx.tenantId, l.uomId ?? l.uom, p.product.base_uom_id);
          if (!u) return { valid: false, missingFields: ['lines.uom'], clarificationPrompt: 'Could not resolve UOM.' };
          resolvedLines.push({ productId: p.product.id, uomId: u.id, quantity: l.quantity, unitPrice: l.unitPrice, unitDiscount: l.unitDiscount });
        }
        const saleInput = {
          ...(doc.input_json as Record<string, unknown>),
          organizationId: doc.organization_id,
          branchId: doc.branch_id,
          warehouseId: doc.warehouse_id,
          customerId: doc.customer_id ?? undefined,
          documentDate: doc.document_date,
          source: 'INTEGRATION' as const,
          placeOfSupply: ((doc.terms_snapshot as { placeOfSupply?: string })?.placeOfSupply) ?? '27',
          documentDiscount: String((doc.terms_snapshot as { documentDiscount?: string })?.documentDiscount ?? '0'),
          freight: String(doc.freight ?? '0'),
          additionalCharges: String(doc.additional_charges ?? '0'),
          rounding: String(doc.rounding ?? '0'),
          remarks: parsed.data.remarks ?? doc.remarks ?? '',
          lines: resolvedLines
        };
        const prep = await deps.salesDocs.prepare(runtime.client, runtime.ctx, saleInput, 'ORDER');
        return { valid: true, normalizedInput: { doc, saleInput, preparedTotal: prep.total } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.update_draft_order',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'MEDIUM',
          title: 'Update Draft Sales Order',
          summary: `Update DRAFT Sales Order ${input.doc.number} (${input.saleInput.lines.length} line(s), new total: ${input.doc.currency} ${input.preparedTotal}).`,
          resolvedRecords: [{ entityType: 'sales_order', id: input.doc.id, codeOrNumber: input.doc.number, label: input.doc.number }],
          financialImpact: { currency: input.doc.currency, totalAmount: String(input.preparedTotal), accountingImpactNote: 'Updates DRAFT total; no ledger posting.' },
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { documentId: input.doc.id, total: input.preparedTotal, lines: input.saleInput.lines }
        };
      },
      async execute(runtime, input) {
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, input.doc.id, true);
        if (doc.status !== 'DRAFT' || doc.version !== input.doc.version) {
          throw new Error('Sales order changed or is no longer DRAFT; reload and preview again.');
        }
        await deps.salesDocs.metadata(runtime.client, runtime.ctx, 'ORDER', 'update');
        const p = await deps.salesDocs.prepare(runtime.client, runtime.ctx, input.saleInput, 'ORDER');
        await runtime.client.query(`DELETE FROM sv_data.sales_document_line WHERE tenant_id = $1 AND document_id = $2`, [runtime.ctx.tenantId, doc.id]);
        for (const [i, l] of p.lines.entries()) await deps.salesDocs.insertLine(runtime.client, runtime.ctx.tenantId, doc.id, i + 1, l);
        await runtime.client.query(
          `UPDATE sv_data.sales_document SET total=$3, input_json=$4, party_snapshot=$5, organization_snapshot=$6, terms_snapshot=$7, remarks=$8 WHERE tenant_id=$1 AND id=$2`,
          [runtime.ctx.tenantId, doc.id, p.total, JSON.stringify(input.saleInput), JSON.stringify(p.party), JSON.stringify(p.org), JSON.stringify(p.terms), input.saleInput.remarks]
        );
        await deps.salesDocs.status(runtime.client, runtime.ctx, doc, 'DRAFT', 'EDIT');
        return {
          recordReferences: [{ entityType: 'sales_order', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (DRAFT)` }],
          data: { documentId: doc.id, documentNumber: doc.number, total: p.total },
          message: `Draft Sales Order ${doc.number} updated (Total: ${doc.currency} ${p.total}).`
        };
      }
    },
    {
      actionId: 'sales.create_delivery',
      version: '1.0.0',
      category: 'SALES',
      title: 'Create & Post Sales Delivery',
      description: 'Derive and post a delivery note from a confirmed sales order.',
      supportedIntents: ['create delivery', 'dispatch sales order', 'deliver order'],
      inputSchema: salesDeliverySchema,
      requiredFields: ['orderNumber'],
      requiredPermissions: ['sales.delivery.post'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'sales.reverse_invoice',
      async resolveAndValidate(runtime, raw) {
        const parsed = salesDeliverySchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let orderId = parsed.data.orderId;
        if (!orderId && parsed.data.orderNumber) {
          orderId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.orderNumber]
            )
          ).rows[0]?.id;
        }
        if (!orderId) return { valid: false, missingFields: ['orderNumber'], clarificationPrompt: 'Specify the confirmed sales order number or ID.' };
        const order = await deps.salesDocs.document(runtime.client, runtime.ctx, orderId);
        const lines = await deps.salesDocs.lines(runtime.client, runtime.ctx.tenantId, orderId);
        return { valid: true, normalizedInput: { ...parsed.data, order, lines, documentDate: parsed.data.documentDate ?? todayIso() } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.create_delivery',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'HIGH',
          title: 'Create Sales Delivery',
          summary: `Create ${input.postImmediately ? 'and post ' : ''}Delivery for Sales Order ${input.order.number}.`,
          resolvedRecords: [{ entityType: 'sales_order', id: input.order.id, codeOrNumber: input.order.number, label: input.order.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2). Posting issues warehouse stock.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { orderId: input.order.id, documentDate: input.documentDate }
        };
      },
      async execute(runtime, input) {
        const id = await deps.salesPosting.derive(runtime.client, runtime.ctx, input.order.id, 'DELIVERY', {
          idempotencyKey: runtime.idempotencyKey,
          documentDate: input.documentDate,
          remarks: input.remarks ?? 'Delivery via Vyapar AI',
          lines: input.lines.map((l: any) => ({ sourceLineId: l.id, quantity: String(l.quantity) }))
        });
        let doc = await deps.salesDocs.document(runtime.client, runtime.ctx, id);
        if (input.postImmediately) {
          await deps.salesPosting.post(runtime.client, runtime.ctx, id, { version: doc.version, payments: [] });
          doc = await deps.salesDocs.document(runtime.client, runtime.ctx, id);
        }
        return {
          recordReferences: [{ entityType: 'sales_delivery', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { documentId: doc.id, documentNumber: doc.number, status: doc.status },
          message: `Sales Delivery ${doc.number} (${doc.status}) created.`
        };
      }
    },
    {
      actionId: 'sales.create_return',
      version: '1.0.0',
      category: 'SALES',
      title: 'Create & Post Sales Return',
      description: 'Create a sales return against a posted invoice and return stock to warehouse.',
      supportedIntents: ['create sales return', 'return invoice', 'customer return'],
      inputSchema: salesReturnSchema,
      requiredFields: ['invoiceNumber', 'lines'],
      requiredPermissions: ['sales.return'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: 'sales.reverse_invoice',
      async resolveAndValidate(runtime, raw) {
        const parsed = salesReturnSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let invoiceId = parsed.data.invoiceId;
        if (!invoiceId && parsed.data.invoiceNumber) {
          invoiceId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND kind = 'INVOICE' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.invoiceNumber]
            )
          ).rows[0]?.id;
        }
        if (!invoiceId) return { valid: false, missingFields: ['invoiceNumber'], clarificationPrompt: 'Specify the posted sales invoice number or ID.' };
        const inv = await deps.salesDocs.document(runtime.client, runtime.ctx, invoiceId);
        const invLines = await deps.salesDocs.lines(runtime.client, runtime.ctx.tenantId, invoiceId);
        const mappedLines: Array<{ sourceLineId: string; quantity: string }> = [];
        for (const reqLine of parsed.data.lines) {
          let srcId = reqLine.sourceLineId;
          if (!srcId && reqLine.productRef) {
            const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, reqLine.productRef);
            if (prod.status === 'FOUND') {
              srcId = invLines.find((il) => il.product_id === prod.product.id)?.id;
            }
          }
          if (!srcId && invLines.length === 1) srcId = invLines[0]!.id;
          if (!srcId) return { valid: false, missingFields: ['lines.sourceLineId'], clarificationPrompt: 'Could not match return line to an invoice line.' };
          mappedLines.push({ sourceLineId: srcId, quantity: reqLine.quantity });
        }
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            invoice: inv,
            mappedLines,
            documentDate: parsed.data.documentDate ?? todayIso()
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.create_return',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'HIGH',
          title: 'Create Sales Return',
          summary: `Create ${input.disposition} Sales Return against Invoice ${input.invoice.number}.`,
          resolvedRecords: [{ entityType: 'sales_invoice', id: input.invoice.id, codeOrNumber: input.invoice.number, label: input.invoice.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { invoiceId: input.invoice.id, disposition: input.disposition, lines: input.mappedLines }
        };
      },
      async execute(runtime, input) {
        const retId = await deps.salesPosting.derive(
          runtime.client,
          runtime.ctx,
          input.invoice.id,
          'RETURN',
          {
            idempotencyKey: runtime.idempotencyKey,
            documentDate: input.documentDate,
            remarks: input.remarks ?? 'Sales return via Vyapar AI',
            lines: input.mappedLines
          },
          input.disposition
        );
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, retId);
        return {
          recordReferences: [{ entityType: 'sales_return', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { returnId: doc.id, returnNumber: doc.number, status: doc.status },
          message: `Sales Return ${doc.number} created (${doc.status}).`
        };
      }
    },
    {
      actionId: 'sales.create_credit_note',
      version: '1.0.0',
      category: 'SALES',
      title: 'Create Credit Note',
      description: 'Generate a credit note against a posted sales return.',
      supportedIntents: ['create credit note', 'issue credit note', 'credit note banao'],
      inputSchema: salesCreditNoteSchema,
      requiredFields: ['returnNumber'],
      requiredPermissions: ['sales.credit.issue'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = salesCreditNoteSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let returnId = parsed.data.returnId;
        if (!returnId && parsed.data.returnNumber) {
          returnId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND kind = 'RETURN' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.returnNumber]
            )
          ).rows[0]?.id;
        }
        if (!returnId) return { valid: false, missingFields: ['returnNumber'], clarificationPrompt: 'Specify the posted sales return number or ID.' };
        const ret = await deps.salesDocs.document(runtime.client, runtime.ctx, returnId);
        const lines = await deps.salesDocs.lines(runtime.client, runtime.ctx.tenantId, returnId);
        return { valid: true, normalizedInput: { ...parsed.data, ret, lines, documentDate: parsed.data.documentDate ?? todayIso() } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.create_credit_note',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'HIGH',
          title: 'Create Credit Note',
          summary: `Issue Credit Note against Sales Return ${input.ret.number}.`,
          resolvedRecords: [{ entityType: 'sales_return', id: input.ret.id, codeOrNumber: input.ret.number, label: input.ret.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { returnId: input.ret.id, documentDate: input.documentDate }
        };
      },
      async execute(runtime, input) {
        const cnId = await deps.salesPosting.derive(runtime.client, runtime.ctx, input.ret.id, 'CREDIT_NOTE', {
          idempotencyKey: runtime.idempotencyKey,
          documentDate: input.documentDate,
          remarks: input.remarks ?? 'Credit Note via Vyapar AI',
          lines: input.lines.map((l: any) => ({ sourceLineId: l.id, quantity: String(l.quantity) }))
        });
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, cnId);
        return {
          recordReferences: [{ entityType: 'sales_credit_note', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { creditNoteId: doc.id, creditNoteNumber: doc.number, status: doc.status },
          message: `Credit Note ${doc.number} created (${doc.status}).`
        };
      }
    },
    {
      actionId: 'sales.reverse_invoice',
      version: '1.0.0',
      category: 'SALES',
      title: 'Reverse Posted Sales Document',
      description: 'Safely reverse a posted sales invoice, delivery, or return with an audit reason.',
      supportedIntents: ['reverse invoice', 'cancel posted invoice', 'reverse sales document'],
      inputSchema: reverseSalesDocSchema,
      requiredFields: ['documentNumber', 'reason'],
      requiredPermissions: ['sales.cancel'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = reverseSalesDocSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let docId = parsed.data.documentId;
        if (!docId && parsed.data.documentNumber) {
          docId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.documentNumber]
            )
          ).rows[0]?.id;
        }
        if (!docId) return { valid: false, missingFields: ['documentNumber'], clarificationPrompt: 'Specify the posted sales document number or ID.' };
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, docId);
        return { valid: true, normalizedInput: { doc, reason: parsed.data.reason } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.reverse_invoice',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'CRITICAL',
          title: 'Reverse Posted Sales Document',
          summary: `Reverse ${input.doc.kind} ${input.doc.number} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: 'sales_document', id: input.doc.id, codeOrNumber: input.doc.number, label: input.doc.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Reverses stock and receivable events; requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { documentId: input.doc.id, version: input.doc.version, reason: input.reason }
        };
      },
      async execute(runtime, input) {
        await deps.salesSettlement.reverse(runtime.client, runtime.ctx, input.doc.id, input.doc.version, input.reason);
        return {
          recordReferences: [{ entityType: 'sales_document', id: input.doc.id, codeOrNumber: input.doc.number, label: `${input.doc.number} (REVERSED)` }],
          data: { documentId: input.doc.id, status: 'REVERSED' },
          message: `Sales document ${input.doc.number} reversed.`
        };
      }
    },

    // ================= PURCHASE EXTENSIONS =================
    {
      actionId: 'purchase.update_draft_order',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Update Draft Purchase Order',
      description: 'Update line quantities or remarks of an existing DRAFT purchase order.',
      supportedIntents: ['update purchase order', 'edit purchase order', 'edit po'],
      inputSchema: updateDraftPurchaseOrderSchema,
      requiredFields: ['orderNumber', 'lines'],
      requiredPermissions: ['purchase.orders.update'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = updateDraftPurchaseOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let orderId = parsed.data.orderId;
        if (!orderId && parsed.data.orderNumber) {
          orderId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.orderNumber]
            )
          ).rows[0]?.id;
        }
        if (!orderId) return { valid: false, missingFields: ['orderNumber'], clarificationPrompt: 'Specify the draft purchase order number or ID.' };
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', orderId);
        if (doc.status !== 'DRAFT') return { valid: false, validationErrors: [`Purchase order ${doc.number} is ${doc.status}; only DRAFT is editable.`] };
        const resolvedLines: Array<{ productId: string; uomId: string; quantity: string; unitPrice?: string; unitDiscount?: string }> = [];
        for (const l of parsed.data.lines) {
          const p = await resolveProductRef(runtime.client, runtime.ctx.tenantId, (l.productId ?? l.productRef)!);
          if (p.status !== 'FOUND') return { valid: false, missingFields: ['lines.productRef'], clarificationPrompt: `Could not resolve product "${l.productRef ?? l.productId}".` };
          const u = await resolveUomId(runtime.client, runtime.ctx.tenantId, l.uomId ?? l.uom, p.product.base_uom_id);
          if (!u) return { valid: false, missingFields: ['lines.uom'], clarificationPrompt: 'Could not resolve UOM.' };
          resolvedLines.push({ productId: p.product.id, uomId: u.id, quantity: l.quantity, unitPrice: l.unitPrice, unitDiscount: l.unitDiscount });
        }
        const orderInput = {
          organizationId: doc.organization_id,
          branchId: doc.branch_id,
          warehouseId: doc.warehouse_id,
          supplierId: doc.supplier_id,
          documentDate: doc.document_date,
          freight: String(doc.freight ?? '0'),
          additionalCharges: String(doc.additional_charges ?? '0'),
          remarks: parsed.data.remarks ?? doc.remarks ?? '',
          lines: resolvedLines
        };
        return { valid: true, normalizedInput: { doc, orderInput } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.update_draft_order',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'MEDIUM',
          title: 'Update Draft Purchase Order',
          summary: `Update DRAFT Purchase Order ${input.doc.number} (${input.orderInput.lines.length} line(s)).`,
          resolvedRecords: [{ entityType: 'purchase_order', id: input.doc.id, codeOrNumber: input.doc.number, label: input.doc.number }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { orderId: input.doc.id, lines: input.orderInput.lines }
        };
      },
      async execute(runtime, input) {
        const current = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', input.doc.id, true);
        await deps.purchaseOrders.saveOrder(runtime.client, runtime.ctx, input.orderInput, current);
        const updated = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', input.doc.id);
        return {
          recordReferences: [{ entityType: 'purchase_order', id: updated.id, codeOrNumber: updated.number, label: `${updated.number} (${updated.status})` }],
          data: { orderId: updated.id, orderNumber: updated.number, total: updated.total },
          message: `Draft Purchase Order ${updated.number} updated (Total: ${updated.currency} ${updated.total}).`
        };
      }
    },
    {
      actionId: 'purchase.create_invoice',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Create & Match Purchase Invoice',
      description: 'Create and post a purchase invoice matched against a purchase order or goods receipt.',
      supportedIntents: ['create purchase invoice', 'post purchase bill', 'match purchase invoice'],
      inputSchema: purchaseInvoiceSchema,
      requiredFields: ['orderNumber'],
      requiredPermissions: ['purchase.invoices.post'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: 'purchase.reverse_document',
      async resolveAndValidate(runtime, raw) {
        const parsed = purchaseInvoiceSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let orderId = parsed.data.orderId;
        if (!orderId && parsed.data.orderNumber) {
          orderId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.orderNumber]
            )
          ).rows[0]?.id;
        }
        if (!orderId) return { valid: false, missingFields: ['orderNumber'], clarificationPrompt: 'Specify the purchase order number or ID.' };
        const order = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', orderId);
        const orgMatchingMode = await deps.purchasePosting.matchingMode(runtime.client, runtime.ctx.tenantId, order.organization_id);
        let matching: 'TWO_WAY' | 'THREE_WAY' = parsed.data.receiptId ? 'THREE_WAY' : orgMatchingMode;
        let resolvedReceiptId = parsed.data.receiptId;
        if (matching === 'THREE_WAY' && !resolvedReceiptId) {
          const postedReceipts = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document
               WHERE tenant_id = $1 AND kind = 'RECEIPT' AND order_id = $2 AND status = 'POSTED'
               ORDER BY created_at ASC`,
              [runtime.ctx.tenantId, orderId]
            )
          ).rows;
          if (postedReceipts.length === 1) {
            resolvedReceiptId = postedReceipts[0]!.id;
          } else {
            return {
              valid: false,
              missingFields: ['receiptId'],
              clarificationPrompt: postedReceipts.length === 0
                ? 'Organization uses 3-way matching; please post a goods receipt first or provide receiptId.'
                : 'Multiple posted goods receipts exist for this purchase order; please specify receiptId.'
            };
          }
        }
        if (resolvedReceiptId) {
          const receiptRow = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document
               WHERE tenant_id = $1 AND id = $2 AND kind = 'RECEIPT' AND order_id = $3 AND status = 'POSTED'`,
              [runtime.ctx.tenantId, resolvedReceiptId, orderId]
            )
          ).rows[0];
          if (!receiptRow) {
            return { valid: false, validationErrors: ['Selected receiptId is not a posted goods receipt for this purchase order.'] };
          }
          matching = 'THREE_WAY';
        }
        const sourceDocId = matching === 'THREE_WAY' ? resolvedReceiptId! : orderId;
        const lines = await deps.purchaseOrders.lines(runtime.client, runtime.ctx.tenantId, sourceDocId);
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            receiptId: resolvedReceiptId,
            matching,
            order,
            lines,
            documentDate: parsed.data.documentDate ?? todayIso(),
            reference: parsed.data.reference ?? `PINV-${order.number}`
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.create_invoice',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'HIGH',
          title: 'Create Purchase Invoice',
          summary: `Create ${input.draft ? 'DRAFT ' : 'and post '}Purchase Invoice for PO ${input.order.number} (Ref: ${input.reference}, ${input.matching}).`,
          resolvedRecords: [{ entityType: 'purchase_order', id: input.order.id, codeOrNumber: input.order.number, label: input.order.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2). Matches open order/receipt lines without duplicating stock receipts.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { orderId: input.order.id, receiptId: input.receiptId ?? null, matching: input.matching, reference: input.reference, documentDate: input.documentDate }
        };
      },
      async execute(runtime, input) {
        const invId = await deps.purchasePosting.invoice(
          runtime.client,
          runtime.ctx,
          input.order.id,
          {
            idempotencyKey: runtime.idempotencyKey,
            documentDate: input.documentDate,
            reference: input.reference,
            matching: input.matching as 'TWO_WAY' | 'THREE_WAY',
            freight: '0',
            additionalCharges: '0',
            rounding: '0',
            remarks: input.remarks ?? 'Purchase invoice via Vyapar AI',
            lines: input.lines.map((l: any) => ({
              sourceLineId: l.id,
              quantity: String(l.quantity),
              unitPrice: String(l.unit_price),
              unitDiscount: String(l.unit_discount ?? '0')
            }))
          },
          input.draft
        );
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'INVOICE', invId);
        return {
          recordReferences: [{ entityType: 'purchase_invoice', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { invoiceId: doc.id, invoiceNumber: doc.number, status: doc.status, total: doc.total },
          message: `Purchase Invoice ${doc.number} created (${doc.status}) for ${doc.currency} ${doc.total}.`
        };
      }
    },
    {
      actionId: 'purchase.create_return',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Create Purchase Return',
      description: 'Return received goods to a supplier against a posted goods receipt.',
      supportedIntents: ['create purchase return', 'return to supplier', 'return grn'],
      inputSchema: purchaseReturnSchema,
      requiredFields: ['receiptNumber', 'lines'],
      requiredPermissions: ['purchase.returns.post'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'purchase.reverse_document',
      async resolveAndValidate(runtime, raw) {
        const parsed = purchaseReturnSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let receiptId = parsed.data.receiptId;
        if (!receiptId && parsed.data.receiptNumber) {
          receiptId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'RECEIPT' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.receiptNumber]
            )
          ).rows[0]?.id;
        }
        if (!receiptId) return { valid: false, missingFields: ['receiptNumber'], clarificationPrompt: 'Specify the posted goods receipt number or ID.' };
        const rec = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'RECEIPT', receiptId);
        const recLines = await deps.purchaseOrders.lines(runtime.client, runtime.ctx.tenantId, receiptId);
        const lines: Array<{ receiptLineId: string; quantity: string }> = [];
        for (const l of parsed.data.lines) {
          let rlId = l.receiptLineId;
          if (!rlId && l.productRef) {
            const p = await resolveProductRef(runtime.client, runtime.ctx.tenantId, l.productRef);
            if (p.status === 'FOUND') rlId = recLines.find((rl) => rl.product_id === p.product.id)?.id;
          }
          if (!rlId && recLines.length === 1) rlId = recLines[0]!.id;
          if (!rlId) return { valid: false, missingFields: ['lines.receiptLineId'], clarificationPrompt: 'Could not match purchase return line.' };
          lines.push({ receiptLineId: rlId, quantity: l.quantity });
        }
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            rec,
            lines,
            documentDate: parsed.data.documentDate ?? todayIso(),
            reference: parsed.data.reference ?? `PRET-${rec.number}`
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.create_return',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'HIGH',
          title: 'Create Purchase Return',
          summary: `Create Purchase Return against Goods Receipt ${input.rec.number}.`,
          resolvedRecords: [{ entityType: 'purchase_receipt', id: input.rec.id, codeOrNumber: input.rec.number, label: input.rec.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2). Issues returned stock out of warehouse.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { receiptId: input.rec.id, lines: input.lines }
        };
      },
      async execute(runtime, input) {
        const retId = await deps.purchasePosting.returnGoods(runtime.client, runtime.ctx, input.rec.id, {
          idempotencyKey: runtime.idempotencyKey,
          documentDate: input.documentDate,
          reference: input.reference,
          reason: input.remarks ?? 'Purchase return via Vyapar AI',
          invoiceId: input.invoiceId,
          remarks: input.remarks ?? 'Purchase return via Vyapar AI',
          lines: input.lines
        });
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'RETURN', retId);
        return {
          recordReferences: [{ entityType: 'purchase_return', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { returnId: doc.id, returnNumber: doc.number, status: doc.status },
          message: `Purchase Return ${doc.number} posted.`
        };
      }
    },
    {
      actionId: 'purchase.create_debit_note',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Create Supplier Debit Note',
      description: 'Generate a supplier debit note against a posted purchase return.',
      supportedIntents: ['create debit note', 'supplier debit note', 'debit note banao'],
      inputSchema: purchaseDebitNoteSchema,
      requiredFields: ['returnNumber'],
      requiredPermissions: ['purchase.returns.post'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = purchaseDebitNoteSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let returnId = parsed.data.returnId;
        if (!returnId && parsed.data.returnNumber) {
          returnId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'RETURN' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.returnNumber]
            )
          ).rows[0]?.id;
        }
        if (!returnId) return { valid: false, missingFields: ['returnNumber'], clarificationPrompt: 'Specify the posted purchase return number or ID.' };
        const ret = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'RETURN', returnId);
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            ret,
            documentDate: parsed.data.documentDate ?? todayIso(),
            reference: parsed.data.reference ?? `DN-${ret.number}`
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.create_debit_note',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'HIGH',
          title: 'Create Supplier Debit Note',
          summary: `Create Supplier Debit Note against Purchase Return ${input.ret.number}.`,
          resolvedRecords: [{ entityType: 'purchase_return', id: input.ret.id, codeOrNumber: input.ret.number, label: input.ret.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { returnId: input.ret.id, reference: input.reference }
        };
      },
      async execute(runtime, input) {
        const dnId = await deps.purchasePosting.debitNote(runtime.client, runtime.ctx, input.ret.id, {
          idempotencyKey: runtime.idempotencyKey,
          documentDate: input.documentDate,
          reference: input.reference,
          remarks: input.remarks ?? 'Debit note via Vyapar AI'
        });
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'DEBIT_NOTE', dnId);
        return {
          recordReferences: [{ entityType: 'purchase_debit_note', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { debitNoteId: doc.id, debitNoteNumber: doc.number, status: doc.status },
          message: `Supplier Debit Note ${doc.number} posted.`
        };
      }
    },
    {
      actionId: 'purchase.reverse_document',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Reverse Posted Purchase Document',
      description: 'Safely reverse a posted purchase receipt, invoice, or return.',
      supportedIntents: ['reverse purchase', 'reverse grn', 'reverse purchase invoice'],
      inputSchema: reversePurchaseDocSchema,
      requiredFields: ['kind', 'documentNumber', 'reason'],
      requiredPermissions: ['purchase.orders.update'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = reversePurchaseDocSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let docId = parsed.data.documentId;
        if (!docId && parsed.data.documentNumber) {
          docId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = $2 AND lower(number) = lower($3) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.kind, parsed.data.documentNumber]
            )
          ).rows[0]?.id;
        }
        if (!docId) return { valid: false, missingFields: ['documentNumber'], clarificationPrompt: 'Specify the purchase document number or ID.' };
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, parsed.data.kind, docId);
        return { valid: true, normalizedInput: { doc, kind: parsed.data.kind, reason: parsed.data.reason } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.reverse_document',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'CRITICAL',
          title: `Reverse Purchase ${input.kind}`,
          summary: `Reverse ${input.kind} ${input.doc.number} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: 'purchase_document', id: input.doc.id, codeOrNumber: input.doc.number, label: input.doc.number }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { kind: input.kind, documentId: input.doc.id, version: input.doc.version, reason: input.reason }
        };
      },
      async execute(runtime, input) {
        await deps.purchasePosting.reverse(runtime.client, runtime.ctx, input.kind, input.doc.id, input.doc.version, input.reason);
        return {
          recordReferences: [{ entityType: 'purchase_document', id: input.doc.id, codeOrNumber: input.doc.number, label: `${input.doc.number} (REVERSED)` }],
          data: { documentId: input.doc.id, status: 'REVERSED' },
          message: `Purchase ${input.kind} ${input.doc.number} reversed.`
        };
      }
    },

    // ================= MASTER DATA EXTENSIONS =================
    {
      actionId: 'master_data.create_uom',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Unit of Measure',
      description: 'Create a custom Unit of Measure (UOM).',
      supportedIntents: ['create uom', 'add unit', 'new uom'],
      inputSchema: createUomSchema,
      requiredFields: ['code', 'name'],
      requiredPermissions: ['master_data.uoms.manage'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createUomSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_uom',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create UOM',
          summary: `Create Unit of Measure "${input.name}" (${input.code}, ${input.unitCategory}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.catalog.createUnit(runtime.client, runtime.ctx.tenantId, runtime.ctx.userId, input);
        return {
          recordReferences: [{ entityType: 'unit_of_measure', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { uomId: created.id, code: created.code },
          message: `Unit of Measure ${created.code} (${created.name}) created.`
        };
      }
    },
    {
      actionId: 'master_data.create_tax_rate',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Tax Rate',
      description: 'Create a GST or exempt tax rate.',
      supportedIntents: ['create tax rate', 'add gst rate', 'new tax'],
      inputSchema: createTaxRateSchema,
      requiredFields: ['taxCode', 'name', 'ratePercent'],
      requiredPermissions: ['master_data.tax_rates.manage'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createTaxRateSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: { ...parsed.data, effectiveFrom: parsed.data.effectiveFrom ?? todayIso() } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_tax_rate',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: 'Create Tax Rate',
          summary: `Create ${input.taxType} tax rate "${input.name}" (${input.taxCode}: ${input.ratePercent}%).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.catalog.createTaxRate(runtime.client, runtime.ctx.tenantId, runtime.ctx, input);
        return {
          recordReferences: [{ entityType: 'tax_rate', id: created.id, codeOrNumber: created.tax_code, label: created.name }],
          data: { taxRateId: created.id, taxCode: created.tax_code },
          message: `Tax rate "${created.name}" (${created.tax_code}) created.`
        };
      }
    },
    {
      actionId: 'master_data.add_customer_address',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Add Customer Address',
      description: 'Add a billing or shipping address to an existing customer.',
      supportedIntents: ['add customer address', 'set shipping address', 'add billing address'],
      inputSchema: addCustomerAddressSchema,
      requiredFields: ['customerRef', 'line1'],
      requiredPermissions: ['master_data.customers.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = addCustomerAddressSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const ref = parsed.data.customerId ?? parsed.data.customerRef;
        if (!ref) return { valid: false, missingFields: ['customerRef'], clarificationPrompt: 'Which customer should this address be added to?' };
        const party = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'CUSTOMER', ref);
        if (party.status !== 'FOUND') return { valid: false, missingFields: ['customerRef'], clarificationPrompt: `Could not resolve customer "${ref}".` };
        return { valid: true, normalizedInput: { ...parsed.data, customer: party.party } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.add_customer_address',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Add Customer Address',
          summary: `Add ${input.addressType} address "${input.line1}" for customer "${input.customer.name}".`,
          resolvedRecords: [{ entityType: 'customer', id: input.customer.id, codeOrNumber: input.customer.code, label: input.customer.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { customerId: input.customer.id, line1: input.line1, addressType: input.addressType }
        };
      },
      async execute(runtime, input) {
        const addr = await deps.party.addCustomerAddress(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.customer.id, {
          addressType: input.addressType,
          label: input.label,
          line1: input.line1,
          city: input.city,
          state: input.state,
          stateCode: input.stateCode,
          postalCode: input.postalCode,
          isDefault: input.isDefault
        });
        return {
          recordReferences: [{ entityType: 'customer_address', id: addr.id, codeOrNumber: addr.address_type, label: addr.line1 }],
          data: { addressId: addr.id },
          message: `${input.addressType} address added for "${input.customer.name}".`
        };
      }
    },
    {
      actionId: 'master_data.create_price_book',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Price Book',
      description: 'Create a price book for customer/channel pricing.',
      supportedIntents: ['create price book', 'add price book', 'new price list'],
      inputSchema: createPriceBookSchema,
      requiredFields: ['code', 'name'],
      requiredPermissions: ['pricing.price_books.manage'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createPriceBookSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_price_book',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: 'Create Price Book',
          summary: `Create ${input.bookType} price book "${input.name}" (${input.code}, ${input.currency}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const pb = await deps.pricing.createPriceBook(runtime.client, runtime.ctx.tenantId, runtime.ctx, input);
        return {
          recordReferences: [{ entityType: 'price_book', id: pb.id, codeOrNumber: pb.code, label: pb.name }],
          data: { priceBookId: pb.id, code: pb.code },
          message: `Price Book "${pb.name}" (${pb.code}) created.`
        };
      }
    },
    {
      actionId: 'master_data.delete_unused_record',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Delete Unused Master Record',
      description: 'Delete an unused master record only after verifying zero transactional or ledger dependencies.',
      supportedIntents: ['delete unused product', 'delete unused customer', 'delete unused supplier', 'delete unused category'],
      inputSchema: deleteUnusedMasterSchema,
      requiredFields: ['entityType', 'recordId', 'reason'],
      requiredPermissions: ['master_data.products.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = deleteUnusedMasterSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const { entityType, recordId } = parsed.data;
        if (entityType === 'PRODUCT') {
          const refCount = (
            await runtime.client.query<{ cnt: number }>(
              `SELECT (
                 (SELECT count(*)::int FROM sv_data.sales_document_line WHERE tenant_id=$1 AND product_id=$2) +
                 (SELECT count(*)::int FROM sv_data.purchase_document_line WHERE tenant_id=$1 AND product_id=$2) +
                 (SELECT count(*)::int FROM sv_data.stock_ledger WHERE tenant_id=$1 AND product_id=$2)
               ) AS cnt`,
              [runtime.ctx.tenantId, recordId]
            )
          ).rows[0]?.cnt ?? 0;
          if (refCount > 0) {
            return { valid: false, validationErrors: ['Product has historical sales, purchase, or inventory references and cannot be deleted; archive it instead.'] };
          }
        }
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.delete_unused_record',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'CRITICAL',
          title: `Delete Unused ${input.entityType}`,
          summary: `Permanently delete unused ${input.entityType} ${input.recordId} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: input.entityType.toLowerCase(), id: input.recordId, codeOrNumber: input.recordId.slice(0, 8), label: input.recordId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Permanent deletion of unused master record; requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const tableMap: Record<string, string> = {
          PRODUCT: 'sv_data.product',
          CUSTOMER: 'sv_data.customer',
          SUPPLIER: 'sv_data.supplier',
          CATEGORY: 'sv_data.product_category',
          BRAND: 'sv_data.brand'
        };
        const table = tableMap[input.entityType]!;
        const del = await runtime.client.query(`DELETE FROM ${table} WHERE tenant_id = $1 AND id = $2 RETURNING id`, [runtime.ctx.tenantId, input.recordId]);
        if (!del.rowCount) throw new Error(`${input.entityType} record not found.`);
        return {
          recordReferences: [{ entityType: input.entityType.toLowerCase(), id: input.recordId, codeOrNumber: input.recordId.slice(0, 8), label: 'Deleted' }],
          data: { deleted: true, recordId: input.recordId },
          message: `Unused ${input.entityType} ${input.recordId} deleted.`
        };
      }
    },

    // ================= INVENTORY EXTENSIONS =================
    {
      actionId: 'inventory.create_goods_receipt_or_issue',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Post Goods Receipt or Goods Issue',
      description: 'Post a manual GOODS_RECEIPT or GOODS_ISSUE through InventoryTransactionService.',
      supportedIntents: ['goods receipt', 'goods issue', 'stock in', 'stock out'],
      inputSchema: goodsReceiptOrIssueSchema,
      requiredFields: ['transactionType', 'productRef', 'quantity'],
      requiredPermissions: ['inventory.transactions.create'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: 'inventory.reverse_transaction',
      async resolveAndValidate(runtime, raw) {
        const parsed = goodsReceiptOrIssueSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: runtime.organizationId,
          branchId: runtime.branchId,
          warehouseId: parsed.data.warehouseId ?? runtime.warehouseId
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, (parsed.data.productId ?? parsed.data.productRef)!);
        if (prod.status !== 'FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: 'Could not unambiguously resolve product.' };
        return { valid: true, normalizedInput: { ...parsed.data, scope: scope.scope, product: prod.product, effectiveDate: parsed.data.effectiveDate ?? todayIso() } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.create_goods_receipt_or_issue',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'HIGH',
          title: input.transactionType === 'GOODS_RECEIPT' ? 'Post Goods Receipt' : 'Post Goods Issue',
          summary: `${input.transactionType}: ${input.quantity} ${input.product.base_uom_code} of "${input.product.name}" in ${input.scope.warehouseName}.`,
          resolvedRecords: [{ entityType: 'product', id: input.product.id, codeOrNumber: input.product.product_code, label: input.product.name }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2). Executes via InventoryTransactionService.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { transactionType: input.transactionType, productId: input.product.id, quantity: input.quantity, warehouseId: input.scope.warehouseId }
        };
      },
      async execute(runtime, input) {
        const tx = await deps.inventoryTx.createTransaction(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          idempotencyKey: runtime.idempotencyKey,
          transactionType: input.transactionType,
          organizationId: input.scope.organizationId,
          branchId: input.scope.branchId,
          warehouseId: input.scope.warehouseId,
          effectiveDate: input.effectiveDate,
          reason: input.reason ?? `Vyapar AI ${input.transactionType}`,
          postImmediately: true,
          lines: [{
            productId: input.product.id,
            inputUomId: input.product.base_uom_id,
            inputQuantity: input.quantity,
            direction: input.transactionType === 'GOODS_RECEIPT' ? 1 : -1,
            unitCost: input.unitCost ?? input.product.purchase_price ?? '0'
          }]
        });
        return {
          recordReferences: [{ entityType: 'inventory_transaction', id: tx.id, codeOrNumber: tx.transaction_number, label: tx.transaction_number }],
          data: { transactionId: tx.id, transactionNumber: tx.transaction_number, status: tx.status },
          message: `${input.transactionType} ${tx.transaction_number} posted.`
        };
      }
    },
    {
      actionId: 'inventory.reverse_transaction',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Reverse Posted Inventory Transaction',
      description: 'Post a reversing entry for an inventory transaction.',
      supportedIntents: ['reverse inventory transaction', 'reverse stock adjustment'],
      inputSchema: reverseInventoryTxSchema,
      requiredFields: ['reason'],
      requiredPermissions: ['inventory.transactions.create'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = reverseInventoryTxSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let txId = parsed.data.transactionId;
        if (!txId && parsed.data.transactionNumber) {
          txId = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND lower(transaction_number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.transactionNumber]
            )
          ).rows[0]?.id;
        }
        if (!txId) return { valid: false, missingFields: ['transactionNumber'], clarificationPrompt: 'Specify the inventory transaction number or ID.' };
        return { valid: true, normalizedInput: { transactionId: txId, reason: parsed.data.reason } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.reverse_transaction',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'CRITICAL',
          title: 'Reverse Inventory Transaction',
          summary: `Reverse inventory transaction ${input.transactionId} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: 'inventory_transaction', id: input.transactionId, codeOrNumber: input.transactionId.slice(0, 8), label: input.transactionId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const rev = await deps.inventoryTx.reverseTransaction(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transactionId, input.reason);
        return {
          recordReferences: [{ entityType: 'inventory_transaction', id: rev.reversal.id, codeOrNumber: rev.reversal.transaction_number, label: rev.reversal.transaction_number }],
          data: { reversedTransactionId: rev.reversal.id, transactionNumber: rev.reversal.transaction_number },
          message: `Inventory reversal ${rev.reversal.transaction_number} posted.`
        };
      }
    },
    {
      actionId: 'inventory.transition_transfer',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Transition Stock Transfer',
      description: 'Approve, dispatch, receive, or cancel an inter-warehouse stock transfer.',
      supportedIntents: ['approve transfer', 'dispatch transfer', 'receive transfer', 'cancel transfer'],
      inputSchema: transitionTransferSchema,
      requiredFields: ['transferId', 'action'],
      requiredPermissions: ['inventory.transfers.manage'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = transitionTransferSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.transition_transfer',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'HIGH',
          title: `${input.action} Stock Transfer`,
          summary: `Execute ${input.action} on Stock Transfer ${input.transferId}.`,
          resolvedRecords: [{ entityType: 'stock_transfer', id: input.transferId, codeOrNumber: input.transferId.slice(0, 8), label: input.transferId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res =
          input.action === 'APPROVE'
            ? await deps.inventoryOps.approveTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transferId)
            : input.action === 'DISPATCH'
              ? await deps.inventoryOps.dispatchTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transferId, {})
              : input.action === 'RECEIVE'
                ? await (async () => {
                    const tr = await deps.inventoryOps.getTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transferId);
                    return deps.inventoryOps.receiveTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transferId, {
                      lines: (tr.lines ?? []).map((l) => ({
                        lineId: l.id,
                        receiveQty: l.dispatched_base_qty ?? l.requested_base_qty
                      }))
                    });
                  })()
                : await deps.inventoryOps.cancelTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.transferId);
        return {
          recordReferences: [{ entityType: 'stock_transfer', id: res.id, codeOrNumber: res.transfer_number, label: `${res.transfer_number} (${res.status})` }],
          data: { transferId: res.id, status: res.status },
          message: `Stock transfer ${res.transfer_number} transitioned to ${res.status}.`
        };
      }
    },
    {
      actionId: 'inventory.release_reservation',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Release Stock Reservation',
      description: 'Release an active stock reservation.',
      supportedIntents: ['release reservation', 'unreserve stock'],
      inputSchema: releaseReservationSchema,
      requiredFields: ['reservationId'],
      requiredPermissions: ['inventory.reservations.manage'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = releaseReservationSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.release_reservation',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'MEDIUM',
          title: 'Release Stock Reservation',
          summary: `Release stock reservation ${input.reservationId}.`,
          resolvedRecords: [{ entityType: 'stock_reservation', id: input.reservationId, codeOrNumber: input.reservationId.slice(0, 8), label: input.reservationId }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.inventoryOps.releaseReservation(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.reservationId, 'RELEASED');
        return {
          recordReferences: [{ entityType: 'stock_reservation', id: res.id, codeOrNumber: res.reservation_number, label: `${res.reservation_number} (${res.status})` }],
          data: { reservationId: res.id, status: res.status },
          message: `Stock reservation ${res.reservation_number} released${input.reason ? ` (${input.reason})` : ''}.`
        };
      }
    },
    {
      actionId: 'inventory.create_stock_count',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Create Physical Stock Count',
      description: 'Initialize a physical stock count sheet for a warehouse.',
      supportedIntents: ['create stock count', 'start stock count', 'physical inventory count'],
      inputSchema: stockCountSchema,
      requiredFields: [],
      requiredPermissions: ['inventory.counts.manage'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = stockCountSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: runtime.organizationId,
          branchId: runtime.branchId,
          warehouseId: parsed.data.warehouseId ?? runtime.warehouseId
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        return { valid: true, normalizedInput: { ...parsed.data, scope: scope.scope, countDate: parsed.data.countDate ?? todayIso() } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.create_stock_count',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'MEDIUM',
          title: 'Create Physical Stock Count',
          summary: `Create physical stock count for ${input.scope.warehouseName} on ${input.countDate}.`,
          resolvedRecords: [{ entityType: 'warehouse', id: input.scope.warehouseId, codeOrNumber: input.scope.warehouseId.slice(0, 8), label: input.scope.warehouseName }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { warehouseId: input.scope.warehouseId, countDate: input.countDate }
        };
      },
      async execute(runtime, input) {
        const cnt = await deps.inventoryOps.createCount(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          warehouseId: input.scope.warehouseId,
          notes: input.notes
        });
        return {
          recordReferences: [{ entityType: 'physical_stock_count', id: cnt.id, codeOrNumber: cnt.count_number, label: cnt.count_number }],
          data: { countId: cnt.id, countNumber: cnt.count_number, status: cnt.status },
          message: `Physical stock count ${cnt.count_number} created.`
        };
      }
    }
  ];
}
