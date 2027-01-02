import { Body, Controller, Get, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { TenantAuthGuard, type RequestWithTenantIdentity } from '../common/tenant-auth.guard.js';
import {
  extractDeclaredChannel,
  verifyTenantContext,
  type VerifiedTenantContext
} from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { AccountingService } from './accounting.service.js';
import { FinancialEventProcessorService } from './financial-event-processor.service.js';

const journalLine = z.strictObject({
  accountId: uuidSchema,
  debit: z.string().optional(),
  credit: z.string().optional(),
  partyType: z.string().max(32).optional(),
  partyId: uuidSchema.optional(),
  description: z.string().max(500).optional()
});
const journalInput = z.strictObject({
  bookId: uuidSchema,
  organizationId: uuidSchema,
  branchId: uuidSchema.nullish(),
  periodId: uuidSchema,
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  narration: z.string().max(1000).optional(),
  lines: z.array(journalLine).min(2).max(200)
});
const voucherInput = z.strictObject({
  bookId: uuidSchema,
  organizationId: uuidSchema,
  branchId: uuidSchema.nullish(),
  periodId: uuidSchema,
  voucherType: z.enum(['PAYMENT', 'RECEIPT', 'CONTRA', 'JOURNAL', 'EXPENSE', 'OPENING_BALANCE']),
  voucherDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  partyType: z.string().max(32).optional(),
  partyId: uuidSchema.optional(),
  paymentMethod: z.string().max(32).optional(),
  referenceNumber: z.string().max(120).optional(),
  narration: z.string().max(1000).optional(),
  lines: z.array(journalLine).min(2).max(200)
});
const bankTransaction = z.strictObject({
  transactionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  valueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  debit: z.string().optional(),
  credit: z.string().optional(),
  reference: z.string().max(120).optional(),
  description: z.string().max(500).optional(),
  balance: z.string().optional()
});

@ApiTags('Accounting & Banking')
@ApiBearerAuth()
@UseGuards(TenantAuthGuard)
@Controller('v1/tenants/:tenantId/accounting')
export class AccountingController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(FinancialEventProcessorService)
    private readonly eventProcessor: FinancialEventProcessorService
  ) {}

  private async run<T>(
    request: Request,
    rawTenantId: string,
    permission: string,
    write: boolean,
    work: (client: PoolClient, ctx: VerifiedTenantContext) => Promise<T>,
    admin = false
  ): Promise<T> {
    const identity =
      (request as RequestWithTenantIdentity).svAuthIdentity ??
      (await this.auth.verifyRequest(request));
    const tenantId = validateInput(uuidSchema, rawTenantId);
    return this.db.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'accounting',
        moduleCode: 'accounting',
        requireModuleImplemented: true,
        requiredPermission: permission,
        write,
        admin,
        declaredChannel: extractDeclaredChannel(request)
      });
      return work(client, ctx);
    });
  }

  @Post('initialize')
  initialize(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ organizationId: uuidSchema }), raw);
    return this.run(req, tenantId, 'accounting.accounts.manage', true, (c, x) =>
      this.accounting.initialize(c, x, input.organizationId)
    );
  }

  @Get('accounts')
  accounts(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.read', false, async (c, x) => {
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.accounts(c, x.tenantId, bookId);
    });
  }

  @Post('accounts')
  createAccount(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({
        bookId: uuidSchema,
        groupId: uuidSchema,
        code: z.string().regex(/^[A-Z0-9_-]{2,32}$/),
        name: z.string().min(1).max(160),
        classification: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']),
        normalBalance: z.enum(['DEBIT', 'CREDIT']),
        controlType: z.string().max(32).nullish()
      }),
      raw
    );
    return this.run(req, tenantId, 'accounting.accounts.manage', true, (c, x) =>
      this.accounting.createAccount(c, x, input)
    );
  }

  @Get('journals')
  journals(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; limit?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const limit = Number(query.limit ?? 100);
    return this.run(req, tenantId, 'accounting.read', false, async (c, x) => {
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.listJournals(c, x, bookId, Number.isFinite(limit) ? limit : 100);
    });
  }

  @Get('journals/:id')
  journal(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(req, tenantId, 'accounting.read', false, async (c, x) => {
      const journalId = validateInput(uuidSchema, id);
      await this.accounting.assertJournalScope(c, x, journalId);
      return this.accounting.journal(c, x.tenantId, journalId);
    });
  }

  @Post('journals')
  createJournal(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(journalInput, raw);
    return this.run(req, tenantId, 'accounting.journal.create', true, (c, x) =>
      this.accounting.createJournal(c, x, input)
    );
  }

  @Post('journals/:id/post')
  postJournal(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(req, tenantId, 'accounting.journal.post', true, (c, x) =>
      this.accounting.postJournal(c, x, validateInput(uuidSchema, id))
    );
  }

  @Post('journals/:id/reverse')
  reverseJournal(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(z.strictObject({ reason: z.string().min(3).max(500) }), raw);
    return this.run(req, tenantId, 'accounting.journal.reverse', true, (c, x) =>
      this.accounting.reverseJournal(c, x, validateInput(uuidSchema, id), input.reason)
    );
  }

  @Get('reports/trial-balance')
  trialBalance(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; periodId?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const periodId = query.periodId ? validateInput(uuidSchema, query.periodId) : undefined;
    return this.run(req, tenantId, 'accounting.reports.read', false, async (c, x) => {
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.trialBalance(c, x, bookId, periodId);
    });
  }

  @Get('reports/profit-and-loss')
  profitAndLoss(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; periodId?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const periodId = query.periodId ? validateInput(uuidSchema, query.periodId) : undefined;
    return this.run(req, tenantId, 'accounting.reports.read', false, async (c, x) => {
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.profitAndLoss(c, x, bookId, periodId);
    });
  }

  @Get('reports/balance-sheet')
  balanceSheet(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; periodId?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const periodId = query.periodId ? validateInput(uuidSchema, query.periodId) : undefined;
    return this.run(req, tenantId, 'accounting.reports.read', false, async (c, x) => {
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.balanceSheet(c, x, bookId, periodId);
    });
  }

  @Get('ledgers/customer')
  customerLedger(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; partyId?: string }
  ) {
    return this.run(req, tenantId, 'accounting.ledger.read', false, async (c, x) => {
      const bookId = validateInput(uuidSchema, query.bookId ?? '');
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.ledger(
        c,
        x,
        bookId,
        'CUSTOMER',
        validateInput(uuidSchema, query.partyId ?? '')
      );
    });
  }

  @Get('ledgers/supplier')
  supplierLedger(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; partyId?: string }
  ) {
    return this.run(req, tenantId, 'accounting.ledger.read', false, async (c, x) => {
      const bookId = validateInput(uuidSchema, query.bookId ?? '');
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.ledger(
        c,
        x,
        bookId,
        'SUPPLIER',
        validateInput(uuidSchema, query.partyId ?? '')
      );
    });
  }

  @Post('allocations')
  allocate(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({
        sourceOpenItemId: uuidSchema,
        targetOpenItemId: uuidSchema,
        amount: z.string(),
        reason: z.string().min(3).max(500)
      }),
      raw
    );
    return this.run(req, tenantId, 'accounting.allocation.create', true, (c, x) =>
      this.accounting.allocate(
        c,
        x,
        input.sourceOpenItemId,
        input.targetOpenItemId,
        input.amount,
        input.reason
      )
    );
  }

  @Post('vouchers')
  voucher(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(voucherInput, raw);
    return this.run(req, tenantId, 'accounting.voucher.create', true, (c, x) =>
      this.accounting.createVoucher(c, x, input)
    );
  }

  @Post('vouchers/:id/approve')
  approveVoucher(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') id: string
  ) {
    return this.run(
      req,
      tenantId,
      'accounting.journal.approve',
      true,
      (c, x) => this.accounting.approveVoucher(c, x, validateInput(uuidSchema, id)),
      true
    );
  }

  @Post('vouchers/:id/post')
  postVoucher(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(
      req,
      tenantId,
      'accounting.voucher.post',
      true,
      (c, x) => this.accounting.postVoucher(c, x, validateInput(uuidSchema, id)),
      true
    );
  }

  @Get('vouchers')
  vouchers(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.read', false, (c, x) =>
      this.accounting.listVouchers(c, x, bookId)
    );
  }

  @Get('vouchers/:id')
  voucherDetail(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(req, tenantId, 'accounting.read', false, (c, x) =>
      this.accounting.voucher(c, x, validateInput(uuidSchema, id))
    );
  }

  @Get('open-items')
  openItems(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string,
    @Query('partyType') partyType?: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    const type = partyType === 'CUSTOMER' || partyType === 'SUPPLIER' ? partyType : undefined;
    return this.run(req, tenantId, 'accounting.ledger.read', false, (c, x) =>
      this.accounting.listOpenItems(c, x, bookId, type)
    );
  }

  @Get('allocations')
  allocations(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.ledger.read', false, (c, x) =>
      this.accounting.listAllocations(c, x, bookId)
    );
  }

  @Post('allocations/:id/reverse')
  reverseAllocation(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(z.strictObject({ reason: z.string().min(3).max(500) }), raw);
    return this.run(req, tenantId, 'accounting.allocation.create', true, (c, x) =>
      this.accounting.reverseAllocation(c, x, validateInput(uuidSchema, id), input.reason)
    );
  }

  @Post('periods/:id/actions')
  periodAction(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(
      z.strictObject({
        action: z.enum(['SOFT_CLOSE', 'HARD_CLOSE', 'REOPEN']),
        reason: z.string().min(3).max(500)
      }),
      raw
    );
    return this.run(req, tenantId, 'accounting.period.manage', true, (c, x) =>
      this.accounting.periodControl(c, x, validateInput(uuidSchema, id), input.action, input.reason)
    );
  }

  @Get('periods')
  periods(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.read', false, (c, x) =>
      this.accounting.listPeriods(c, x, bookId)
    );
  }

  @Get('events')
  events(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('organizationId') organizationId?: string
  ) {
    const org = organizationId ? validateInput(uuidSchema, organizationId) : undefined;
    return this.run(req, tenantId, 'accounting.read', false, (c, x) =>
      this.accounting.listEvents(c, x, org)
    );
  }

  @Get('banks')
  banks(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    return this.run(req, tenantId, 'accounting.bank.read', false, async (c, x) => {
      const bookId = validateInput(uuidSchema, rawBookId);
      await this.accounting.assertBookScope(c, x, bookId);
      return this.accounting.bankAccounts(c, x.tenantId, bookId);
    });
  }

  @Post('banks')
  createBank(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({
        bookId: uuidSchema,
        organizationId: uuidSchema,
        accountId: uuidSchema,
        bankName: z.string().min(1).max(160),
        accountName: z.string().min(1).max(160),
        accountNumberCiphertext: z.string().min(1).max(1000),
        accountNumberLast4: z.string().regex(/^\d{2,4}$/),
        ifscMasked: z.string().max(32).optional()
      }),
      raw
    );
    return this.run(req, tenantId, 'accounting.bank.manage', true, (c, x) =>
      this.accounting.createBankAccount(c, x, input)
    );
  }

  @Post('banks/import')
  importBank(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({
        bankAccountId: uuidSchema,
        fileHash: z.string().min(16).max(256).optional(),
        periodStart: z.string().optional(),
        periodEnd: z.string().optional(),
        openingBalance: z.string().optional(),
        closingBalance: z.string().optional(),
        transactions: z.array(bankTransaction).min(1).max(10000)
      }),
      raw
    );
    return this.run(req, tenantId, 'accounting.bank.import', true, (c, x) =>
      this.accounting.importBankStatement(c, x, input)
    );
  }

  @Post('banks/reconcile')
  reconcileBank(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({ bankTransactionId: uuidSchema, journalId: uuidSchema, amount: z.string() }),
      raw
    );
    return this.run(req, tenantId, 'accounting.bank.reconcile', true, (c, x) =>
      this.accounting.reconcileBank(c, x, input)
    );
  }

  @Get('banks/reconciliations')
  bankReconciliations(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.bank.read', false, (c, x) =>
      this.accounting.listBankReconciliations(c, x, bookId)
    );
  }

  @Post('banks/reconciliations/:id/reverse')
  reverseBankReconciliation(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(z.strictObject({ reason: z.string().min(3).max(500) }), raw);
    return this.run(req, tenantId, 'accounting.bank.reconcile', true, (c, x) =>
      this.accounting.reverseBankReconciliation(c, x, validateInput(uuidSchema, id), input.reason)
    );
  }

  @Get('banks/transactions')
  bankTransactions(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.bank.read', false, (c, x) =>
      this.accounting.listBankTransactions(c, x, bookId)
    );
  }

  @Get('reports/cash-book')
  cashBook(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; controlType?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const control = query.controlType === 'BANK' ? 'BANK' : 'CASH';
    return this.run(req, tenantId, 'accounting.reports.read', false, (c, x) =>
      this.accounting.cashBook(c, x, bookId, control)
    );
  }

  @Get('reports/bank-book')
  bankBook(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query('bookId') rawBookId: string
  ) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.reports.read', false, (c, x) =>
      this.accounting.cashBook(c, x, bookId, 'BANK')
    );
  }

  @Get('reports/aging')
  aging(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: { bookId?: string; partyType?: string; asOf?: string }
  ) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const partyType = query.partyType === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER';
    return this.run(req, tenantId, 'accounting.reports.read', false, (c, x) =>
      this.accounting.aging(c, x, bookId, partyType, query.asOf)
    );
  }

  @Post('events/process')
  processEvents(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(
      z.strictObject({ limit: z.number().int().min(1).max(500).optional() }),
      raw ?? {}
    );
    return this.run(req, tenantId, 'accounting.journal.post', true, (c, x) =>
      this.eventProcessor.processPending(c, x, input.limit ?? 100)
    );
  }
}
