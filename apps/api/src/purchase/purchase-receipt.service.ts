import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import {
  calculateGstTaxBreakdown,
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { InventoryLocationService } from '../inventory/inventory-location.service.js';
import { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import {
  PurchaseOrderService,
  type PurchaseDocument,
  type PurchaseLine
} from './purchase-order.service.js';
import type { DirectPurchaseInput, ReceiptInput } from './purchase.schemas.js';

interface ReceiptLine {
  line: Omit<ReceiptInput['lines'][number], 'orderLineId'>;
  original: Pick<
    PurchaseLine,
    'id' | 'product_id' | 'uom_id' | 'unit_price' | 'unit_discount' | 'tax_snapshot'
  >;
  baseQuantity: bigint;
  rejected: bigint;
  tax: ReturnType<typeof calculateGstTaxBreakdown>;
  baseUnitCost: bigint;
  baseUomId: string;
}

type TaxInputs = Omit<Parameters<typeof calculateGstTaxBreakdown>[0], 'quantity'>;

export function purchaseTaxForQuantity(line: PurchaseLine, quantity: string) {
  return calculateGstTaxBreakdown({ ...(line.tax_snapshot.calculation as TaxInputs), quantity });
}

@Injectable()
export class PurchaseReceiptService {
  constructor(
    @Inject(PurchaseOrderService) private readonly orders: PurchaseOrderService,
    @Inject(InventoryTransactionService) private readonly inventory: InventoryTransactionService,
    @Inject(InventoryLocationService) private readonly locations: InventoryLocationService,
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService
  ) {}

  async remaining(client: PoolClient, tenantId: string, orderId: string) {
    const rows = (
      await client.query<{ id: string; received: string }>(
        `SELECT l.id, coalesce(sum(m.base_quantity) FILTER (WHERE child.status = 'POSTED'),0)::text AS received
       FROM sv_data.purchase_document_line l
       LEFT JOIN sv_data.purchase_document_match m ON (m.tenant_id,m.matched_line_id) = (l.tenant_id,l.id)
       LEFT JOIN sv_data.purchase_document_line received ON (received.tenant_id,received.id) = (m.tenant_id,m.line_id)
       LEFT JOIN sv_data.purchase_document child ON (child.tenant_id,child.id) = (received.tenant_id,received.document_id)
         AND child.kind = 'RECEIPT' AND child.order_id = $2
       WHERE l.tenant_id=$1 AND l.document_id=$2 GROUP BY l.id`,
        [tenantId, orderId]
      )
    ).rows;
    return new Map(rows.map((row) => [row.id, parseDecimalScaled(row.received, 6)]));
  }

  async reconcileOrder(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    order: PurchaseDocument,
    reason?: string
  ) {
    const receipts = await this.remaining(client, ctx.tenantId, order.id);
    const lines = await this.orders.lines(client, ctx.tenantId, order.id);
    const full = lines.every(
      (line) => receipts.get(line.id) === parseDecimalScaled(line.base_quantity, 6)
    );
    const any = [...receipts.values()].some((quantity) => quantity > 0n);
    const next = full ? 'FULLY_RECEIVED' : any ? 'PARTIALLY_RECEIVED' : 'CONFIRMED';
    // Record every posted movement in order history, even if the status stays partial.
    await this.orders.setStatus(
      client,
      ctx,
      order,
      reason ? 'REVERSE_RECEIPT' : 'RECEIVE',
      next,
      reason
    );
  }

  async post(client: PoolClient, ctx: VerifiedTenantContext, orderId: string, input: ReceiptInput) {
    return this.orders.idempotent(
      client,
      ctx,
      'PURCHASE_RECEIPT',
      input.idempotencyKey,
      { orderId, input },
      async () => {
        const order = await this.orders.document(client, ctx, 'ORDER', orderId, true);
        if (!['CONFIRMED', 'PARTIALLY_RECEIVED'].includes(order.status)) {
          throw new ConflictException(
            'Only confirmed or partially received orders can receive stock'
          );
        }
        if (input.documentDate < order.document_date)
          throw new BadRequestException('Receipt date precedes the purchase order');
        const duplicate = (
          await client.query(
            `SELECT 1 FROM sv_data.purchase_document WHERE tenant_id=$1 AND order_id=$2
         AND kind='RECEIPT' AND lower(btrim(reference))=lower(btrim($3)) AND status <> 'CANCELLED'`,
            [ctx.tenantId, orderId, input.reference]
          )
        ).rowCount;
        if (duplicate)
          throw new ConflictException('Supplier delivery reference already exists for this order');
        const year = await this.orders.financialYear(
          client,
          ctx.tenantId,
          order.organization_id,
          input.documentDate
        );
        const meta = await this.adapter.resolveStandardMetadata(
          client,
          ctx.tenantId,
          'goods_receipt',
          ctx
        );
        this.adapter.assertStandardObjectAction(meta, 'create', 'Goods receipt');
        const orderLines = new Map(
          (await this.orders.lines(client, ctx.tenantId, order.id)).map((line) => [line.id, line])
        );
        const received = await this.remaining(client, ctx.tenantId, order.id);
        const lines = [];
        let total = 0n;
        for (const line of input.lines) {
          const original = orderLines.get(line.orderLineId);
          if (!original)
            throw new BadRequestException(
              'Receipt line must reference a line of this purchase order'
            );
          const product = (
            await client.query<{ base_uom_id: string }>(
              'SELECT base_uom_id FROM sv_data.product WHERE tenant_id=$1 AND id=$2',
              [ctx.tenantId, original.product_id]
            )
          ).rows[0];
          if (!product) throw new ConflictException('Purchase product is unavailable');
          const convert = async (quantity: string) => {
            const result = await this.catalog.convertProductQuantity(client, ctx.tenantId, {
              productId: original.product_id,
              fromUomId: original.uom_id,
              toUomId: product.base_uom_id,
              quantity
            });
            if (!/^\d+(?:\.\d{1,6}0*)?$/.test(result.baseQuantity)) {
              throw new BadRequestException(
                'Receipt quantity cannot be represented in inventory precision'
              );
            }
            return parseDecimalScaled(result.baseQuantity, 6);
          };
          const baseQuantity = await convert(line.quantity);
          const rejected =
            parseDecimalScaled(line.rejectedQuantity ?? '0', 6) > 0n
              ? await convert(line.rejectedQuantity!)
              : 0n;
          const previous = received.get(original.id) ?? 0n;
          const orderBase = parseDecimalScaled(original.base_quantity, 6);
          const orderInput = parseDecimalScaled(original.quantity, 6);
          const inputQuantity = parseDecimalScaled(line.quantity, 6);
          if (baseQuantity * orderInput !== inputQuantity * orderBase) {
            throw new ConflictException('Purchase UOM changed after order confirmation');
          }
          if (baseQuantity <= 0n || previous + baseQuantity + rejected > orderBase) {
            throw new ConflictException('Receipt exceeds outstanding purchase order quantity');
          }
          received.set(original.id, previous + baseQuantity);
          if (line.damaged) {
            if (!line.locationId)
              throw new BadRequestException('Damaged receipts require a damaged storage location');
            const location = await this.locations.assertWarehouseHierarchyAndScope(
              client,
              ctx.tenantId,
              ctx,
              order.warehouse_id,
              line.locationId
            );
            if (location.locationType !== 'DAMAGED')
              throw new BadRequestException('Select a damaged storage location');
          }
          const tax = purchaseTaxForQuantity(original, line.quantity);
          total += parseDecimalScaled(tax.gross_amount, 4);
          const baseUnitCost = divideBigIntWithRounding(
            parseDecimalScaled(tax.taxable_amount, 4) * 1_000_000n,
            baseQuantity,
            'HALF_UP'
          );
          lines.push({
            line,
            original,
            baseQuantity,
            rejected,
            tax,
            baseUnitCost,
            baseUomId: product.base_uom_id
          });
        }

        const receiptId = await this.writeReceipt(
          client,
          ctx,
          order,
          input,
          year,
          lines,
          total,
          order.id
        );
        await this.reconcileOrder(client, ctx, order);
        return receiptId;
      }
    );
  }

  async direct(client: PoolClient, ctx: VerifiedTenantContext, input: DirectPurchaseInput) {
    const terms = await this.orders.orderTerms(client, ctx, input, undefined, 'goods_receipt');
    const lines: ReceiptLine[] = terms.lines.map((item, index) => {
      const line = input.lines[index]!;
      const baseQuantity = parseDecimalScaled(item.baseQuantity, 6);
      return {
        line,
        original: {
          id: '',
          product_id: item.productId,
          uom_id: item.uomId,
          unit_price: item.unitPrice,
          unit_discount: item.unitDiscount,
          tax_snapshot: { calculation: item.taxInputs }
        },
        baseQuantity,
        baseUomId: item.baseUomId,
        rejected: 0n,
        tax: item.tax,
        baseUnitCost: divideBigIntWithRounding(
          parseDecimalScaled(item.tax.taxable_amount, 4) * 1_000_000n,
          baseQuantity,
          'HALF_UP'
        )
      };
    });
    const total = lines.reduce(
      (sum, line) => sum + parseDecimalScaled(line.tax.gross_amount, 4),
      0n
    );
    return this.writeReceipt(
      client,
      ctx,
      {
        organization_id: input.organizationId,
        branch_id: input.branchId,
        warehouse_id: input.warehouseId,
        supplier_id: input.supplierId,
        payment_terms: terms.paymentTerms,
        currency: terms.currency
      },
      input,
      terms.financialYearId,
      lines,
      total,
      null
    );
  }

  private async writeReceipt(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    warehouse: Pick<
      PurchaseDocument,
      | 'organization_id'
      | 'branch_id'
      | 'warehouse_id'
      | 'supplier_id'
      | 'payment_terms'
      | 'currency'
    >,
    input: Pick<ReceiptInput, 'reference' | 'documentDate' | 'remarks'>,
    year: string,
    lines: ReceiptLine[],
    total: bigint,
    orderId: string | null
  ): Promise<string> {
    const number = await this.orders.number(
      client,
      ctx.tenantId,
      warehouse.organization_id,
      warehouse.branch_id,
      'RECEIPT'
    );
    const receiptId = (
      await client.query<{ id: string }>(
        `INSERT INTO sv_data.purchase_document
        (tenant_id,kind,number,status,organization_id,branch_id,warehouse_id,supplier_id,
         financial_year_id,document_date,reference,order_id,currency,total,remarks,owner_user_id,payment_terms)
       VALUES ($1,'RECEIPT',$2,'DRAFT',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [
          ctx.tenantId,
          number,
          warehouse.organization_id,
          warehouse.branch_id,
          warehouse.warehouse_id,
          warehouse.supplier_id,
          year,
          input.documentDate,
          input.reference,
          orderId,
          warehouse.currency,
          formatScaledDecimal(total, 4, 4),
          input.remarks ?? '',
          ctx.userId,
          warehouse.payment_terms
        ]
      )
    ).rows[0]!.id;
    const tx = await this.inventory.createTransaction(client, ctx.tenantId, ctx, {
      idempotencyKey: `purchase-receipt:${receiptId}`,
      transactionType: 'GOODS_RECEIPT',
      warehouseId: warehouse.warehouse_id,
      financialYearId: year,
      effectiveDate: input.documentDate,
      referenceType: 'PURCHASE_DOCUMENT',
      referenceId: receiptId,
      referenceNumber: number,
      internalDomainCall: true,
      postImmediately: true,
      lines: lines.map(({ line, original, baseQuantity, baseUnitCost, baseUomId }) => ({
        productId: original.product_id,
        inputUomId: baseUomId,
        inputQuantity: formatScaledDecimal(baseQuantity, 6, 6),
        unitCost: formatScaledDecimal(baseUnitCost, 4, 4),
        locationId: line.locationId,
        batchNumber: line.batchNumber,
        manufacturingDate: line.manufacturingDate,
        expiryDate: line.expiryDate,
        serialNumbers: line.serialNumbers,
        targetBucket: line.damaged ? 'DAMAGED' : 'SELLABLE'
      }))
    });
    if (tx.status !== 'POSTED' || tx.lines?.length !== lines.length) {
      throw new ConflictException('Inventory engine did not post the complete purchase receipt');
    }
    const inventoryLines = new Map(tx.lines.map((line) => [line.line_number, line]));
    for (const [index, resolved] of lines.entries()) {
      const { original, line, baseQuantity, rejected, tax } = resolved;
      const movement = inventoryLines.get(index + 1);
      if (!movement) throw new ConflictException('Inventory receipt line is missing');
      const receiptLineId = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.purchase_document_line
          (tenant_id,document_id,line_number,product_id,uom_id,quantity,base_quantity,rejected_base_quantity,
           unit_price,unit_discount,gross_amount,tax_snapshot,location_id,batch_id,serial_numbers)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [
            ctx.tenantId,
            receiptId,
            index + 1,
            original.product_id,
            original.uom_id,
            line.quantity,
            formatScaledDecimal(baseQuantity, 6, 6),
            formatScaledDecimal(rejected, 6, 6),
            original.unit_price,
            original.unit_discount,
            tax.gross_amount,
            JSON.stringify({ ...tax, calculation: original.tax_snapshot.calculation }),
            movement.location_id,
            movement.batch_id,
            movement.serial_numbers_json
          ]
        )
      ).rows[0]!.id;
      if (orderId)
        await client.query(
          'INSERT INTO sv_data.purchase_document_match (tenant_id,line_id,matched_line_id,base_quantity) VALUES ($1,$2,$3,$4)',
          [ctx.tenantId, receiptLineId, original.id, formatScaledDecimal(baseQuantity, 6, 6)]
        );
    }
    await client.query(
      "UPDATE sv_data.purchase_document SET status='POSTED', inventory_transaction_id=$3 WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, receiptId, tx.id]
    );
    await this.orders.history(client, ctx, receiptId, 'POST', 'POSTED', 1);
    const updated = await this.orders.document(client, ctx, 'RECEIPT', receiptId);
    await this.orders.emitStatus(client, ctx, updated, 'POSTED', 1, null);
    await client.query(
      `INSERT INTO sv_data.supplier_payable_event
        (tenant_id,document_id,event_type,currency,payable_delta,input_tax_delta,freight_delta,additional_charges_delta,inventory_value_delta)
       SELECT $1,$2,'RECEIPT_POSTED',$3,0,0,0,0,coalesce(sum(total_cost),0)
       FROM sv_data.stock_ledger WHERE tenant_id=$1 AND transaction_id=$4`,
      [ctx.tenantId, receiptId, warehouse.currency, tx.id]
    );
    return receiptId;
  }
}
