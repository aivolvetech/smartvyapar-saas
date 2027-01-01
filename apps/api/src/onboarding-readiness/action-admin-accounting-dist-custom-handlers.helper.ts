/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from 'zod';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import type { AccountingService } from '../accounting/accounting.service.js';
import type { DynamicRecordsService } from '../customization/dynamic-records.service.js';
import type { DistributionService } from '../distribution/distribution.service.js';
import {
  resolveActionOrgBranchWarehouse,
  resolveActionOrganization
} from './action-entity-resolver.helper.js';
import type { BusinessActionDefinition } from './action-registry.types.js';
import type { SmartImportEntity, SmartImportService } from './smart-import.service.js';

export interface AdminAccountingDistCustomDeps {
  accounting: AccountingService;
  distribution: DistributionService;
  dynamicRecords: DynamicRecordsService;
  smartImport: SmartImportService;
}

function defaultExpiresAt(): string {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const journalLineSchema = z.object({
  accountId: z.string().uuid(),
  debit: z.string().trim().optional(),
  credit: z.string().trim().optional(),
  partyType: z.string().trim().optional(),
  partyId: z.string().uuid().optional(),
  description: z.string().trim().max(200).optional()
});

const createJournalSchema = z.object({
  bookId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  periodId: z.string().uuid().optional(),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  narration: z.string().trim().max(300).optional(),
  postImmediately: z.boolean().default(false),
  lines: z.array(journalLineSchema).min(2).max(50)
});

const createVoucherSchema = z.object({
  bookId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  periodId: z.string().uuid().optional(),
  voucherType: z.enum(['PAYMENT', 'RECEIPT', 'CONTRA', 'JOURNAL', 'EXPENSE', 'OPENING_BALANCE']),
  voucherDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  partyType: z.enum(['CUSTOMER', 'SUPPLIER']).optional(),
  partyId: z.string().uuid().optional(),
  paymentMethod: z.string().trim().max(40).optional(),
  referenceNumber: z.string().trim().max(80).optional(),
  narration: z.string().trim().max(300).optional(),
  approveAndPost: z.boolean().default(false),
  lines: z.array(journalLineSchema).min(2).max(50)
});

const createBankAccountSchema = z.object({
  bookId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  accountId: z.string().uuid(),
  bankName: z.string().trim().min(2).max(120),
  accountNumberLast4: z.string().trim().min(4).max(8),
  ifscCode: z.string().trim().max(20).optional()
});

const toggleUserStatusSchema = z.object({
  targetUserId: z.string().uuid(),
  active: z.boolean(),
  reason: z.string().trim().min(3).max(300)
});

const assignUserScopeSchema = z.object({
  targetUserId: z.string().uuid(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional()
});

const createRouteSchema = z.object({
  territoryId: z.string().uuid(),
  code: z.string().trim().min(2).max(40).optional(),
  name: z.string().trim().min(2).max(120)
});

const transitionDistributionOrderSchema = z.object({
  orderId: z.string().uuid(),
  action: z.enum(['SUBMIT', 'APPROVE', 'DISPATCH', 'FULFILL', 'CANCEL']),
  reason: z.string().trim().max(300).optional()
});

const createTargetSchema = z.object({
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(40).optional(),
  metric: z.enum(['QUANTITY', 'REVENUE', 'COLLECTION', 'OUTLET_COVERAGE', 'PRODUCTIVE_VISIT']).default('REVENUE'),
  subjectType: z.enum(['REPRESENTATIVE', 'DISTRIBUTOR', 'RETAILER', 'TERRITORY', 'PRODUCT', 'CATEGORY', 'BRAND']).optional(),
  subjectId: z.string().uuid().optional(),
  territoryId: z.string().uuid().optional(),
  periodType: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL']).optional(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  targetAmount: z.string().trim().min(1)
});

const createClaimSchema = z.object({
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  claimantCustomerId: z.string().uuid(),
  claimType: z.string().trim().min(2).max(60),
  claimDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  claimedAmount: z.string().trim().min(1),
  description: z.string().trim().min(3).max(400)
});

const customRecordCreateSchema = z.object({
  objectApiName: z.string().trim().min(2).max(120),
  name: z.string().trim().max(200).optional(),
  recordTypeId: z.string().uuid().nullable().optional(),
  organizationId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  warehouseId: z.string().uuid().nullable().optional(),
  data: z.record(z.string(), z.unknown()).default({})
});

const customRecordUpdateSchema = z.object({
  objectApiName: z.string().trim().min(2).max(120),
  recordId: z.string().uuid(),
  version: z.number().int().positive().optional(),
  name: z.string().trim().max(200).optional(),
  data: z.record(z.string(), z.unknown()).default({})
});

const customRecordArchiveSchema = z.object({
  objectApiName: z.string().trim().min(2).max(120),
  recordId: z.string().uuid(),
  restore: z.boolean().default(false)
});

const smartImportExecuteSchema = z.object({
  entity: z.enum([
    'UNIT_OF_MEASURE', 'CATEGORY', 'BRAND', 'TAX_RATE', 'PRODUCT',
    'CUSTOMER', 'SUPPLIER', 'CUSTOMER_ADDRESS', 'SUPPLIER_PRODUCT',
    'PRICE_BOOK', 'OPENING_STOCK', 'OPENING_CUSTOMER_BALANCE',
    'OPENING_SUPPLIER_BALANCE', 'DISTRIBUTION_MASTER'
  ]),
  sourceFormat: z.enum(['CSV', 'XLSX']).default('CSV'),
  csvText: z.string().optional(),
  xlsxBase64: z.string().optional(),
  duplicatePolicy: z.enum(['CREATE_ONLY', 'UPDATE_EXISTING', 'SKIP_EXISTING']).default('CREATE_ONLY'),
  warehouseId: z.string().uuid().nullable().optional()
});

async function resolveDefaultBookAndPeriod(client: any, tenantId: string, organizationId: string, entryDate: string, bookId?: string, periodId?: string) {
  let bId = bookId;
  if (!bId) {
    bId = (
      await client.query(
        `SELECT id FROM sv_data.accounting_book WHERE tenant_id = $1 AND organization_id = $2 AND active = true ORDER BY created_at ASC LIMIT 1`,
        [tenantId, organizationId]
      )
    ).rows[0]?.id;
  }
  if (!bId) return null;
  let pId = periodId;
  if (!pId) {
    pId = (
      await client.query(
        `SELECT id FROM sv_data.accounting_period WHERE tenant_id = $1 AND book_id = $2 AND status = 'OPEN' AND $3::date BETWEEN starts_on AND ends_on ORDER BY starts_on DESC LIMIT 1`,
        [tenantId, bId, entryDate]
      )
    ).rows[0]?.id;
  }
  return pId ? { bookId: bId, periodId: pId } : null;
}

export function buildAdminAccountingDistCustomActionDefinitions(
  deps: AdminAccountingDistCustomDeps
): BusinessActionDefinition<any>[] {
  return [
    // ================= ACCOUNTING EXTENSIONS =================
    {
      actionId: 'accounting.create_and_post_journal',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Create Journal Entry',
      description: 'Create (and optionally post) a balanced journal entry via AccountingService.',
      supportedIntents: ['create journal', 'post journal', 'journal entry'],
      inputSchema: createJournalSchema,
      requiredFields: ['lines'],
      requiredPermissions: ['accounting.journals.create'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'accounting.reverse_journal',
      async resolveAndValidate(runtime, raw) {
        const parsed = createJournalSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        const entryDate = parsed.data.entryDate ?? todayIso();
        const bp = await resolveDefaultBookAndPeriod(runtime.client, runtime.ctx.tenantId, org.id, entryDate, parsed.data.bookId, parsed.data.periodId);
        if (!bp) return { valid: false, validationErrors: ['No active accounting book or OPEN period found for the selected date.'] };
        return { valid: true, normalizedInput: { ...parsed.data, organizationId: org.id, bookId: bp.bookId, periodId: bp.periodId, entryDate } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.create_and_post_journal',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'HIGH',
          title: 'Create Journal Entry',
          summary: `${input.postImmediately ? 'Create and POST' : 'Create DRAFT'} balanced journal entry (${input.lines.length} lines) on ${input.entryDate}.`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const j = await deps.accounting.createJournal(runtime.client, runtime.ctx, {
          bookId: input.bookId,
          organizationId: input.organizationId,
          branchId: input.branchId,
          periodId: input.periodId,
          entryDate: input.entryDate,
          narration: input.narration,
          lines: input.lines
        });
        const finalJ = input.postImmediately ? await deps.accounting.postJournal(runtime.client, runtime.ctx, j.id) : j;
        return {
          recordReferences: [{ entityType: 'journal_entry', id: finalJ.id, codeOrNumber: finalJ.journal_number, label: `${finalJ.journal_number} (${finalJ.status})` }],
          data: { journalId: finalJ.id, journalNumber: finalJ.journal_number, status: finalJ.status },
          message: `Journal entry ${finalJ.journal_number} (${finalJ.status}) created.`
        };
      }
    },
    {
      actionId: 'accounting.create_voucher',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Create Accounting Voucher',
      description: 'Create a Receipt, Payment, Contra, Expense, or Opening Balance voucher via AccountingService.',
      supportedIntents: ['create receipt voucher', 'create payment voucher', 'record supplier payment', 'record customer receipt', 'contra voucher'],
      inputSchema: createVoucherSchema,
      requiredFields: ['voucherType', 'lines'],
      requiredPermissions: ['accounting.vouchers.create'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createVoucherSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        const voucherDate = parsed.data.voucherDate ?? todayIso();
        const bp = await resolveDefaultBookAndPeriod(runtime.client, runtime.ctx.tenantId, org.id, voucherDate, parsed.data.bookId, parsed.data.periodId);
        if (!bp) return { valid: false, validationErrors: ['No active accounting book or OPEN period found for the voucher date.'] };
        return { valid: true, normalizedInput: { ...parsed.data, organizationId: org.id, bookId: bp.bookId, periodId: bp.periodId, voucherDate } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.create_voucher',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'HIGH',
          title: `Create ${input.voucherType} Voucher`,
          summary: `Create ${input.voucherType} voucher on ${input.voucherDate} (${input.lines.length} lines).`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.accounting.createVoucher(runtime.client, runtime.ctx, {
          bookId: input.bookId,
          organizationId: input.organizationId,
          branchId: input.branchId,
          periodId: input.periodId,
          voucherType: input.voucherType,
          voucherDate: input.voucherDate,
          partyType: input.partyType,
          partyId: input.partyId,
          paymentMethod: input.paymentMethod,
          referenceNumber: input.referenceNumber,
          narration: input.narration,
          lines: input.lines
        });
        return {
          recordReferences: [{ entityType: 'accounting_voucher', id: res.voucherId, codeOrNumber: res.voucherId.slice(0, 8), label: `${input.voucherType} (${res.status})` }],
          data: { voucherId: res.voucherId, journalId: res.journalId, status: res.status },
          message: `${input.voucherType} voucher created (${res.status}).`
        };
      }
    },
    {
      actionId: 'accounting.create_bank_account',
      version: '1.0.0',
      category: 'ACCOUNTING',
      title: 'Register Bank Account',
      description: 'Register a bank account linked to a GL ledger account.',
      supportedIntents: ['create bank account', 'add bank account'],
      inputSchema: createBankAccountSchema,
      requiredFields: ['accountId', 'bankName', 'accountNumberLast4'],
      requiredPermissions: ['accounting.books.manage'],
      requiredFeature: null,
      requiredModule: 'accounting',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createBankAccountSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        const bp = await resolveDefaultBookAndPeriod(runtime.client, runtime.ctx.tenantId, org.id, todayIso(), parsed.data.bookId);
        if (!bp) return { valid: false, validationErrors: ['No active accounting book found.'] };
        return { valid: true, normalizedInput: { ...parsed.data, organizationId: org.id, bookId: bp.bookId } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'accounting.create_bank_account',
          actionVersion: '1.0.0',
          category: 'ACCOUNTING',
          riskLevel: 'HIGH',
          title: 'Register Bank Account',
          summary: `Register bank account "${input.bankName}" (ending ${input.accountNumberLast4}).`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.accounting.createBankAccount(runtime.client, runtime.ctx, {
          bookId: input.bookId,
          organizationId: input.organizationId,
          accountId: input.accountId,
          bankName: input.bankName,
          accountName: input.bankName,
          accountNumberCiphertext: input.accountNumberLast4,
          accountNumberLast4: input.accountNumberLast4,
          ifscMasked: input.ifscCode
        });
        return {
          recordReferences: [{ entityType: 'bank_account', id: (res as { id: string }).id, codeOrNumber: input.accountNumberLast4, label: input.bankName }],
          data: { ...res },
          message: `Bank account "${input.bankName}" registered.`
        };
      }
    },

    // ================= TENANT ADMINISTRATION =================
    {
      actionId: 'organization.toggle_user_status',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Activate or Deactivate Tenant User',
      description: 'Safely activate or deactivate another tenant member (cannot deactivate self or escalate privileges).',
      supportedIntents: ['deactivate user', 'activate user', 'disable user'],
      inputSchema: toggleUserStatusSchema,
      requiredFields: ['targetUserId', 'active', 'reason'],
      requiredPermissions: ['admin.users'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'CRITICAL',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'organization.toggle_user_status',
      async resolveAndValidate(runtime, raw) {
        const parsed = toggleUserStatusSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (parsed.data.targetUserId === runtime.ctx.userId) {
          return { valid: false, validationErrors: ['Users cannot activate or deactivate their own membership.'] };
        }
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.toggle_user_status',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'CRITICAL',
          title: input.active ? 'Activate User' : 'Deactivate User',
          summary: `${input.active ? 'Activate' : 'Deactivate'} user ${input.targetUserId} (Reason: ${input.reason}).`,
          resolvedRecords: [{ entityType: 'user', id: input.targetUserId, codeOrNumber: input.targetUserId.slice(0, 8), label: input.targetUserId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        if (input.active) await assertAndConsumeQuota(runtime.client, runtime.ctx.tenantId, 'active_users', 1);
        const upd = await runtime.client.query(
          `UPDATE sv_control.membership SET active = $3 WHERE tenant_id = $1 AND user_id = $2 RETURNING user_id, active`,
          [runtime.ctx.tenantId, input.targetUserId, input.active]
        );
        if (!upd.rowCount) throw new Error('Tenant membership not found.');
        await runtime.client.query(
          `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details) VALUES ($1,$2,$3,'membership',$4,$5)`,
          [runtime.ctx.tenantId, runtime.ctx.userId, input.active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', input.targetUserId, JSON.stringify({ reason: input.reason })]
        );
        return {
          recordReferences: [{ entityType: 'user', id: input.targetUserId, codeOrNumber: input.targetUserId.slice(0, 8), label: input.active ? 'Active' : 'Inactive' }],
          data: { userId: input.targetUserId, active: input.active },
          message: `User ${input.targetUserId} ${input.active ? 'activated' : 'deactivated'}.`
        };
      }
    },
    {
      actionId: 'organization.assign_user_scope',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Assign User Organization/Branch/Warehouse Scope',
      description: 'Assign an active tenant member to an organization, branch, or warehouse.',
      supportedIntents: ['assign user branch', 'assign user warehouse', 'assign user organization'],
      inputSchema: assignUserScopeSchema,
      requiredFields: ['targetUserId'],
      requiredPermissions: ['admin.users'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = assignUserScopeSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.organizationId && !parsed.data.branchId && !parsed.data.warehouseId) {
          return { valid: false, missingFields: ['branchId'], clarificationPrompt: 'Provide at least one organizationId, branchId, or warehouseId to assign.' };
        }
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.assign_user_scope',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'HIGH',
          title: 'Assign User Scope',
          summary: `Assign scope to user ${input.targetUserId}.`,
          resolvedRecords: [{ entityType: 'user', id: input.targetUserId, codeOrNumber: input.targetUserId.slice(0, 8), label: input.targetUserId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        if (input.organizationId && !input.branchId) {
          await runtime.client.query(
            `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id, active)
             SELECT $1, $2, b.id, true
             FROM sv_data.branch b
             WHERE b.tenant_id = $1 AND b.organization_id = $3 AND b.active = true
             ON CONFLICT (tenant_id, user_id, branch_id) DO UPDATE SET active = true`,
            [runtime.ctx.tenantId, input.targetUserId, input.organizationId]
          );
        }
        if (input.branchId) {
          await runtime.client.query(
            `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id, active)
             VALUES ($1,$2,$3,true)
             ON CONFLICT (tenant_id, user_id, branch_id) DO UPDATE SET active = true`,
            [runtime.ctx.tenantId, input.targetUserId, input.branchId]
          );
        }
        if (input.warehouseId) {
          await runtime.client.query(
            `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id, active)
             VALUES ($1,$2,$3,true)
             ON CONFLICT (tenant_id, user_id, warehouse_id) DO UPDATE SET active = true`,
            [runtime.ctx.tenantId, input.targetUserId, input.warehouseId]
          );
        }
        return {
          recordReferences: [{ entityType: 'user', id: input.targetUserId, codeOrNumber: input.targetUserId.slice(0, 8), label: input.targetUserId }],
          data: { assigned: true },
          message: `Scope assignments updated for user ${input.targetUserId}.`
        };
      }
    },

    // ================= DISTRIBUTION EXTENSIONS =================
    {
      actionId: 'distribution.create_route',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Create Distribution Route',
      description: 'Create a sales route under a territory.',
      supportedIntents: ['create route', 'add route', 'beat route'],
      inputSchema: createRouteSchema,
      requiredFields: ['territoryId', 'name'],
      requiredPermissions: ['distribution.territories.manage'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createRouteSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const code = parsed.data.code ?? `RT-${parsed.data.name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}-${Math.floor(10 + Math.random() * 90)}`;
        return { valid: true, normalizedInput: { ...parsed.data, code } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_route',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'LOW',
          title: 'Create Distribution Route',
          summary: `Create route "${input.name}" (${input.code}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const rt = await deps.distribution.createRoute(runtime.client, runtime.ctx, input);
        return {
          recordReferences: [{ entityType: 'distribution_route', id: rt.id, codeOrNumber: rt.code, label: rt.name }],
          data: { routeId: rt.id, code: rt.code },
          message: `Distribution route "${rt.name}" created.`
        };
      }
    },
    {
      actionId: 'distribution.transition_order',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Transition Distribution Order',
      description: 'Submit, approve, dispatch, fulfill, or cancel a distribution order.',
      supportedIntents: ['approve distribution order', 'dispatch distribution order', 'fulfill distribution order'],
      inputSchema: transitionDistributionOrderSchema,
      requiredFields: ['orderId', 'action'],
      requiredPermissions: ['distribution.orders.update'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = transitionDistributionOrderSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.transition_order',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'HIGH',
          title: `${input.action} Distribution Order`,
          summary: `Apply ${input.action} to Distribution Order ${input.orderId}.`,
          resolvedRecords: [{ entityType: 'distribution_order', id: input.orderId, codeOrNumber: input.orderId.slice(0, 8), label: input.orderId }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const res = await deps.distribution.transitionOrder(runtime.client, runtime.ctx, input.orderId, input.action, input.reason);
        return {
          recordReferences: [{ entityType: 'distribution_order', id: input.orderId, codeOrNumber: input.orderId.slice(0, 8), label: input.action }],
          data: { ...res },
          message: `Distribution order ${input.orderId} transitioned (${input.action}).`
        };
      }
    },
    {
      actionId: 'distribution.create_target',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Create Sales Target',
      description: 'Create a distribution sales target for a period.',
      supportedIntents: ['create target', 'set sales target'],
      inputSchema: createTargetSchema,
      requiredFields: ['periodStart', 'periodEnd', 'targetAmount'],
      requiredPermissions: ['distribution.targets.manage'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createTargetSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: parsed.data.organizationId ?? runtime.organizationId,
          branchId: parsed.data.branchId ?? runtime.branchId,
          requireWarehouse: false
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        const subjectId = parsed.data.subjectId ?? parsed.data.territoryId;
        const subjectType = parsed.data.subjectType ?? (parsed.data.territoryId ? 'TERRITORY' : undefined);
        if (!subjectId || !subjectType) {
          return {
            valid: false,
            missingFields: ['territoryId'],
            clarificationPrompt: 'Provide a territoryId or subjectType + subjectId for the sales target.'
          };
        }
        const starts = new Date(`${parsed.data.periodStart}T00:00:00Z`);
        const ends = new Date(`${parsed.data.periodEnd}T00:00:00Z`);
        const days = Math.round((ends.getTime() - starts.getTime()) / 86400000) + 1;
        const inferredPeriodType =
          parsed.data.periodType ??
          (days === 1
            ? 'DAILY'
            : days === 7
              ? 'WEEKLY'
              : days >= 28 && days <= 31
                ? 'MONTHLY'
                : days >= 89 && days <= 92
                  ? 'QUARTERLY'
                  : days >= 365 && days <= 366
                    ? 'ANNUAL'
                    : null);
        if (!inferredPeriodType) {
          return {
            valid: false,
            validationErrors: ['Target date range must match DAILY (1 day), WEEKLY (7 days), MONTHLY (28-31 days), QUARTERLY (89-92 days), or ANNUAL (365-366 days).']
          };
        }
        const code = parsed.data.code ?? `TGT-${Date.now().toString(36).toUpperCase()}`;
        return {
          valid: true,
          normalizedInput: {
            organizationId: scope.scope.organizationId,
            branchId: scope.scope.branchId,
            code,
            metric: parsed.data.metric,
            subjectType,
            subjectId,
            periodType: inferredPeriodType,
            startsOn: parsed.data.periodStart,
            endsOn: parsed.data.periodEnd,
            targetAmount: parsed.data.targetAmount
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_target',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'MEDIUM',
          title: 'Create Sales Target',
          summary: `Create ${input.periodType} sales target ${input.code} of ${input.targetAmount} (${input.startsOn} to ${input.endsOn}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const t = await deps.distribution.createTarget(runtime.client, runtime.ctx, input);
        return {
          recordReferences: [{ entityType: 'distribution_target', id: t.id, codeOrNumber: t.code ?? t.id.slice(0, 8), label: `${input.targetAmount}` }],
          data: { targetId: t.id, code: t.code },
          message: `Distribution target ${t.code ?? ''} created (${input.targetAmount}).`
        };
      }
    },
    {
      actionId: 'distribution.create_claim',
      version: '1.0.0',
      category: 'DISTRIBUTION',
      title: 'Create Distribution Claim',
      description: 'Submit a distributor/retailer scheme or damage claim.',
      supportedIntents: ['create claim', 'submit claim'],
      inputSchema: createClaimSchema,
      requiredFields: ['claimantCustomerId', 'claimType', 'claimedAmount', 'description'],
      requiredPermissions: ['distribution.claims.manage'],
      requiredFeature: 'DISTRIBUTION',
      requiredModule: 'distribution',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createClaimSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const scope = await resolveActionOrgBranchWarehouse(runtime.client, runtime.ctx, {
          organizationId: parsed.data.organizationId ?? runtime.organizationId,
          branchId: parsed.data.branchId ?? runtime.branchId,
          requireWarehouse: false
        });
        if (!scope.ok) return { valid: false, missingFields: scope.missingFields, clarificationPrompt: scope.clarificationPrompt };
        return { valid: true, normalizedInput: { ...parsed.data, organizationId: scope.scope.organizationId, branchId: scope.scope.branchId, claimDate: parsed.data.claimDate ?? todayIso(), supportingReferences: [] } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'distribution.create_claim',
          actionVersion: '1.0.0',
          category: 'DISTRIBUTION',
          riskLevel: 'MEDIUM',
          title: 'Create Distribution Claim',
          summary: `Create ${input.claimType} claim for ${input.claimedAmount}.`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const cl = await deps.distribution.createClaim(runtime.client, runtime.ctx, input);
        return {
          recordReferences: [{ entityType: 'distribution_claim', id: cl.id, codeOrNumber: cl.claim_number, label: cl.claim_number }],
          data: { claimId: cl.id, claimNumber: cl.claim_number },
          message: `Distribution claim ${cl.claim_number} created.`
        };
      }
    },

    // ================= CUSTOM OBJECTS & FIELDS =================
    {
      actionId: 'custom_object.create_record',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Custom Object Record',
      description: 'Create a record in a published custom object through DynamicRecordsService (enforcing object/field/record permissions, validation rules, and workflows).',
      supportedIntents: ['create custom record', 'add custom object record', 'create record in'],
      inputSchema: customRecordCreateSchema,
      requiredFields: ['objectApiName'],
      requiredPermissions: ['core.context.read'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: true,
      reversalActionId: 'custom_object.archive_record',
      async resolveAndValidate(runtime, raw) {
        const parsed = customRecordCreateSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const rt = await deps.dynamicRecords.resolveRuntime(runtime.client, runtime.ctx.tenantId, parsed.data.objectApiName, runtime.ctx);
        if (rt.object.is_standard) {
          return { valid: false, validationErrors: ['Standard objects must use their dedicated domain actions.'] };
        }
        if (!rt.permissions.canCreate) {
          return { valid: false, validationErrors: [`Create permission denied on custom object ${parsed.data.objectApiName}.`] };
        }
        return { valid: true, normalizedInput: { ...parsed.data, objectLabel: rt.object.singular_label } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'custom_object.create_record',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: `Create ${input.objectLabel} Record`,
          summary: `Create record "${input.name ?? 'New Record'}" in custom object ${input.objectApiName}.`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const rec = await deps.dynamicRecords.createRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.objectApiName, {
          name: input.name,
          recordTypeId: input.recordTypeId,
          organizationId: input.organizationId ?? runtime.organizationId,
          branchId: input.branchId ?? runtime.branchId,
          warehouseId: input.warehouseId ?? runtime.warehouseId,
          data: input.data
        });
        return {
          recordReferences: [{ entityType: input.objectApiName, id: rec.id, codeOrNumber: rec.record_number ?? rec.id.slice(0, 8), label: rec.name }],
          data: { recordId: rec.id, recordNumber: rec.record_number, version: rec.version },
          message: `Custom record ${rec.record_number ?? rec.id} created in ${input.objectApiName}.`
        };
      }
    },
    {
      actionId: 'custom_object.update_record',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Update Custom Object Record',
      description: 'Update an existing custom object record through DynamicRecordsService.',
      supportedIntents: ['update custom record', 'edit custom record'],
      inputSchema: customRecordUpdateSchema,
      requiredFields: ['objectApiName', 'recordId'],
      requiredPermissions: ['core.context.read'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: true,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = customRecordUpdateSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const detail = await deps.dynamicRecords.getRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, parsed.data.objectApiName, parsed.data.recordId);
        return { valid: true, normalizedInput: { ...parsed.data, version: parsed.data.version ?? detail.record.version, recordNumber: detail.record.record_number } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'custom_object.update_record',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: 'Update Custom Record',
          summary: `Update ${input.objectApiName} record ${input.recordNumber}.`,
          resolvedRecords: [{ entityType: input.objectApiName, id: input.recordId, codeOrNumber: input.recordNumber, label: input.recordNumber }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const rec = await deps.dynamicRecords.updateRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.objectApiName, input.recordId, {
          version: input.version,
          name: input.name,
          data: input.data
        });
        return {
          recordReferences: [{ entityType: input.objectApiName, id: rec.id, codeOrNumber: rec.record_number ?? rec.id.slice(0, 8), label: rec.name }],
          data: { recordId: rec.id, version: rec.version },
          message: `Custom record ${rec.record_number ?? rec.id} updated.`
        };
      }
    },
    {
      actionId: 'custom_object.archive_record',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Archive or Restore Custom Object Record',
      description: 'Archive or restore a custom object record through DynamicRecordsService.',
      supportedIntents: ['archive custom record', 'restore custom record'],
      inputSchema: customRecordArchiveSchema,
      requiredFields: ['objectApiName', 'recordId'],
      requiredPermissions: ['core.context.read'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'custom_object.archive_record',
      async resolveAndValidate(runtime, raw) {
        const parsed = customRecordArchiveSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const detail = await deps.dynamicRecords.getRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, parsed.data.objectApiName, parsed.data.recordId);
        return { valid: true, normalizedInput: { ...parsed.data, recordNumber: detail.record.record_number } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'custom_object.archive_record',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: input.restore ? 'Restore Custom Record' : 'Archive Custom Record',
          summary: `${input.restore ? 'Restore' : 'Archive'} ${input.objectApiName} record ${input.recordNumber}.`,
          resolvedRecords: [{ entityType: input.objectApiName, id: input.recordId, codeOrNumber: input.recordNumber, label: input.recordNumber }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const rec = input.restore
          ? await deps.dynamicRecords.restoreRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.objectApiName, input.recordId)
          : await deps.dynamicRecords.archiveRecord(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.objectApiName, input.recordId);
        return {
          recordReferences: [{ entityType: input.objectApiName, id: rec.id, codeOrNumber: rec.record_number ?? rec.id.slice(0, 8), label: rec.name }],
          data: { recordId: rec.id, archived: rec.archived },
          message: `Custom record ${rec.record_number ?? rec.id} ${rec.archived ? 'archived' : 'restored'}.`
        };
      }
    },

    // ================= SMART IMPORT (ALL 14 ENTITIES, CSV & XLSX) =================
    {
      actionId: 'data_import.smart_import',
      version: '1.0.0',
      category: 'IMPORT_REPORTS',
      title: 'Smart Import (CSV / XLSX)',
      description: 'Execute validated Smart Import across all 14 supported entities in CSV or XLSX format.',
      supportedIntents: ['smart import', 'import xlsx', 'import opening balance', 'import distribution master'],
      inputSchema: smartImportExecuteSchema,
      requiredFields: ['entity'],
      requiredPermissions: ['onboarding.import'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = smartImportExecuteSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.csvText && !parsed.data.xlsxBase64) {
          return { valid: false, missingFields: ['csvText'], clarificationPrompt: 'Provide csvText or xlsxBase64 for Smart Import.' };
        }
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(runtime, input) {
        const dryRun = await deps.smartImport.executeImport(runtime.client, runtime.ctx, {
          entity: input.entity as SmartImportEntity,
          mode: 'VALIDATE',
          sourceFormat: input.sourceFormat,
          csvText: input.csvText,
          xlsxBase64: input.xlsxBase64,
          duplicatePolicy: input.duplicatePolicy,
          warehouseId: input.warehouseId ?? runtime.warehouseId,
          idempotencyKey: `${runtime.idempotencyKey}:dryrun`
        });
        return {
          actionId: 'data_import.smart_import',
          actionVersion: '1.0.0',
          category: 'IMPORT_REPORTS',
          riskLevel: 'HIGH',
          title: `Smart Import (${input.entity})`,
          summary: `Dry-run validated ${dryRun.totalRows} rows (${dryRun.validCount} valid, ${dryRun.errorCount} errors).`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2).'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: { entity: input.entity, validCount: dryRun.validCount, errorCount: dryRun.errorCount }
        };
      },
      async execute(runtime, input) {
        const res = await deps.smartImport.executeImport(runtime.client, runtime.ctx, {
          entity: input.entity as SmartImportEntity,
          mode: 'COMMIT',
          sourceFormat: input.sourceFormat,
          csvText: input.csvText,
          xlsxBase64: input.xlsxBase64,
          duplicatePolicy: input.duplicatePolicy,
          warehouseId: input.warehouseId ?? runtime.warehouseId,
          idempotencyKey: runtime.idempotencyKey
        });
        return {
          recordReferences: [{ entityType: 'import_job', id: res.jobId ?? runtime.idempotencyKey, codeOrNumber: input.entity, label: `${input.entity} (${res.validCount} imported)` }],
          data: { ...res },
          message: `Smart Import (${input.entity}) committed: ${res.validCount} succeeded, ${res.errorCount} failed.`
        };
      }
    }
  ];
}
