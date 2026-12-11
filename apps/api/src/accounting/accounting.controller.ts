import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext, type VerifiedTenantContext } from '../common/tenant-guard.helper.js';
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
  sourceType: z.string().max(64).optional(),
  sourceId: uuidSchema.optional(),
  sourceEventId: uuidSchema.optional(),
  lines: z.array(journalLine).min(2).max(200)
});

@ApiTags('Accounting & Banking')
@ApiBearerAuth()
@Controller('v1/tenants/:tenantId/accounting')
export class AccountingController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(FinancialEventProcessorService) private readonly events: FinancialEventProcessorService
  ) {}

  private async run<T>(request: Request, rawTenantId: string, permission: string, write: boolean, work: (client: PoolClient, ctx: VerifiedTenantContext) => Promise<T>): Promise<T> {
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const identity = await this.auth.verifyRequest(request);
    return this.db.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'accounting_management',
        moduleCode: 'accounting_management',
        requireModuleImplemented: true,
        requiredPermission: permission,
        write,
        admin: false,
        declaredChannel: extractDeclaredChannel(request)
      });
      return work(client, ctx);
    });
  }

  @Post('initialize')
  initialize(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ organizationId: uuidSchema }), raw);
    return this.run(req, tenantId, 'accounting.accounts.manage', true, (c, x) => this.accounting.initialize(c, x, input.organizationId));
  }

  @Get('accounts')
  accounts(@Req() req: Request, @Param('tenantId') tenantId: string, @Query('bookId') rawBookId: string) {
    const bookId = validateInput(uuidSchema, rawBookId);
    return this.run(req, tenantId, 'accounting.read', false, (c, x) => this.accounting.accounts(c, x.tenantId, bookId));
  }

  @Post('accounts')
  createAccount(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ bookId: uuidSchema, groupId: uuidSchema, code: z.string().regex(/^[A-Z0-9_-]{2,32}$/), name: z.string().min(1).max(160), classification: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']), normalBalance: z.enum(['DEBIT', 'CREDIT']), controlType: z.string().max(32).nullish() }), raw);
    return this.run(req, tenantId, 'accounting.accounts.manage', true, (c, x) => this.accounting.createAccount(c, x, input));
  }

  @Get('journals')
  journals(@Req() req: Request, @Param('tenantId') tenantId: string, @Query() query: { bookId?: string; limit?: string }) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const limit = Number(query.limit ?? 100);
    return this.run(req, tenantId, 'accounting.read', false, (c, x) => this.accounting.listJournals(c, x.tenantId, bookId, Number.isFinite(limit) ? limit : 100));
  }

  @Get('journals/:id')
  journal(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(req, tenantId, 'accounting.read', false, (c, x) => this.accounting.journal(c, x.tenantId, validateInput(uuidSchema, id)));
  }

  @Post('journals')
  createJournal(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(journalInput, raw);
    return this.run(req, tenantId, 'accounting.journal.create', true, (c, x) => this.accounting.createJournal(c, x, input));
  }

  @Post('journals/:id/post')
  postJournal(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string) {
    return this.run(req, tenantId, 'accounting.journal.post', true, (c, x) => this.accounting.postJournal(c, x, validateInput(uuidSchema, id)));
  }

  @Post('journals/:id/reverse')
  reverseJournal(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('id') id: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ reason: z.string().min(3).max(500) }), raw);
    return this.run(req, tenantId, 'accounting.journal.reverse', true, (c, x) => this.accounting.reverseJournal(c, x, validateInput(uuidSchema, id), input.reason));
  }

  @Get('reports/trial-balance')
  trialBalance(@Req() req: Request, @Param('tenantId') tenantId: string, @Query() query: { bookId?: string; periodId?: string }) {
    const bookId = validateInput(uuidSchema, query.bookId ?? '');
    const periodId = query.periodId ? validateInput(uuidSchema, query.periodId) : undefined;
    return this.run(req, tenantId, 'accounting.reports.read', false, (c, x) => this.accounting.trialBalance(c, x.tenantId, bookId, periodId));
  }

  @Post('events/process')
  processEvents(@Req() req: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ limit: z.number().int().min(1).max(500).optional() }), raw ?? {});
    return this.run(req, tenantId, 'accounting.journal.post', true, (c, x) => this.events.processPending(c, x, input.limit ?? 100));
  }
}
