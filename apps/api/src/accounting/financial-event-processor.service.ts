import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult } from 'pg';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { AccountingService } from './accounting.service.js';

type SourceEvent = {
  source: 'SALES' | 'PURCHASE';
  id: string;
  documentId: string;
  organizationId: string;
  branchId: string;
  financialYearId: string;
  partyId: string | null;
  eventDate: string;
  eventType: string;
  currency: string;
  receivable?: string;
  revenue?: string;
  tax?: string;
  inventory?: string;
  payment?: string;
  payable?: string;
  inputTax?: string;
  freight?: string;
  charges?: string;
  payload?: Record<string, unknown>;
};

const scaled = (value: string | undefined): bigint => parseDecimalScaled(value ?? '0', 4);
const text = (value: bigint): string => formatScaledDecimal(value, 4, 4);
const absolute = (value: bigint): bigint => value < 0n ? -value : value;

@Injectable()
export class FinancialEventProcessorService {
  constructor(@Inject(AccountingService) private readonly accounting: AccountingService) {}

  async processPending(client: PoolClient, ctx: VerifiedTenantContext, limit = 100, documentId?: string) {
    const events: QueryResult<SourceEvent> = await client.query<SourceEvent>(
      `SELECT 'SALES'::text AS source,e.id,e.document_id AS "documentId",d.organization_id AS "organizationId",d.branch_id AS "branchId",d.financial_year_id AS "financialYearId",d.customer_id AS "partyId",
              d.document_date::text AS "eventDate",e.event_type AS "eventType",e.currency,e.receivable_delta::text AS receivable,
              e.revenue_delta::text AS revenue,e.output_tax_delta::text AS tax,e.inventory_value_delta::text AS inventory,
              e.payment_delta::text AS payment,NULL::text AS payable,NULL::text AS "inputTax",NULL::text AS freight,NULL::text AS charges,e.payload
       FROM sv_data.customer_receivable_event e JOIN sv_data.sales_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
       WHERE e.tenant_id=$1 AND ($3::uuid IS NULL OR e.document_id=$3) AND NOT EXISTS (SELECT 1 FROM sv_data.accounting_event_processing p WHERE p.tenant_id=e.tenant_id AND p.event_source='SALES' AND p.source_event_id=e.id AND p.status IN ('PROCESSED','SKIPPED'))
       UNION ALL
       SELECT 'PURCHASE'::text,e.id,e.document_id AS "documentId",d.organization_id AS "organizationId",d.branch_id AS "branchId",d.financial_year_id AS "financialYearId",d.supplier_id AS "partyId",
              d.document_date::text AS "eventDate",e.event_type AS "eventType",e.currency,NULL,NULL,NULL,e.inventory_value_delta::text,NULL,
              e.payable_delta::text,e.input_tax_delta::text AS "inputTax",e.freight_delta::text AS freight,e.additional_charges_delta::text AS charges,NULL::jsonb AS payload
       FROM sv_data.supplier_payable_event e JOIN sv_data.purchase_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
       WHERE e.tenant_id=$1 AND ($3::uuid IS NULL OR e.document_id=$3) AND NOT EXISTS (SELECT 1 FROM sv_data.accounting_event_processing p WHERE p.tenant_id=e.tenant_id AND p.event_source='PURCHASE' AND p.source_event_id=e.id AND p.status IN ('PROCESSED','SKIPPED'))
       ORDER BY "eventDate",id LIMIT $2`,
      [ctx.tenantId, Math.min(Math.max(limit, 1), 500), documentId ?? null]
    );
    const results: Array<{ sourceEventId: string; status: string; journalId?: string }> = [];
    for (const event of events.rows) {
      // Serialize processors per source event. The second worker re-checks the durable
      // state after waiting, so a successful event cannot be processed again or
      // overwritten as FAILED by a stale concurrent attempt.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${event.source}:${event.id}`]);
      const existing = await client.query<{ status: string; journal_id: string | null }>(
        'SELECT status,journal_id FROM sv_data.accounting_event_processing WHERE tenant_id=$1 AND event_source=$2 AND source_event_id=$3 FOR UPDATE',
        [ctx.tenantId, event.source, event.id]
      );
      if (['PROCESSED', 'SKIPPED'].includes(existing.rows[0]?.status ?? '')) {
        results.push({ sourceEventId: event.id, status: existing.rows[0]!.status, ...(existing.rows[0]!.journal_id ? { journalId: existing.rows[0]!.journal_id! } : {}) });
        continue;
      }
      await client.query('SAVEPOINT accounting_event_attempt');
      try {
        const journalId = await this.processOne(client, ctx, event);
        await client.query('RELEASE SAVEPOINT accounting_event_attempt');
        results.push({ sourceEventId: event.id, status: journalId ? 'PROCESSED' : 'SKIPPED', ...(journalId ? { journalId } : {}) });
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT accounting_event_attempt');
        const durable = await client.query<{ status: string; journal_id: string | null }>(
          'SELECT status,journal_id FROM sv_data.accounting_event_processing WHERE tenant_id=$1 AND event_source=$2 AND source_event_id=$3 FOR UPDATE',
          [ctx.tenantId, event.source, event.id]
        );
        if (!['PROCESSED', 'SKIPPED'].includes(durable.rows[0]?.status ?? '')) {
          await client.query(
            `INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,failure_reason,attempts,last_attempt_at)
             VALUES($1,$2,$3,$4,'FAILED',$5,1,now()) ON CONFLICT(tenant_id,event_source,source_event_id) DO UPDATE SET status='FAILED',failure_reason=excluded.failure_reason,attempts=accounting_event_processing.attempts+1,last_attempt_at=now()`,
            [ctx.tenantId, event.source, event.id, event.organizationId, error instanceof Error ? error.message.slice(0, 500) : 'Unknown accounting processing error']
          );
          results.push({ sourceEventId: event.id, status: 'FAILED' });
        } else {
          results.push({ sourceEventId: event.id, status: durable.rows[0]!.status, ...(durable.rows[0]!.journal_id ? { journalId: durable.rows[0]!.journal_id! } : {}) });
        }
        await client.query('RELEASE SAVEPOINT accounting_event_attempt');
      }
    }
    return { processed: results.filter((result) => result.status === 'PROCESSED').length, results };
  }

  private async processOne(client: PoolClient, ctx: VerifiedTenantContext, event: SourceEvent): Promise<string | null> {
    const book = await this.accounting.initialize(client, ctx, event.organizationId);
    const bookId = String(book.book.id);
    const period = book.periods.find((p: { id: string; status: string }) => p.status === 'OPEN');
    if (!period) throw new ConflictException('No open accounting period for source event');
    const accountRows = await client.query<{ id: string; code: string; control_type: string | null }>(
      'SELECT id,code,control_type FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 AND active=true', [ctx.tenantId, bookId]
    );
    const byControl = (control: string) => accountRows.rows.find((a) => a.control_type === control)?.id;
    const byCode = (code: string) => accountRows.rows.find((a) => a.code === code)?.id;
    const ar = byControl('AR'); const ap = byControl('AP'); const inventory = byControl('INVENTORY'); const grni = byControl('GRNI');
    const inputTax = byControl('TAX_INPUT'); const outputTax = byControl('TAX_OUTPUT');
    const revenue = byCode('4000'); const cogs = byCode('5000');
    if (!ar || !ap || !inventory || !grni || !inputTax || !outputTax || !revenue || !cogs) throw new ConflictException('Default accounting chart is incomplete');
    const amounts: Array<{ accountId: string; value: bigint; description: string; partyType?: string; partyId?: string }> = [];
    if (event.source === 'SALES') {
      const receivable = scaled(event.receivable); const revenueValue = scaled(event.revenue); const tax = scaled(event.tax); const stock = scaled(event.inventory);
      if (['INVOICE_POSTED', 'CREDIT_NOTE_POSTED', 'DOCUMENT_REVERSED'].includes(event.eventType)) {
        if (receivable) amounts.push({ accountId: ar, value: receivable, description: 'Customer receivable', partyType: 'CUSTOMER', partyId: event.partyId ?? undefined });
        if (revenueValue) amounts.push({ accountId: revenue, value: -revenueValue, description: 'Sales revenue' });
        if (tax) amounts.push({ accountId: outputTax, value: -tax, description: 'Output GST' });
      } else if (event.eventType === 'ISSUE_INVENTORY' || event.eventType === 'RETURN_INVENTORY') {
        if (stock) { amounts.push({ accountId: inventory, value: stock, description: 'Inventory movement' }); amounts.push({ accountId: cogs, value: -stock, description: 'Cost of goods sold' }); }
      } else if (event.eventType === 'PAYMENT_CAPTURE' && event.payload?.verification === 'CASH_DECLARED') {
        const payment = scaled(event.payment);
        if (payment) { amounts.push({ accountId: byControl('CASH')!, value: payment, description: 'Declared cash receipt' }); amounts.push({ accountId: ar, value: receivable, description: 'Customer receivable settlement', partyType: 'CUSTOMER', partyId: event.partyId ?? undefined }); }
      }
    } else {
      const payable = scaled(event.payable); const tax = scaled(event.inputTax); const stock = scaled(event.inventory);
      if (event.eventType === 'RECEIPT_POSTED') {
        if (stock) { amounts.push({ accountId: inventory, value: stock, description: 'Inventory received' }); amounts.push({ accountId: grni, value: -stock, description: 'Goods received not invoiced', partyType: 'SUPPLIER', partyId: event.partyId ?? undefined }); }
      } else if (event.eventType === 'INVOICE_POSTED') {
        if (payable) amounts.push({ accountId: ap, value: -payable, description: 'Supplier payable', partyType: 'SUPPLIER', partyId: event.partyId ?? undefined });
        if (tax) amounts.push({ accountId: inputTax, value: tax, description: 'Input GST' });
        const matchedCost = payable - tax;
        if (matchedCost) amounts.push({ accountId: grni, value: matchedCost, description: 'Clear received goods accrual' });
      } else if (event.eventType === 'RETURN_POSTED' || event.eventType === 'DOCUMENT_REVERSED') {
        if (payable) amounts.push({ accountId: ap, value: -payable, description: 'Supplier payable reversal', partyType: 'SUPPLIER', partyId: event.partyId ?? undefined });
        if (tax) amounts.push({ accountId: inputTax, value: tax, description: 'Input GST reversal' });
        if (stock) amounts.push({ accountId: inventory, value: stock, description: 'Returned inventory' });
        const accrual = payable - tax - stock;
        if (accrual) amounts.push({ accountId: grni, value: accrual, description: 'Goods accrual adjustment' });
      }
    }
    const total = amounts.reduce((sum, line) => sum + line.value, 0n);
    if (total !== 0n) throw new ConflictException(`Financial event ${event.id} is not balanced by an authoritative mapping`);
    const nonZero = amounts.filter((line) => line.value !== 0n);
    if (!nonZero.length) {
      if ([event.receivable,event.revenue,event.tax,event.inventory,event.payment,event.payable,event.inputTax,event.freight,event.charges].some((value) => scaled(value) !== 0n)) {
        throw new ConflictException(`Unsupported nonzero financial event ${event.eventType}`);
      }
      await client.query(`INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,attempts,last_attempt_at) VALUES($1,$2,$3,$4,'SKIPPED',1,now()) ON CONFLICT(tenant_id,event_source,source_event_id) DO UPDATE SET status='SKIPPED',failure_reason=NULL,attempts=accounting_event_processing.attempts+1,last_attempt_at=now()`, [ctx.tenantId, event.source, event.id, event.organizationId]);
      return null;
    }
    const journal = await this.accounting.createJournal(client, ctx, {
      bookId, organizationId: event.organizationId, branchId: event.branchId, periodId: period.id, entryDate: event.eventDate,
      sourceType: `${event.source}_${event.eventType}`, sourceId: event.id, sourceEventId: event.id,
      narration: `${event.source} ${event.eventType} ${event.documentId}`,
      lines: nonZero.map((line) => line.value > 0n ? { accountId: line.accountId, debit: text(line.value), description: line.description, partyType: line.partyType, partyId: line.partyId } : { accountId: line.accountId, credit: text(-line.value), description: line.description, partyType: line.partyType, partyId: line.partyId })
    });
    await this.accounting.postJournal(client, ctx, journal.id);
    const partyType = event.source === 'SALES' ? 'CUSTOMER' : 'SUPPLIER';
    if (event.partyId && ((event.source === 'SALES' && ['INVOICE_POSTED', 'CREDIT_NOTE_POSTED'].includes(event.eventType)) || (event.source === 'PURCHASE' && event.eventType === 'INVOICE_POSTED'))) {
      const control = event.source === 'SALES' ? ar : ap;
      const line = (await client.query<{ id: string; debit: string; credit: string }>('SELECT id,debit::text,credit::text FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 AND account_id=$3', [ctx.tenantId, journal.id, control])).rows[0];
      if (line) await client.query(`INSERT INTO sv_data.accounting_open_item(tenant_id,book_id,organization_id,party_type,party_id,journal_line_id,document_type,document_id,original_amount,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [ctx.tenantId, bookId, event.organizationId, partyType, event.partyId, line.id, event.eventType, event.documentId, text(absolute(scaled(event.source === 'SALES' ? event.receivable : event.payable))), event.currency]);
    }
    await client.query(`INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,journal_id,attempts,last_attempt_at) VALUES($1,$2,$3,$4,'PROCESSED',$5,1,now()) ON CONFLICT(tenant_id,event_source,source_event_id) DO UPDATE SET status='PROCESSED',journal_id=excluded.journal_id,failure_reason=NULL,attempts=accounting_event_processing.attempts+1,last_attempt_at=now()`, [ctx.tenantId, event.source, event.id, event.organizationId, journal.id]);
    return journal.id;
  }
}
