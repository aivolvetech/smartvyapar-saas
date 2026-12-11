import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

type JournalLineInput = {
  accountId: string;
  debit?: string;
  credit?: string;
  partyType?: string;
  partyId?: string;
  description?: string;
};

const money = (value: string | number | null | undefined): bigint => {
  try {
    return parseDecimalScaled(String(value ?? '0'), 4);
  } catch {
    throw new BadRequestException('Amounts must be decimal values with at most four places');
  }
};

function assertBalanced(lines: JournalLineInput[]): void {
  if (lines.length < 2) throw new BadRequestException('A journal requires at least two lines');
  let debit = 0n;
  let credit = 0n;
  for (const line of lines) {
    const d = money(line.debit);
    const c = money(line.credit);
    if ((d > 0n && c > 0n) || (d === 0n && c === 0n) || d < 0n || c < 0n) {
      throw new BadRequestException('Each journal line must contain either a debit or a credit');
    }
    debit += d;
    credit += c;
  }
  if (debit !== credit) throw new BadRequestException('Journal debits and credits must balance');
}

@Injectable()
export class AccountingService {
  async initialize(client: PoolClient, ctx: VerifiedTenantContext, organizationId: string) {
    if (!ctx.allowedOrganizations.includes(organizationId)) {
      throw new ConflictException('Organization is outside accounting scope');
    }
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM sv_data.accounting_book WHERE tenant_id=$1 AND organization_id=$2 LIMIT 1',
      [ctx.tenantId, organizationId]
    );
    if (existing.rows[0]) return this.bookSummary(client, ctx.tenantId, existing.rows[0].id);

    const fy = await client.query<{ id: string; starts_on: string; ends_on: string }>(
      `SELECT id, starts_on::text, ends_on::text FROM sv_data.financial_year
       WHERE tenant_id=$1 AND organization_id=$2 AND status='OPEN'
       ORDER BY starts_on DESC LIMIT 1`,
      [ctx.tenantId, organizationId]
    );
    if (!fy.rows[0]) throw new BadRequestException('An open financial year is required');
    const book = await client.query<{ id: string }>(
      `INSERT INTO sv_data.accounting_book(tenant_id,organization_id,code,name)
       VALUES($1,$2,'PRIMARY','Primary Accounting Book') RETURNING id`,
      [ctx.tenantId, organizationId]
    );
    const bookId = book.rows[0]?.id;
    if (!bookId) throw new BadRequestException('Unable to create accounting book');
    const groups: Array<[string, string, string, string]> = [
      ['ASSET', 'Assets', 'ASSET', 'DEBIT'],
      ['LIABILITY', 'Liabilities', 'LIABILITY', 'CREDIT'],
      ['EQUITY', 'Equity', 'EQUITY', 'CREDIT'],
      ['INCOME', 'Income', 'INCOME', 'CREDIT'],
      ['EXPENSE', 'Expenses', 'EXPENSE', 'DEBIT']
    ];
    const groupIds = new Map<string, string>();
    for (const [code, name, classification, normal] of groups) {
      const row = await client.query<{ id: string }>(
        `INSERT INTO sv_data.account_group(tenant_id,book_id,code,name,classification,normal_balance)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
        [ctx.tenantId, bookId, code, name, classification, normal]
      );
      const id = row.rows[0]?.id;
      if (id) groupIds.set(code, id);
    }
    const accounts: Array<[string, string, string, string | null]> = [
      ['1000', 'Cash', 'ASSET', 'CASH'],
      ['1010', 'Bank', 'ASSET', 'BANK'],
      ['1100', 'Accounts Receivable', 'ASSET', 'AR'],
      ['1200', 'Inventory', 'ASSET', 'INVENTORY'],
      ['1300', 'Input GST', 'ASSET', 'TAX_INPUT'],
      ['2000', 'Accounts Payable', 'LIABILITY', 'AP'],
      ['2100', 'Output GST', 'LIABILITY', 'TAX_OUTPUT'],
      ['3000', 'Owner Equity', 'EQUITY', 'EQUITY'],
      ['4000', 'Sales Revenue', 'INCOME', null],
      ['5000', 'Cost of Goods Sold', 'EXPENSE', null]
    ];
    for (const [code, name, classification, controlType] of accounts) {
      await client.query(
        `INSERT INTO sv_data.account(tenant_id,book_id,group_id,code,name,classification,normal_balance,control_type)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [ctx.tenantId, bookId, groupIds.get(classification), code, name, classification,
          classification === 'ASSET' || classification === 'EXPENSE' ? 'DEBIT' : 'CREDIT', controlType]
      );
    }
    await client.query(
      `INSERT INTO sv_data.accounting_period(tenant_id,book_id,financial_year_id,starts_on,ends_on)
       VALUES($1,$2,$3,$4,$5)`,
      [ctx.tenantId, bookId, fy.rows[0].id, fy.rows[0].starts_on, fy.rows[0].ends_on]
    );
    return this.bookSummary(client, ctx.tenantId, bookId);
  }

  private async bookSummary(client: PoolClient, tenantId: string, bookId: string) {
    const [book, accounts, periods] = await Promise.all([
      client.query('SELECT id,code,name,base_currency,organization_id FROM sv_data.accounting_book WHERE tenant_id=$1 AND id=$2', [tenantId, bookId]),
      client.query('SELECT id,code,name,classification,normal_balance,control_type,active FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 ORDER BY code', [tenantId, bookId]),
      client.query('SELECT id,starts_on,ends_on,status FROM sv_data.accounting_period WHERE tenant_id=$1 AND book_id=$2 ORDER BY starts_on DESC', [tenantId, bookId])
    ]);
    return { book: book.rows[0] ?? null, accounts: accounts.rows, periods: periods.rows };
  }

  async accounts(client: PoolClient, tenantId: string, bookId: string) {
    return (await client.query(
      `SELECT id,code,name,classification,normal_balance,control_type,posting_allowed,active
       FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 ORDER BY code`, [tenantId, bookId]
    )).rows;
  }

  async createAccount(client: PoolClient, ctx: VerifiedTenantContext, input: { bookId: string; groupId: string; code: string; name: string; classification: string; normalBalance: string; controlType?: string | null }) {
    const result = await client.query(
      `INSERT INTO sv_data.account(tenant_id,book_id,group_id,code,name,classification,normal_balance,control_type)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [ctx.tenantId, input.bookId, input.groupId, input.code.trim(), input.name.trim(), input.classification, input.normalBalance, input.controlType ?? null]
    );
    return result.rows[0];
  }

  async createJournal(client: PoolClient, ctx: VerifiedTenantContext, input: { bookId: string; organizationId: string; branchId?: string | null; periodId: string; entryDate: string; narration?: string; sourceType?: string; sourceId?: string; sourceEventId?: string; lines: JournalLineInput[] }) {
    assertBalanced(input.lines);
    if (!ctx.allowedOrganizations.includes(input.organizationId)) throw new ConflictException('Organization is outside accounting scope');
    const period = await client.query<{ status: string }>(
      'SELECT status FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$2 AND book_id=$3', [ctx.tenantId, input.periodId, input.bookId]
    );
    if (!period.rows[0]) throw new NotFoundException('Accounting period not found');
    if (period.rows[0].status !== 'OPEN') throw new ConflictException('Accounting period is closed');
    const number = `JV-${input.entryDate.replaceAll('-', '')}-${Date.now().toString(36).toUpperCase()}`;
    const journal = await client.query<{ id: string }>(
      `INSERT INTO sv_data.journal_entry(tenant_id,book_id,organization_id,branch_id,period_id,journal_number,entry_date,currency,status,source_type,source_id,source_event_id,narration,owner_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,'INR','DRAFT',$8,$9,$10,$11,$12) RETURNING id`,
      [ctx.tenantId, input.bookId, input.organizationId, input.branchId ?? null, input.periodId, number, input.entryDate, input.sourceType ?? null, input.sourceId ?? null, input.sourceEventId ?? null, input.narration ?? '', ctx.userId]
    );
    const journalId = journal.rows[0]?.id;
    if (!journalId) throw new BadRequestException('Unable to create journal');
    for (const [index, line] of input.lines.entries()) {
      const d = money(line.debit);
      const c = money(line.credit);
      await client.query(
        `INSERT INTO sv_data.journal_entry_line(tenant_id,journal_id,line_number,account_id,party_type,party_id,description,debit,credit)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [ctx.tenantId, journalId, index + 1, line.accountId, line.partyType ?? null, line.partyId ?? null, line.description ?? '', formatScaledDecimal(d, 4, 4), formatScaledDecimal(c, 4, 4)]
      );
    }
    return this.journal(client, ctx.tenantId, journalId);
  }

  async journal(client: PoolClient, tenantId: string, id: string) {
    const journal = await client.query('SELECT * FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2', [tenantId, id]);
    if (!journal.rows[0]) throw new NotFoundException('Journal not found');
    const lines = await client.query('SELECT * FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 ORDER BY line_number', [tenantId, id]);
    return { ...journal.rows[0], lines: lines.rows };
  }

  async listJournals(client: PoolClient, tenantId: string, bookId: string, limit = 100) {
    return (await client.query(
      `SELECT j.id,j.journal_number,j.entry_date,j.status,j.narration,j.source_type,j.posted_at,
              coalesce(sum(l.debit),0)::text AS total_debit, coalesce(sum(l.credit),0)::text AS total_credit
       FROM sv_data.journal_entry j LEFT JOIN sv_data.journal_entry_line l ON l.tenant_id=j.tenant_id AND l.journal_id=j.id
       WHERE j.tenant_id=$1 AND j.book_id=$2 GROUP BY j.id ORDER BY j.entry_date DESC,j.created_at DESC LIMIT $3`, [tenantId, bookId, Math.min(limit, 500)]
    )).rows;
  }

  async postJournal(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const current = await client.query<{ status: string; period_id: string }>('SELECT status,period_id FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, id]);
    if (!current.rows[0]) throw new NotFoundException('Journal not found');
    if (!['DRAFT', 'APPROVED'].includes(current.rows[0].status)) throw new ConflictException('Only draft or approved journals can be posted');
    const period = await client.query<{ status: string }>('SELECT status FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, current.rows[0].period_id]);
    if (period.rows[0]?.status !== 'OPEN') throw new ConflictException('Accounting period is closed');
    const result = await client.query('UPDATE sv_data.journal_entry SET status=\'POSTED\',posted_at=now(),posted_by=$3,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,status,posted_at', [ctx.tenantId, id, ctx.userId]);
    await client.query('INSERT INTO sv_data.accounting_audit_history(tenant_id,entity_type,entity_id,action,after_json,actor_user_id) VALUES($1,\'JOURNAL\',$2,\'POST\',$3::jsonb,$4)', [ctx.tenantId, id, JSON.stringify(result.rows[0]), ctx.userId]);
    return this.journal(client, ctx.tenantId, id);
  }

  async reverseJournal(client: PoolClient, ctx: VerifiedTenantContext, id: string, reason: string) {
    const original = await client.query<{ book_id: string; organization_id: string; branch_id: string | null; period_id: string; entry_date: string; status: string; journal_number: string }>('SELECT book_id,organization_id,branch_id,period_id,entry_date,status,journal_number FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [ctx.tenantId, id]);
    if (!original.rows[0]) throw new NotFoundException('Journal not found');
    if (original.rows[0].status !== 'POSTED') throw new ConflictException('Only posted journals can be reversed');
    const lines = await client.query<{ account_id: string; party_type: string | null; party_id: string | null; description: string; debit: string; credit: string }>('SELECT account_id,party_type,party_id,description,debit::text,credit::text FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 ORDER BY line_number', [ctx.tenantId, id]);
    const reversed = await this.createJournal(client, ctx, { bookId: original.rows[0].book_id, organizationId: original.rows[0].organization_id, branchId: original.rows[0].branch_id, periodId: original.rows[0].period_id, entryDate: original.rows[0].entry_date, narration: `Reversal of ${original.rows[0].journal_number}: ${reason}`, sourceType: 'REVERSAL', sourceId: id, lines: lines.rows.map((line) => ({ accountId: line.account_id, partyType: line.party_type ?? undefined, partyId: line.party_id ?? undefined, description: line.description, debit: line.credit, credit: line.debit })) });
    await client.query('UPDATE sv_data.journal_entry SET status=\'REVERSED\',version=version+1 WHERE tenant_id=$1 AND id=$2', [ctx.tenantId, id]);
    return reversed;
  }

  async trialBalance(client: PoolClient, tenantId: string, bookId: string, periodId?: string) {
    return (await client.query(
      `SELECT a.id,a.code,a.name,a.classification,a.normal_balance,
              coalesce(sum(l.debit),0)::text AS debit,coalesce(sum(l.credit),0)::text AS credit,
              (coalesce(sum(l.debit),0)-coalesce(sum(l.credit),0))::text AS balance
       FROM sv_data.account a LEFT JOIN sv_data.journal_entry_line l ON l.tenant_id=a.tenant_id AND l.account_id=a.id
       LEFT JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id AND j.status IN ('POSTED','REVERSED')
       WHERE a.tenant_id=$1 AND a.book_id=$2 ${periodId ? 'AND j.period_id=$3' : ''}
       GROUP BY a.id ORDER BY a.code`, periodId ? [tenantId, bookId, periodId] : [tenantId, bookId]
    )).rows;
  }
}
