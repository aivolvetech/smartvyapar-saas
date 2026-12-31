import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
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
type AgingQueryRow = Record<string, string | number | null>;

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
  async assertBookScope(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    const book = await client.query<{ organization_id: string }>(
      'SELECT organization_id FROM sv_data.accounting_book WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, bookId]
    );
    if (!book.rows[0] || !ctx.allowedOrganizations.includes(book.rows[0].organization_id))
      throw new NotFoundException('Accounting book not found');
  }
  async assertJournalScope(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const journal = await client.query<{ book_id: string; branch_id: string | null }>(
      'SELECT book_id,branch_id FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, id]
    );
    if (!journal.rows[0]) throw new NotFoundException('Journal not found');
    await this.assertBookScope(client, ctx, journal.rows[0].book_id);
    if (journal.rows[0].branch_id && !ctx.allowedBranches.includes(journal.rows[0].branch_id))
      throw new NotFoundException('Journal not found');
  }
  async initialize(client: PoolClient, ctx: VerifiedTenantContext, organizationId: string) {
    if (!ctx.allowedOrganizations.includes(organizationId)) {
      throw new ConflictException('Organization is outside accounting scope');
    }
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM sv_data.accounting_book WHERE tenant_id=$1 AND organization_id=$2 LIMIT 1',
      [ctx.tenantId, organizationId]
    );
    if (existing.rows[0]) {
      await this.ensureStarterAccounts(client, ctx.tenantId, existing.rows[0].id);
      return this.bookSummary(client, ctx.tenantId, existing.rows[0].id);
    }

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
      ['2010', 'Goods Received Not Invoiced', 'LIABILITY', 'GRNI'],
      ['2100', 'Output GST', 'LIABILITY', 'TAX_OUTPUT'],
      ['3000', 'Owner Equity', 'EQUITY', 'EQUITY'],
      ['4000', 'Sales Revenue', 'INCOME', null],
      ['5000', 'Cost of Goods Sold', 'EXPENSE', null]
    ];
    for (const [code, name, classification, controlType] of accounts) {
      await client.query(
        `INSERT INTO sv_data.account(tenant_id,book_id,group_id,code,name,classification,normal_balance,control_type)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ctx.tenantId,
          bookId,
          groupIds.get(classification),
          code,
          name,
          classification,
          classification === 'ASSET' || classification === 'EXPENSE' ? 'DEBIT' : 'CREDIT',
          controlType
        ]
      );
    }
    await client.query(
      `INSERT INTO sv_data.accounting_period(tenant_id,book_id,financial_year_id,starts_on,ends_on)
       VALUES($1,$2,$3,$4,$5)`,
      [ctx.tenantId, bookId, fy.rows[0].id, fy.rows[0].starts_on, fy.rows[0].ends_on]
    );
    return this.bookSummary(client, ctx.tenantId, bookId);
  }

  private async ensureStarterAccounts(client: PoolClient, tenantId: string, bookId: string) {
    const liability = await client.query<{ id: string }>(
      "SELECT id FROM sv_data.account_group WHERE tenant_id=$1 AND book_id=$2 AND code='LIABILITY'",
      [tenantId, bookId]
    );
    if (!liability.rows[0]) return;
    await client.query(
      `INSERT INTO sv_data.account(tenant_id,book_id,group_id,code,name,classification,normal_balance,control_type) VALUES($1,$2,$3,'2010','Goods Received Not Invoiced','LIABILITY','CREDIT','GRNI') ON CONFLICT(tenant_id,book_id,code) DO NOTHING`,
      [tenantId, bookId, liability.rows[0].id]
    );
  }

  private async bookSummary(client: PoolClient, tenantId: string, bookId: string) {
    const [book, accounts, periods] = await Promise.all([
      client.query(
        'SELECT id,code,name,base_currency,organization_id FROM sv_data.accounting_book WHERE tenant_id=$1 AND id=$2',
        [tenantId, bookId]
      ),
      client.query(
        'SELECT id,code,name,classification,normal_balance,control_type,active FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 ORDER BY code',
        [tenantId, bookId]
      ),
      client.query(
        'SELECT id,starts_on,ends_on,status FROM sv_data.accounting_period WHERE tenant_id=$1 AND book_id=$2 ORDER BY starts_on DESC',
        [tenantId, bookId]
      )
    ]);
    return { book: book.rows[0] ?? null, accounts: accounts.rows, periods: periods.rows };
  }

  async accounts(client: PoolClient, tenantId: string, bookId: string) {
    return (
      await client.query(
        `SELECT id,code,name,classification,normal_balance,control_type,posting_allowed,active
       FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 ORDER BY code`,
        [tenantId, bookId]
      )
    ).rows;
  }

  async createAccount(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      bookId: string;
      groupId: string;
      code: string;
      name: string;
      classification: string;
      normalBalance: string;
      controlType?: string | null;
    }
  ) {
    if (input.controlType)
      throw new BadRequestException(
        'System control accounts cannot be created through account management'
      );
    const book = await client.query<{ organization_id: string }>(
      'SELECT organization_id FROM sv_data.accounting_book WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, input.bookId]
    );
    if (!book.rows[0] || !ctx.allowedOrganizations.includes(book.rows[0].organization_id)) {
      throw new ConflictException('Accounting book is outside organization scope');
    }
    const group = await client.query<{ book_id: string; classification: string }>(
      'SELECT book_id,classification FROM sv_data.account_group WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, input.groupId]
    );
    if (
      !group.rows[0] ||
      group.rows[0].book_id !== input.bookId ||
      group.rows[0].classification !== input.classification
    ) {
      throw new ConflictException(
        'Account group does not belong to the selected book and classification'
      );
    }
    const result = await client.query(
      `INSERT INTO sv_data.account(tenant_id,book_id,group_id,code,name,classification,normal_balance,control_type)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        ctx.tenantId,
        input.bookId,
        input.groupId,
        input.code.trim(),
        input.name.trim(),
        input.classification,
        input.normalBalance,
        input.controlType ?? null
      ]
    );
    return result.rows[0];
  }

  async createJournal(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      bookId: string;
      organizationId: string;
      branchId?: string | null;
      periodId: string;
      entryDate: string;
      narration?: string;
      sourceType?: string;
      sourceId?: string;
      sourceEventId?: string;
      reversalOfId?: string;
      lines: JournalLineInput[];
    }
  ) {
    assertBalanced(input.lines);
    if (!ctx.allowedOrganizations.includes(input.organizationId))
      throw new ConflictException('Organization is outside accounting scope');
    const book = await client.query<{ organization_id: string }>(
      'SELECT organization_id FROM sv_data.accounting_book WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, input.bookId]
    );
    if (!book.rows[0] || book.rows[0].organization_id !== input.organizationId) {
      throw new ConflictException('Accounting book does not belong to the organization');
    }
    if (input.branchId) {
      const branch = await client.query<{ organization_id: string }>(
        'SELECT organization_id FROM sv_data.branch WHERE tenant_id=$1 AND id=$2',
        [ctx.tenantId, input.branchId]
      );
      if (
        !branch.rows[0] ||
        branch.rows[0].organization_id !== input.organizationId ||
        !ctx.allowedBranches.includes(input.branchId)
      ) {
        throw new ConflictException('Branch is outside accounting scope');
      }
    }
    const period = await client.query<{ status: string }>(
      'SELECT status FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$2 AND book_id=$3 AND $4::date BETWEEN starts_on AND ends_on FOR SHARE',
      [ctx.tenantId, input.periodId, input.bookId, input.entryDate]
    );
    if (!period.rows[0]) throw new NotFoundException('Accounting period not found');
    if (period.rows[0].status !== 'OPEN')
      throw new ConflictException('Accounting period is closed');
    const accounts = await client.query<{
      id: string;
      posting_allowed: boolean;
      control_type: string | null;
    }>(
      'SELECT id,posting_allowed,control_type FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 AND id=ANY($3::uuid[])',
      [ctx.tenantId, input.bookId, input.lines.map((line) => line.accountId)]
    );
    if (
      accounts.rows.length !== new Set(input.lines.map((line) => line.accountId)).size ||
      accounts.rows.some((account) => !account.posting_allowed)
    ) {
      throw new ConflictException(
        'Every journal account must be a posting account in the selected book'
      );
    }
    if (!input.sourceType && accounts.rows.some((account) => account.control_type)) {
      throw new ConflictException('Control accounts require a verified source event or voucher');
    }
    const number = `JV-${input.entryDate.replaceAll('-', '')}-${Date.now().toString(36).toUpperCase()}`;
    const journal = await client.query<{ id: string }>(
      `INSERT INTO sv_data.journal_entry(tenant_id,book_id,organization_id,branch_id,period_id,journal_number,entry_date,currency,status,source_type,source_id,source_event_id,reversal_of_id,narration,owner_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,'INR','DRAFT',$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        ctx.tenantId,
        input.bookId,
        input.organizationId,
        input.branchId ?? null,
        input.periodId,
        number,
        input.entryDate,
        input.sourceType ?? null,
        input.sourceId ?? null,
        input.sourceEventId ?? null,
        input.reversalOfId ?? null,
        input.narration ?? '',
        ctx.userId
      ]
    );
    const journalId = journal.rows[0]?.id;
    if (!journalId) throw new BadRequestException('Unable to create journal');
    for (const [index, line] of input.lines.entries()) {
      const d = money(line.debit);
      const c = money(line.credit);
      await client.query(
        `INSERT INTO sv_data.journal_entry_line(tenant_id,journal_id,line_number,account_id,party_type,party_id,description,debit,credit)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          ctx.tenantId,
          journalId,
          index + 1,
          line.accountId,
          line.partyType ?? null,
          line.partyId ?? null,
          line.description ?? '',
          formatScaledDecimal(d, 4, 4),
          formatScaledDecimal(c, 4, 4)
        ]
      );
    }
    return this.journal(client, ctx.tenantId, journalId);
  }

  async journal(client: PoolClient, tenantId: string, id: string) {
    const journal = await client.query(
      'SELECT * FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2',
      [tenantId, id]
    );
    if (!journal.rows[0]) throw new NotFoundException('Journal not found');
    const lines = await client.query(
      'SELECT * FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 ORDER BY line_number',
      [tenantId, id]
    );
    return { ...journal.rows[0], lines: lines.rows };
  }

  async listJournals(client: PoolClient, ctx: VerifiedTenantContext, bookId: string, limit = 100) {
    return (
      await client.query(
        `SELECT j.id,j.journal_number,j.entry_date,j.status,j.narration,j.source_type,j.posted_at,
              coalesce(sum(l.debit),0)::text AS total_debit, coalesce(sum(l.credit),0)::text AS total_credit
       FROM sv_data.journal_entry j LEFT JOIN sv_data.journal_entry_line l ON l.tenant_id=j.tenant_id AND l.journal_id=j.id
       WHERE j.tenant_id=$1 AND j.book_id=$2
         AND (j.branch_id IS NULL OR j.branch_id = ANY($3::uuid[]))
       GROUP BY j.id ORDER BY j.entry_date DESC,j.created_at DESC LIMIT $4`,
        [ctx.tenantId, bookId, ctx.allowedBranches, Math.min(limit, 500)]
      )
    ).rows;
  }

  async postJournal(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    fromVoucher = false
  ) {
    await this.assertJournalScope(client, ctx, id);
    const current = await client.query<{
      status: string;
      period_id: string;
      source_type: string | null;
    }>(
      'SELECT status,period_id,source_type FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    );
    if (!current.rows[0]) throw new NotFoundException('Journal not found');
    if (current.rows[0].source_type === 'VOUCHER' && !fromVoucher)
      throw new ConflictException(
        'Voucher journals must be posted through the approved voucher workflow'
      );
    if (!['DRAFT', 'APPROVED'].includes(current.rows[0].status))
      throw new ConflictException('Only draft or approved journals can be posted');
    const period = await client.query<{ status: string }>(
      'SELECT status FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, current.rows[0].period_id]
    );
    if (period.rows[0]?.status !== 'OPEN')
      throw new ConflictException('Accounting period is closed');
    const result = await client.query(
      "UPDATE sv_data.journal_entry SET status='POSTED',posted_at=now(),posted_by=$3,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,status,posted_at",
      [ctx.tenantId, id, ctx.userId]
    );
    await client.query(
      "INSERT INTO sv_data.accounting_audit_history(tenant_id,entity_type,entity_id,action,after_json,actor_user_id) VALUES($1,'JOURNAL',$2,'POST',$3::jsonb,$4)",
      [ctx.tenantId, id, JSON.stringify(result.rows[0]), ctx.userId]
    );
    return this.journal(client, ctx.tenantId, id);
  }

  async reverseJournal(client: PoolClient, ctx: VerifiedTenantContext, id: string, reason: string) {
    await this.assertJournalScope(client, ctx, id);
    const original = await client.query<{
      book_id: string;
      organization_id: string;
      branch_id: string | null;
      period_id: string;
      entry_date: string;
      status: string;
      journal_number: string;
    }>(
      'SELECT book_id,organization_id,branch_id,period_id,entry_date::text,status,journal_number FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    );
    if (!original.rows[0]) throw new NotFoundException('Journal not found');
    if (original.rows[0].status !== 'POSTED')
      throw new ConflictException('Only posted journals can be reversed');
    const existing = await client.query(
      'SELECT id FROM sv_data.journal_entry WHERE tenant_id=$1 AND reversal_of_id=$2 FOR UPDATE',
      [ctx.tenantId, id]
    );
    if (existing.rows[0]) throw new ConflictException('Journal has already been reversed');
    const lines = await client.query<{
      account_id: string;
      party_type: string | null;
      party_id: string | null;
      description: string;
      debit: string;
      credit: string;
    }>(
      'SELECT account_id,party_type,party_id,description,debit::text,credit::text FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 ORDER BY line_number',
      [ctx.tenantId, id]
    );
    const reversed = await this.createJournal(client, ctx, {
      bookId: original.rows[0].book_id,
      organizationId: original.rows[0].organization_id,
      branchId: original.rows[0].branch_id,
      periodId: original.rows[0].period_id,
      entryDate: original.rows[0].entry_date,
      narration: `Reversal of ${original.rows[0].journal_number}: ${reason}`,
      sourceType: 'REVERSAL',
      sourceId: id,
      reversalOfId: id,
      lines: lines.rows.map((line) => ({
        accountId: line.account_id,
        partyType: line.party_type ?? undefined,
        partyId: line.party_id ?? undefined,
        description: line.description,
        debit: line.credit,
        credit: line.debit
      }))
    });
    await client.query(
      "UPDATE sv_data.journal_entry SET status='APPROVED' WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, reversed.id]
    );
    await this.postJournal(client, ctx, reversed.id, true);
    await client.query(
      "UPDATE sv_data.journal_entry SET status='REVERSED',version=version+1 WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, id]
    );
    return this.journal(client, ctx.tenantId, reversed.id);
  }

  async trialBalance(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    periodId?: string
  ) {
    return (
      await client.query(
        `SELECT a.id,a.code,a.name,a.classification,a.normal_balance,
              coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.debit ELSE 0 END),0)::text AS debit,
              coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.credit ELSE 0 END),0)::text AS credit,
              (coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.debit ELSE 0 END),0)-coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.credit ELSE 0 END),0))::text AS balance
       FROM sv_data.account a LEFT JOIN sv_data.journal_entry_line l ON l.tenant_id=a.tenant_id AND l.account_id=a.id
       LEFT JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id AND j.status IN ('POSTED','REVERSED')
         AND (j.branch_id IS NULL OR j.branch_id = ANY($3::uuid[]))
       WHERE a.tenant_id=$1 AND a.book_id=$2 AND ($4::uuid IS NULL OR j.period_id=$4)
       GROUP BY a.id ORDER BY a.code`,
        [ctx.tenantId, bookId, ctx.allowedBranches, periodId ?? null]
      )
    ).rows;
  }

  async profitAndLoss(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    periodId?: string
  ) {
    return (await this.trialBalance(client, ctx, bookId, periodId)).filter((row) =>
      ['INCOME', 'EXPENSE'].includes(row.classification)
    );
  }

  async balanceSheet(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    periodId?: string
  ) {
    const rows = (
      await client.query<{
        id: string;
        code: string;
        name: string;
        classification: string;
        debit: string;
        credit: string;
        balance: string;
      }>(
        `SELECT a.id,a.code,a.name,a.classification,
              coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.debit ELSE 0 END),0)::text AS debit,
              coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.credit ELSE 0 END),0)::text AS credit,
              (coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.debit ELSE 0 END),0)-coalesce(sum(CASE WHEN j.id IS NOT NULL THEN l.credit ELSE 0 END),0))::text AS balance
       FROM sv_data.account a
       LEFT JOIN sv_data.journal_entry_line l ON l.tenant_id=a.tenant_id AND l.account_id=a.id
       LEFT JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
          AND j.status IN ('POSTED','REVERSED')
          AND (j.branch_id IS NULL OR j.branch_id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR j.entry_date <= (SELECT ends_on FROM sv_data.accounting_period WHERE tenant_id=$1 AND id=$4 AND book_id=$2))
       WHERE a.tenant_id=$1 AND a.book_id=$2
       GROUP BY a.id ORDER BY a.code`,
        [ctx.tenantId, bookId, ctx.allowedBranches, periodId ?? null]
      )
    ).rows;
    const profit = rows
      .filter((row) => ['INCOME', 'EXPENSE'].includes(row.classification))
      .reduce((sum, row) => sum + money(row.balance), 0n);
    return [
      ...rows.filter((row) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(row.classification)),
      {
        id: 'current-profit',
        code: 'CURRENT_PROFIT',
        name: 'Accumulated profit or loss',
        classification: 'EQUITY',
        debit: '0.0000',
        credit: '0.0000',
        balance: formatScaledDecimal(profit, 4, 4)
      }
    ];
  }

  async ledger(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    partyType: 'CUSTOMER' | 'SUPPLIER',
    partyId: string
  ) {
    return (
      await client.query(
        `SELECT j.id,j.journal_number,j.entry_date,j.status,l.account_id,a.code AS account_code,
              l.description,l.debit::text,l.credit::text,l.party_type,l.party_id
       FROM sv_data.journal_entry_line l
       JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id AND j.status IN ('POSTED','REVERSED')
       JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
       WHERE l.tenant_id=$1 AND j.book_id=$2 AND (j.branch_id IS NULL OR j.branch_id = ANY($3::uuid[]))
         AND l.party_type=$4 AND l.party_id=$5
       ORDER BY j.entry_date,j.created_at,l.line_number`,
        [ctx.tenantId, bookId, ctx.allowedBranches, partyType, partyId]
      )
    ).rows;
  }

  async allocate(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    sourceId: string,
    targetId: string,
    amount: string,
    reason: string
  ) {
    const value = money(amount);
    if (value <= 0n || sourceId === targetId)
      throw new BadRequestException('Allocation amount and items are invalid');
    const ids = [sourceId, targetId].sort();
    const items = (
      await client.query<{
        id: string;
        book_id: string;
        organization_id: string;
        party_type: string;
        party_id: string;
        currency: string;
        original_amount: string;
        allocated_amount: string;
        status: string;
        debit: string;
        credit: string;
      }>(
        `SELECT i.id,i.book_id,i.organization_id,i.party_type,i.party_id,i.currency,i.original_amount::text,i.allocated_amount::text,i.status,l.debit::text,l.credit::text
       FROM sv_data.accounting_open_item i JOIN sv_data.journal_entry_line l ON l.tenant_id=i.tenant_id AND l.id=i.journal_line_id
       JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
       WHERE i.tenant_id=$1 AND i.id=ANY($2::uuid[])
         AND (j.branch_id IS NULL OR j.branch_id = ANY($3::uuid[]))
       ORDER BY i.id FOR UPDATE OF i`,
        [ctx.tenantId, ids, ctx.allowedBranches]
      )
    ).rows;
    if (
      items.length !== 2 ||
      items[0]!.book_id !== items[1]!.book_id ||
      items[0]!.organization_id !== items[1]!.organization_id ||
      items[0]!.currency !== items[1]!.currency ||
      items[0]!.party_type !== items[1]!.party_type ||
      items[0]!.party_id !== items[1]!.party_id ||
      items.some((item) => item.status === 'REVERSED' || item.status === 'SETTLED') ||
      money(items[0]!.debit) > 0n === money(items[1]!.debit) > 0n
    ) {
      throw new ConflictException('Allocation requires two open items for the same party and book');
    }
    await this.assertBookScope(client, ctx, items[0]!.book_id);
    const source = items.find((item) => item.id === sourceId)!;
    const target = items.find((item) => item.id === targetId)!;
    const sourceRemaining = money(source.original_amount) - money(source.allocated_amount);
    const targetRemaining = money(target.original_amount) - money(target.allocated_amount);
    if (value > sourceRemaining || value > targetRemaining)
      throw new ConflictException('Allocation exceeds remaining open item balance');
    const allocation = await client.query<{ id: string }>(
      `INSERT INTO sv_data.accounting_allocation(tenant_id,book_id,source_open_item_id,target_open_item_id,amount,reason)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [ctx.tenantId, source.book_id, sourceId, targetId, formatScaledDecimal(value, 4, 4), reason]
    );
    await client.query(
      `UPDATE sv_data.accounting_open_item SET allocated_amount=allocated_amount+$3,status=CASE WHEN allocated_amount+$3>=original_amount THEN 'SETTLED' ELSE 'PARTIALLY_ALLOCATED' END WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, sourceId, formatScaledDecimal(value, 4, 4)]
    );
    await client.query(
      `UPDATE sv_data.accounting_open_item SET allocated_amount=allocated_amount+$3,status=CASE WHEN allocated_amount+$3>=original_amount THEN 'SETTLED' ELSE 'PARTIALLY_ALLOCATED' END WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, targetId, formatScaledDecimal(value, 4, 4)]
    );
    return allocation.rows[0];
  }

  async periodControl(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    periodId: string,
    action: 'SOFT_CLOSE' | 'HARD_CLOSE' | 'REOPEN',
    reason: string
  ) {
    const period = await client.query<{
      status: string;
      book_id: string;
      organization_id: string;
      starts_on: string;
      ends_on: string;
    }>(
      'SELECT p.status,p.book_id,b.organization_id,p.starts_on::text,p.ends_on::text FROM sv_data.accounting_period p JOIN sv_data.accounting_book b ON b.tenant_id=p.tenant_id AND b.id=p.book_id WHERE p.tenant_id=$1 AND p.id=$2 FOR UPDATE OF p',
      [ctx.tenantId, periodId]
    );
    if (!period.rows[0]) throw new NotFoundException('Accounting period not found');
    await this.assertBookScope(client, ctx, period.rows[0].book_id);
    if (action === 'SOFT_CLOSE' && period.rows[0].status !== 'OPEN')
      throw new ConflictException('Only open periods can be soft-closed');
    if (action === 'HARD_CLOSE' && period.rows[0].status !== 'SOFT_CLOSED')
      throw new ConflictException('Soft-close the period before hard-close');
    if (action === 'REOPEN' && period.rows[0].status === 'OPEN')
      throw new ConflictException('Period is already open');
    if (action !== 'REOPEN') {
      const unresolved = await client.query<{ count: string }>(
        `SELECT count(*)::text FROM sv_data.accounting_event_processing p
         JOIN sv_data.accounting_book b ON b.tenant_id=p.tenant_id AND b.organization_id=p.organization_id
         WHERE p.tenant_id=$1 AND b.id=$2 AND p.status='FAILED'`,
        [ctx.tenantId, period.rows[0].book_id]
      );
      if (BigInt(unresolved.rows[0]?.count ?? '0') > 0n)
        throw new ConflictException('Resolve failed accounting events before closing the period');
      const pending = await client.query<{ count: string }>(
        `SELECT count(*)::text FROM (
        SELECT e.id,e.tenant_id,'SALES'::text source FROM sv_data.customer_receivable_event e JOIN sv_data.sales_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
        WHERE e.tenant_id=$1 AND d.organization_id=$2 AND d.document_date BETWEEN $3::date AND $4::date
        UNION ALL
        SELECT e.id,e.tenant_id,'PURCHASE'::text source FROM sv_data.supplier_payable_event e JOIN sv_data.purchase_document d ON d.tenant_id=e.tenant_id AND d.id=e.document_id
        WHERE e.tenant_id=$1 AND d.organization_id=$2 AND d.document_date BETWEEN $3::date AND $4::date
      ) events WHERE NOT EXISTS (SELECT 1 FROM sv_data.accounting_event_processing p WHERE p.tenant_id=events.tenant_id AND p.source_event_id=events.id AND p.event_source=events.source AND p.status IN ('PROCESSED','SKIPPED'))`,
        [
          ctx.tenantId,
          period.rows[0].organization_id,
          period.rows[0].starts_on,
          period.rows[0].ends_on
        ]
      );
      if (BigInt(pending.rows[0]?.count ?? '0') > 0n)
        throw new ConflictException('Process all commercial events before closing the period');
      const unmatched = await client.query<{ count: string }>(
        `SELECT count(*)::text FROM sv_data.bank_statement_transaction t
        JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id
        WHERE t.tenant_id=$1 AND b.book_id=$2 AND t.transaction_date BETWEEN $3::date AND $4::date
          AND t.status NOT IN ('RECONCILED','REVERSED') AND t.debit+t.credit>0`,
        [ctx.tenantId, period.rows[0].book_id, period.rows[0].starts_on, period.rows[0].ends_on]
      );
      if (BigInt(unmatched.rows[0]?.count ?? '0') > 0n)
        throw new ConflictException(
          'Reconcile bank statement differences before closing the period'
        );
    }
    const status =
      action === 'SOFT_CLOSE' ? 'SOFT_CLOSED' : action === 'HARD_CLOSE' ? 'HARD_CLOSED' : 'OPEN';
    await client.query(
      "UPDATE sv_data.accounting_period SET status=$3::text,closed_at=CASE WHEN $3::text='OPEN' THEN NULL ELSE now() END,closed_by=CASE WHEN $3::text='OPEN' THEN NULL::uuid ELSE $4::uuid END WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, periodId, status, ctx.userId]
    );
    await client.query(
      'INSERT INTO sv_data.accounting_period_close(tenant_id,period_id,action,reason,actor_user_id) VALUES($1,$2,$3,$4,$5)',
      [ctx.tenantId, periodId, action, reason, ctx.userId]
    );
    return { periodId, status };
  }

  private validateVoucherAccounts(
    input: { voucherType: string; partyType?: string; partyId?: string; lines: JournalLineInput[] },
    accounts: Array<{ id: string; control_type: string | null }>
  ) {
    const controls = new Set(
      accounts
        .map((account) => account.control_type)
        .filter((control): control is string => Boolean(control))
    );
    const controlByAccount = new Map(accounts.map((account) => [account.id, account.control_type]));
    const hasDirection = (control: string, side: 'debit' | 'credit') =>
      input.lines.some((line) => {
        if (controlByAccount.get(line.accountId) !== control) return false;
        return money(line[side]) > 0n;
      });
    const hasCashOrBankDirection = (side: 'debit' | 'credit') =>
      input.lines.some((line) => {
        const control = controlByAccount.get(line.accountId);
        return (control === 'CASH' || control === 'BANK') && money(line[side]) > 0n;
      });
    const has = (control: string) => controls.has(control);
    if (input.voucherType === 'PAYMENT' && (!has('AP') || (!has('CASH') && !has('BANK'))))
      throw new ConflictException(
        'Payment voucher requires supplier payable and cash or bank control accounts'
      );
    if (
      input.voucherType === 'PAYMENT' &&
      (!hasDirection('AP', 'debit') ||
        !hasCashOrBankDirection('credit') ||
        hasDirection('AP', 'credit') ||
        hasCashOrBankDirection('debit'))
    )
      throw new ConflictException('Payment voucher must debit AP and credit Cash or Bank');
    if (input.voucherType === 'RECEIPT' && (!has('AR') || (!has('CASH') && !has('BANK'))))
      throw new ConflictException(
        'Receipt voucher requires customer receivable and cash or bank control accounts'
      );
    if (
      input.voucherType === 'RECEIPT' &&
      (!hasDirection('AR', 'credit') ||
        !hasCashOrBankDirection('debit') ||
        hasDirection('AR', 'debit') ||
        hasCashOrBankDirection('credit'))
    )
      throw new ConflictException('Receipt voucher must debit Cash or Bank and credit AR');
    if (
      input.voucherType === 'CONTRA' &&
      [...controls].some((control) => !['CASH', 'BANK'].includes(control))
    )
      throw new ConflictException('Contra voucher may use only cash and bank control accounts');
    if (
      input.voucherType === 'EXPENSE' &&
      [...controls].some((control) =>
        ['AR', 'AP', 'GRNI', 'INVENTORY', 'TAX_OUTPUT'].includes(control)
      )
    )
      throw new ConflictException(
        'Expense voucher cannot post receivable, payable, GRNI or inventory control accounts'
      );
    if (input.voucherType === 'PAYMENT' && input.partyType !== 'SUPPLIER')
      throw new ConflictException('Payment voucher requires a supplier party');
    if (input.voucherType === 'RECEIPT' && input.partyType !== 'CUSTOMER')
      throw new ConflictException('Receipt voucher requires a customer party');
    if (['PAYMENT', 'RECEIPT'].includes(input.voucherType) && !input.partyId)
      throw new ConflictException('Settlement vouchers require a party');
  }

  async createVoucher(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      bookId: string;
      organizationId: string;
      branchId?: string | null;
      periodId: string;
      voucherType: 'PAYMENT' | 'RECEIPT' | 'CONTRA' | 'JOURNAL' | 'EXPENSE' | 'OPENING_BALANCE';
      voucherDate: string;
      dueDate?: string;
      partyType?: string;
      partyId?: string;
      paymentMethod?: string;
      referenceNumber?: string;
      narration?: string;
      lines: JournalLineInput[];
    }
  ) {
    assertBalanced(input.lines);
    const accounts = (
      await client.query<{ id: string; control_type: string | null }>(
        'SELECT id,control_type FROM sv_data.account WHERE tenant_id=$1 AND book_id=$2 AND id=ANY($3::uuid[]) AND active',
        [ctx.tenantId, input.bookId, input.lines.map((line) => line.accountId)]
      )
    ).rows;
    if (accounts.length !== new Set(input.lines.map((line) => line.accountId)).size)
      throw new ConflictException('Voucher account is outside the selected book');
    this.validateVoucherAccounts(input, accounts);
    const number = `V-${input.voucherDate.replaceAll('-', '')}-${Date.now().toString(36).toUpperCase()}`;
    const voucher = await client.query<{ id: string }>(
      `INSERT INTO sv_data.accounting_voucher(tenant_id,book_id,organization_id,branch_id,voucher_type,voucher_number,voucher_date,party_type,party_id,payment_method,reference_number,narration,owner_user_id,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'PENDING_APPROVAL') RETURNING id`,
      [
        ctx.tenantId,
        input.bookId,
        input.organizationId,
        input.branchId ?? null,
        input.voucherType,
        number,
        input.voucherDate,
        input.partyType ?? null,
        input.partyId ?? null,
        input.paymentMethod ?? null,
        input.referenceNumber ?? null,
        input.narration ?? '',
        ctx.userId
      ]
    );
    const voucherId = voucher.rows[0]?.id;
    if (!voucherId) throw new BadRequestException('Unable to create voucher');
    const journal = await this.createJournal(client, ctx, {
      bookId: input.bookId,
      organizationId: input.organizationId,
      branchId: input.branchId,
      periodId: input.periodId,
      entryDate: input.voucherDate,
      narration: input.narration ?? input.voucherType,
      sourceType: 'VOUCHER',
      sourceId: voucherId,
      lines: input.lines
    });
    await client.query(
      `UPDATE sv_data.journal_entry SET status='PENDING_APPROVAL' WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, journal.id]
    );
    for (const [index, line] of input.lines.entries()) {
      await client.query(
        `INSERT INTO sv_data.accounting_voucher_line(tenant_id,voucher_id,line_number,account_id,party_type,party_id,description,debit,credit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          ctx.tenantId,
          voucherId,
          index + 1,
          line.accountId,
          line.partyType ?? input.partyType ?? null,
          line.partyId ?? input.partyId ?? null,
          line.description ?? '',
          line.debit ?? '0',
          line.credit ?? '0'
        ]
      );
    }
    await client.query(
      'UPDATE sv_data.accounting_voucher SET journal_id=$3 WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, voucherId, journal.id]
    );
    return { voucherId, journalId: journal.id, status: 'PENDING_APPROVAL' };
  }

  async approveVoucher(client: PoolClient, ctx: VerifiedTenantContext, voucherId: string) {
    const voucher = await client.query<{
      owner_user_id: string;
      journal_id: string | null;
      status: string;
    }>(
      'SELECT owner_user_id,journal_id,status FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, voucherId]
    );
    if (!voucher.rows[0] || !voucher.rows[0].journal_id)
      throw new NotFoundException('Voucher not found');
    await this.assertJournalScope(client, ctx, voucher.rows[0].journal_id);
    if (voucher.rows[0].owner_user_id === ctx.userId)
      throw new ConflictException('Voucher creator cannot approve the same voucher');
    if (voucher.rows[0].status !== 'PENDING_APPROVAL')
      throw new ConflictException('Only pending vouchers can be approved');
    await client.query(
      `UPDATE sv_data.accounting_voucher SET status='APPROVED' WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, voucherId]
    );
    await client.query(
      `UPDATE sv_data.journal_entry SET status='APPROVED' WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, voucher.rows[0].journal_id]
    );
    return { voucherId, journalId: voucher.rows[0].journal_id, status: 'APPROVED' };
  }

  async postVoucher(client: PoolClient, ctx: VerifiedTenantContext, voucherId: string) {
    const voucher = await client.query<{
      owner_user_id: string;
      journal_id: string | null;
      status: string;
      voucher_type: string;
      voucher_date: string;
    }>(
      'SELECT owner_user_id,journal_id,status,voucher_type,voucher_date::text FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, voucherId]
    );
    if (!voucher.rows[0] || !voucher.rows[0].journal_id)
      throw new NotFoundException('Voucher not found');
    await this.assertJournalScope(client, ctx, voucher.rows[0].journal_id);
    if (voucher.rows[0].owner_user_id === ctx.userId)
      throw new ConflictException('Voucher creator cannot post the same voucher');
    if (voucher.rows[0].status !== 'APPROVED')
      throw new ConflictException('Voucher approval is required before posting');
    const journal = await this.postJournal(client, ctx, voucher.rows[0].journal_id, true);
    await client.query(
      `UPDATE sv_data.accounting_voucher SET status='POSTED' WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, voucherId]
    );
    if (['PAYMENT', 'RECEIPT'].includes(voucher.rows[0].voucher_type)) {
      const lines = (
        await client.query<{
          line_number: number;
          account_id: string;
          party_type: string | null;
          party_id: string | null;
          debit: string;
          credit: string;
        }>(
          'SELECT line_number,account_id,party_type,party_id,debit::text,credit::text FROM sv_data.accounting_voucher_line WHERE tenant_id=$1 AND voucher_id=$2 ORDER BY line_number',
          [ctx.tenantId, voucherId]
        )
      ).rows;
      for (const line of lines) {
        const account = (
          await client.query<{ control_type: string | null }>(
            'SELECT control_type FROM sv_data.account WHERE tenant_id=$1 AND id=$2',
            [ctx.tenantId, line.account_id]
          )
        ).rows[0];
        const partyType =
          account?.control_type === 'AR'
            ? 'CUSTOMER'
            : account?.control_type === 'AP'
              ? 'SUPPLIER'
              : null;
        const partyId = line.party_id;
        if (partyType && partyId) {
          const journalLine = (
            await client.query<{ id: string }>(
              'SELECT id FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 AND line_number=$3',
              [ctx.tenantId, voucher.rows[0].journal_id, line.line_number]
            )
          ).rows[0];
          const exists = await client.query(
            'SELECT 1 FROM sv_data.accounting_open_item WHERE tenant_id=$1 AND document_type=$2 AND document_id=$3 AND journal_line_id=$4',
            [ctx.tenantId, voucher.rows[0].voucher_type, voucherId, journalLine?.id]
          );
          if (journalLine && !exists.rows[0])
            await client.query(
              `INSERT INTO sv_data.accounting_open_item(tenant_id,book_id,organization_id,party_type,party_id,journal_line_id,document_type,document_id,original_amount,due_date,currency) SELECT $1,j.book_id,j.organization_id,$2,$3,$4,$5,$6,$7,$9,j.currency FROM sv_data.journal_entry j WHERE j.tenant_id=$1 AND j.id=$8`,
              [
                ctx.tenantId,
                partyType,
                partyId,
                journalLine.id,
                voucher.rows[0].voucher_type,
                voucherId,
                formatScaledDecimal(money(line.debit) + money(line.credit), 4, 4),
                voucher.rows[0].journal_id,
                voucher.rows[0].voucher_date
              ]
            );
        }
      }
    }
    return { voucherId, journalId: journal.id, status: 'POSTED' };
  }

  async reverseVoucher(client: PoolClient, ctx: VerifiedTenantContext, voucherId: string, reason: string) {
    const voucher = (await client.query<{ journal_id: string | null; status: string }>(
      'SELECT journal_id,status FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, voucherId]
    )).rows[0];
    if (!voucher?.journal_id) throw new NotFoundException('Voucher not found');
    if (voucher.status !== 'POSTED') throw new ConflictException('Only a posted voucher can be reversed');
    const reversal = await this.reverseJournal(client, ctx, voucher.journal_id, reason);
    await client.query(
      "UPDATE sv_data.accounting_voucher SET status='REVERSED' WHERE tenant_id=$1 AND id=$2",
      [ctx.tenantId, voucherId]
    );
    await client.query(
      `UPDATE sv_data.accounting_open_item SET status='REVERSED'
       WHERE tenant_id=$1 AND document_type IN ('RECEIPT','PAYMENT') AND document_id=$2
         AND status <> 'SETTLED'`,
      [ctx.tenantId, voucherId]
    );
    return { voucherId, journalId: voucher.journal_id, reversalJournalId: reversal.id, status: 'REVERSED' };
  }

  async listVouchers(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT v.id,v.book_id,v.organization_id,v.branch_id,v.voucher_type,v.voucher_number,v.voucher_date,v.party_type,v.party_id,v.payment_method,v.reference_number,v.narration,v.journal_id,v.status,v.owner_user_id FROM sv_data.accounting_voucher v WHERE v.tenant_id=$1 AND v.book_id=$2 AND (v.branch_id IS NULL OR v.branch_id=ANY($3::uuid[])) ORDER BY v.voucher_date DESC,v.created_at DESC LIMIT 500`,
        [ctx.tenantId, bookId, ctx.allowedBranches]
      )
    ).rows;
  }

  async voucher(client: PoolClient, ctx: VerifiedTenantContext, id: string) {
    const row = (
      await client.query(`SELECT * FROM sv_data.accounting_voucher WHERE tenant_id=$1 AND id=$2`, [
        ctx.tenantId,
        id
      ])
    ).rows[0];
    if (!row) throw new NotFoundException('Voucher not found');
    await this.assertJournalScope(client, ctx, row.journal_id);
    const lines = (
      await client.query(
        `SELECT * FROM sv_data.accounting_voucher_line WHERE tenant_id=$1 AND voucher_id=$2 ORDER BY line_number`,
        [ctx.tenantId, id]
      )
    ).rows;
    return { ...row, lines };
  }

  async listOpenItems(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    partyType?: 'CUSTOMER' | 'SUPPLIER'
  ) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT i.*,j.branch_id,j.entry_date::text AS transaction_date,l.debit::text,l.credit::text FROM sv_data.accounting_open_item i JOIN sv_data.journal_entry_line l ON l.tenant_id=i.tenant_id AND l.id=i.journal_line_id JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id WHERE i.tenant_id=$1 AND i.book_id=$2 AND ($4::text IS NULL OR i.party_type=$4) AND (j.branch_id IS NULL OR j.branch_id=ANY($3::uuid[])) ORDER BY j.entry_date DESC,i.id DESC`,
        [ctx.tenantId, bookId, ctx.allowedBranches, partyType ?? null]
      )
    ).rows;
  }

  async listAllocations(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT a.*,s.party_type,s.party_id,s.document_type source_document,t.document_type target_document,sj.branch_id source_branch_id,tj.branch_id target_branch_id FROM sv_data.accounting_allocation a JOIN sv_data.accounting_open_item s ON s.tenant_id=a.tenant_id AND s.id=a.source_open_item_id JOIN sv_data.accounting_open_item t ON t.tenant_id=a.tenant_id AND t.id=a.target_open_item_id JOIN sv_data.journal_entry_line sl ON sl.tenant_id=s.tenant_id AND sl.id=s.journal_line_id JOIN sv_data.journal_entry sj ON sj.tenant_id=sl.tenant_id AND sj.id=sl.journal_id JOIN sv_data.journal_entry_line tl ON tl.tenant_id=t.tenant_id AND tl.id=t.journal_line_id JOIN sv_data.journal_entry tj ON tj.tenant_id=tl.tenant_id AND tj.id=tl.journal_id WHERE a.tenant_id=$1 AND a.book_id=$2 AND (sj.branch_id IS NULL OR sj.branch_id=ANY($3::uuid[])) AND (tj.branch_id IS NULL OR tj.branch_id=ANY($3::uuid[])) ORDER BY a.created_at DESC`,
        [ctx.tenantId, bookId, ctx.allowedBranches]
      )
    ).rows;
  }

  async reverseAllocation(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    reason: string
  ) {
    const row = (
      await client.query<{
        source_open_item_id: string;
        target_open_item_id: string;
        amount: string;
        status: string;
        book_id: string;
        source_branch_id: string | null;
        target_branch_id: string | null;
      }>(
        'SELECT a.source_open_item_id,a.target_open_item_id,a.amount::text,a.status,a.book_id,sj.branch_id source_branch_id,tj.branch_id target_branch_id FROM sv_data.accounting_allocation a JOIN sv_data.accounting_open_item s ON s.tenant_id=a.tenant_id AND s.id=a.source_open_item_id JOIN sv_data.journal_entry_line sl ON sl.tenant_id=s.tenant_id AND sl.id=s.journal_line_id JOIN sv_data.journal_entry sj ON sj.tenant_id=sl.tenant_id AND sj.id=sl.journal_id JOIN sv_data.accounting_open_item t ON t.tenant_id=a.tenant_id AND t.id=a.target_open_item_id JOIN sv_data.journal_entry_line tl ON tl.tenant_id=t.tenant_id AND tl.id=t.journal_line_id JOIN sv_data.journal_entry tj ON tj.tenant_id=tl.tenant_id AND tj.id=tl.journal_id WHERE a.tenant_id=$1 AND a.id=$2 FOR UPDATE OF a',
        [ctx.tenantId, id]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Allocation not found');
    await this.assertBookScope(client, ctx, row.book_id);
    if (
      (row.source_branch_id && !ctx.allowedBranches.includes(row.source_branch_id)) ||
      (row.target_branch_id && !ctx.allowedBranches.includes(row.target_branch_id))
    )
      throw new NotFoundException('Allocation not found');
    if (row.status !== 'POSTED')
      throw new ConflictException('Only posted allocations can be reversed');
    const amount = formatScaledDecimal(money(row.amount), 4, 4);
    await client.query(
      `UPDATE sv_data.accounting_allocation SET status='REVERSED',reversed_at=now(),reason=reason || $3 WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, id, `; Reversal: ${reason}`]
    );
    for (const itemId of [row.source_open_item_id, row.target_open_item_id])
      await client.query(
        `UPDATE sv_data.accounting_open_item SET allocated_amount=GREATEST(allocated_amount-$3,0),status=CASE WHEN allocated_amount-$3<=0 THEN 'OPEN' ELSE 'PARTIALLY_ALLOCATED' END WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, itemId, amount]
      );
    await client.query(
      "INSERT INTO sv_data.accounting_audit_history(tenant_id,entity_type,entity_id,action,before_json,after_json,actor_user_id) VALUES($1,'ALLOCATION',$2,'REVERSE',$3::jsonb,$4::jsonb,$5)",
      [
        ctx.tenantId,
        id,
        JSON.stringify({ status: 'POSTED', amount }),
        JSON.stringify({ status: 'REVERSED', reason }),
        ctx.userId
      ]
    );
    return { allocationId: id, status: 'REVERSED' };
  }

  async listPeriods(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT p.* FROM sv_data.accounting_period p WHERE p.tenant_id=$1 AND p.book_id=$2 ORDER BY p.starts_on DESC`,
        [ctx.tenantId, bookId]
      )
    ).rows;
  }

  async listEvents(client: PoolClient, ctx: VerifiedTenantContext, organizationId?: string) {
    const params: unknown[] = [ctx.tenantId, ctx.allowedOrganizations];
    const filter = organizationId ? ' AND p.organization_id=$3' : '';
    if (organizationId) params.push(organizationId);
    return (
      await client.query(
        `SELECT p.* FROM sv_data.accounting_event_processing p WHERE p.tenant_id=$1 AND p.organization_id=ANY($2::uuid[])${filter} ORDER BY p.last_attempt_at DESC NULLS LAST,p.created_at DESC LIMIT 500`,
        params
      )
    ).rows;
  }

  async listBankTransactions(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT t.*,b.bank_name,b.account_name,b.account_number_last4 FROM sv_data.bank_statement_transaction t JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id WHERE t.tenant_id=$1 AND b.book_id=$2 ORDER BY t.transaction_date DESC,t.id DESC LIMIT 1000`,
        [ctx.tenantId, bookId]
      )
    ).rows;
  }

  async cashBook(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    controlType: 'CASH' | 'BANK'
  ) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT j.id,j.journal_number,j.entry_date,j.narration,j.status,a.code,a.name,l.debit::text,l.credit::text FROM sv_data.journal_entry_line l JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id WHERE j.tenant_id=$1 AND j.book_id=$2 AND j.status IN ('POSTED','REVERSED') AND a.control_type=$3 AND (j.branch_id IS NULL OR j.branch_id=ANY($4::uuid[])) ORDER BY j.entry_date,j.created_at,l.line_number`,
        [ctx.tenantId, bookId, controlType, ctx.allowedBranches]
      )
    ).rows;
  }

  async aging(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    bookId: string,
    partyType: 'CUSTOMER' | 'SUPPLIER',
    asOf?: string
  ) {
    await this.assertBookScope(client, ctx, bookId);
    const cutoff = asOf ? `${asOf} 23:59:59.999` : null;
    const rows = (
      await client.query<AgingQueryRow>(
        `SELECT i.*,j.branch_id,j.entry_date::text AS transaction_date,l.debit::text,l.credit::text,coalesce(sum(a.amount) FILTER (WHERE a.created_at <= COALESCE($5::timestamptz,now()) AND (a.status='POSTED' OR (a.status='REVERSED' AND a.reversed_at > COALESCE($5::timestamptz,now())))),0)::text AS allocated_as_of FROM sv_data.accounting_open_item i JOIN sv_data.journal_entry_line l ON l.tenant_id=i.tenant_id AND l.id=i.journal_line_id JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id LEFT JOIN sv_data.accounting_allocation a ON a.tenant_id=i.tenant_id AND (a.target_open_item_id=i.id OR a.source_open_item_id=i.id) WHERE i.tenant_id=$1 AND i.book_id=$2 AND i.party_type=$3 AND (j.branch_id IS NULL OR j.branch_id=ANY($4::uuid[])) AND ($5::date IS NULL OR j.entry_date <= $5::date) GROUP BY i.id,j.branch_id,j.entry_date,l.debit,l.credit ORDER BY j.entry_date DESC`,
        [ctx.tenantId, bookId, partyType, ctx.allowedBranches, cutoff]
      )
    ).rows;
    const asOfDate = asOf ? new Date(`${asOf}T23:59:59Z`) : new Date();
    return rows
      .map((item) => {
        const outstanding = money(item.original_amount) - money(item.allocated_as_of);
        const due = item.due_date
          ? new Date(item.due_date)
          : new Date(String(item.transaction_date ?? asOf ?? new Date().toISOString()));
        const days = Math.max(0, Math.floor((asOfDate.getTime() - due.getTime()) / 86400000));
        const aging_bucket =
          days <= 0
            ? 'CURRENT'
            : days <= 30
              ? '1-30'
              : days <= 60
                ? '31-60'
                : days <= 90
                  ? '61-90'
                  : 'OVER_90';
        return {
          ...item,
          allocated_amount: formatScaledDecimal(money(item.allocated_as_of), 4, 4),
          outstanding_amount: formatScaledDecimal(outstanding, 4, 4),
          aging_bucket,
          days_overdue: days
        };
      })
      .filter((item) => money(item.outstanding_amount) > 0n);
  }

  async bankAccounts(client: PoolClient, tenantId: string, bookId: string) {
    return (
      await client.query(
        `SELECT id,book_id,organization_id,account_id,bank_name,account_name,account_number_last4,ifsc_masked,active FROM sv_data.bank_account WHERE tenant_id=$1 AND book_id=$2 ORDER BY bank_name,account_name`,
        [tenantId, bookId]
      )
    ).rows;
  }

  async createBankAccount(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      bookId: string;
      organizationId: string;
      accountId: string;
      bankName: string;
      accountName: string;
      accountNumberCiphertext: string;
      accountNumberLast4: string;
      ifscMasked?: string;
    }
  ) {
    if (!ctx.allowedOrganizations.includes(input.organizationId))
      throw new ConflictException('Organization is outside banking scope');
    const account = await client.query<{ organization_id: string }>(
      `SELECT b.organization_id FROM sv_data.accounting_book b JOIN sv_data.account a ON a.tenant_id=b.tenant_id AND a.book_id=b.id WHERE b.tenant_id=$1 AND b.id=$2 AND a.id=$3 AND a.control_type='BANK' AND a.active`,
      [ctx.tenantId, input.bookId, input.accountId]
    );
    if (!account.rows[0] || account.rows[0].organization_id !== input.organizationId)
      throw new ConflictException('Bank control account is outside book scope');
    return (
      await client.query(
        `INSERT INTO sv_data.bank_account(tenant_id,book_id,organization_id,account_id,bank_name,account_name,account_number_ciphertext,account_number_last4,ifsc_masked) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,bank_name,account_name,account_number_last4,ifsc_masked,active`,
        [
          ctx.tenantId,
          input.bookId,
          input.organizationId,
          input.accountId,
          input.bankName,
          input.accountName,
          input.accountNumberCiphertext,
          input.accountNumberLast4,
          input.ifscMasked ?? null
        ]
      )
    ).rows[0];
  }

  async importBankStatement(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      bankAccountId: string;
      fileHash?: string;
      periodStart?: string;
      periodEnd?: string;
      openingBalance?: string;
      closingBalance?: string;
      transactions: Array<{
        transactionDate: string;
        valueDate?: string;
        debit?: string;
        credit?: string;
        reference?: string;
        description?: string;
        balance?: string;
      }>;
    }
  ) {
    const bank = await client.query<{ id: string; book_id: string }>(
      'SELECT id,book_id FROM sv_data.bank_account WHERE tenant_id=$1 AND id=$2 AND active',
      [ctx.tenantId, input.bankAccountId]
    );
    if (!bank.rows[0]) throw new NotFoundException('Bank account not found');
    await this.assertBookScope(client, ctx, bank.rows[0].book_id);
    const canonical = JSON.stringify({
      bankAccountId: input.bankAccountId,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodEnd ?? null,
      openingBalance: input.openingBalance ?? null,
      closingBalance: input.closingBalance ?? null,
      transactions: input.transactions.map((t) => ({
        transactionDate: t.transactionDate,
        valueDate: t.valueDate ?? null,
        debit: t.debit ?? '0',
        credit: t.credit ?? '0',
        reference: t.reference ?? '',
        description: t.description ?? '',
        balance: t.balance ?? null
      }))
    });
    const fileHash = createHash('sha256').update(canonical, 'utf8').digest('hex');
    let imported;
    try {
      imported = await client.query<{ id: string }>(
        `INSERT INTO sv_data.bank_statement_import(tenant_id,bank_account_id,file_hash,period_start,period_end,opening_balance,closing_balance,row_count,imported_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [
          ctx.tenantId,
          input.bankAccountId,
          fileHash,
          input.periodStart ?? null,
          input.periodEnd ?? null,
          input.openingBalance ?? null,
          input.closingBalance ?? null,
          input.transactions.length,
          ctx.userId
        ]
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Duplicate bank statement import');
      throw error;
    }
    const importId = imported.rows[0]!.id;
    for (const transaction of input.transactions)
      await client.query(
        `INSERT INTO sv_data.bank_statement_transaction(tenant_id,import_id,bank_account_id,transaction_date,value_date,debit,credit,reference,description,balance) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          ctx.tenantId,
          importId,
          input.bankAccountId,
          transaction.transactionDate,
          transaction.valueDate ?? null,
          transaction.debit ?? '0',
          transaction.credit ?? '0',
          transaction.reference ?? '',
          transaction.description ?? '',
          transaction.balance ?? null
        ]
      );
    return { importId, rowCount: input.transactions.length };
  }

  async reconcileBank(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: { bankTransactionId: string; journalId: string; amount: string }
  ) {
    const amount = money(input.amount);
    if (amount <= 0n) throw new BadRequestException('Reconciliation amount must be positive');
    await this.assertJournalScope(client, ctx, input.journalId);
    const row = await client.query<{
      debit: string;
      credit: string;
      status: string;
      account_id: string;
      book_id: string;
      organization_id: string;
    }>(
      `SELECT t.debit::text,t.credit::text,t.status,b.account_id,b.book_id,b.organization_id FROM sv_data.bank_statement_transaction t JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id WHERE t.tenant_id=$1 AND t.id=$2 AND b.active FOR UPDATE OF t`,
      [ctx.tenantId, input.bankTransactionId]
    );
    const journal = await client.query<{
      status: string;
      book_id: string;
      organization_id: string;
    }>(
      'SELECT status,book_id,organization_id FROM sv_data.journal_entry WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [ctx.tenantId, input.journalId]
    );
    if (
      !row.rows[0] ||
      !journal.rows[0] ||
      journal.rows[0].status !== 'POSTED' ||
      row.rows[0].book_id !== journal.rows[0].book_id ||
      row.rows[0].organization_id !== journal.rows[0].organization_id
    )
      throw new ConflictException(
        'Bank transaction and posted journal in the same book are required'
      );
    await this.assertBookScope(client, ctx, row.rows[0].book_id);
    if (row.rows[0].status === 'RECONCILED')
      throw new ConflictException('Bank transaction is already reconciled');
    const bankSide = money(row.rows[0].debit) > 0n ? 'credit' : 'debit';
    const gl = await client.query<{ value: string }>(
      `SELECT coalesce(sum(${bankSide}),0)::text AS value FROM sv_data.journal_entry_line WHERE tenant_id=$1 AND journal_id=$2 AND account_id=$3`,
      [ctx.tenantId, input.journalId, row.rows[0].account_id]
    );
    const prior = await client.query<{ bank_total: string; journal_total: string }>(
      `SELECT
       coalesce(sum(amount) FILTER (WHERE bank_transaction_id=$2),0)::text AS bank_total,
       coalesce(sum(amount) FILTER (WHERE journal_id=$3 AND bank_transaction_id IN (SELECT t.id FROM sv_data.bank_statement_transaction t JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id WHERE t.tenant_id=$1 AND b.account_id=$4)),0)::text AS journal_total
       FROM sv_data.bank_reconciliation WHERE tenant_id=$1 AND status='POSTED' AND (bank_transaction_id=$2 OR journal_id=$3)`,
      [ctx.tenantId, input.bankTransactionId, input.journalId, row.rows[0].account_id]
    );
    const available = money(row.rows[0].debit) + money(row.rows[0].credit);
    if (
      available === 0n ||
      amount + money(prior.rows[0]?.bank_total) > available ||
      amount + money(prior.rows[0]?.journal_total) > money(gl.rows[0]?.value)
    )
      throw new ConflictException('Reconciliation exceeds eligible bank or GL amount');
    const result = await client.query<{ id: string }>(
      `INSERT INTO sv_data.bank_reconciliation(tenant_id,bank_transaction_id,journal_id,amount,matched_by) VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [
        ctx.tenantId,
        input.bankTransactionId,
        input.journalId,
        formatScaledDecimal(amount, 4, 4),
        ctx.userId
      ]
    );
    if (amount + money(prior.rows[0]?.bank_total) === available)
      await client.query(
        `UPDATE sv_data.bank_statement_transaction SET status='RECONCILED' WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, input.bankTransactionId]
      );
    return result.rows[0];
  }

  async listBankReconciliations(client: PoolClient, ctx: VerifiedTenantContext, bookId: string) {
    await this.assertBookScope(client, ctx, bookId);
    return (
      await client.query(
        `SELECT r.*,t.transaction_date,t.reference,t.description,j.journal_number,b.account_name,b.account_number_last4 FROM sv_data.bank_reconciliation r JOIN sv_data.bank_statement_transaction t ON t.tenant_id=r.tenant_id AND t.id=r.bank_transaction_id JOIN sv_data.journal_entry j ON j.tenant_id=r.tenant_id AND j.id=r.journal_id JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id WHERE r.tenant_id=$1 AND b.book_id=$2 AND (j.branch_id IS NULL OR j.branch_id=ANY($3::uuid[])) ORDER BY r.created_at DESC`,
        [ctx.tenantId, bookId, ctx.allowedBranches]
      )
    ).rows;
  }

  async reverseBankReconciliation(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    reason: string
  ) {
    const row = (
      await client.query<{
        bank_transaction_id: string;
        journal_id: string;
        amount: string;
        status: string;
        book_id: string;
      }>(
        `SELECT r.bank_transaction_id,r.journal_id,r.amount::text,r.status,b.book_id FROM sv_data.bank_reconciliation r JOIN sv_data.bank_statement_transaction t ON t.tenant_id=r.tenant_id AND t.id=r.bank_transaction_id JOIN sv_data.bank_account b ON b.tenant_id=t.tenant_id AND b.id=t.bank_account_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE`,
        [ctx.tenantId, id]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Bank reconciliation not found');
    await this.assertJournalScope(client, ctx, row.journal_id);
    await this.assertBookScope(client, ctx, row.book_id);
    if (row.status !== 'POSTED')
      throw new ConflictException('Only posted reconciliations can be reversed');
    await client.query(
      `UPDATE sv_data.bank_reconciliation SET status='REVERSED' WHERE tenant_id=$1 AND id=$2`,
      [ctx.tenantId, id]
    );
    const remaining = await client.query<{ matched: string; total: string }>(
      `SELECT coalesce(sum(r.amount) FILTER (WHERE r.status='POSTED'),0)::text matched,(t.debit+t.credit)::text total FROM sv_data.bank_reconciliation r JOIN sv_data.bank_statement_transaction t ON t.tenant_id=r.tenant_id AND t.id=r.bank_transaction_id WHERE r.tenant_id=$1 AND t.id=$2 GROUP BY t.id,t.debit,t.credit`,
      [ctx.tenantId, row.bank_transaction_id]
    );
    if (!remaining.rows[0] || money(remaining.rows[0].matched) < money(remaining.rows[0].total))
      await client.query(
        `UPDATE sv_data.bank_statement_transaction SET status='UNRECONCILED' WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, row.bank_transaction_id]
      );
    await client.query(
      "INSERT INTO sv_data.accounting_audit_history(tenant_id,entity_type,entity_id,action,before_json,after_json,actor_user_id) VALUES($1,'BANK_RECONCILIATION',$2,'REVERSE',$3::jsonb,$4::jsonb,$5)",
      [
        ctx.tenantId,
        id,
        JSON.stringify({ status: 'POSTED', amount: row.amount }),
        JSON.stringify({ status: 'REVERSED', reason }),
        ctx.userId
      ]
    );
    return { reconciliationId: id, status: 'REVERSED' };
  }
}
