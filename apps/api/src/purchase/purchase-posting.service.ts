import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import {
  proratePurchaseReturn,
  TAX_SNAPSHOT_AMOUNTS,
  type PurchaseSnapshotAmounts
} from './purchase-amounts.js';
import {
  PurchaseOrderService,
  type PurchaseDocument,
  type PurchaseLine
} from './purchase-order.service.js';
import { PurchaseReceiptService, purchaseTaxForQuantity } from './purchase-receipt.service.js';
import type {
  DebitNoteInput,
  DirectPurchaseInput,
  InvoiceInput,
  PurchaseKind,
  ReturnInput
} from './purchase.schemas.js';

const quantityText = (quantity: bigint) => formatScaledDecimal(quantity, 6, 6);
const amountText = (amount: bigint) => formatScaledDecimal(amount, 4, 4);
type SourceLine = PurchaseLine & {
  order_line_id: string;
  source_date: string;
  invoiced: string;
  returned: string;
};

function baseQuantity(line: PurchaseLine, requested: string): bigint {
  const input = parseDecimalScaled(requested, 6);
  const original = parseDecimalScaled(line.quantity, 6);
  const scaled = input * parseDecimalScaled(line.base_quantity, 6);
  if (input <= 0n || scaled % original !== 0n)
    throw new BadRequestException('Quantity must convert exactly to inventory units');
  return scaled / original;
}

@Injectable()
export class PurchasePostingService {
  constructor(
    @Inject(PurchaseOrderService) private readonly orders: PurchaseOrderService,
    @Inject(PurchaseReceiptService) private readonly receipts: PurchaseReceiptService,
    @Inject(InventoryTransactionService) private readonly inventory: InventoryTransactionService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  private async authorizeObject(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    object: 'purchase_invoice' | 'purchase_return' | 'supplier_debit_note',
    action: 'create' | 'update'
  ) {
    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, object, ctx);
    this.adapter.assertStandardObjectAction(meta, action, 'Purchase document');
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, [
      'reference',
      'document_date',
      'unit_price',
      'unit_discount',
      'freight',
      'additional_charges',
      'rounding',
      'remarks'
    ]);
  }

  private async newDocument(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    parent: PurchaseDocument,
    kind: 'INVOICE' | 'RETURN' | 'DEBIT_NOTE',
    input: { documentDate: string; reference: string; remarks?: string },
    total: bigint,
    charges: { freight?: string; additionalCharges?: string; rounding?: string } = {}
  ): Promise<string> {
    if (input.documentDate < parent.document_date)
      throw new BadRequestException('Document date precedes the source date');
    const year = await this.orders.financialYear(
      client,
      ctx.tenantId,
      parent.organization_id,
      input.documentDate
    );
    const number = await this.orders.number(
      client,
      ctx.tenantId,
      parent.organization_id,
      parent.branch_id,
      kind
    );
    if (kind === 'INVOICE') {
      // Serialize by supplier reference across orders and warehouses.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify([ctx.tenantId, parent.supplier_id, year, input.reference.toLowerCase()])
      ]);
      const duplicate = (
        await client.query(
          `SELECT 1 FROM sv_data.purchase_document WHERE tenant_id=$1 AND supplier_id=$2 AND financial_year_id=$3
         AND kind='INVOICE' AND status <> 'CANCELLED' AND lower(btrim(reference))=lower(btrim($4))`,
          [ctx.tenantId, parent.supplier_id, year, input.reference]
        )
      ).rowCount;
      if (duplicate)
        throw new ConflictException(
          'Supplier invoice reference is already registered for this financial year'
        );
    }
    return (
      await client.query<{ id: string }>(
        `INSERT INTO sv_data.purchase_document
        (tenant_id,kind,number,status,organization_id,branch_id,warehouse_id,supplier_id,
         financial_year_id,document_date,reference,order_id,source_document_id,currency,total,remarks,owner_user_id,
         freight,additional_charges,rounding,payment_terms)
       VALUES ($1,$2,$3,'DRAFT',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [
          ctx.tenantId,
          kind,
          number,
          parent.organization_id,
          parent.branch_id,
          parent.warehouse_id,
          parent.supplier_id,
          year,
          input.documentDate,
          input.reference,
          parent.kind === 'ORDER' ? parent.id : parent.order_id,
          parent.id,
          parent.currency,
          amountText(total),
          input.remarks ?? '',
          ctx.userId,
          charges.freight ?? '0',
          charges.additionalCharges ?? '0',
          charges.rounding ?? '0',
          parent.payment_terms
        ]
      )
    ).rows[0]!.id;
  }

  private async writeLine(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    index: number,
    source: PurchaseLine,
    quantity: string,
    base: bigint,
    gross: string,
    tax: unknown,
    serialNumbers: string[] = []
  ) {
    const line = (
      await client.query<{ id: string }>(
        `INSERT INTO sv_data.purchase_document_line
        (tenant_id,document_id,line_number,product_id,uom_id,quantity,base_quantity,unit_price,
         unit_discount,gross_amount,tax_snapshot,location_id,batch_id,serial_numbers)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [
          ctx.tenantId,
          id,
          index,
          source.product_id,
          source.uom_id,
          quantity,
          quantityText(base),
          source.unit_price,
          source.unit_discount,
          gross,
          JSON.stringify(tax),
          source.location_id,
          source.batch_id,
          serialNumbers
        ]
      )
    ).rows[0]!;
    await client.query(
      'INSERT INTO sv_data.purchase_document_match (tenant_id,line_id,matched_line_id,base_quantity) VALUES ($1,$2,$3,$4)',
      [ctx.tenantId, line.id, source.id, quantityText(base)]
    );
  }

  private async finalize(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    inventoryId?: string
  ) {
    await client.query(
      "UPDATE sv_data.purchase_document SET status='POSTED', inventory_transaction_id=$3 WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, id, inventoryId ?? null]
    );
    await this.orders.history(client, ctx, id, 'POST', 'POSTED', 1);
    const updated = (
      await client.query<PurchaseDocument>(
        'SELECT * FROM sv_data.purchase_document WHERE tenant_id=$1 AND id=$2',
        [ctx.tenantId, id]
      )
    ).rows[0]!;
    await this.orders.emitStatus(client, ctx, updated, 'POSTED', 1, null);
  }

  private async payable(
    client: PoolClient,
    tenantId: string,
    id: string,
    currency: string,
    event: 'INVOICE_POSTED' | 'RETURN_POSTED' | 'DOCUMENT_REVERSED',
    amounts: {
      payable: bigint;
      tax: bigint;
      freight?: bigint;
      charges?: bigint;
      inventory?: bigint;
    }
  ) {
    await client.query(
      `INSERT INTO sv_data.supplier_payable_event
        (tenant_id,document_id,event_type,currency,payable_delta,input_tax_delta,freight_delta,additional_charges_delta,inventory_value_delta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        tenantId,
        id,
        event,
        currency,
        amountText(amounts.payable),
        amountText(amounts.tax),
        amountText(amounts.freight ?? 0n),
        amountText(amounts.charges ?? 0n),
        amountText(amounts.inventory ?? 0n)
      ]
    );
  }

  private async invoiceSources(
    client: PoolClient,
    tenantId: string,
    orderId: string,
    kind: 'ORDER' | 'RECEIPT'
  ) {
    return (
      await client.query<SourceLine>(
        `SELECT l.*, d.document_date::text AS source_date, coalesce(receipt_match.matched_line_id,l.id) AS order_line_id,
              coalesce((SELECT sum(m.base_quantity) FROM sv_data.purchase_document_match m
                JOIN sv_data.purchase_document_line il ON (il.tenant_id,il.id)=(m.tenant_id,m.line_id)
                JOIN sv_data.purchase_document i ON (i.tenant_id,i.id)=(il.tenant_id,il.document_id)
                WHERE m.tenant_id=l.tenant_id AND m.matched_line_id=l.id AND i.kind='INVOICE' AND i.status='POSTED'),0)::text AS invoiced,
              coalesce((SELECT sum(m.base_quantity) FROM sv_data.purchase_document_match m
                JOIN sv_data.purchase_document_line rl ON (rl.tenant_id,rl.id)=(m.tenant_id,m.line_id)
                JOIN sv_data.purchase_document r ON (r.tenant_id,r.id)=(rl.tenant_id,rl.document_id)
                WHERE m.tenant_id=l.tenant_id AND m.matched_line_id=l.id AND r.kind='RETURN' AND r.status='POSTED'),0)::text AS returned
       FROM sv_data.purchase_document_line l
       JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(l.tenant_id,l.document_id)
       LEFT JOIN sv_data.purchase_document_match receipt_match ON (receipt_match.tenant_id,receipt_match.line_id)=(l.tenant_id,l.id)
       WHERE d.tenant_id=$1 AND d.kind=$3
         AND ((d.kind='ORDER' AND d.id=$2) OR (d.kind='RECEIPT' AND d.order_id=$2 AND d.status='POSTED'))`,
        [tenantId, orderId, kind]
      )
    ).rows;
  }

  async matchingMode(
    client: PoolClient,
    tenantId: string,
    organizationId: string
  ): Promise<InvoiceInput['matching']> {
    return (
      (
        await client.query<{ purchase_invoice_matching: InvoiceInput['matching'] }>(
          'SELECT purchase_invoice_matching FROM sv_data.organization_settings WHERE tenant_id=$1 AND organization_id=$2',
          [tenantId, organizationId]
        )
      ).rows[0]?.purchase_invoice_matching ?? 'THREE_WAY'
    );
  }

  async configureMatching(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    organizationId: string,
    matching: InvoiceInput['matching']
  ) {
    if (!ctx.allowedOrganizations.includes(organizationId))
      throw new BadRequestException('Organization is unavailable');
    await client.query(
      `INSERT INTO sv_data.organization_settings (tenant_id, organization_id, purchase_invoice_matching)
       VALUES ($1,$2,$3) ON CONFLICT (tenant_id, organization_id)
       DO UPDATE SET purchase_invoice_matching=excluded.purchase_invoice_matching`,
      [ctx.tenantId, organizationId, matching]
    );
    await client.query(
      `INSERT INTO sv_control.audit (tenant_id,actor,action,entity_type,entity_id,details)
       VALUES ($1,$2,'PURCHASE_MATCHING_POLICY_CHANGED','organization',$3,$4)`,
      [ctx.tenantId, ctx.userId, organizationId, JSON.stringify({ matching })]
    );
    return { matching };
  }

  private async validateInvoice(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    order: PurchaseDocument,
    input: Omit<InvoiceInput, 'idempotencyKey'>,
    action: 'create' | 'finalize'
  ) {
    const orderId = order.id;
    if (!['CONFIRMED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'].includes(order.status)) {
      throw new ConflictException('Purchase order must be confirmed before matching an invoice');
    }
    await this.authorizeObject(
      client,
      ctx,
      'purchase_invoice',
      action === 'finalize' ? 'update' : 'create'
    );
    const mode = await this.matchingMode(client, ctx.tenantId, order.organization_id);
    if (mode !== input.matching)
      throw new ConflictException('Submitted matching mode differs from the organization policy');
    const orderSources = await this.invoiceSources(client, ctx.tenantId, orderId, 'ORDER');
    const receiptSources = await this.invoiceSources(client, ctx.tenantId, orderId, 'RECEIPT');
    const orderLimits = new Map(
      orderSources.map((line) => [line.id, parseDecimalScaled(line.base_quantity, 6)])
    );
    const orderUsage = new Map(
      orderSources.map((line) => [line.id, parseDecimalScaled(line.invoiced, 6)])
    );
    for (const source of receiptSources) {
      orderUsage.set(
        source.order_line_id,
        (orderUsage.get(source.order_line_id) ?? 0n) + parseDecimalScaled(source.invoiced, 6)
      );
    }
    const sources = new Map(
      (input.matching === 'TWO_WAY' ? orderSources : receiptSources).map((source) => [
        source.id,
        source
      ])
    );
    const localUsage = new Map<string, bigint>();
    const lines = [];
    let taxTotal = 0n;
    const freight = parseDecimalScaled(input.freight ?? '0', 4);
    const charges = parseDecimalScaled(input.additionalCharges ?? '0', 4);
    let total = freight + charges + parseDecimalScaled(input.rounding ?? '0', 4);
    for (const line of input.lines) {
      const source = sources.get(line.sourceLineId);
      if (!source)
        throw new BadRequestException('Invoice line has an invalid source for its matching mode');
      if (input.documentDate < source.source_date) {
        throw new BadRequestException('Invoice date precedes a matched source document');
      }
      const base = baseQuantity(source, line.quantity);
      const latestOrderUsage = (orderUsage.get(source.order_line_id) ?? 0n) + base;
      const latestReceiptUsage =
        (localUsage.get(source.id) ?? parseDecimalScaled(source.invoiced, 6)) + base;
      if (
        latestOrderUsage > (orderLimits.get(source.order_line_id) ?? 0n) ||
        (input.matching === 'THREE_WAY' &&
          latestReceiptUsage + parseDecimalScaled(source.returned, 6) >
            parseDecimalScaled(source.base_quantity, 6))
      ) {
        throw new ConflictException('Invoice exceeds eligible unbilled quantity');
      }
      orderUsage.set(source.order_line_id, latestOrderUsage);
      localUsage.set(source.id, latestReceiptUsage);
      if (
        line.unitPrice !== undefined &&
        parseDecimalScaled(line.unitPrice, 4) !== parseDecimalScaled(source.unit_price, 4)
      ) {
        throw new ConflictException(
          'Price variance and retroactive landed-cost allocation are unsupported'
        );
      }
      const tax = purchaseTaxForQuantity(source, line.quantity);
      taxTotal += parseDecimalScaled(tax.total_tax_amount, 4);
      total += parseDecimalScaled(tax.gross_amount, 4);
      lines.push({ source, base, quantity: line.quantity, tax });
    }
    if (total < 0n) throw new BadRequestException('Invoice total cannot be negative');
    return { total, taxTotal, freight, charges, lines };
  }

  async invoice(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string,
    input: InvoiceInput,
    draft = false
  ) {
    return this.orders.idempotent(
      client,
      ctx,
      draft ? 'PURCHASE_INVOICE_DRAFT' : 'PURCHASE_INVOICE',
      input.idempotencyKey,
      { orderId, input },
      async () => {
        const order = await this.orders.document(client, ctx, 'ORDER', orderId, true);
        const { total, taxTotal, freight, charges, lines } = await this.validateInvoice(
          client,
          ctx,
          order,
          input,
          'create'
        );
        const id = await this.newDocument(client, ctx, order, 'INVOICE', input, total, input);
        for (const [index, { source, base, quantity, tax }] of lines.entries()) {
          await this.writeLine(
            client,
            ctx,
            id,
            index + 1,
            source,
            quantity,
            base,
            tax.gross_amount,
            { ...tax, calculation: source.tax_snapshot.calculation, matching: input.matching }
          );
        }
        if (draft) {
          await this.orders.history(client, ctx, id, 'CREATE', 'DRAFT', 1);
        } else {
          await this.finalize(client, ctx, id);
          await this.payable(client, ctx.tenantId, id, order.currency, 'INVOICE_POSTED', {
            payable: total,
            tax: taxTotal,
            freight,
            charges
          });
        }
        return id;
      }
    );
  }

  async postInvoiceDraft(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    version: number
  ) {
    const draft = await this.orders.document(client, ctx, 'INVOICE', id);
    if (!draft.order_id || !draft.reference)
      throw new ConflictException('Only an order-backed invoice draft can be posted');
    const order = await this.orders.document(client, ctx, 'ORDER', draft.order_id, true);
    const locked = await this.orders.document(client, ctx, 'INVOICE', id, true);
    if (locked.status === 'POSTED' && locked.version === version + 1) return id;
    if (locked.status !== 'DRAFT' || locked.version !== version)
      throw new ConflictException('Invoice draft has changed');
    await this.orders.financialYear(
      client,
      ctx.tenantId,
      locked.organization_id,
      locked.document_date,
      locked.financial_year_id
    );
    const matched = (
      await client.query<{
        matched_line_id: string;
        quantity: string;
        matching: InvoiceInput['matching'];
      }>(
        `SELECT m.matched_line_id, l.quantity::text, l.tax_snapshot->>'matching' AS matching
       FROM sv_data.purchase_document_line l
       JOIN sv_data.purchase_document_match m ON (m.tenant_id,m.line_id)=(l.tenant_id,l.id)
       WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`,
        [ctx.tenantId, id]
      )
    ).rows;
    const matching = matched[0]?.matching;
    if (!matching || matched.some((line) => line.matching !== matching)) {
      throw new ConflictException('Invoice draft has inconsistent source matches');
    }
    const amounts = await this.validateInvoice(
      client,
      ctx,
      order,
      {
        matching,
        documentDate: locked.document_date,
        reference: draft.reference,
        freight: locked.freight,
        additionalCharges: locked.additional_charges,
        rounding: locked.rounding,
        lines: matched.map((line) => ({
          sourceLineId: line.matched_line_id,
          quantity: line.quantity
        }))
      },
      'finalize'
    );
    if (amounts.total !== parseDecimalScaled(locked.total, 4)) {
      throw new ConflictException('Invoice source amounts changed; cancel the draft and rematch');
    }
    await this.orders.setStatus(client, ctx, locked, 'POST', 'POSTED');
    await this.payable(client, ctx.tenantId, id, locked.currency, 'INVOICE_POSTED', {
      payable: amounts.total,
      tax: amounts.taxTotal,
      freight: amounts.freight,
      charges: amounts.charges
    });
    return id;
  }

  async cancelInvoiceDraft(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    version: number,
    reason: string
  ) {
    const draft = await this.orders.document(client, ctx, 'INVOICE', id, true);
    if (draft.status !== 'DRAFT' || draft.version !== version)
      throw new ConflictException('Invoice draft has changed');
    await this.authorizeObject(client, ctx, 'purchase_invoice', 'update');
    await this.orders.setStatus(client, ctx, draft, 'CANCEL', 'CANCELLED', reason);
    return id;
  }

  async direct(client: PoolClient, ctx: VerifiedTenantContext, input: DirectPurchaseInput) {
    return this.orders.idempotent(
      client,
      ctx,
      'PURCHASE_DIRECT',
      input.idempotencyKey,
      input,
      async () => {
        await this.authorizeObject(client, ctx, 'purchase_invoice', 'create');
        const receiptId = await this.receipts.direct(client, ctx, input);
        const receipt = await this.orders.document(client, ctx, 'RECEIPT', receiptId, true);
        const freight = parseDecimalScaled(input.freight ?? '0', 4);
        const charges = parseDecimalScaled(input.additionalCharges ?? '0', 4);
        const total = parseDecimalScaled(receipt.total, 4) + freight + charges;
        const invoiceId = await this.newDocument(
          client,
          ctx,
          receipt,
          'INVOICE',
          input,
          total,
          input
        );
        const lines = await this.orders.lines(client, ctx.tenantId, receiptId);
        let tax = 0n;
        for (const [index, line] of lines.entries()) {
          tax += parseDecimalScaled(String(line.tax_snapshot.total_tax_amount), 4);
          await this.writeLine(
            client,
            ctx,
            invoiceId,
            index + 1,
            line,
            line.quantity,
            parseDecimalScaled(line.base_quantity, 6),
            line.gross_amount,
            { ...line.tax_snapshot, matching: 'DIRECT' }
          );
        }
        await this.finalize(client, ctx, invoiceId);
        await this.payable(client, ctx.tenantId, invoiceId, receipt.currency, 'INVOICE_POSTED', {
          payable: total,
          tax,
          freight,
          charges
        });
        return invoiceId;
      }
    );
  }

  private async usedReturnQuantity(client: PoolClient, tenantId: string, receiptLineId: string) {
    return parseDecimalScaled(
      (
        await client.query<{ used: string }>(
          `SELECT coalesce(sum(m.base_quantity),0)::text AS used
       FROM sv_data.purchase_document_match m
       JOIN sv_data.purchase_document_line l ON (l.tenant_id,l.id)=(m.tenant_id,m.line_id)
       JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(l.tenant_id,l.document_id)
       WHERE m.tenant_id=$1 AND m.matched_line_id=$2 AND d.kind='RETURN' AND d.status='POSTED'
         `,
          [tenantId, receiptLineId]
        )
      ).rows[0]!.used,
      6
    );
  }

  private async linkedAmounts(
    client: PoolClient,
    tenantId: string,
    invoicedSourceId: string,
    documentId: string,
    returning: boolean
  ) {
    const amounts = (
      await client.query<{ quantity: string; snapshot: PurchaseSnapshotAmounts }>(
        `SELECT m.base_quantity::text AS quantity, l.tax_snapshot AS snapshot FROM sv_data.purchase_document_match m
       JOIN sv_data.purchase_document_line l ON (l.tenant_id,l.id)=(m.tenant_id,m.line_id)
       JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(l.tenant_id,l.document_id)
       WHERE m.tenant_id=$1 AND d.status='POSTED'
         AND ${
           returning
             ? `d.kind='RETURN' AND d.source_document_id=$3 AND (m.matched_line_id=$2 OR EXISTS (
                 SELECT 1 FROM sv_data.purchase_document_match rm
                 WHERE (rm.tenant_id,rm.line_id,rm.matched_line_id)=(m.tenant_id,m.matched_line_id,$2)
               ))`
             : "d.kind='INVOICE' AND d.id=$3 AND m.matched_line_id=$2"
         }`,
        [tenantId, invoicedSourceId, documentId]
      )
    ).rows;
    const sum = Object.fromEntries(
      TAX_SNAPSHOT_AMOUNTS.map((field) => [
        field,
        amountText(
          amounts.reduce((total, line) => total + parseDecimalScaled(line.snapshot[field], 4), 0n)
        )
      ])
    ) as PurchaseSnapshotAmounts;
    return {
      sum,
      quantity: amounts.reduce((total, line) => total + parseDecimalScaled(line.quantity, 6), 0n)
    };
  }

  async returnGoods(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    receiptId: string,
    input: ReturnInput
  ) {
    return this.orders.idempotent(
      client,
      ctx,
      'PURCHASE_RETURN',
      input.idempotencyKey,
      { receiptId, input },
      async () => {
        const originalReceipt = await this.orders.document(client, ctx, 'RECEIPT', receiptId);
        if (originalReceipt.order_id)
          await this.orders.document(client, ctx, 'ORDER', originalReceipt.order_id, true);
        const receipt = await this.orders.document(client, ctx, 'RECEIPT', receiptId, true);
        if (receipt.status !== 'POSTED')
          throw new ConflictException('Only posted receipts can be returned');
        const invoice = input.invoiceId
          ? await this.orders.document(client, ctx, 'INVOICE', input.invoiceId, true)
          : undefined;
        if (
          invoice &&
          (invoice.status !== 'POSTED' ||
            invoice.order_id !== receipt.order_id ||
            (!receipt.order_id && invoice.source_document_id !== receipt.id))
        ) {
          throw new ConflictException('Invoice is not a posted invoice of this order');
        }
        await this.authorizeObject(client, ctx, 'purchase_return', 'create');
        const sources = new Map(
          (await this.orders.lines(client, ctx.tenantId, receipt.id)).map((line) => [line.id, line])
        );
        const lines = [];
        let total = 0n;
        let taxes = 0n;
        const used = new Set<string>();
        const pendingReturns = new Map<
          string,
          { sum: PurchaseSnapshotAmounts; quantity: bigint }
        >();
        for (const line of input.lines) {
          const source = sources.get(line.receiptLineId);
          if (!source || used.has(source.id))
            throw new BadRequestException(
              'Each return line must use a distinct eligible receipt line'
            );
          used.add(source.id);
          const base = baseQuantity(source, line.quantity);
          const returned = await this.usedReturnQuantity(client, ctx.tenantId, source.id);
          if (returned + base > parseDecimalScaled(source.base_quantity, 6)) {
            throw new ConflictException('Return exceeds remaining receipt quantity');
          }
          const invoiceMatches = (
            await client.query<{ invoice_id: string; invoiced_source_id: string }>(
              `SELECT DISTINCT d.id AS invoice_id, m.matched_line_id AS invoiced_source_id
             FROM sv_data.purchase_document_match m
             JOIN sv_data.purchase_document_line l ON (l.tenant_id,l.id)=(m.tenant_id,m.line_id)
             JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(l.tenant_id,l.document_id)
             WHERE m.tenant_id=$1 AND d.kind='INVOICE' AND d.status='POSTED'
               AND (m.matched_line_id=$2 OR EXISTS (
                 SELECT 1 FROM sv_data.purchase_document_match rm
                 WHERE (rm.tenant_id,rm.line_id,rm.matched_line_id)=(m.tenant_id,$2,m.matched_line_id)
               ))`,
              [ctx.tenantId, source.id]
            )
          ).rows;
          const match = invoice
            ? invoiceMatches.find((entry) => entry.invoice_id === invoice.id)
            : undefined;
          if (invoice && !match)
            throw new ConflictException(
              'The selected invoice does not match this receipt line or its order line'
            );
          if (!invoice && invoiceMatches.length > 0) {
            throw new ConflictException(
              'An invoiced receipt line must be returned against its matched invoice'
            );
          }
          if (line.serialNumbers?.some((serial) => !source.serial_numbers.includes(serial))) {
            throw new BadRequestException(
              'Return serial numbers must belong to the original receipt'
            );
          }
          const product = (
            await client.query<{ base_uom_id: string }>(
              'SELECT base_uom_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2',
              [ctx.tenantId, source.product_id]
            )
          ).rows[0]!;
          const baselineTax = purchaseTaxForQuantity(source, line.quantity);
          let tax = baselineTax;
          if (invoice && match) {
            const sourceId = match.invoiced_source_id;
            const eligible = await this.linkedAmounts(
              client,
              ctx.tenantId,
              sourceId,
              invoice.id,
              false
            );
            const already =
              pendingReturns.get(sourceId) ??
              (await this.linkedAmounts(client, ctx.tenantId, sourceId, invoice.id, true));
            if (already.quantity + base > eligible.quantity) {
              throw new ConflictException(
                'Return exceeds the remaining quantity on the selected invoice'
              );
            }
            const remainingAmounts = proratePurchaseReturn(
              eligible.sum,
              already.sum,
              eligible.quantity - already.quantity,
              base
            );
            tax = { ...baselineTax, ...remainingAmounts };
            const cumulative = Object.fromEntries(
              TAX_SNAPSHOT_AMOUNTS.map((field) => [
                field,
                amountText(
                  parseDecimalScaled(already.sum[field], 4) +
                    parseDecimalScaled(remainingAmounts[field], 4)
                )
              ])
            ) as PurchaseSnapshotAmounts;
            pendingReturns.set(sourceId, { sum: cumulative, quantity: already.quantity + base });
          }
          total += parseDecimalScaled(tax.gross_amount, 4);
          taxes += parseDecimalScaled(tax.total_tax_amount, 4);
          lines.push({ source, line, base, tax, baseUomId: product.base_uom_id });
        }
        const id = await this.newDocument(client, ctx, invoice ?? receipt, 'RETURN', input, total);
        await this.orders.financialYear(
          client,
          ctx.tenantId,
          receipt.organization_id,
          input.documentDate
        );
        const tx = await this.inventory.createTransaction(client, ctx.tenantId, ctx, {
          idempotencyKey: `purchase-return:${id}`,
          transactionType: 'PURCHASE_RETURN_ISSUE',
          warehouseId: receipt.warehouse_id,
          effectiveDate: input.documentDate,
          referenceType: 'PURCHASE_DOCUMENT',
          referenceId: id,
          reason: input.reason,
          internalDomainCall: true,
          postImmediately: true,
          lines: lines.map(({ source, line, base, baseUomId }) => ({
            productId: source.product_id,
            inputUomId: baseUomId,
            inputQuantity: quantityText(base),
            batchId: source.batch_id,
            locationId: source.location_id,
            serialNumbers: line.serialNumbers
          }))
        });
        if (tx.status !== 'POSTED')
          throw new ConflictException('Inventory engine did not post the purchase return');
        for (const [index, { source, line, base, tax }] of lines.entries()) {
          await this.writeLine(
            client,
            ctx,
            id,
            index + 1,
            source,
            line.quantity,
            base,
            tax.gross_amount,
            { ...tax, calculation: source.tax_snapshot.calculation },
            line.serialNumbers
          );
        }
        await this.finalize(client, ctx, id, tx.id);
        const inventory = (
          await client.query<{ value: string }>(
            'SELECT coalesce(sum(total_cost),0)::text AS value FROM sv_data.stock_ledger WHERE tenant_id=$1 AND transaction_id=$2',
            [ctx.tenantId, tx.id]
          )
        ).rows[0]!.value;
        await this.payable(client, ctx.tenantId, id, receipt.currency, 'RETURN_POSTED', {
          payable: invoice ? -total : 0n,
          tax: invoice ? -taxes : 0n,
          inventory: parseDecimalScaled(inventory, 4)
        });
        return id;
      }
    );
  }

  async debitNote(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    returnId: string,
    input: DebitNoteInput
  ) {
    return this.orders.idempotent(
      client,
      ctx,
      'PURCHASE_DEBIT_NOTE',
      input.idempotencyKey,
      { returnId, input },
      async () => {
        const returned = await this.orders.document(client, ctx, 'RETURN', returnId, true);
        if (returned.status !== 'POSTED')
          throw new ConflictException('Debit notes require a posted purchase return');
        const event = (
          await client.query<{ payable_delta: string }>(
            "SELECT payable_delta FROM sv_data.supplier_payable_event WHERE tenant_id=$1 AND document_id=$2 AND event_type='RETURN_POSTED'",
            [ctx.tenantId, returnId]
          )
        ).rows[0];
        if (!event || parseDecimalScaled(event.payable_delta, 4) >= 0n) {
          throw new ConflictException('Debit notes require an invoice-backed payable reduction');
        }
        const existing = (
          await client.query(
            "SELECT 1 FROM sv_data.purchase_document WHERE tenant_id=$1 AND source_document_id=$2 AND kind='DEBIT_NOTE' AND status='POSTED'",
            [ctx.tenantId, returnId]
          )
        ).rowCount;
        if (existing)
          throw new ConflictException('A buyer debit note already exists for this return');
        await this.authorizeObject(client, ctx, 'supplier_debit_note', 'create');
        const id = await this.newDocument(
          client,
          ctx,
          returned,
          'DEBIT_NOTE',
          input,
          -parseDecimalScaled(event.payable_delta, 4)
        );
        for (const [index, line] of (
          await this.orders.lines(client, ctx.tenantId, returnId)
        ).entries()) {
          await this.writeLine(
            client,
            ctx,
            id,
            index + 1,
            line,
            line.quantity,
            parseDecimalScaled(line.base_quantity, 6),
            line.gross_amount,
            line.tax_snapshot
          );
        }
        await this.finalize(client, ctx, id);
        return id;
      }
    );
  }

  async reverse(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    kind: Exclude<PurchaseKind, 'ORDER'>,
    id: string,
    version: number,
    reason: string
  ) {
    const original = await this.orders.document(client, ctx, kind, id);
    const order = original.order_id
      ? await this.orders.document(client, ctx, 'ORDER', original.order_id, true)
      : undefined;
    const document = await this.orders.document(client, ctx, kind, id, true);
    if (document.status !== 'POSTED' || document.version !== version) {
      throw new ConflictException('Only the current posted version can be reversed');
    }
    if (kind === 'RECEIPT' && order?.status === 'CLOSED')
      throw new ConflictException('Closed purchase orders cannot reverse receipts');
    const dependencies = (
      await client.query(
        `SELECT 1 FROM sv_data.purchase_document d
       WHERE d.tenant_id=$1 AND d.status='POSTED' AND (
         d.source_document_id=$2 OR EXISTS (
           SELECT 1 FROM sv_data.purchase_document_line dl
           JOIN sv_data.purchase_document_match m ON (m.tenant_id,m.line_id)=(dl.tenant_id,dl.id)
           JOIN sv_data.purchase_document_line src ON (src.tenant_id,src.id)=(m.tenant_id,m.matched_line_id)
           WHERE dl.tenant_id=d.tenant_id AND dl.document_id=d.id AND src.document_id=$2
         )
       ) LIMIT 1`,
        [ctx.tenantId, id]
      )
    ).rowCount;
    if (dependencies) throw new ConflictException('Reverse dependent purchase documents first');
    if (document.inventory_transaction_id) {
      await this.inventory.reverseTransaction(
        client,
        ctx.tenantId,
        ctx,
        document.inventory_transaction_id,
        reason,
        { internalDomainCall: true }
      );
    }
    const event = (
      await client.query<{
        payable_delta: string;
        input_tax_delta: string;
        freight_delta: string;
        additional_charges_delta: string;
        inventory_value_delta: string;
      }>('SELECT * FROM sv_data.supplier_payable_event WHERE tenant_id=$1 AND document_id=$2', [
        ctx.tenantId,
        id
      ])
    ).rows[0];
    if (event) {
      await this.payable(client, ctx.tenantId, id, document.currency, 'DOCUMENT_REVERSED', {
        payable: -parseDecimalScaled(event.payable_delta, 4),
        tax: -parseDecimalScaled(event.input_tax_delta, 4),
        freight: -parseDecimalScaled(event.freight_delta, 4),
        charges: -parseDecimalScaled(event.additional_charges_delta, 4),
        inventory: -parseDecimalScaled(event.inventory_value_delta, 4)
      });
    }
    await this.orders.setStatus(client, ctx, document, 'REVERSE', 'REVERSED', reason);
    if (kind === 'RECEIPT' && order) await this.receipts.reconcileOrder(client, ctx, order, reason);
  }
}
