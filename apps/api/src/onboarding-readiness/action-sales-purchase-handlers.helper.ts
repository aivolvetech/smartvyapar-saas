/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from 'zod';
import type { PurchaseOrderService } from '../purchase/purchase-order.service.js';
import type { PurchasePostingService } from '../purchase/purchase-posting.service.js';
import type { PurchaseReceiptService } from '../purchase/purchase-receipt.service.js';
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

export interface SalesPurchaseHandlerDeps {
  salesDocs: SalesDocumentService;
  salesPosting: SalesPostingService;
  salesSettlement: SalesSettlementService;
  purchaseOrders: PurchaseOrderService;
  purchaseReceipts: PurchaseReceiptService;
  purchasePosting: PurchasePostingService;
}

const lineInputSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1),
  uom: z.string().trim().max(40).optional(),
  uomId: z.string().uuid().optional(),
  unitPrice: z.string().trim().optional(),
  unitDiscount: z.string().trim().optional()
});

const createSalesDocSchema = z.object({
  customerRef: z.string().trim().max(160).optional(),
  customerId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  placeOfSupply: z.string().trim().length(2).optional(),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(lineInputSchema).min(1).max(25).optional(),
  postImmediately: z.boolean().default(false)
});

const transitionSalesDocSchema = z.object({
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().trim().max(80).optional(),
  action: z.enum(['SUBMIT', 'APPROVE', 'REJECT', 'CONFIRM', 'CLOSE', 'CANCEL']),
  reason: z.string().trim().max(400).optional()
});

const allocatePaymentSchema = z.object({
  creditId: z.string().uuid(),
  invoiceId: z.string().uuid(),
  amount: z.string().trim().min(1)
});

const createPurchaseOrderSchema = z.object({
  supplierRef: z.string().trim().max(160).optional(),
  supplierId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  remarks: z.string().trim().max(400).optional(),
  lines: z.array(lineInputSchema).min(1).max(25).optional()
});

const transitionPurchaseOrderSchema = z.object({
  orderId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(80).optional(),
  action: z.enum(['SUBMIT', 'APPROVE', 'CONFIRM', 'CLOSE', 'CANCEL']),
  reason: z.string().trim().max(400).optional()
});

const receivePurchaseGoodsSchema = z.object({
  orderId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(80).optional(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().min(1).max(80).optional(),
  remarks: z.string().trim().max(400).optional()
});

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultExpiresAt(): string {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

async function resolveLines(
  runtime: Parameters<BusinessActionDefinition['resolveAndValidate']>[0],
  rawLines: z.infer<typeof lineInputSchema>[] | undefined
) {
  if (!rawLines || rawLines.length === 0) {
    return { ok: false as const, missingFields: ['lines'], clarificationPrompt: 'Which product(s) and quantity should be included?' };
  }
  const resolved: Array<{
    productId: string;
    productName: string;
    productCode: string;
    uomId: string;
    uomCode: string;
    quantity: string;
    unitPrice?: string;
    unitDiscount?: string;
  }> = [];

  for (const line of rawLines) {
    const ref = line.productId ?? line.productRef;
    if (!ref) {
      return { ok: false as const, missingFields: ['lines.productRef'], clarificationPrompt: 'Please specify a product name, code, or barcode for each line.' };
    }
    const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
    if (prod.status === 'NOT_FOUND') {
      return { ok: false as const, missingFields: ['lines.productRef'], clarificationPrompt: `No active product matched "${ref}".` };
    }
    if (prod.status === 'AMBIGUOUS') {
      return { ok: false as const, missingFields: ['lines.productRef'], clarificationPrompt: `Multiple products matched "${ref}". Please select one:`, options: prod.options };
    }
    const uom = await resolveUomId(runtime.client, runtime.ctx.tenantId, line.uomId ?? line.uom, prod.product.base_uom_id);
    if (!uom) {
      return { ok: false as const, missingFields: ['lines.uom'], clarificationPrompt: `Could not resolve UOM for "${prod.product.name}".` };
    }
    resolved.push({
      productId: prod.product.id,
      productName: prod.product.name,
      productCode: prod.product.product_code,
      uomId: uom.id,
      uomCode: uom.code,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      unitDiscount: line.unitDiscount
    });
  }
  return { ok: true as const, lines: resolved };
}

export function buildSalesPurchaseActionDefinitions(deps: SalesPurchaseHandlerDeps): BusinessActionDefinition<any>[] {
  const makeSalesDocAction = (
    kind: 'QUOTATION' | 'ORDER' | 'INVOICE',
    actionId: string,
    title: string,
    intents: string[],
    perm: string,
    riskLevel: 'MEDIUM' | 'HIGH'
  ): BusinessActionDefinition<any> => ({
    actionId,
    version: '1.0.0',
    category: 'SALES',
    title,
    description: `Create ${kind.toLowerCase()} through SalesDocumentService with authoritative pricing, GST, and credit checks.`,
    supportedIntents: intents,
    inputSchema: createSalesDocSchema,
    requiredFields: ['customerRef', 'lines'],
    requiredPermissions: [perm],
    requiredFeature: null,
    requiredModule: 'sales',
    riskLevel,
    requiresConfirmation: true,
    requiresMfa: kind === 'INVOICE',
    supportsApprovalWorkflow: true,
    supportsReversal: true,
    reversalActionId: 'sales.transition_document',
    async resolveAndValidate(runtime, raw) {
      const parsed = createSalesDocSchema.safeParse(raw);
      if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
      const d = parsed.data;
      const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
        organizationId: d.organizationId ?? runtime.organizationId,
        branchId: d.branchId ?? runtime.branchId,
        warehouseId: d.warehouseId ?? runtime.warehouseId
      });
      if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt, clarificationOptions: scope.options };

      const custRef = d.customerId ?? d.customerRef;
      if (!custRef) {
        return { valid: false, missingFields: ['customerRef'], clarificationPrompt: 'Which customer is this sales document for?' };
      }
      const customer = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'CUSTOMER', custRef);
      if (customer.status === 'NOT_FOUND') {
        return { valid: false, missingFields: ['customerRef'], clarificationPrompt: `Customer "${custRef}" was not found.` };
      }
      if (customer.status === 'AMBIGUOUS') {
        return { valid: false, missingFields: ['customerRef'], clarificationPrompt: `Multiple customers matched "${custRef}".`, clarificationOptions: customer.options };
      }
      const linesRes = await resolveLines(runtime, d.lines);
      if (!linesRes.ok) {
        return { valid: false, missingFields: linesRes.missingFields, clarificationPrompt: linesRes.clarificationPrompt, clarificationOptions: linesRes.options };
      }

      const salePayload = {
        organizationId: scope.scope.organizationId,
        branchId: scope.scope.branchId,
        warehouseId: scope.scope.warehouseId,
        customerId: customer.party.id,
        documentDate: d.documentDate ?? todayIso(),
        source: 'INTEGRATION' as const,
        placeOfSupply: d.placeOfSupply ?? scope.scope.organizationStateCode ?? '27',
        documentDiscount: '0',
        freight: '0',
        additionalCharges: '0',
        rounding: '0',
        remarks: d.remarks ?? 'Created via Vyapar AI Action Engine',
        lines: linesRes.lines.map((l) => ({
          productId: l.productId,
          uomId: l.uomId,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          unitDiscount: l.unitDiscount
        }))
      };
      const prepared = await deps.salesDocs.prepare(runtime.client, runtime.ctx, salePayload, kind);
      return {
        valid: true,
        normalizedInput: {
          kind,
          postImmediately: kind === 'INVOICE' ? d.postImmediately : false,
          customer: customer.party,
          scope: scope.scope,
          resolvedLines: linesRes.lines,
          salePayload,
          preparedTotal: prepared.total,
          preparedCurrency: prepared.currency
        }
      };
    },
    async buildPreview(_runtime, input) {
      const resolvedLines = input.resolvedLines as Array<{ productId: string; productCode: string; productName: string; quantity: string; uomCode: string }>;
      const customer = input.customer as { id: string; code: string; name: string };
      const scope = input.scope as { warehouseId: string; warehouseName: string };
      const salePayload = input.salePayload as { documentDate: string; lines: unknown[] };
      return {
        actionId,
        actionVersion: '1.0.0',
        category: 'SALES',
        riskLevel,
        title,
        summary: `${title} for customer "${customer.name}" (${resolvedLines.length} line(s), Total: ${input.preparedCurrency} ${input.preparedTotal}) at ${scope.warehouseName}.`,
        resolvedRecords: [
          { entityType: 'customer', id: customer.id, codeOrNumber: customer.code, label: customer.name },
          ...resolvedLines.map((l) => ({ entityType: 'product', id: l.productId, codeOrNumber: l.productCode, label: `${l.productName} x ${l.quantity} ${l.uomCode}` }))
        ],
        financialImpact: {
          currency: String(input.preparedCurrency),
          totalAmount: String(input.preparedTotal),
          accountingImpactNote: kind === 'INVOICE' && input.postImmediately ? 'Posts receivable & GST' : 'Creates DRAFT'
        },
        stockImpact: kind === 'INVOICE' && input.postImmediately
          ? resolvedLines.map((l) => ({
              productCode: l.productCode,
              productName: l.productName,
              warehouseName: scope.warehouseName,
              quantityDelta: `-${l.quantity}`,
              uomCode: l.uomCode
            }))
          : [],
        requiredApprovals: kind === 'INVOICE' ? ['MFA (AAL2)'] : [],
        warnings: kind === 'INVOICE' && input.postImmediately ? ['Posting an invoice creates immutable stock & receivable movements.'] : [],
        dependencies: [],
        requiresMfa: kind === 'INVOICE',
        expiresAt: defaultExpiresAt(),
        payload: {
          kind,
          customerId: customer.id,
          warehouseId: scope.warehouseId,
          documentDate: salePayload.documentDate,
          total: input.preparedTotal,
          lines: salePayload.lines
        }
      };
    },
    async execute(runtime, input) {
      const salePayload = input.salePayload as Parameters<SalesDocumentService['prepare']>[2];
      const prepared = await deps.salesDocs.prepare(runtime.client, runtime.ctx, salePayload, kind);
      const doc = await deps.salesDocs.insert(runtime.client, runtime.ctx, kind, salePayload, prepared);
      let finalStatus = doc.status;
      if (kind === 'INVOICE' && input.postImmediately) {
        const posted = await deps.salesPosting.post(runtime.client, runtime.ctx, doc.id, {
          version: doc.version,
          payments: []
        });
        finalStatus = (posted as { status?: string }).status ?? 'POSTED';
      }
      return {
        recordReferences: [{ entityType: `sales_${kind.toLowerCase()}`, id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${finalStatus})` }],
        data: { documentId: doc.id, documentNumber: doc.number, kind, status: finalStatus, total: doc.total },
        message: `${title} ${doc.number} created (${finalStatus}) for total ${doc.currency} ${doc.total}.`
      };
    }
  });

  return [
    makeSalesDocAction('QUOTATION', 'sales.create_quotation', 'Create Sales Quotation', ['create quotation', 'sales quote', 'quotation banao'], 'sales.quotations.create', 'MEDIUM'),
    makeSalesDocAction('ORDER', 'sales.create_order', 'Create Sales Order', ['create sales order', 'book sales order', 'sales order banao', 'order book karo'], 'sales.orders.create', 'MEDIUM'),
    makeSalesDocAction('INVOICE', 'sales.create_and_post_invoice', 'Create Sales Invoice', ['create invoice', 'create sales invoice', 'bill banao', 'invoice banao'], 'sales.invoices.create', 'HIGH'),
    {
      actionId: 'sales.transition_document',
      version: '1.0.0',
      category: 'SALES',
      title: 'Transition Sales Document',
      description: 'Submit, approve, confirm, close, or cancel an existing sales document.',
      supportedIntents: ['approve sales order', 'confirm sales order', 'cancel sales order', 'submit sales order'],
      inputSchema: transitionSalesDocSchema,
      requiredFields: ['action'],
      requiredPermissions: ['sales.orders.update'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = transitionSalesDocSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        let docId = d.documentId;
        if (!docId && d.documentNumber) {
          const row = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.sales_document WHERE tenant_id = $1 AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, d.documentNumber]
            )
          ).rows[0];
          docId = row?.id;
        }
        if (!docId) return { valid: false, missingFields: ['documentNumber'], clarificationPrompt: 'Please specify the sales document number or ID.' };
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, docId);
        return { valid: true, normalizedInput: { ...d, documentId: doc.id, docNumber: doc.number, docKind: doc.kind, docStatus: doc.status, version: doc.version } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.transition_document',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'HIGH',
          title: `${input.action} Sales ${input.docKind}`,
          summary: `Apply ${input.action} to ${input.docKind} ${input.docNumber} (currently ${input.docStatus}).`,
          resolvedRecords: [{ entityType: 'sales_document', id: input.documentId, codeOrNumber: input.docNumber, label: input.docNumber }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { documentId: input.documentId, action: input.action, version: input.version }
        };
      },
      async execute(runtime, input) {
        const nextStatus = await deps.salesPosting.action(runtime.client, runtime.ctx, input.documentId, input.action, input.version, input.reason);
        return {
          recordReferences: [{ entityType: 'sales_document', id: input.documentId, codeOrNumber: input.docNumber, label: `${input.docNumber} (${nextStatus})` }],
          data: { documentId: input.documentId, status: nextStatus },
          message: `Sales document ${input.docNumber} transitioned to ${nextStatus}.`
        };
      }
    },
    {
      actionId: 'sales.allocate_payment',
      version: '1.0.0',
      category: 'SALES',
      title: 'Allocate Credit Note to Invoice',
      description: 'Allocate a posted credit note against a posted sales invoice.',
      supportedIntents: ['record payment', 'collect payment', 'allocate payment', 'allocate credit'],
      inputSchema: allocatePaymentSchema,
      requiredFields: ['creditId', 'invoiceId', 'amount'],
      requiredPermissions: ['sales.invoices.post'],
      requiredFeature: null,
      requiredModule: 'sales',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = allocatePaymentSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const doc = await deps.salesDocs.document(runtime.client, runtime.ctx, parsed.data.invoiceId);
        if (doc.kind !== 'INVOICE' || doc.status !== 'POSTED') {
          return { valid: false, validationErrors: ['Allocations can only target a POSTED sales invoice.'] };
        }
        return { valid: true, normalizedInput: { ...parsed.data, docNumber: doc.number, customerId: doc.customer_id } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'sales.allocate_payment',
          actionVersion: '1.0.0',
          category: 'SALES',
          riskLevel: 'HIGH',
          title: 'Allocate Credit Note',
          summary: `Allocate ${input.amount} from Credit Note ${input.creditId.slice(0, 8)} to Invoice ${input.docNumber}.`,
          resolvedRecords: [{ entityType: 'sales_invoice', id: input.invoiceId, codeOrNumber: input.docNumber, label: input.docNumber }],
          financialImpact: { currency: 'INR', totalAmount: input.amount, accountingImpactNote: `Reduces customer receivable balance by ${input.amount}.` },
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.salesSettlement.allocate(runtime.client, runtime.ctx, input.creditId, input.invoiceId, input.amount);
        return {
          recordReferences: [{ entityType: 'sales_invoice', id: input.invoiceId, codeOrNumber: input.docNumber, label: input.docNumber }],
          data: { allocation: res },
          message: `Allocated ${input.amount} to invoice ${input.docNumber}.`
        };
      }
    },
    {
      actionId: 'purchase.create_order',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Create Purchase Order',
      description: 'Create a purchase order through PurchaseOrderService.',
      supportedIntents: ['create purchase order', 'order from supplier', 'po banao', 'purchase order banao'],
      inputSchema: createPurchaseOrderSchema,
      requiredFields: ['supplierRef', 'lines'],
      requiredPermissions: ['purchase.orders.create'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: 'purchase.transition_order',
      async resolveAndValidate(runtime, raw) {
        const parsed = createPurchaseOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: d.organizationId ?? runtime.organizationId,
          branchId: d.branchId ?? runtime.branchId,
          warehouseId: d.warehouseId ?? runtime.warehouseId
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt, clarificationOptions: scope.options };
        const supRef = d.supplierId ?? d.supplierRef;
        if (!supRef) return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: 'Which supplier is this purchase order for?' };
        const supplier = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'SUPPLIER', supRef);
        if (supplier.status === 'NOT_FOUND') return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: `Supplier "${supRef}" was not found.` };
        if (supplier.status === 'AMBIGUOUS') return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: `Multiple suppliers matched "${supRef}".`, clarificationOptions: supplier.options };
        const linesRes = await resolveLines(runtime, d.lines);
        if (!linesRes.ok) return { valid: false, missingFields: linesRes.missingFields, clarificationPrompt: linesRes.clarificationPrompt, clarificationOptions: linesRes.options };

        const orderInput = {
          organizationId: scope.scope.organizationId,
          branchId: scope.scope.branchId,
          warehouseId: scope.scope.warehouseId,
          supplierId: supplier.party.id,
          documentDate: d.documentDate ?? todayIso(),
          freight: '0',
          additionalCharges: '0',
          remarks: d.remarks ?? 'Created via Vyapar AI Action Engine',
          lines: linesRes.lines.map((l) => ({
            productId: l.productId,
            uomId: l.uomId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            unitDiscount: l.unitDiscount
          }))
        };
        return {
          valid: true,
          normalizedInput: {
            supplier: supplier.party,
            scope: scope.scope,
            resolvedLines: linesRes.lines,
            orderInput
          }
        };
      },
      async buildPreview(_runtime, input) {
        const supplier = input.supplier as { id: string; code: string; name: string };
        const scope = input.scope as { warehouseName: string };
        const resolvedLines = input.resolvedLines as Array<{ productId: string; productCode: string; productName: string; quantity: string; uomCode: string }>;
        return {
          actionId: 'purchase.create_order',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'MEDIUM',
          title: 'Create Purchase Order',
          summary: `Create DRAFT Purchase Order for supplier "${supplier.name}" (${resolvedLines.length} line(s)) at ${scope.warehouseName}.`,
          resolvedRecords: [
            { entityType: 'supplier', id: supplier.id, codeOrNumber: supplier.code, label: supplier.name },
            ...resolvedLines.map((l) => ({ entityType: 'product', id: l.productId, codeOrNumber: l.productCode, label: `${l.productName} x ${l.quantity} ${l.uomCode}` }))
          ],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input.orderInput as Record<string, unknown>
        };
      },
      async execute(runtime, input) {
        const id = await deps.purchaseOrders.saveOrder(runtime.client, runtime.ctx, input.orderInput);
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', id);
        return {
          recordReferences: [{ entityType: 'purchase_order', id: doc.id, codeOrNumber: doc.number, label: `${doc.number} (${doc.status})` }],
          data: { orderId: doc.id, orderNumber: doc.number, status: doc.status, total: doc.total },
          message: `Purchase Order ${doc.number} created (${doc.status}) for total ${doc.currency} ${doc.total}.`
        };
      }
    },
    {
      actionId: 'purchase.transition_order',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Transition Purchase Order',
      description: 'Submit, approve, reject, confirm, or cancel a purchase order.',
      supportedIntents: ['approve purchase order', 'confirm purchase order', 'cancel purchase order'],
      inputSchema: transitionPurchaseOrderSchema,
      requiredFields: ['action'],
      requiredPermissions: ['purchase.orders.update'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = transitionPurchaseOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let orderId = parsed.data.orderId;
        if (!orderId && parsed.data.orderNumber) {
          const row = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.orderNumber]
            )
          ).rows[0];
          orderId = row?.id;
        }
        if (!orderId) return { valid: false, missingFields: ['orderNumber'], clarificationPrompt: 'Please specify the purchase order number or ID.' };
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', orderId);
        return { valid: true, normalizedInput: { ...parsed.data, doc, orderId: doc.id, orderNumber: doc.number, status: doc.status, version: doc.version } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.transition_order',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'HIGH',
          title: `${input.action} Purchase Order`,
          summary: `Apply ${input.action} to Purchase Order ${input.orderNumber} (currently ${input.status}).`,
          resolvedRecords: [{ entityType: 'purchase_order', id: input.orderId, codeOrNumber: input.orderNumber, label: input.orderNumber }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { orderId: input.orderId, action: input.action, version: input.version }
        };
      },
      async execute(runtime, input) {
        await deps.purchaseOrders.orderTransition(
          runtime.client,
          runtime.ctx,
          input.doc,
          input.action as 'SUBMIT' | 'APPROVE' | 'CONFIRM' | 'CLOSE' | 'CANCEL',
          input.version as number,
          input.reason as string | undefined
        );
        return {
          recordReferences: [{ entityType: 'purchase_order', id: String(input.orderId), codeOrNumber: String(input.orderNumber), label: String(input.orderNumber) }],
          data: { orderId: input.orderId, action: input.action },
          message: `Purchase Order ${input.orderNumber} transitioned (${input.action}).`
        };
      }
    },
    {
      actionId: 'purchase.receive_goods',
      version: '1.0.0',
      category: 'PURCHASE',
      title: 'Post Purchase Goods Receipt',
      description: 'Receive remaining open lines of a confirmed purchase order into warehouse inventory.',
      supportedIntents: ['receive goods', 'post grn', 'goods receipt'],
      inputSchema: receivePurchaseGoodsSchema,
      requiredFields: ['orderNumber'],
      requiredPermissions: ['purchase.receipts.post'],
      requiredFeature: null,
      requiredModule: 'purchase',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = receivePurchaseGoodsSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let orderId = parsed.data.orderId;
        if (!orderId && parsed.data.orderNumber) {
          const row = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = 'ORDER' AND lower(number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.orderNumber]
            )
          ).rows[0];
          orderId = row?.id;
        }
        if (!orderId) return { valid: false, missingFields: ['orderNumber'], clarificationPrompt: 'Please specify the confirmed purchase order number or ID.' };
        const doc = await deps.purchaseOrders.document(runtime.client, runtime.ctx, 'ORDER', orderId);
        const lines = await deps.purchaseOrders.lines(runtime.client, runtime.ctx.tenantId, orderId);
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            orderId: doc.id,
            orderNumber: doc.number,
            documentDate: parsed.data.documentDate ?? todayIso(),
            reference: parsed.data.reference ?? `GRN-${doc.number}`,
            lines
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'purchase.receive_goods',
          actionVersion: '1.0.0',
          category: 'PURCHASE',
          riskLevel: 'HIGH',
          title: 'Post Purchase Goods Receipt',
          summary: `Receive all ${input.lines.length} line(s) for Purchase Order ${input.orderNumber} (Ref: ${input.reference}).`,
          resolvedRecords: [{ entityType: 'purchase_order', id: input.orderId, codeOrNumber: input.orderNumber, label: input.orderNumber }],
          requiredApprovals: [],
          warnings: ['Posting a Goods Receipt updates inventory ledger balances.'],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { orderId: input.orderId, documentDate: input.documentDate, reference: input.reference }
        };
      },
      async execute(runtime, input) {
        const receiptId = await deps.purchaseReceipts.post(runtime.client, runtime.ctx, input.orderId, {
          idempotencyKey: runtime.idempotencyKey,
          documentDate: input.documentDate,
          reference: input.reference,
          remarks: input.remarks ?? 'Posted via Vyapar AI Action Engine',
          lines: (input.lines as Array<{ id: string; quantity: string | number }>).map((l) => ({
            orderLineId: l.id,
            quantity: String(l.quantity),
            rejectedQuantity: '0'
          }))
        });
        const recRow = (
          await runtime.client.query<{ id: string; number: string }>(
            `SELECT id, number FROM sv_data.purchase_document WHERE tenant_id = $1 AND id = $2`,
            [runtime.ctx.tenantId, receiptId]
          )
        ).rows[0];
        return {
          recordReferences: [{ entityType: 'purchase_receipt', id: receiptId, codeOrNumber: recRow?.number ?? input.reference, label: recRow?.number ?? input.reference }],
          data: { receiptId, number: recRow?.number ?? null },
          message: `Goods receipt ${recRow?.number ?? receiptId} posted for Purchase Order ${input.orderNumber}.`
        };
      }
    }
  ];
}
