import { ConflictException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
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
};

const scaled = (value: string | undefined): bigint => parseDecimalScaled(value ?? '0', 4);
const text = (value: bigint): string => formatScaledDecimal(value, 4, 4);

@Injectable()
export class FinancialEventProcessorService {
  constructor(private readonly accounting: AccountingService) {}

  async processPending(client: PoolClient, ctx: VerifiedTenantContext, limit = 100) {
    const events = await client.query<SourceEvent>(
      `SELECT 'SALES'::text AS source,e.id,e.document_id,d.organization_id,d.branch_id,d.financial_year_id,
              d.document_date::text AS event_date,e.event_type,e.currency,e.receivable_delta::text AS receivable,
              e.revenue_delta::text AS revenue,e.output_tax_delta::text AS tax,e.inventory_value_delta::text AS inventory,
              e.payment_delta::text AS payment,NULL::text AS payable,NULL::text AS input_tax,NULL::text AS freight,NULL::text AS charges
       FROM sv_data.customer_receivable_event e JOIN sv_data.sales_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
       WHERE e.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM sv_data.accounting_event_processing p WHERE p.tenant_id=e.tenant_id AND p.event_source='SALES' AND p.source_event_id=e.id)
       UNION ALL
       SELECT 'PURCHASE'::text,e.id,e.document_id,d.organization_id,d.branch_id,d.financial_year_id,
              d.document_date::text,e.event_type,e.currency,NULL,NULL,NULL,e.inventory_value_delta::text,NULL,
              e.payable_delta::text,e.input_tax_delta::text,e.freight_delta::text,e.additional_charges_delta::text
       FROM sv_data.supplier_payable_event e JOIN sv_data.purchase_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
       WHERE e.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM sv_data.accounting_event_processing p WHERE p.tenant_id=e.tenant_id AND p.event_source='PURCHASE' AND p.source_event_id=e.id)
       ORDER BY event_date,id LIMIT $2`,
      [ctx.tenantId, Math.min(Math.max(limit, 1), 500)]
    );
    const results: Array<{ sourceEventId: string; status: string; journalId?: string }> = [];
    for (const event of events.rows) {
      try {
        const journalId = await this.processOne(client, ctx, event);
        results.push({ sourceEventId: event.id, status: journalId ? 'PROCESSED' : 'SKIPPED', ...(journalId ? { journalId } : {}) });
      } catch (error) {
        await client.query(
          `INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,failure_reason,attempts,last_attempt_at)
           VALUES($1,$2,$3,$4,'FAILED',$5,1,now()) ON CONFLICT(tenant_id,event_source,source_event_id) DO UPDATE SET status='FAILED',failure_reason=excluded.failure_reason,attempts=accounting_event_processing.attempts+1,last_attempt_at=now()`,
          [ctx.tenantId, event.source, event.id, event.organizationId, error instanceof Error ? error.message.slice(0, 500) : 'Unknown accounting processing error']
        );
        throw error;
      }
    }
    return { processed: results.length, results };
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
    const ar = byControl('AR'); const ap = byControl('AP'); const inventory = byControl('INVENTORY');
    const inputTax = byControl('TAX_INPUT'); const outputTax = byControl('TAX_OUTPUT');
    const revenue = byCode('4000'); const cogs = byCode('5000');
    if (!ar || !ap || !inventory || !inputTax || !outputTax || !revenue || !cogs) throw new ConflictException('Default accounting chart is incomplete');
    const amounts: Array<{ accountId: string; value: bigint; description: string }> = [];
    if (event.source === 'SALES') {
      const receivable = scaled(event.receivable); const revenueValue = scaled(event.revenue); const tax = scaled(event.tax); const stock = scaled(event.inventory);
      if (receivable) amounts.push({ accountId: ar, value: receivable, description: 'Customer receivable' });
      if (revenueValue) amounts.push({ accountId: revenue, value: -revenueValue, description: 'Sales revenue' });
      if (tax) amounts.push({ accountId: outputTax, value: -tax, description: 'Output GST' });
      if (stock) { amounts.push({ accountId: inventory, value: -stock, description: 'Inventory movement' }); amounts.push({ accountId: cogs, value: stock, description: 'Cost of goods sold' }); }
    } else {
      const payable = scaled(event.payable); const tax = scaled(event.inputTax); const stock = scaled(event.inventory); const extra = scaled(event.freight) + scaled(event.charges);
      if (payable) amounts.push({ accountId: ap, value: -payable, description: 'Supplier payable' });
      if (stock) amounts.push({ accountId: inventory, value: stock, description: 'Inventory received' });
      if (tax) amounts.push({ accountId: inputTax, value: tax, description: 'Input GST' });
      if (extra) amounts.push({ accountId: inventory, value: extra, description: 'Freight and charges' });
    }
    const total = amounts.reduce((sum, line) => sum + line.value, 0n);
    if (total !== 0n) {
      const balancing = event.source === 'SALES' ? revenue : inventory;
      amounts.push({ accountId: balancing, value: -total, description: 'Event balancing adjustment' });
    }
    const nonZero = amounts.filter((line) => line.value !== 0n);
    if (!nonZero.length) {
      await client.query(`INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,attempts,last_attempt_at) VALUES($1,$2,$3,$4,'SKIPPED',1,now())`, [ctx.tenantId, event.source, event.id, event.organizationId]);
      return null;
    }
    const journal = await this.accounting.createJournal(client, ctx, {
      bookId, organizationId: event.organizationId, branchId: event.branchId, periodId: period.id, entryDate: event.eventDate,
      sourceType: `${event.source}_${event.eventType}`, sourceId: event.documentId, sourceEventId: event.id,
      narration: `${event.source} ${event.eventType} ${event.documentId}`,
      lines: nonZero.map((line) => line.value > 0n ? { accountId: line.accountId, debit: text(line.value), description: line.description } : { accountId: line.accountId, credit: text(-line.value), description: line.description })
    });
    await this.accounting.postJournal(client, ctx, journal.id);
    await client.query(`INSERT INTO sv_data.accounting_event_processing(tenant_id,event_source,source_event_id,organization_id,status,journal_id,attempts,last_attempt_at) VALUES($1,$2,$3,$4,'PROCESSED',$5,1,now())`, [ctx.tenantId, event.source, event.id, event.organizationId, journal.id]);
    return journal.id;
  }
}
