import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { SalesDocumentService, dec, moneyText } from './sales-document.service.js';
import { SalesPostingService } from './sales-posting.service.js';
@Injectable()
export class SalesSettlementService {
  constructor(
    @Inject(SalesDocumentService) readonly docs: SalesDocumentService,
    @Inject(SalesPostingService) readonly posting: SalesPostingService
  ) {}
  async allocate(
    c: PoolClient,
    x: VerifiedTenantContext,
    creditId: string,
    invoiceId: string,
    amount: string
  ) {
    const credit0 = await this.docs.document(c, x, creditId);
    await this.posting.lockCustomer(c, x, credit0.customer_id);
    const ids = [creditId, invoiceId].sort();
    for (const id of ids) await this.docs.document(c, x, id, true);
    const credit = await this.docs.document(c, x, creditId),
      invoice = await this.docs.document(c, x, invoiceId);
    if (
      credit.kind !== 'CREDIT_NOTE' ||
      invoice.kind !== 'INVOICE' ||
      credit.status !== 'POSTED' ||
      invoice.status !== 'POSTED'
    )
      throw new ConflictException('Allocate a posted credit note to a posted invoice');
    if (
      !credit.customer_id ||
      credit.customer_id !== invoice.customer_id ||
      credit.currency !== invoice.currency ||
      credit.organization_id !== invoice.organization_id
    )
      throw new ForbiddenException(
        'Credit allocation requires the same customer, organization and currency'
      );
    const cb = await this.docs.balance(c, x.tenantId, creditId),
      ib = await this.docs.balance(c, x.tenantId, invoiceId);
    if (dec(amount) <= 0n || dec(amount) > dec(cb.remaining) || dec(amount) > dec(ib.remaining))
      throw new ConflictException('Allocation exceeds available credit or invoice balance');
    const a = (
      await c.query<{ id: string }>(
        'INSERT INTO sv_data.sales_credit_allocation(tenant_id,credit_id,invoice_id,amount,actor_user_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
        [x.tenantId, creditId, invoiceId, amount, x.userId]
      )
    ).rows[0]!;
    await this.posting.event(c, x, credit, 'CREDIT_ALLOCATED', {
      reference: `ALLOCATION:${a.id}`,
      payload: { invoiceId, amount, allocationId: a.id }
    });
    return a.id;
  }
  async reverseAllocation(c: PoolClient, x: VerifiedTenantContext, id: string, reason: string) {
    const a = (
      await c.query('SELECT * FROM sv_data.sales_credit_allocation WHERE tenant_id=$1 AND id=$2', [
        x.tenantId,
        id
      ])
    ).rows[0];
    if (!a) throw new NotFoundException('Allocation not found');
    const credit = await this.docs.document(c, x, a.credit_id);
    await this.posting.lockCustomer(c, x, credit.customer_id);
    for (const doc of [a.credit_id, a.invoice_id].sort()) await this.docs.document(c, x, doc, true);
    if (
      a.reversal_of ||
      (
        await c.query(
          'SELECT 1 FROM sv_data.sales_credit_allocation WHERE tenant_id=$1 AND reversal_of=$2',
          [x.tenantId, id]
        )
      ).rowCount
    )
      throw new ConflictException('Allocation is already reversed');
    const r = (
      await c.query<{ id: string }>(
        'INSERT INTO sv_data.sales_credit_allocation(tenant_id,credit_id,invoice_id,amount,reversal_of,actor_user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [x.tenantId, a.credit_id, a.invoice_id, a.amount, id, x.userId]
      )
    ).rows[0]!;
    await this.posting.event(c, x, credit, 'ALLOCATION_REVERSED', {
      reference: `ALLOCATION:${r.id}`,
      payload: { original: id, amount: a.amount, reason }
    });
    return r.id;
  }
  async reverse(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    version: number,
    reason: string
  ) {
    let d = await this.docs.document(c, x, id);
    await this.posting.lockCustomer(c, x, d.customer_id);
    if (d.source_document_id) await this.docs.document(c, x, d.source_document_id, true);
    d = await this.docs.document(c, x, id, true);
    if (d.status !== 'POSTED' || d.version !== version)
      throw new ConflictException('Only the current posted document can be reversed');
    await this.docs.metadata(c, x, d.kind, 'update');
    if (
      (
        await c.query(
          "SELECT 1 FROM sv_data.sales_document WHERE tenant_id=$1 AND source_document_id=$2 AND status NOT IN('REVERSED','CANCELLED','REJECTED') LIMIT 1",
          [x.tenantId, id]
        )
      ).rowCount
    )
      throw new ConflictException('Reverse or cancel dependent documents first');
    if (dec((await this.docs.balance(c, x.tenantId, id)).allocated) !== 0n)
      throw new ConflictException('Reverse credit allocations first');
    if (d.pos_session_id) {
      const session = await this.session(c, x, d.pos_session_id);
      if (session.status === 'CLOSED')
        throw new ConflictException('Closed session sales require a return, not cancellation');
    }
    if (d.inventory_transaction_id)
      await this.posting.inventory.reverseTransaction(
        c,
        x.tenantId,
        x,
        d.inventory_transaction_id,
        reason,
        { internalDomainCall: true }
      );
    const totals = (
      await c.query(
        'SELECT coalesce(sum(receivable_delta),0) ar,coalesce(sum(revenue_delta),0) revenue,coalesce(sum(output_tax_delta),0) tax,coalesce(sum(inventory_value_delta),0) inventory,coalesce(sum(payment_delta),0) payment FROM sv_data.customer_receivable_event WHERE tenant_id=$1 AND document_id=$2',
        [x.tenantId, id]
      )
    ).rows[0];
    await this.posting.event(c, x, d, 'DOCUMENT_REVERSED', {
      receivable: moneyText(-dec(totals.ar)),
      revenue: moneyText(-dec(totals.revenue)),
      tax: moneyText(-dec(totals.tax)),
      inventory: moneyText(-dec(totals.inventory)),
      payment: moneyText(-dec(totals.payment)),
      payload: { reason }
    });
    await this.docs.status(c, x, d, 'REVERSED', 'REVERSE', reason);
    if (d.order_id && ['DELIVERY', 'INVOICE'].includes(d.kind))
      await this.posting.reconcile(c, x, d.order_id);
    return id;
  }
  async session(c: PoolClient, x: VerifiedTenantContext, id: string, lock = false) {
    const s = (
      await c.query(
        `SELECT s.*,r.warehouse_id,r.name FROM sv_data.pos_session s JOIN sv_data.pos_register r ON(r.tenant_id,r.id)=(s.tenant_id,s.register_id) WHERE s.tenant_id=$1 AND s.id=$2 ${lock ? 'FOR UPDATE OF s' : ''}`,
        [x.tenantId, id]
      )
    ).rows[0];
    if (!s) throw new NotFoundException('POS session not found');
    await this.docs.common.assertScope(c, x, s.warehouse_id);
    if (s.cashier_user_id !== x.userId && !x.effectivePermissions.includes('sales.pos.manage'))
      throw new ForbiddenException('POS session belongs to another cashier');
    return s;
  }
  async sessionSummary(c: PoolClient, x: VerifiedTenantContext, id: string) {
    const s = await this.session(c, x, id);
    const totals = (
      await c.query<{ method: string; amount: string; change: string }>(
        `SELECT p.method,sum(p.amount)::text amount,sum(p.tendered-p.amount)::text change FROM sv_data.sales_payment_reference p JOIN sv_data.sales_document d ON(d.tenant_id,d.id)=(p.tenant_id,p.document_id) WHERE d.tenant_id=$1 AND d.pos_session_id=$2 AND d.status='POSTED' GROUP BY p.method`,
        [x.tenantId, id]
      )
    ).rows;
    const movements = (
      await c.query(
        'SELECT amount,reason,created_at FROM sv_data.pos_cash_event WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at',
        [x.tenantId, id]
      )
    ).rows;
    const expected =
      dec(s.opening_cash) +
      totals.filter((t) => t.method === 'CASH').reduce((n, t) => n + dec(t.amount), 0n) +
      movements.reduce((n, t) => n + dec(t.amount), 0n);
    return {
      ...s,
      totals,
      movements,
      expected_cash: moneyText(expected),
      basis: 'POS_DECLARATIONS_NOT_ACCOUNTING_CASH_BOOK'
    };
  }
  async openSession(c: PoolClient, x: VerifiedTenantContext, registerId: string, opening: string) {
    const r = (
      await c.query(
        'SELECT * FROM sv_data.pos_register WHERE tenant_id=$1 AND id=$2 AND active FOR UPDATE',
        [x.tenantId, registerId]
      )
    ).rows[0];
    if (!r) throw new NotFoundException('Active register not found');
    await this.docs.common.assertScope(c, x, r.warehouse_id);
    if (r.cashier_user_id !== x.userId)
      throw new ForbiddenException('Register is assigned to another cashier');
    if (
      (
        await c.query(
          "SELECT 1 FROM sv_data.pos_session WHERE tenant_id=$1 AND register_id=$2 AND status='OPEN'",
          [x.tenantId, registerId]
        )
      ).rowCount
    )
      throw new ConflictException('Register already has an open session');
    const s = (
      await c.query<{ id: string }>(
        'INSERT INTO sv_data.pos_session(tenant_id,register_id,cashier_user_id,opening_cash) VALUES($1,$2,$3,$4) RETURNING id',
        [x.tenantId, registerId, x.userId, opening]
      )
    ).rows[0]!;
    await this.audit(c, x, 'POS_SESSION_OPENED', s.id, { opening });
    return s.id;
  }
  async closeSession(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    version: number,
    declared: string
  ) {
    const s = await this.session(c, x, id, true);
    if (s.status !== 'OPEN' || s.version !== version)
      throw new ConflictException('Reload the current open session');
    const summary = await this.sessionSummary(c, x, id);
    const variance = moneyText(dec(declared) - dec(summary.expected_cash));
    await c.query(
      "UPDATE sv_data.pos_session SET status='CLOSED',declared_cash=$3,expected_cash=$4,variance=$5,version=version+1,closed_at=now() WHERE tenant_id=$1 AND id=$2",
      [x.tenantId, id, declared, summary.expected_cash, variance]
    );
    await this.audit(c, x, 'POS_SESSION_CLOSED', id, {
      declared,
      expected: summary.expected_cash,
      variance
    });
    return id;
  }
  async cash(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    amount: string,
    reason: string,
    key: string
  ) {
    const s = await this.session(c, x, id, true);
    if (s.status !== 'OPEN') throw new ConflictException('Session is closed');
    if (dec(amount) === 0n) throw new BadRequestException('Cash movement cannot be zero');
    const prior = (
      await c.query(
        'SELECT amount,reason,session_id FROM sv_data.pos_cash_event WHERE tenant_id=$1 AND idempotency_key=$2',
        [x.tenantId, key]
      )
    ).rows[0];
    if (prior) {
      if (dec(prior.amount) !== dec(amount) || prior.reason !== reason || prior.session_id !== id)
        throw new ConflictException('Cash movement key belongs to another request');
      return;
    }
    const summary = await this.sessionSummary(c, x, id);
    if (dec(summary.expected_cash) + dec(amount) < 0n)
      throw new BadRequestException('Withdrawal exceeds declared available cash');
    await c.query(
      'INSERT INTO sv_data.pos_cash_event(tenant_id,session_id,amount,reason,actor_user_id,idempotency_key) VALUES($1,$2,$3,$4,$5,$6)',
      [x.tenantId, id, amount, reason, x.userId, key]
    );
  }
  async audit(
    c: PoolClient,
    x: VerifiedTenantContext,
    action: string,
    id: string,
    details: unknown
  ) {
    await c.query(
      "INSERT INTO sv_control.audit(tenant_id,actor,action,entity_type,entity_id,details) VALUES($1,$2,$3,'sales',$4,$5)",
      [x.tenantId, x.userId, action, id, JSON.stringify(details)]
    );
  }
}
