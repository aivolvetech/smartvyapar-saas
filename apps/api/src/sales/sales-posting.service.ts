import { isDeepStrictEqual } from 'node:util';
import { allocateSalesSnapshot } from './sales-amounts.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable
} from '@nestjs/common';
import { divideBigIntWithRounding } from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import {
  InventoryTransactionService,
  type CreateInventoryTxLineInput
} from '../inventory/inventory-transaction.service.js';
import { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import { ApprovalService } from '../automation/approval.service.js';
import {
  SalesDocumentService,
  dec,
  qty,
  moneyText,
  qtyText,
  type SalesDocument,
  type SalesLine
} from './sales-document.service.js';
import {
  saleInput,
  type DeriveInput,
  type SalesKind,
  type postInvoice,
  type returnSale
} from './sales.schemas.js';
import type { z } from 'zod';

@Injectable()
export class SalesPostingService {
  constructor(
    @Inject(SalesDocumentService) readonly docs: SalesDocumentService,
    @Inject(InventoryTransactionService) readonly inventory: InventoryTransactionService,
    @Inject(InventoryOperationsService) readonly operations: InventoryOperationsService,
    @Inject(ApprovalService) readonly approvals: ApprovalService
  ) {}
  async lockCustomer(c: PoolClient, x: VerifiedTenantContext, customer: string | null) {
    if (customer)
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `${x.tenantId}:sales-customer:${customer}`
      ]);
  }
  async event(
    c: PoolClient,
    x: VerifiedTenantContext,
    d: SalesDocument,
    type: string,
    values: {
      receivable?: string;
      revenue?: string;
      tax?: string;
      inventory?: string;
      payment?: string;
      reference?: string;
      payload?: unknown;
    } = {}
  ) {
    await c.query(
      `INSERT INTO sv_data.customer_receivable_event(tenant_id,document_id,event_type,business_reference,currency,receivable_delta,revenue_delta,output_tax_delta,inventory_value_delta,payment_delta,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        x.tenantId,
        d.id,
        type,
        values.reference ?? `${d.id}:${type}`,
        d.currency,
        values.receivable ?? '0',
        values.revenue ?? '0',
        values.tax ?? '0',
        values.inventory ?? '0',
        values.payment ?? '0',
        JSON.stringify(values.payload ?? {})
      ]
    );
  }
  async action(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    action: string,
    version: number,
    reason?: string
  ) {
    const d = await this.docs.document(c, x, id, true);
    await this.docs.metadata(c, x, d.kind, 'update');
    if (d.version !== version) throw new ConflictException('Reload the current document version');
    const transitions: Record<string, { from: string[]; to: string }> = {
      SUBMIT: { from: ['DRAFT'], to: 'PENDING_APPROVAL' },
      APPROVE: { from: ['PENDING_APPROVAL'], to: 'APPROVED' },
      REJECT: { from: ['PENDING_APPROVAL'], to: 'REJECTED' },
      CONFIRM: { from: ['APPROVED'], to: 'CONFIRMED' },
      CLOSE: { from: ['FULFILLED'], to: 'CLOSED' },
      CANCEL: { from: ['DRAFT', 'APPROVED', 'REJECTED', 'CONFIRMED'], to: 'CANCELLED' }
    };
    const next = transitions[action];
    if (!next || !next.from.includes(d.status))
      throw new ConflictException('Invalid sales lifecycle transition');
    if (['CONFIRM', 'CLOSE'].includes(action) && !['ORDER', 'QUOTATION'].includes(d.kind))
      throw new BadRequestException('Action requires a sales order');
    if (['APPROVE', 'REJECT'].includes(action) && d.owner_user_id === x.userId)
      throw new ForbiddenException('A different authorized approver is required');
    if (['CANCEL', 'REJECT'].includes(action) && !reason)
      throw new BadRequestException('A reason is required');
    const meta = await this.docs.metadata(c, x, d.kind, 'update');
    if (action === 'SUBMIT' && meta.object) {
      const processes = (
        await c.query(
          'SELECT id FROM sv_data.approval_process_definition WHERE tenant_id=$1 AND object_id=$2 AND active',
          [x.tenantId, meta.object.id]
        )
      ).rows;
      if (processes.length > 1)
        throw new ConflictException('Configure one active approval process');
      if (processes[0])
        await this.approvals.submitApproval(c, x.tenantId, x, {
          objectId: meta.object.id,
          recordId: d.id,
          processId: processes[0].id,
          salesDocument: true
        });
    }
    if (
      ['APPROVE', 'REJECT', 'CANCEL'].includes(action) &&
      (
        await c.query(
          "SELECT 1 FROM sv_data.approval_request WHERE tenant_id=$1 AND sales_document_id=$2 AND status='PENDING'",
          [x.tenantId, id]
        )
      ).rowCount
    )
      throw new ConflictException('Complete or recall the assigned M08 approval');
    if (action === 'CANCEL') await this.release(c, x, d);
    await this.docs.status(c, x, d, next.to, action, reason);
    return id;
  }
  async release(c: PoolClient, x: VerifiedTenantContext, d: SalesDocument) {
    const reservations = (
      await c.query(
        `SELECT r.id,r.version FROM sv_data.stock_reservation r JOIN sv_data.sales_reservation sr ON(sr.tenant_id,sr.reservation_id)=(r.tenant_id,r.id) JOIN sv_data.sales_document_line l ON(l.tenant_id,l.id)=(sr.tenant_id,sr.line_id) WHERE l.tenant_id=$1 AND l.document_id=$2 AND r.status IN('ACTIVE','PARTIALLY_CONSUMED') ORDER BY r.id`,
        [x.tenantId, d.id]
      )
    ).rows;
    for (const r of reservations)
      await this.operations.releaseReservation(c, x.tenantId, x, r.id, 'RELEASED');
  }
  async reserve(c: PoolClient, x: VerifiedTenantContext, id: string, input: DeriveInput) {
    const order = await this.docs.document(c, x, id, true);
    if (order.kind !== 'ORDER' || !['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(order.status))
      throw new ConflictException('Reserve a confirmed sales order');
    const lines = new Map((await this.docs.lines(c, x.tenantId, id)).map((l) => [l.id, l]));
    for (const pick of input.lines) {
      const l = lines.get(pick.sourceLineId);
      if (!l) throw new BadRequestException('Unknown order line');
      const b = (qty(pick.quantity) * qty(l.base_quantity)) / qty(l.quantity);
      const used = (
        await c.query<{ q: string }>(
          `SELECT coalesce(sum(r.remaining_qty),0)::text q FROM sv_data.sales_reservation sr JOIN sv_data.stock_reservation r ON(r.tenant_id,r.id)=(sr.tenant_id,sr.reservation_id) WHERE sr.tenant_id=$1 AND sr.line_id=$2 AND r.status IN('ACTIVE','PARTIALLY_CONSUMED')`,
          [x.tenantId, l.id]
        )
      ).rows[0]!;
      const delivered = await this.used(c, x.tenantId, l.id, 'DELIVERY');
      if (b <= 0n || b + qty(used.q) + qty(delivered.quantity) > qty(l.base_quantity))
        throw new ConflictException('Reservation exceeds unfulfilled order quantity');
      if (pick.serialNumbers?.length)
        throw new BadRequestException(
          'Reserve serial products individually using serial IDs in inventory; delivery verifies selected serials'
        );
      const r = await this.operations.createReservation(c, x.tenantId, x, {
        warehouseId: order.warehouse_id,
        locationId: pick.locationId,
        productId: l.product_id,
        batchId: pick.batchId,
        inputUomId: l.uom_id,
        quantity: pick.quantity,
        referenceType: 'SALES_ORDER',
        referenceId: id,
        referenceNumber: order.number
      });
      await c.query(
        'INSERT INTO sv_data.sales_reservation(tenant_id,line_id,reservation_id) VALUES($1,$2,$3)',
        [x.tenantId, l.id, r.id]
      );
    }
    await this.docs.status(c, x, order, order.status, 'RESERVE');
    return id;
  }
  async used(c: PoolClient, t: string, lineId: string, kind: SalesKind) {
    const rows = (
      await c.query<SalesLine>(
        `SELECT child.* FROM sv_data.sales_document_match m JOIN sv_data.sales_document_line child ON(child.tenant_id,child.id)=(m.tenant_id,m.line_id) JOIN sv_data.sales_document d ON(d.tenant_id,d.id)=(child.tenant_id,child.document_id) WHERE m.tenant_id=$1 AND m.matched_line_id=$2 AND d.kind=$3 AND d.status='POSTED'`,
        [t, lineId, kind]
      )
    ).rows;
    return { quantity: qtyText(rows.reduce((s, l) => s + qty(l.base_quantity), 0n)), rows };
  }
  async derive(
    c: PoolClient,
    x: VerifiedTenantContext,
    sourceId: string,
    kind: SalesKind,
    input: DeriveInput,
    disposition = 'SELLABLE'
  ) {
    const src = await this.docs.document(c, x, sourceId, true);
    if (
      kind === 'DELIVERY' &&
      (src.kind !== 'ORDER' || !['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(src.status))
    )
      throw new ConflictException('Delivery requires a confirmed order');
    if (
      kind === 'INVOICE' &&
      !(
        (src.kind === 'DELIVERY' && src.status === 'POSTED') ||
        (src.kind === 'ORDER' && ['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(src.status))
      )
    )
      throw new ConflictException('Invoice requires a posted delivery or confirmed order');
    if (kind === 'RETURN' && (src.kind !== 'INVOICE' || src.status !== 'POSTED'))
      throw new ConflictException('Return requires a posted invoice');
    if (kind === 'CREDIT_NOTE' && (src.kind !== 'RETURN' || src.status !== 'POSTED'))
      throw new ConflictException('Credit note requires a posted return');
    if (input.documentDate < src.document_date)
      throw new BadRequestException('Derived date precedes its source');
    await this.docs.metadata(c, x, kind, 'create');
    const year = await this.docs.common.financialYear(
      c,
      x.tenantId,
      src.organization_id,
      input.documentDate
    );
    const n = await this.docs.number(
      c,
      x,
      { organizationId: src.organization_id, branchId: src.branch_id, financialYearId: year },
      kind
    );
    const d = (
      await c.query<SalesDocument>(
        `INSERT INTO sv_data.sales_document(tenant_id,kind,number,status,organization_id,branch_id,warehouse_id,customer_id,financial_year_id,document_date,payment_terms,currency,total,owner_user_id,source_document_id,order_id,party_snapshot,organization_snapshot,terms_snapshot,input_json,remarks,due_date) VALUES($1,$2,$3,'DRAFT',$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *,document_date::text`,
        [
          x.tenantId,
          kind,
          n,
          src.organization_id,
          src.branch_id,
          src.warehouse_id,
          src.customer_id,
          year,
          input.documentDate,
          src.payment_terms,
          src.currency,
          x.userId,
          src.id,
          src.kind === 'ORDER' ? src.id : src.order_id,
          JSON.stringify(src.party_snapshot),
          JSON.stringify(src.organization_snapshot),
          JSON.stringify({ ...src.terms_snapshot, disposition }),
          JSON.stringify(input),
          input.remarks,
          src.due_date
        ]
      )
    ).rows[0]!;
    const sourceLines = new Map(
      (await this.docs.lines(c, x.tenantId, sourceId)).map((l) => [l.id, l])
    );
    const seen = new Set<string>();
    let total = 0n;
    for (const [i, pick] of input.lines.entries()) {
      const l = sourceLines.get(pick.sourceLineId);
      if (!l || seen.has(l.id)) throw new BadRequestException('Each source line must occur once');
      seen.add(l.id);
      const b = qty(pick.quantity) * qty(l.base_quantity);
      if (b % qty(l.quantity) !== 0n || b <= 0n)
        throw new BadRequestException('Source UOM quantity is not exactly representable');
      const base = b / qty(l.quantity),
        used = await this.used(c, x.tenantId, l.id, kind);
      const remain = qty(l.base_quantity) - qty(used.quantity);
      if (base > remain)
        throw new ConflictException('Quantity exceeds remaining eligible source quantity');
      // An order invoice issues stock itself. Exclude already delivered quantities and vice versa.
      if (src.kind === 'ORDER') {
        const other = await this.used(
          c,
          x.tenantId,
          l.id,
          kind === 'DELIVERY' ? 'INVOICE' : 'DELIVERY'
        );
        if (base + qty(used.quantity) + qty(other.quantity) > qty(l.base_quantity))
          throw new ConflictException('Order quantity was already fulfilled');
      }
      const tax = allocateSalesSnapshot(
        l.tax_snapshot,
        used.rows.map((r) => r.tax_snapshot),
        remain,
        base
      );
      const serials = pick.serialNumbers ?? (base === qty(l.base_quantity) ? l.serial_numbers : []);
      if (kind === 'RETURN' || (kind === 'INVOICE' && src.kind === 'DELIVERY')) {
        if (pick.batchId && pick.batchId !== l.batch_id)
          throw new BadRequestException('Return batch must match original issue');
        if (
          serials.some((s) => !l.serial_numbers.includes(s)) ||
          used.rows.some((r) => r.serial_numbers.some((s) => serials.includes(s)))
        )
          throw new ConflictException('Serial is not eligible for this invoice return');
        if (l.serial_numbers.length && BigInt(serials.length) * 1000000n !== base)
          throw new BadRequestException('Select original serial numbers for all returned units');
      }
      if (
        pick.reservationId &&
        !(
          await c.query(
            'SELECT 1 FROM sv_data.sales_reservation WHERE tenant_id=$1 AND line_id=$2 AND reservation_id=$3',
            [x.tenantId, l.id, pick.reservationId]
          )
        ).rowCount
      )
        throw new ForbiddenException('Reservation does not belong to this order line');
      const issueCost =
        kind === 'RETURN'
          ? moneyText(
              divideBigIntWithRounding(
                (dec(l.issue_cost) - used.rows.reduce((s, r) => s + dec(r.issue_cost), 0n)) * base,
                remain,
                'HALF_UP'
              )
            )
          : moneyText(
              divideBigIntWithRounding(dec(l.issue_cost) * base, qty(l.base_quantity), 'HALF_UP')
            );
      const child = await this.docs.insertLine(c, x.tenantId, d.id, i + 1, {
        ...l,
        quantity: pick.quantity,
        base_quantity: qtyText(base),
        tax_snapshot: tax,
        gross_amount: tax.gross_amount,
        location_id: pick.locationId ?? l.location_id,
        batch_id:
          kind === 'RETURN' || (kind === 'INVOICE' && src.kind === 'DELIVERY')
            ? l.batch_id
            : (pick.batchId ?? l.batch_id),
        serial_numbers: serials,
        issue_cost: issueCost
      });
      await c.query(
        'INSERT INTO sv_data.sales_document_match(tenant_id,line_id,matched_line_id,base_quantity) VALUES($1,$2,$3,$4)',
        [x.tenantId, child.id, l.id, child.base_quantity]
      );
      total += dec(child.gross_amount);
    }
    const rounding = await this.derivedRounding(c, x, src, kind, total);
    await c.query(
      'UPDATE sv_data.sales_document SET total=$3,rounding=$4 WHERE tenant_id=$1 AND id=$2',
      [x.tenantId, d.id, moneyText(total + rounding), moneyText(rounding)]
    );
    await this.docs.history(c, x, d, 'CREATE', 'DRAFT');
    return d.id;
  }
  async derivedRounding(
    c: PoolClient,
    x: VerifiedTenantContext,
    src: SalesDocument,
    kind: SalesKind,
    amount: bigint
  ) {
    if (dec(src.rounding) === 0n) return 0n;
    const used = (
      await c.query<{ rounding: string; gross: string }>(
        `SELECT coalesce(sum(d.rounding),0)::text rounding,coalesce(sum(d.total-d.rounding),0)::text gross FROM sv_data.sales_document d WHERE tenant_id=$1 AND source_document_id=$2 AND kind=$3 AND status='POSTED'`,
        [x.tenantId, src.id, kind]
      )
    ).rows[0]!;
    const remaining = dec(src.total) - dec(src.rounding) - dec(used.gross);
    if (remaining <= 0n) throw new ConflictException('Source rounding allocation is exhausted');
    return divideBigIntWithRounding(
      (dec(src.rounding) - dec(used.rounding)) * amount,
      remaining,
      'HALF_UP'
    );
  }
  async validateDerived(c: PoolClient, x: VerifiedTenantContext, d: SalesDocument) {
    if (!d.source_document_id) return;
    const src = await this.docs.document(c, x, d.source_document_id, true);
    if (!['POSTED', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED'].includes(src.status))
      throw new ConflictException('Source document is no longer eligible');
    const matches = (
      await c.query<{ matched_line_id: string; quantity: string; source_quantity: string }>(
        `SELECT m.matched_line_id,m.base_quantity::text quantity,l.base_quantity::text source_quantity FROM sv_data.sales_document_match m JOIN sv_data.sales_document_line l ON(l.tenant_id,l.id)=(m.tenant_id,m.matched_line_id) JOIN sv_data.sales_document_line child ON(child.tenant_id,child.id)=(m.tenant_id,m.line_id) WHERE child.tenant_id=$1 AND child.document_id=$2`,
        [x.tenantId, d.id]
      )
    ).rows;
    for (const m of matches) {
      const used = await this.used(c, x.tenantId, m.matched_line_id, d.kind);
      let consumed = qty(used.quantity);
      if (src.kind === 'ORDER') {
        const other = await this.used(
          c,
          x.tenantId,
          m.matched_line_id,
          d.kind === 'DELIVERY' ? 'INVOICE' : 'DELIVERY'
        );
        consumed += qty(other.quantity);
      }
      if (consumed + qty(m.quantity) > qty(m.source_quantity))
        throw new ConflictException('Another posting consumed the available source quantity');
    }
    const children = await this.docs.lines(c, x.tenantId, d.id);
    const gross = children.reduce((sum, l) => sum + dec(l.gross_amount), 0n);
    if ((await this.derivedRounding(c, x, src, d.kind, gross)) !== dec(d.rounding))
      throw new ConflictException('Source rounding changed; regenerate this draft');
    for (const l of children) {
      const match = (
        await c.query(
          'SELECT matched_line_id FROM sv_data.sales_document_match WHERE tenant_id=$1 AND line_id=$2',
          [x.tenantId, l.id]
        )
      ).rows[0];
      const used = await this.used(c, x.tenantId, match.matched_line_id, d.kind);
      if (used.rows.some((r) => r.serial_numbers.some((s) => l.serial_numbers.includes(s))))
        throw new ConflictException('Source serial has already been allocated');
      const original = (await this.docs.lines(c, x.tenantId, src.id)).find(
        (v) => v.id === match.matched_line_id
      )!;
      const remaining = qty(original.base_quantity) - qty(used.quantity),
        expected = allocateSalesSnapshot(
          original.tax_snapshot,
          used.rows.map((r) => r.tax_snapshot),
          remaining,
          qty(l.base_quantity)
        );
      if (
        [
          'taxable_amount',
          'cgst_amount',
          'sgst_amount',
          'igst_amount',
          'cess_amount',
          'gross_amount'
        ].some(
          (f) =>
            dec(expected[f as keyof typeof expected] as string) !==
            dec(l.tax_snapshot[f as keyof typeof expected] as string)
        )
      )
        throw new ConflictException('Source monetary allocation changed; regenerate this draft');
    }
  }
  async move(c: PoolClient, x: VerifiedTenantContext, d: SalesDocument, inbound = false) {
    const lines = await this.docs.lines(c, x.tenantId, d.id);
    const input = d.input_json as unknown as DeriveInput;
    const txLines: CreateInventoryTxLineInput[] = [];
    for (const [i, l] of lines.entries()) {
      let selected = input.lines?.[i];
      if (!inbound && !selected?.reservationId && d.order_id) {
        const rs = (
          await c.query(
            `SELECT r.id,r.location_id,r.batch_id FROM sv_data.sales_document_match m JOIN sv_data.sales_reservation sr ON(sr.tenant_id,sr.line_id)=(m.tenant_id,m.matched_line_id) JOIN sv_data.stock_reservation r ON(r.tenant_id,r.id)=(sr.tenant_id,sr.reservation_id) WHERE m.tenant_id=$1 AND m.line_id=$2 AND r.status IN('ACTIVE','PARTIALLY_CONSUMED') AND r.remaining_qty>=$3 AND r.expires_at>now() AND($4::uuid IS NULL OR r.location_id=$4) AND($5::uuid IS NULL OR r.batch_id=$5) ORDER BY r.id`,
            [x.tenantId, l.id, l.base_quantity, l.location_id, l.batch_id]
          )
        ).rows;
        if (rs.length === 1) {
          selected = { sourceLineId: '', quantity: l.quantity, reservationId: rs[0].id };
          l.location_id = rs[0].location_id;
          l.batch_id = rs[0].batch_id;
        }
      }
      if (selected?.reservationId) {
        const match = (
          await c.query(
            'SELECT m.matched_line_id FROM sv_data.sales_document_match m WHERE m.tenant_id=$1 AND m.line_id=$2',
            [x.tenantId, l.id]
          )
        ).rows[0];
        if (
          !match ||
          !(
            await c.query(
              'SELECT 1 FROM sv_data.sales_reservation WHERE tenant_id=$1 AND line_id=$2 AND reservation_id=$3',
              [x.tenantId, match.matched_line_id, selected.reservationId]
            )
          ).rowCount
        )
          throw new ForbiddenException('Reservation is not owned by this order line');
      }
      // Source inventory units and cost are immutable on returns.
      const unitCost = inbound
        ? moneyText(
            divideBigIntWithRounding(dec(l.issue_cost) * 1000000n, qty(l.base_quantity), 'HALF_UP')
          )
        : undefined;
      txLines.push({
        productId: l.product_id,
        inputUomId: String(l.product_snapshot.baseUomId),
        inputQuantity: l.base_quantity,
        locationId: l.location_id,
        batchId: l.batch_id,
        serialNumbers: l.serial_numbers,
        unitCost,
        targetBucket: inbound
          ? (d.terms_snapshot.disposition as 'SELLABLE' | 'DAMAGED' | 'EXPIRED')
          : 'SELLABLE',
        reservationId: !inbound ? selected?.reservationId : undefined
      });
    }
    const tx = await this.inventory.createTransaction(c, x.tenantId, x, {
      idempotencyKey: `sales-stock:${d.id}`,
      transactionType: inbound ? 'SALES_RETURN_RECEIPT' : 'GOODS_ISSUE',
      organizationId: d.organization_id,
      branchId: d.branch_id,
      warehouseId: d.warehouse_id,
      financialYearId: d.financial_year_id,
      effectiveDate: d.document_date,
      referenceType: 'SALES_DOCUMENT',
      referenceId: d.id,
      referenceNumber: d.number,
      reason: inbound ? 'Return against original invoice' : 'Sales fulfilment',
      internalDomainCall: true,
      postImmediately: false,
      lines: txLines
    });
    if (inbound) {
      // Preserve exact historical totals, including the final fractional cost remainder.
      for (const [i, l] of lines.entries())
        await c.query(
          'UPDATE sv_data.inventory_transaction_line SET total_cost=$4 WHERE tenant_id=$1 AND transaction_id=$2 AND line_number=$3',
          [x.tenantId, tx.id, i + 1, l.issue_cost]
        );
    }
    await this.inventory.postTransaction(c, x.tenantId, x, tx.id, { internalDomainCall: true });
    await c.query(
      'UPDATE sv_data.sales_document SET inventory_transaction_id=$3 WHERE tenant_id=$1 AND id=$2',
      [x.tenantId, d.id, tx.id]
    );
    const issued = (
      await c.query<{
        id: string;
        line_number: number;
        total_cost: string;
        location_id: string;
        batch_id: string | null;
      }>(
        'SELECT id,line_number,total_cost,location_id,batch_id FROM sv_data.inventory_transaction_line WHERE tenant_id=$1 AND transaction_id=$2 ORDER BY line_number',
        [x.tenantId, tx.id]
      )
    ).rows;
    for (const [i, l] of lines.entries()) {
      const il = issued[i]!;
      await c.query(
        `UPDATE sv_data.sales_document_line SET issue_line_id=$3,issue_cost=$4,location_id=$5,batch_id=$6 WHERE tenant_id=$1 AND id=$2`,
        [
          x.tenantId,
          l.id,
          inbound ? l.issue_line_id : il.id,
          il.total_cost,
          il.location_id,
          il.batch_id
        ]
      );
    }
    const cost = issued.reduce((s, l) => s + dec(l.total_cost), 0n);
    await this.event(c, x, d, inbound ? 'RETURN_INVENTORY' : 'ISSUE_INVENTORY', {
      inventory: moneyText(inbound ? cost : -cost),
      payload: { transactionId: tx.id, costOfGoodsSoldDelta: moneyText(inbound ? -cost : cost) }
    });
  }
  async post(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    input: z.infer<typeof postInvoice>
  ) {
    let d = await this.docs.document(c, x, id);
    await this.lockCustomer(c, x, d.customer_id);
    if (d.source_document_id) await this.docs.document(c, x, d.source_document_id, true);
    d = await this.docs.document(c, x, id, true);
    if (d.version !== input.version)
      throw new ConflictException('Reload the current document version');
    if (!['DRAFT', 'APPROVED'].includes(d.status) || ['ORDER', 'QUOTATION'].includes(d.kind))
      throw new ConflictException('Document cannot be posted');
    if (['RETURN', 'CREDIT_NOTE'].includes(d.kind) && d.status !== 'APPROVED')
      throw new ConflictException('Approve the return or credit note before posting');
    await this.docs.metadata(c, x, d.kind, 'update');
    await this.docs.common.financialYear(
      c,
      x.tenantId,
      d.organization_id,
      d.document_date,
      d.financial_year_id
    );
    await this.validateDerived(c, x, d);
    if (d.kind === 'RETURN') {
      const ls = await this.docs.lines(c, x.tenantId, d.id);
      for (const l of ls) {
        const m = (
          await c.query(
            'SELECT matched_line_id FROM sv_data.sales_document_match WHERE tenant_id=$1 AND line_id=$2',
            [x.tenantId, l.id]
          )
        ).rows[0];
        const used = await this.used(c, x.tenantId, m.matched_line_id, 'RETURN');
        if (used.rows.some((r) => r.serial_numbers.some((s) => l.serial_numbers.includes(s))))
          throw new ConflictException('Serial was already returned against this invoice');
      }
    }
    if (d.kind === 'INVOICE') {
      if (!d.source_document_id) {
        const inputSale = saleInput.parse(d.input_json);
        const terms = await this.docs.prepare(c, x, inputSale, 'INVOICE');
        const persisted = await this.docs.lines(c, x.tenantId, d.id);
        if (
          terms.total !== d.total ||
          terms.lines.some((l, i) => !isDeepStrictEqual(l.tax_snapshot, persisted[i]?.tax_snapshot))
        )
          throw new ConflictException('Prices changed; create a new draft');
      }
      await this.creditCheck(c, x, d, input);
    }
    const src = d.source_document_id ? await this.docs.document(c, x, d.source_document_id) : null;
    if (d.kind === 'DELIVERY' || (d.kind === 'INVOICE' && src?.kind !== 'DELIVERY'))
      await this.move(c, x, d);
    if (d.kind === 'RETURN') await this.move(c, x, d, true);
    if (d.kind === 'INVOICE') {
      const tax = (await this.docs.lines(c, x.tenantId, id)).reduce(
        (s, l) => s + dec(l.tax_snapshot.total_tax_amount),
        0n
      );
      await this.event(c, x, d, 'INVOICE_POSTED', {
        receivable: d.total,
        revenue: moneyText(dec(d.total) - tax),
        tax: moneyText(tax)
      });
      for (const [i, p] of input.payments.entries()) {
        const tendered = p.tendered ?? p.amount;
        await c.query(
          `INSERT INTO sv_data.sales_payment_reference(tenant_id,document_id,method,amount,tendered,reference,verification_status) VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            x.tenantId,
            id,
            p.method,
            p.amount,
            tendered,
            p.reference ?? null,
            p.method === 'CASH' ? 'CASH_DECLARED' : 'UNVERIFIED_REFERENCE'
          ]
        );
        // Only declared cash reduces operational exposure; external references remain unverified.
        await this.event(c, x, d, 'PAYMENT_CAPTURE', {
          reference: `${id}:PAYMENT:${i}`,
          payment: p.amount,
          receivable: p.method === 'CASH' ? moneyText(-dec(p.amount)) : '0',
          payload: {
            method: p.method,
            verification: p.method === 'CASH' ? 'CASH_DECLARED' : 'UNVERIFIED_REFERENCE'
          }
        });
      }
    }
    if (d.kind === 'CREDIT_NOTE') {
      const tax = (await this.docs.lines(c, x.tenantId, id)).reduce(
        (s, l) => s + dec(l.tax_snapshot.total_tax_amount),
        0n
      );
      await this.event(c, x, d, 'CREDIT_NOTE_POSTED', {
        receivable: moneyText(-dec(d.total)),
        revenue: moneyText(-(dec(d.total) - tax)),
        tax: moneyText(-tax)
      });
    }
    await this.docs.status(c, x, d, 'POSTED');
    if (d.order_id && ['DELIVERY', 'INVOICE'].includes(d.kind) && src?.kind !== 'DELIVERY')
      await this.reconcile(c, x, d.order_id);
    return id;
  }
  async reconcile(c: PoolClient, x: VerifiedTenantContext, id: string) {
    const order = await this.docs.document(c, x, id, true);
    const ls = await this.docs.lines(c, x.tenantId, id);
    let full = true,
      any = false;
    for (const l of ls) {
      const a = await this.used(c, x.tenantId, l.id, 'DELIVERY'),
        b = await this.used(c, x.tenantId, l.id, 'INVOICE');
      const used = qty(a.quantity) + qty(b.quantity);
      full &&= used === qty(l.base_quantity);
      any ||= used > 0n;
    }
    await this.docs.status(
      c,
      x,
      order,
      full ? 'FULFILLED' : any ? 'PARTIALLY_FULFILLED' : 'CONFIRMED',
      'RECONCILE'
    );
  }
  async creditCheck(
    c: PoolClient,
    x: VerifiedTenantContext,
    d: SalesDocument,
    input: z.infer<typeof postInvoice>
  ) {
    let paid = 0n,
      cash = 0n;
    for (const p of input.payments) {
      if (dec(p.amount) <= 0n || dec(p.tendered ?? p.amount) < dec(p.amount))
        throw new BadRequestException('Payment must be positive and covered by tender');
      if (p.method !== 'CASH' && (!p.reference || dec(p.tendered ?? p.amount) !== dec(p.amount)))
        throw new BadRequestException('External payment needs a reference and exact tender');
      paid += dec(p.amount);
      if (p.method === 'CASH') cash += dec(p.amount);
    }
    if (paid > dec(d.total))
      throw new BadRequestException(
        'Payment allocation exceeds invoice total; record cash tender separately for change'
      );
    if (paid === dec(d.total)) return;
    if (!d.customer_id)
      throw new BadRequestException('Walk-in checkout requires full payment references');
    const policy = (
      await c.query(
        'SELECT * FROM sv_data.sales_credit_policy WHERE tenant_id=$1 AND organization_id=$2',
        [x.tenantId, d.organization_id]
      )
    ).rows[0];
    if (!policy?.allow_credit)
      throw new ForbiddenException('Operational sales credit policy is not enabled');
    const customer = (
      await c.query(
        'SELECT credit_limit,credit_period_days FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived FOR UPDATE',
        [x.tenantId, d.customer_id]
      )
    ).rows[0];
    if (!customer) throw new BadRequestException('Customer is inactive');
    const exposure = (
      await c.query<{ amount: string }>(
        `SELECT coalesce(sum(e.receivable_delta),0)::text amount FROM sv_data.customer_receivable_event e JOIN sv_data.sales_document d ON(d.tenant_id,d.id)=(e.tenant_id,e.document_id) WHERE d.tenant_id=$1 AND d.customer_id=$2`,
        [x.tenantId, d.customer_id]
      )
    ).rows[0]!;
    const overdue = (
      await c.query(
        `SELECT d.id FROM sv_data.sales_document d WHERE d.tenant_id=$1 AND d.customer_id=$2 AND d.kind='INVOICE' AND d.status='POSTED' AND d.due_date<CURRENT_DATE AND d.total>coalesce((SELECT sum(p.amount) FROM sv_data.sales_payment_reference p WHERE(p.tenant_id,p.document_id)=(d.tenant_id,d.id) AND p.method='CASH'),0)+coalesce((SELECT sum(CASE WHEN a.reversal_of IS NULL THEN a.amount ELSE -a.amount END) FROM sv_data.sales_credit_allocation a WHERE(a.tenant_id,a.invoice_id)=(d.tenant_id,d.id)),0) LIMIT 1`,
        [x.tenantId, d.customer_id]
      )
    ).rowCount;
    if (
      (policy.block_overdue && overdue) ||
      dec(exposure.amount) + dec(d.total) - cash > dec(customer.credit_limit)
    ) {
      if (!x.effectivePermissions.includes('sales.credit.override') || !input.creditOverrideReason)
        throw new ForbiddenException('Credit limit or overdue policy blocks this invoice');
      await this.event(c, x, d, 'CREDIT_OVERRIDE', {
        payload: {
          reason: input.creditOverrideReason,
          actor: x.userId,
          operationalExposure: exposure.amount
        }
      });
    }
  }
  async returnDraft(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    input: z.infer<typeof returnSale>
  ) {
    return this.derive(c, x, id, 'RETURN', input, input.disposition);
  }
}
