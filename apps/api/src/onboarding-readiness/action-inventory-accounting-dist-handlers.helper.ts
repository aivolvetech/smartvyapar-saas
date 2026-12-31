/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from 'zod';
import type { AccountingService } from '../accounting/accounting.service.js';
import type { DistributionService } from '../distribution/distribution.service.js';
import type { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import type { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import {
  resolveActionOrgBranchWarehouse,
  resolveActionOrganization,
  resolvePartyRef,
  resolveProductRef,
  resolveUomId
} from './action-entity-resolver.helper.js';
import type { BusinessActionDefinition } from './action-registry.types.js';

export interface InventoryAccountingDistHandlerDeps {
  inventoryTx: InventoryTransactionService;
  inventoryOps: InventoryOperationsService;
  accounting: AccountingService;
  distribution: DistributionService;
}

const stockTxSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1).optional(),
  uom: z.string().trim().max(40).optional(),
  uomId: z.string().uuid().optional(),
  unitCost: z.string().trim().optional(),
  direction: z.union([z.literal(1), z.literal(-1)]).default(1),
  warehouseId: z.string().uuid().optional(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reason: z.string().trim().max(300).optional(),
  postImmediately: z.boolean().default(true)
});

const stockReservationSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1).optional(),
  warehouseId: z.string().uuid().optional(),
  referenceNumber: z.string().trim().max(80).optional()
});

const stockTransferSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  quantity: z.string().trim().min(1).optional(),
  sourceWarehouseId: z.string().uuid().optional(),
  destWarehouseId: z.string().uuid().optional(),
  notes: z.string().trim().max(300).optional()
});

const initializeAccountingSchema = z.object({
  organizationId: z.string().uuid().optional()
});

const reverseJournalSchema = z.object({
  journalId: z.string().uuid().optional(),
  journalNumber: z.string().trim().max(80).optional(),
  reason: z.string().trim().min(3).max(300).optional()
});

const periodControlSchema = z.object({
  periodId: z.string().uuid().optional(),
  action: z.enum(['SOFT_CLOSE', 'HARD_CLOSE', 'REOPEN']),
  reason: z.string().trim().min(3).max(300).optional()
});

const createTerritorySchema = z.object({
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(40).optional(),
  name: z.string().trim().min(2).max(120).optional()
});

const createDistributionOrderSchema = z.object({
  retailerRef: z.string().trim().max(160).optional(),
  retailerId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  lines: z.array(z.object({
    productRef: z.string().trim().max(160).optional(),
    productId: z.string().uuid().optional(),
    quantity: z.string().trim().min(1),
    uomId: z.string().uuid().optional()
  })).min(1).max(25).optional(),
  notes: z.string().trim().max(300).optional()
});

const createDistributionCollectionSchema = z.object({
  retailerRef: z.string().trim().max(160).optional(),
  retailerId: z.string().uuid().optional(),
  amount: z.string().trim().min(1).optional(),
  method: z.enum(['CASH', 'UPI', 'BANK', 'CHEQUE']).default('CASH'),
  reference: z.string().trim().max(100).optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional()
});

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultExpiresAt(): string {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

export function buildInventoryAccountingDistActionDefinitions(
  deps: InventoryAccountingDistHandlerDeps
): BusinessActionDefinition<any>[] {
  const makeStockTxAction = (
    actionId: string,
    txType: 'OPENING_STOCK' | 'STOCK_ADJUSTMENT',
    title: string,
    intents: string[],
    perm: string
  ): BusinessActionDefinition<any> => ({
    actionId,
    version: '1.0.0',
    category: 'INVENTORY',
    title,
    description: `Create and post ${txType} through InventoryTransactionService (ledger-first).`,
    supportedIntents: intents,
    inputSchema: stockTxSchema,
    requiredFields: ['productRef', 'quantity'],
    requiredPermissions: [perm],
    requiredFeature: null,
    requiredModule: 'inventory',
    riskLevel: 'HIGH',
    requiresConfirmation: true,
    requiresMfa: false,
    supportsApprovalWorkflow: true,
    supportsReversal: true,
    reversalActionId: null,
    async resolveAndValidate(runtime, raw) {
      const parsed = stockTxSchema.safeParse(raw);
      if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
      const d = parsed.data;
      const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
        organizationId: runtime.organizationId,
        branchId: runtime.branchId,
        warehouseId: d.warehouseId ?? runtime.warehouseId
      });
      if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt, clarificationOptions: scope.options };
      const ref = d.productId ?? d.productRef;
      if (!ref || !d.quantity) {
        return {
          valid: false,
          missingFields: [!ref ? 'productRef' : '', !d.quantity ? 'quantity' : ''].filter(Boolean),
          clarificationPrompt: 'Please specify the product and quantity for this stock transaction.'
        };
      }
      const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
      if (prod.status === 'NOT_FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `No active product matched "${ref}".` };
      if (prod.status === 'AMBIGUOUS') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `Multiple products matched "${ref}".`, clarificationOptions: prod.options };
      const uom = await resolveUomId(runtime.client, runtime.ctx.tenantId, d.uomId ?? d.uom, prod.product.base_uom_id);
      if (!uom) return { valid: false, missingFields: ['uom'], clarificationPrompt: 'Could not resolve UOM.' };
      return {
        valid: true,
        normalizedInput: {
          ...d,
          scope: scope.scope,
          product: prod.product,
          uomId: uom.id,
          uomCode: uom.code,
          effectiveDate: d.effectiveDate ?? todayIso(),
          unitCost: d.unitCost ?? prod.product.purchase_price ?? '0'
        }
      };
    },
    async buildPreview(_runtime, input) {
      return {
        actionId,
        actionVersion: '1.0.0',
        category: 'INVENTORY',
        riskLevel: 'HIGH',
        title,
        summary: `${txType === 'OPENING_STOCK' ? 'Post Opening Stock' : 'Post Stock Adjustment'}: ${input.direction > 0 ? '+' : '-'}${input.quantity} ${input.uomCode} of "${input.product.name}" in ${input.scope.warehouseName}.`,
        resolvedRecords: [
          { entityType: 'product', id: input.product.id, codeOrNumber: input.product.product_code, label: input.product.name },
          { entityType: 'warehouse', id: input.scope.warehouseId, codeOrNumber: input.scope.warehouseId.slice(0, 8), label: input.scope.warehouseName }
        ],
        stockImpact: [{
          productCode: input.product.product_code,
          productName: input.product.name,
          warehouseName: input.scope.warehouseName,
          quantityDelta: `${input.direction > 0 ? '+' : '-'}${input.quantity}`,
          uomCode: input.uomCode
        }],
        requiredApprovals: [],
        warnings: ['Executes through InventoryTransactionService; never mutates balances directly.'],
        dependencies: [],
        requiresMfa: false,
        expiresAt: defaultExpiresAt(),
        payload: {
          transactionType: txType,
          warehouseId: input.scope.warehouseId,
          productId: input.product.id,
          quantity: input.quantity,
          direction: input.direction,
          unitCost: input.unitCost
        }
      };
    },
    async execute(runtime, input) {
      const tx = await deps.inventoryTx.createTransaction(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
        idempotencyKey: runtime.idempotencyKey,
        transactionType: txType,
        organizationId: input.scope.organizationId,
        branchId: input.scope.branchId,
        warehouseId: input.scope.warehouseId,
        effectiveDate: input.effectiveDate,
        reason: input.reason ?? `Vyapar AI ${txType}`,
        postImmediately: input.postImmediately,
        lines: [
          {
            productId: input.product.id,
            inputUomId: input.uomId,
            inputQuantity: input.quantity,
            direction: txType === 'OPENING_STOCK' ? 1 : input.direction,
            unitCost: input.unitCost
          }
        ]
      });
      return {
        recordReferences: [{ entityType: 'inventory_transaction', id: tx.id, codeOrNumber: tx.transaction_number, label: `${tx.transaction_number} (${tx.status})` }],
        data: { transactionId: tx.id, transactionNumber: tx.transaction_number, status: tx.status },
        message: `${title} ${tx.transaction_number} (${tx.status}) completed for ${input.product.name}.`
      };
    }
  });

  return [
    makeStockTxAction('inventory.create_opening_stock', 'OPENING_STOCK', 'Post Opening Stock', ['opening stock', 'add opening stock', 'initial stock'], 'inventory.transactions.create'),
    makeStockTxAction('inventory.create_adjustment', 'STOCK_ADJUSTMENT', 'Post Stock Adjustment', ['adjust stock', 'stock adjustment', 'stock badhao', 'stock ghato'], 'inventory.transactions.create'),
    {
      actionId: 'inventory.create_reservation',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Reserve Warehouse Stock',
      description: 'Reserve sellable warehouse stock through InventoryOperationsService.',
      supportedIntents: ['reserve stock', 'hold stock', 'stock reserve karo'],
      inputSchema: stockReservationSchema,
      requiredFields: ['productRef', 'quantity'],
      requiredPermissions: ['inventory.reservations.manage'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = stockReservationSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: runtime.organizationId,
          branchId: runtime.branchId,
          warehouseId: d.warehouseId ?? runtime.warehouseId
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const ref = d.productId ?? d.productRef;
        if (!ref || !d.quantity) return { valid: false, missingFields: ['productRef', 'quantity'], clarificationPrompt: 'Specify product and quantity to reserve.' };
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
        if (prod.status === 'NOT_FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `No active product matched "${ref}".` };
        if (prod.status === 'AMBIGUOUS') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `Multiple products matched "${ref}".`, clarificationOptions: prod.options };
        return { valid: true, normalizedInput: { ...d, scope: scope.scope, product: prod.product } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.create_reservation',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'MEDIUM',
          title: 'Reserve Stock',
          summary: `Reserve ${input.quantity} of "${input.product.name}" in ${input.scope.warehouseName}.`,
          resolvedRecords: [{ entityType: 'product', id: input.product.id, codeOrNumber: input.product.product_code, label: input.product.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { warehouseId: input.scope.warehouseId, productId: input.product.id, quantity: input.quantity }
        };
      },
      async execute(runtime, input) {
        const res = await deps.inventoryOps.createReservation(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          warehouseId: input.scope.warehouseId,
          productId: input.product.id,
          quantity: input.quantity,
          referenceType: 'MANUAL',
          referenceNumber: input.referenceNumber
        });
        return {
          recordReferences: [{ entityType: 'stock_reservation', id: res.id, codeOrNumber: res.reservation_number, label: res.reservation_number }],
          data: { reservationId: res.id, reservationNumber: res.reservation_number },
          message: `Reserved ${input.quantity} of "${input.product.name}" (${res.reservation_number}).`
        };
      }
    },
    {
      actionId: 'inventory.create_transfer',
      version: '1.0.0',
      category: 'INVENTORY',
      title: 'Create Inter-Warehouse Stock Transfer',
      description: 'Create a stock transfer draft between two authorized warehouses.',
      supportedIntents: ['transfer stock', 'stock transfer', 'move stock'],
      inputSchema: stockTransferSchema,
      requiredFields: ['productRef', 'quantity', 'sourceWarehouseId', 'destWarehouseId'],
      requiredPermissions: ['inventory.transfers.manage'],
      requiredFeature: null,
      requiredModule: 'inventory',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = stockTransferSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        if (!d.sourceWarehouseId || !d.destWarehouseId || !d.quantity || !(d.productId ?? d.productRef)) {
          return {
            valid: false,
            missingFields: ['productRef', 'quantity', 'sourceWarehouseId', 'destWarehouseId'],
            clarificationPrompt: 'Please provide product, quantity, sourceWarehouseId, and destWarehouseId for the stock transfer.'
          };
        }
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, (d.productId ?? d.productRef)!);
        if (prod.status !== 'FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: 'Could not unambiguously resolve product.' };
        return { valid: true, normalizedInput: { ...d, product: prod.product } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'inventory.create_transfer',
          actionVersion: '1.0.0',
          category: 'INVENTORY',
          riskLevel: 'HIGH',
          title: 'Create Stock Transfer',
          summary: `Create stock transfer of ${input.quantity} "${input.product.name}" between warehouses.`,
          resolvedRecords: [{ entityType: 'product', id: input.product.id, codeOrNumber: input.product.product_code, label: input.product.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { productId: input.product.id, quantity: input.quantity, sourceWarehouseId: input.sourceWarehouseId, destWarehouseId: input.destWarehouseId }
        };
      },
      async execute(runtime, input) {
        const tr = await deps.inventoryOps.createTransfer(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          idempotencyKey: runtime.idempotencyKey,
          sourceWarehouseId: input.sourceWarehouseId,
          destWarehouseId: input.destWarehouseId,
          notes: input.notes,
          lines: [{ productId: input.product.id, inputUomId: input.product.base_uom_id, quantity: input.quantity }]
        });
        return {
          recordReferences: [{ entityType: 'stock_transfer', id: tr.id, codeOrNumber: tr.transfer_number, label: tr.transfer_number }],
          data: { transferId: tr.id, transferNumber: tr.transfer_number, status: tr.status },
          message: `Stock transfer ${tr.transfer_number} created (${tr.status}).`
        };
      }
    },
    {
      actionId: 'accounting.initialize_books',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Initialize Accounting Books & Chart of Accounts',
      description: 'Initialize default accounting book, chart of accounts, and periods for an organization.',
      supportedIntents: ['initialize accounting', 'setup books', 'initialize chart of accounts'],
      inputSchema: initializeAccountingSchema,
      requiredFields: [],
      requiredPermissions: ['accounting.books.manage'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = initializeAccountingSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        return { valid: true, normalizedInput: { organizationId: org.id, organizationName: org.name } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.initialize_books',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'HIGH',
          title: 'Initialize Accounting Books',
          summary: `Initialize default accounting book and Chart of Accounts for "${input.organizationName}".`,
          resolvedRecords: [{ entityType: 'organization', id: input.organizationId, codeOrNumber: input.organizationId.slice(0, 8), label: input.organizationName }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.accounting.initialize(runtime.client, runtime.ctx, input.organizationId as string);
        return {
          recordReferences: [{ entityType: 'accounting_book', id: (res as { bookId?: string }).bookId ?? String(input.organizationId), codeOrNumber: String(input.organizationId).slice(0, 8), label: String(input.organizationName) }],
          data: { ...res },
          message: `Accounting books initialized for "${input.organizationName}".`
        };
      }
    },
    {
      actionId: 'accounting.reverse_journal',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Reverse Posted Journal Entry',
      description: 'Create an immutable reversal entry for a posted journal (never deletes posted history).',
      supportedIntents: ['reverse journal', 'cancel journal', 'journal reverse karo'],
      inputSchema: reverseJournalSchema,
      requiredFields: ['reason'],
      requiredPermissions: ['accounting.journals.post'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = reverseJournalSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        let jId = parsed.data.journalId;
        if (!jId && parsed.data.journalNumber) {
          const row = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.journal_entry WHERE tenant_id = $1 AND lower(journal_number) = lower($2) LIMIT 1`,
              [runtime.ctx.tenantId, parsed.data.journalNumber]
            )
          ).rows[0];
          jId = row?.id;
        }
        if (!jId || !parsed.data.reason) {
          return { valid: false, missingFields: ['journalNumber', 'reason'], clarificationPrompt: 'Provide the journal number/ID and a reversal reason.' };
        }
        const j = await deps.accounting.journal(runtime.client, runtime.ctx.tenantId, jId);
        return { valid: true, normalizedInput: { journalId: j.id, journalNumber: j.journal_number, reason: parsed.data.reason } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.reverse_journal',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'CRITICAL',
          title: 'Reverse Journal Entry',
          summary: `Create reversing journal entry for ${input.journalNumber} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: 'journal_entry', id: input.journalId, codeOrNumber: input.journalNumber, label: input.journalNumber }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Posted accounting history is immutable; this creates a new reversing entry. Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.accounting.reverseJournal(runtime.client, runtime.ctx, input.journalId, input.reason);
        return {
          recordReferences: [{ entityType: 'journal_entry', id: res.id, codeOrNumber: res.journal_number, label: res.journal_number }],
          data: { reversedJournalId: res.id, journalNumber: res.journal_number },
          message: `Reversal journal ${res.journal_number} posted for ${input.journalNumber}.`
        };
      }
    },
    {
      actionId: 'accounting.control_period',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Accounting Period Control',
      description: 'Soft-close, hard-close, or reopen an accounting period.',
      supportedIntents: ['close accounting period', 'reopen period', 'soft close period', 'hard close period'],
      inputSchema: periodControlSchema,
      requiredFields: ['periodId', 'action', 'reason'],
      requiredPermissions: ['accounting.periods.manage'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = periodControlSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.periodId || !parsed.data.reason) {
          return { valid: false, missingFields: ['periodId', 'reason'], clarificationPrompt: 'Provide periodId and reason for period control.' };
        }
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.control_period',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'CRITICAL',
          title: `Period ${input.action}`,
          summary: `Execute ${input.action} on accounting period ${input.periodId}.`,
          resolvedRecords: [{ entityType: 'accounting_period', id: input.periodId, codeOrNumber: input.periodId.slice(0, 8), label: input.periodId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.accounting.periodControl(runtime.client, runtime.ctx, input.periodId, input.action, input.reason);
        return {
          recordReferences: [{ entityType: 'accounting_period', id: input.periodId, codeOrNumber: input.periodId.slice(0, 8), label: input.periodId }],
          data: { ...res },
          message: `Accounting period ${input.periodId} updated (${input.action}).`
        };
      }
    },
    {
      actionId: 'distribution.create_territory',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Create Distribution Territory',
      description: 'Create a sales territory for beat/route planning.',
      supportedIntents: ['create territory', 'add territory'],
      inputSchema: createTerritorySchema,
      requiredFields: ['name'],
      requiredPermissions: ['distribution.territories.manage'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createTerritorySchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please provide the territory name.' };
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: parsed.data.organizationId ?? runtime.organizationId,
          branchId: parsed.data.branchId ?? runtime.branchId,
          requireWarehouse: false
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const code = parsed.data.code ?? `TER-${parsed.data.name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}-${Math.floor(10 + Math.random() * 90)}`;
        return { valid: true, normalizedInput: { ...parsed.data, code, organizationId: scope.scope.organizationId, branchId: scope.scope.branchId } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_territory',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'LOW',
          title: 'Create Distribution Territory',
          summary: `Create territory "${input.name}" (${input.code}).`,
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
        const created = await deps.distribution.createTerritory(runtime.client, runtime.ctx, {
          organizationId: input.organizationId,
          branchId: input.branchId,
          code: input.code,
          name: input.name
        });
        return {
          recordReferences: [{ entityType: 'distribution_territory', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { territoryId: created.id, code: created.code },
          message: `Distribution territory "${created.name}" (${created.code}) created.`
        };
      }
    },
    {
      actionId: 'distribution.create_order',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Create Distribution Order',
      description: 'Create a distribution order with automatic active scheme evaluation.',
      supportedIntents: ['create distribution order', 'secondary order', 'retailer order'],
      inputSchema: createDistributionOrderSchema,
      requiredFields: ['retailerRef', 'lines'],
      requiredPermissions: ['distribution.orders.create'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createDistributionOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: d.organizationId ?? runtime.organizationId,
          branchId: d.branchId ?? runtime.branchId,
          warehouseId: d.warehouseId ?? runtime.warehouseId
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const retRef = d.retailerId ?? d.retailerRef;
        if (!retRef || !d.lines?.length) return { valid: false, missingFields: ['retailerRef', 'lines'], clarificationPrompt: 'Specify retailer and order lines.' };
        const retailer = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'CUSTOMER', retRef);
        if (retailer.status !== 'FOUND') return { valid: false, missingFields: ['retailerRef'], clarificationPrompt: 'Could not unambiguously resolve retailer.' };
        const resolvedLines: Array<{ productId: string; uomId: string; quantity: string; name: string }> = [];
        for (const l of d.lines) {
          const p = await resolveProductRef(runtime.client, runtime.ctx.tenantId, (l.productId ?? l.productRef)!);
          if (p.status !== 'FOUND') return { valid: false, missingFields: ['lines.productRef'], clarificationPrompt: 'Could not unambiguously resolve product.' };
          resolvedLines.push({ productId: p.product.id, uomId: l.uomId ?? p.product.base_uom_id, quantity: l.quantity, name: p.product.name });
        }
        return { valid: true, normalizedInput: { scope: scope.scope, retailer: retailer.party, lines: resolvedLines, notes: d.notes } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_order',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'MEDIUM',
          title: 'Create Distribution Order',
          summary: `Create distribution order for retailer "${input.retailer.name}" (${input.lines.length} line(s)).`,
          resolvedRecords: [{ entityType: 'customer', id: input.retailer.id, codeOrNumber: input.retailer.code, label: input.retailer.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { retailerId: input.retailer.id, warehouseId: input.scope.warehouseId, lines: input.lines }
        };
      },
      async execute(runtime, input) {
        const lines = input.lines as Array<{ productId: string; uomId: string; quantity: string }>;
        const scope = input.scope as { organizationId: string; branchId: string; warehouseId: string };
        const retailer = input.retailer as { id: string; name: string };
        const res = (await deps.distribution.createOrder(runtime.client, runtime.ctx, {
          organizationId: scope.organizationId,
          branchId: scope.branchId,
          warehouseId: scope.warehouseId,
          retailerId: retailer.id,
          notes: input.notes as string | undefined,
          lines: lines.map((l) => ({ productId: l.productId, uomId: l.uomId, quantity: l.quantity }))
        })) as { id: string; order_number?: string };
        return {
          recordReferences: [{ entityType: 'distribution_order', id: res.id, codeOrNumber: res.order_number ?? '', label: res.order_number ?? 'Distribution Order' }],
          data: { ...res },
          message: `Distribution order ${res.order_number ?? ''} created for "${retailer.name}".`
        };
      }
    },
    {
      actionId: 'distribution.create_collection',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Record Distribution Collection',
      description: 'Record a field collection from a retailer.',
      supportedIntents: ['record collection', 'field collection', 'retailer payment'],
      inputSchema: createDistributionCollectionSchema,
      requiredFields: ['retailerRef', 'amount'],
      requiredPermissions: ['distribution.collections.manage'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createDistributionCollectionSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: d.organizationId ?? runtime.organizationId,
          branchId: d.branchId ?? runtime.branchId,
          requireWarehouse: false
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const retRef = d.retailerId ?? d.retailerRef;
        if (!retRef || !d.amount) return { valid: false, missingFields: ['retailerRef', 'amount'], clarificationPrompt: 'Specify retailer and collection amount.' };
        const retailer = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'CUSTOMER', retRef);
        if (retailer.status !== 'FOUND') return { valid: false, missingFields: ['retailerRef'], clarificationPrompt: 'Could not unambiguously resolve retailer.' };
        return { valid: true, normalizedInput: { ...d, scope: scope.scope, retailer: retailer.party } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_collection',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'HIGH',
          title: 'Record Distribution Collection',
          summary: `Record ${input.method} collection of ${input.amount} from "${input.retailer.name}".`,
          resolvedRecords: [{ entityType: 'customer', id: input.retailer.id, codeOrNumber: input.retailer.code, label: input.retailer.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { retailerId: input.retailer.id, amount: input.amount, method: input.method }
        };
      },
      async execute(runtime, input) {
        const col = await deps.distribution.createCollection(runtime.client, runtime.ctx, {
          organizationId: input.scope.organizationId,
          branchId: input.scope.branchId,
          retailerId: input.retailer.id,
          amount: input.amount,
          method: input.method,
          reference: input.reference
        });
        return {
          recordReferences: [{ entityType: 'distribution_collection', id: col.id, codeOrNumber: col.collection_number, label: col.collection_number }],
          data: { collectionId: col.id, collectionNumber: col.collection_number },
          message: `Collection ${col.collection_number} of ${input.amount} recorded for "${input.retailer.name}".`
        };
      }
    }
  ];
}
