import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { TenantAuthGuard, type RequestWithTenantIdentity } from '../common/tenant-auth.guard.js';
import { DatabaseService } from '../database/database.service.js';
import {
  extractDeclaredChannel,
  verifyTenantContext,
  type VerifiedTenantContext
} from '../common/tenant-guard.helper.js';
import { validateInput, uuidSchema as uuid } from '../common/validation.js';
import { SalesDocumentService } from './sales-document.service.js';
import { SalesPostingService } from './sales-posting.service.js';
import { SalesSettlementService } from './sales-settlement.service.js';
import { SalesTemplateService } from './sales-template.service.js';
import { SalesImportService } from './sales-import.service.js';
import { DistributionService } from '../distribution/distribution.service.js';
import {
  checkout,
  createSale,
  derive,
  key,
  kinds,
  listQuery,
  money,
  postInvoice,
  reason,
  returnSale,
  saleInput,
  salesCatalog,
  salesImportPreview,
  salesImportTemplateQuery,
  salesTemplateClone,
  salesTemplateCreate,
  salesTemplateEdit,
  salesTemplateListQuery,
  transition,
  type SalesKind
} from './sales.schemas.js';
@ApiTags('Sales and POS')
@ApiBearerAuth()
@UseGuards(TenantAuthGuard)
@Controller('v1/tenants/:tenantId/sales')
export class SalesController {
  constructor(
    @Inject(AuthService) readonly auth: AuthService,
    @Inject(DatabaseService) readonly db: DatabaseService,
    @Inject(SalesDocumentService) readonly docs: SalesDocumentService,
    @Inject(SalesPostingService) readonly posting: SalesPostingService,
    @Inject(SalesSettlementService) readonly settlement: SalesSettlementService,
    @Inject(SalesTemplateService) readonly templates: SalesTemplateService,
    @Inject(SalesImportService) readonly imports: SalesImportService,
    @Inject(DistributionService) readonly distribution: DistributionService
  ) {}
  async run<T>(
    req: Request,
    tenantId: string,
    kind: SalesKind,
    permission: string,
    write: boolean,
    admin: boolean,
    work: (c: PoolClient, x: VerifiedTenantContext) => Promise<T>,
    inventory = false,
    pos = false
  ) {
    const identity =
      (req as RequestWithTenantIdentity).svAuthIdentity ??
      (await this.auth.verifyRequest(req));
    const t = validateInput(uuid, tenantId);
    return this.db.withTenant(identity.id, t, async (c) => {
      const policy = {
        category: 'COMMERCIAL_MODULE' as const,
        requireModuleImplemented: true,
        write,
        admin,
        declaredChannel: extractDeclaredChannel(req)
      };
      const x = await verifyTenantContext(c, identity, t, {
        ...policy,
        featureCode: salesCatalog[kind].feature,
        moduleCode: salesCatalog[kind].feature,
        requiredPermission: permission
      });
      if (inventory)
        await verifyTenantContext(c, identity, t, {
          ...policy,
          admin: false,
          featureCode: 'inventory',
          moduleCode: 'inventory',
          requiredPermission:
            permission === 'sales.reverse' ? 'inventory.reverse' : 'inventory.post'
        });
      if (pos)
        await verifyTenantContext(c, identity, t, {
          ...policy,
          featureCode: 'pos',
          moduleCode: 'pos',
          requiredPermission: permission
        });
      return work(c, x);
    });
  }
  @Get('dashboard') dashboard(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Query('warehouseId') raw: string
  ) {
    const warehouseId = validateInput(uuid, raw);
    return this.run(r, t, 'ORDER', 'sales.read', false, false, async (c, x) => {
      await this.docs.common.assertScope(c, x, warehouseId);
      const items = [];
      for (const kind of kinds.options) {
        try {
          await this.docs.metadata(c, x, kind, 'read');
        } catch (e) {
          if (e instanceof ForbiddenException) continue;
          throw e;
        }
        const rows = (
          await c.query<{ status: string; count: number }>(
            'SELECT status,count(*)::int count FROM sv_data.sales_document WHERE tenant_id=$1 AND warehouse_id=$2 AND kind=$3 GROUP BY status ORDER BY status',
            [x.tenantId, warehouseId, kind]
          )
        ).rows;
        items.push({ kind, states: rows });
      }
      return { items };
    });
  }
  @Get('customers/:id/exposure') exposure(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') raw: string,
    @Query('warehouseId') wh: string
  ) {
    const id = validateInput(uuid, raw),
      warehouseId = validateInput(uuid, wh);
    return this.run(r, t, 'INVOICE', 'sales.read', false, false, async (c, x) => {
      await this.docs.common.assertScope(c, x, warehouseId);
      const m = await this.docs.metadata(c, x, 'INVOICE', 'read');
      if (!this.docs.adapter.isCoreFieldReadable(x, m.flsMap, 'total'))
        throw new ForbiddenException('Financial field access denied');
      const result = await c.query<{ amount: string }>(
        `SELECT coalesce(sum(e.receivable_delta),0)::text amount FROM sv_data.customer_receivable_event e JOIN sv_data.sales_document d ON(d.tenant_id,d.id)=(e.tenant_id,e.document_id) WHERE d.tenant_id=$1 AND d.customer_id=$2 AND d.warehouse_id=$3`,
        [x.tenantId, id, warehouseId]
      );
      return {
        amount: result.rows[0]!.amount,
        basis: 'OPERATIONAL_SALES_EXPOSURE',
        scope: 'SELECTED_WAREHOUSE',
        unverifiedPaymentReferencesReduceExposure: false
      };
    });
  }
  @Get('retailer-filters') retailerFilters(@Req() r: Request, @Param('tenantId') t: string) {
    return this.run(r, t, 'ORDER', 'sales.read', false, false, (c, x) => {
      if (!x.effectivePermissions.includes('customers.read')) {
        throw new ForbiddenException('Customer read permission is required for retailer filters');
      }
      return this.templates.retailerFilterOptions(c, x);
    });
  }
  @Get('templates') listTemplates(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Query() raw: unknown
  ) {
    const q = validateInput(salesTemplateListQuery, raw);
    return this.run(r, t, 'ORDER', 'sales.template.read', false, false, (c, x) =>
      this.templates.list(c, x, q)
    );
  }
  @Get('templates/:templateId') detailTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string
  ) {
    const id = validateInput(uuid, rawId);
    return this.run(r, t, 'ORDER', 'sales.template.read', false, false, (c, x) =>
      this.templates.detail(c, x, id)
    );
  }
  @Post('templates') createTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(salesTemplateCreate, raw);
    return this.run(r, t, 'ORDER', 'sales.template.create', true, false, (c, x) =>
      this.templates.create(c, x, input)
    );
  }
  @Patch('templates/:templateId') editTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      input = validateInput(salesTemplateEdit, raw);
    return this.run(r, t, 'ORDER', 'sales.template.edit', true, false, (c, x) =>
      this.templates.update(c, x, id, input)
    );
  }
  @Post('templates/:templateId/clone') cloneTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      input = validateInput(salesTemplateClone, raw);
    return this.run(r, t, 'ORDER', 'sales.template.create', true, false, (c, x) =>
      this.templates.clone(c, x, id, input)
    );
  }
  @Post('templates/:templateId/archive') archiveTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(transition, raw);
    return this.run(r, t, 'ORDER', 'sales.template.edit', true, false, (c, x) =>
      this.templates.setStatus(c, x, id, 'ARCHIVED', v.version)
    );
  }
  @Post('templates/:templateId/restore') restoreTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(transition, raw);
    return this.run(r, t, 'ORDER', 'sales.template.edit', true, false, (c, x) =>
      this.templates.setStatus(c, x, id, 'ACTIVE', v.version)
    );
  }
  @Delete('templates/:templateId') deleteTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('templateId') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(transition, raw);
    return this.run(r, t, 'ORDER', 'sales.template.delete', true, false, (c, x) =>
      this.templates.remove(c, x, id, v.version)
    );
  }
  @Get('orders/import-template') importTemplate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Query() raw: unknown
  ) {
    const { format } = validateInput(salesImportTemplateQuery, raw);
    return this.run(r, t, 'ORDER', 'sales.read', false, false, async () =>
      this.imports.buildImportTemplate(format)
    );
  }
  @Post('orders/import-preview') importPreview(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(salesImportPreview, raw);
    return this.run(r, t, 'ORDER', 'sales.order.create', false, false, (c, x) =>
      this.imports.previewOrderImport(c, x, input)
    );
  }
  @Get('documents') list(@Req() r: Request, @Param('tenantId') t: string, @Query() raw: unknown) {
    const q = validateInput(listQuery, raw);
    return this.run(r, t, q.kind, 'sales.read', false, false, (c, x) => this.docs.list(c, x, q));
  }
  @Get('documents/:kind/:id') detail(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Param('id') rawId: string
  ) {
    const kind = validateInput(kinds, k),
      id = validateInput(uuid, rawId);
    return this.run(r, t, kind, 'sales.read', false, false, async (c, x) => {
      await this.matchKind(c, x, id, kind);
      return this.docs.detail(c, x, id);
    });
  }
  async matchKind(c: PoolClient, x: VerifiedTenantContext, id: string, kind: SalesKind) {
    const d = await this.docs.document(c, x, id);
    if (d.kind !== kind) throw new BadRequestException('Sales document kind mismatch');
    return d;
  }
  @Post('quote') quote(@Req() r: Request, @Param('tenantId') t: string, @Body() raw: unknown) {
    const input = validateInput(saleInput, raw);
    return this.run(r, t, 'INVOICE', 'sales.read', false, false, async (c, x) => {
      const baseline = await this.docs.prepare(c, x, input, 'INVOICE');
      const promotion = await this.distribution.evaluateSalesOrderSchemes(c, x, input, baseline, false);
      const p = promotion.applied.length
        ? await this.docs.prepare(
            c,
            x,
            { ...input, lines: promotion.lines },
            'INVOICE',
            promotion.approvedIndexes
          )
        : baseline;
      const taxTotal4 = p.lines.reduce(
        (sum, l) => sum + parseDecimalScaled(l.tax_snapshot.total_tax_amount, 4),
        0n
      );
      const taxable4 = p.lines.reduce(
        (sum, l) => sum + parseDecimalScaled(l.tax_snapshot.taxable_amount, 4),
        0n
      );
      const schemeBenefit4 = promotion.applied.reduce((sum, item) => sum + item.benefit, 0n);
      return {
        total: p.total,
        currency: p.currency,
        subtotal: formatScaledDecimal(taxable4, 4, 4),
        taxTotal: formatScaledDecimal(taxTotal4, 4, 4),
        discountTotal: formatScaledDecimal(schemeBenefit4 + parseDecimalScaled(input.documentDiscount, 4), 4, 4),
        lines: p.lines,
        appliedSchemes: promotion.applied.map((item) => ({
          id: item.scheme.id,
          code: item.scheme.code,
          name: item.scheme.name,
          schemeType: item.scheme.scheme_type,
          channel: item.scheme.channel,
          paidLine: item.paidLine,
          freeLine: item.freeLine,
          monetaryBenefit: formatScaledDecimal(item.benefit, 4, 4),
          freeQuantity: item.freeQty,
          freeProductId: (item.snapshot.freeProductId as string | null) ?? null
        })),
        availableSchemes: promotion.availableSchemes
      };
    });
  }
  @Post('documents/:kind') create(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(z.enum(['ORDER', 'QUOTATION', 'INVOICE']), k),
      { idempotencyKey, ...input } = validateInput(createSale, raw);
    return this.run(
      r,
      t,
      kind,
      kind === 'INVOICE' ? 'sales.invoice.post' : 'sales.order.create',
      true,
      false,
      async (c, x) => ({
        id: await this.docs.idempotent(c, x, `CREATE_${kind}`, idempotencyKey, input, async () => {
          const baseline = await this.docs.prepare(c, x, input, kind);
          if (kind !== 'QUOTATION' && input.customerId && input.source !== 'INTEGRATION') {
            const promotion =
              kind === 'ORDER'
                ? await this.distribution.evaluateSalesOrderSchemes(c, x, input, baseline, true)
                : await this.distribution.evaluatePrimarySchemes(c, x, input, baseline, true);
            if (promotion.applied.length) {
              const adjusted = { ...input, lines: promotion.lines };
              const prepared = await this.docs.prepare(c, x, adjusted, kind, promotion.approvedIndexes);
              const doc = await this.docs.insert(c, x, kind, adjusted, prepared);
              await this.distribution.recordPrimarySchemes(c, x, doc.id, promotion.applied);
              return doc.id;
            }
          }
          return (await this.docs.insert(c, x, kind, input, baseline)).id;
        })
      })
    );
  }
  @Patch('documents/:kind/:id') edit(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(z.enum(['ORDER', 'QUOTATION', 'INVOICE']), k),
      id = validateInput(uuid, rawId),
      { version, ...input } = validateInput(
        saleInput.extend({ version: z.number().int().positive() }),
        raw
      );
    return this.run(r, t, kind, 'sales.order.edit', true, false, async (c, x) => {
      const d = await this.docs.document(c, x, id, true);
      if (d.kind !== kind || d.status !== 'DRAFT' || d.version !== version || d.source_document_id)
        throw new ConflictException('Only the current independent draft is editable');
      if (await this.distribution.hasAppliedSchemesForSalesDocument(c, x, id))
        throw new ConflictException('Create a new draft to change lines after scheme application');
      if (
        d.warehouse_id !== input.warehouseId ||
        d.customer_id !== (input.customerId ?? null) ||
        d.organization_id !== input.organizationId ||
        d.branch_id !== input.branchId
      )
        throw new ConflictException('Create a new draft to change customer or warehouse');
      await this.docs.metadata(c, x, kind, 'update');
      const p = await this.docs.prepare(c, x, input, kind);
      if (p.financialYearId !== d.financial_year_id)
        throw new ConflictException('Create a new draft to change financial year');
      await c.query(
        'DELETE FROM sv_data.sales_document_line WHERE tenant_id=$1 AND document_id=$2',
        [x.tenantId, id]
      );
      for (const [i, l] of p.lines.entries())
        await this.docs.insertLine(c, x.tenantId, id, i + 1, l);
      await c.query(
        'UPDATE sv_data.sales_document SET total=$3,input_json=$4,party_snapshot=$5,organization_snapshot=$6,terms_snapshot=$7,remarks=$8,document_date=$9,expected_delivery_date=$10,payment_terms=$11,reference=$12,currency=$13,freight=$14,additional_charges=$15,rounding=$16,record_type_id=$17,custom_data_json=$18,source=$19,salesperson_id=$20,due_date=$21 WHERE tenant_id=$1 AND id=$2',
        [
          x.tenantId,
          id,
          p.total,
          JSON.stringify(input),
          JSON.stringify(p.party),
          JSON.stringify(p.org),
          JSON.stringify(p.terms),
          input.remarks,
          input.documentDate,
          input.expectedDeliveryDate ?? null,
          p.paymentTerms,
          input.reference ?? null,
          p.currency,
          input.freight,
          input.additionalCharges,
          input.rounding,
          p.extension.resolvedRecordTypeId,
          JSON.stringify(p.extension.normalizedCustomData),
          input.source,
          input.salespersonId ?? null,
          p.dueDate
        ]
      );
      await this.docs.status(c, x, d, 'DRAFT', 'EDIT');
      return { id };
    });
  }
  @Post('documents/:kind/:id/actions/:action') action(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Param('id') rawId: string,
    @Param('action') a: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(kinds, k),
      id = validateInput(uuid, rawId),
      action = validateInput(
        z.enum(['SUBMIT', 'APPROVE', 'REJECT', 'CONFIRM', 'CLOSE', 'CANCEL']),
        a
      ),
      v = validateInput(transition, raw);
    const admin = ['APPROVE', 'REJECT', 'CANCEL'].includes(action);
    return this.run(
      r,
      t,
      kind,
      action === 'CANCEL' ? 'sales.cancel' : admin ? 'sales.approve' : 'sales.order.edit',
      true,
      admin,
      async (c, x) => {
        await this.matchKind(c, x, id, kind);
        const resultId = await this.posting.action(c, x, id, action, v.version, v.reason);
        if (action === 'CANCEL') {
          await this.distribution.releasePrimarySchemesForSalesDocument(c, x, id, v.reason || 'Primary sales document cancelled');
        }
        return { id: resultId };
      }
    );
  }
  @Post('orders/:id/reservations') reserve(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      input = validateInput(derive, raw);
    return this.run(
      r,
      t,
      'ORDER',
      'sales.reserve',
      true,
      false,
      async (c, x) => ({
        id: await this.docs.idempotent(c, x, 'RESERVE', input.idempotencyKey, { id, input }, () =>
          this.posting.reserve(c, x, id, input)
        )
      }),
      true
    );
  }
  @Post('orders/:id/release') release(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(transition, raw);
    return this.run(
      r,
      t,
      'ORDER',
      'sales.reserve',
      true,
      false,
      async (c, x) => {
        const d = await this.docs.document(c, x, id, true);
        if (d.kind !== 'ORDER' || d.version !== v.version)
          throw new ConflictException('Reload current order');
        await this.posting.release(c, x, d);
        await this.docs.status(c, x, d, d.status, 'RELEASE');
        return { id };
      },
      true
    );
  }
  @Post('documents/:id/derive/:kind') derived(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Param('kind') k: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      kind = validateInput(z.enum(['DELIVERY', 'INVOICE', 'RETURN', 'CREDIT_NOTE']), k),
      input = kind === 'RETURN' ? validateInput(returnSale, raw) : validateInput(derive, raw);
    const perm = {
      DELIVERY: 'sales.delivery.post',
      INVOICE: 'sales.invoice.post',
      RETURN: 'sales.return',
      CREDIT_NOTE: 'sales.credit.issue'
    }[kind];
    return this.run(r, t, kind, perm, true, false, async (c, x) => ({
      id: await this.docs.idempotent(
        c,
        x,
        `DERIVE_${kind}`,
        input.idempotencyKey,
        { id, input },
        () =>
          this.posting.derive(
            c,
            x,
            id,
            kind,
            input,
            'disposition' in input ? String(input.disposition) : 'SELLABLE'
          )
      )
    }));
  }
  @Post('documents/:kind/:id/post') post(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(z.enum(['DELIVERY', 'INVOICE', 'RETURN', 'CREDIT_NOTE']), k),
      id = validateInput(uuid, rawId),
      input = validateInput(postInvoice, raw);
    return this.run(
      r,
      t,
      kind,
      {
        DELIVERY: 'sales.delivery.post',
        INVOICE: 'sales.invoice.post',
        RETURN: 'sales.return',
        CREDIT_NOTE: 'sales.credit.issue'
      }[kind],
      true,
      Boolean(input.creditOverrideReason),
      async (c, x) => {
        await this.matchKind(c, x, id, kind);
        return { id: await this.posting.post(c, x, id, input) };
      },
      kind !== 'CREDIT_NOTE'
    );
  }
  @Post('documents/:kind/:id/reversal') reverse(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('kind') k: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(kinds, k),
      id = validateInput(uuid, rawId),
      v = validateInput(z.strictObject({ version: z.number().int().positive(), reason }), raw);
    return this.run(
      r,
      t,
      kind,
      'sales.reverse',
      true,
      true,
      async (c, x) => {
        await this.matchKind(c, x, id, kind);
        return { id: await this.settlement.reverse(c, x, id, v.version, v.reason) };
      },
      kind !== 'CREDIT_NOTE'
    );
  }
  @Post('credits/:id/allocations') allocate(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(
        z.strictObject({ invoiceId: uuid, amount: money, idempotencyKey: key }),
        raw
      );
    return this.run(r, t, 'CREDIT_NOTE', 'sales.credit.allocate', true, false, async (c, x) => ({
      id: await this.docs.idempotent(c, x, 'ALLOCATE', v.idempotencyKey, { id, v }, async () => {
        await this.settlement.allocate(c, x, id, v.invoiceId, v.amount);
        return id;
      })
    }));
  }
  @Get('credits/:id/allocations') allocations(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string
  ) {
    const id = validateInput(uuid, rawId);
    return this.run(r, t, 'CREDIT_NOTE', 'sales.read', false, false, async (c, x) => {
      await this.matchKind(c, x, id, 'CREDIT_NOTE');
      return (
        await c.query(
          'SELECT * FROM sv_data.sales_credit_allocation WHERE tenant_id=$1 AND credit_id=$2 ORDER BY created_at',
          [x.tenantId, id]
        )
      ).rows;
    });
  }
  @Post('allocations/:id/reversal') reverseAllocation(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(z.strictObject({ reason }), raw);
    return this.run(r, t, 'CREDIT_NOTE', 'sales.credit.allocate', true, true, async (c, x) => ({
      id: await this.settlement.reverseAllocation(c, x, id, v.reason)
    }));
  }
  @Put('credit-policy/:id') policy(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(
        z.strictObject({
          allowCredit: z.boolean(),
          blockOverdue: z.boolean(),
          acknowledgeSalesDomainOnly: z.literal(true)
        }),
        raw
      );
    return this.run(r, t, 'INVOICE', 'sales.credit.manage', true, true, async (c, x) => {
      if (!x.allowedOrganizations.includes(id))
        throw new ForbiddenException('Organization outside scope');
      await c.query(
        `INSERT INTO sv_data.sales_credit_policy(tenant_id,organization_id,allow_credit,block_overdue) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,organization_id) DO UPDATE SET allow_credit=$3,block_overdue=$4,version=sales_credit_policy.version+1`,
        [x.tenantId, id, v.allowCredit, v.blockOverdue]
      );
      await this.settlement.audit(c, x, 'SALES_CREDIT_POLICY', id, v);
      return { id };
    });
  }
  @Get('pos/registers') registers(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Query('warehouseId') raw: string
  ) {
    const id = validateInput(uuid, raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      false,
      false,
      async (c, x) => {
        await this.docs.common.assertScope(c, x, id);
        return (
          await c.query(
            'SELECT * FROM sv_data.pos_register WHERE tenant_id=$1 AND warehouse_id=$2 AND(cashier_user_id=$3 OR $4)',
            [x.tenantId, id, x.userId, x.effectivePermissions.includes('sales.pos.manage')]
          )
        ).rows;
      },
      false,
      true
    );
  }
  @Post('pos/registers') register(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Body() raw: unknown
  ) {
    const v = validateInput(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        warehouseId: uuid,
        cashierId: uuid.optional()
      }),
      raw
    );
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos.manage',
      true,
      true,
      async (c, x) => {
        await this.docs.common.assertScope(c, x, v.warehouseId);
        if (
          !(
            await c.query(
              'SELECT 1 FROM sv_control.membership WHERE tenant_id=$1 AND user_id=$2 AND active',
              [x.tenantId, v.cashierId ?? x.userId]
            )
          ).rowCount
        )
          throw new BadRequestException('Cashier must be an active tenant member');
        const row = (
          await c.query<{ id: string }>(
            'INSERT INTO sv_data.pos_register(tenant_id,name,warehouse_id,cashier_user_id) VALUES($1,$2,$3,$4) RETURNING id',
            [x.tenantId, v.name, v.warehouseId, v.cashierId ?? x.userId]
          )
        ).rows[0]!;
        await this.settlement.audit(c, x, 'POS_REGISTER_CREATED', row.id, v);
        return row;
      },
      false,
      true
    );
  }
  @Post('pos/sessions') open(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Body() raw: unknown
  ) {
    const v = validateInput(z.strictObject({ registerId: uuid, openingCash: money }), raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      true,
      false,
      async (c, x) => ({
        id: await this.settlement.openSession(c, x, v.registerId, v.openingCash)
      }),
      false,
      true
    );
  }
  @Get('pos/sessions') sessions(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Query('warehouseId') raw: string
  ) {
    const id = validateInput(uuid, raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      false,
      false,
      async (c, x) => {
        await this.docs.common.assertScope(c, x, id);
        return (
          await c.query(
            'SELECT s.*,r.name FROM sv_data.pos_session s JOIN sv_data.pos_register r ON(r.tenant_id,r.id)=(s.tenant_id,s.register_id) WHERE s.tenant_id=$1 AND r.warehouse_id=$2 AND(s.cashier_user_id=$3 OR $4) ORDER BY opened_at DESC LIMIT 100',
            [x.tenantId, id, x.userId, x.effectivePermissions.includes('sales.pos.manage')]
          )
        ).rows;
      },
      false,
      true
    );
  }
  @Get('pos/sessions/:id') summary(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') raw: string
  ) {
    const id = validateInput(uuid, raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      false,
      false,
      (c, x) => this.settlement.sessionSummary(c, x, id),
      false,
      true
    );
  }
  @Post('pos/sessions/:id/close') close(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(
        z.strictObject({ version: z.number().int().positive(), declaredCash: money }),
        raw
      );
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      true,
      false,
      async (c, x) => ({
        id: await this.settlement.closeSession(c, x, id, v.version, v.declaredCash)
      }),
      false,
      true
    );
  }
  @Post('pos/sessions/:id/cash') cash(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(
        z.strictObject({
          amount: z.string().regex(/^-?\d{1,10}(\.\d{1,4})?$/),
          reason,
          idempotencyKey: key
        }),
        raw
      );
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      true,
      false,
      async (c, x) => {
        await this.settlement.cash(c, x, id, v.amount, v.reason, v.idempotencyKey);
        return { id };
      },
      false,
      true
    );
  }

  @Post('pos/held/:id/checkout') held(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuid, rawId),
      v = validateInput(postInvoice.extend({ sessionId: uuid }), raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      true,
      Boolean(v.creditOverrideReason),
      async (c, x) => {
        if (!x.effectivePermissions.includes('sales.invoice.post'))
          throw new ForbiddenException('Invoice posting permission required');
        const session = await this.settlement.session(c, x, v.sessionId, true);
        const d = await this.docs.document(c, x, id, true);
        if (
          session.status !== 'OPEN' ||
          session.warehouse_id !== d.warehouse_id ||
          d.kind !== 'INVOICE' ||
          d.status !== 'DRAFT'
        )
          throw new ConflictException('Select a held invoice and open register in this warehouse');
        await c.query(
          'UPDATE sv_data.sales_document SET pos_session_id=$3 WHERE tenant_id=$1 AND id=$2',
          [x.tenantId, id, v.sessionId]
        );
        return { id: await this.posting.post(c, x, id, v) };
      },
      true,
      true
    );
  }
  @Post('pos/checkout') checkout(
    @Req() r: Request,
    @Param('tenantId') t: string,
    @Body() raw: unknown
  ) {
    const v = validateInput(checkout, raw);
    return this.run(
      r,
      t,
      'INVOICE',
      'sales.pos',
      true,
      Boolean(v.creditOverrideReason),
      async (c, x) => {
        if (!x.effectivePermissions.includes('sales.invoice.post'))
          throw new ForbiddenException('Invoice posting permission required');
        const s = await this.settlement.session(c, x, v.sessionId, true);
        if (s.status !== 'OPEN' || s.warehouse_id !== v.warehouseId)
          throw new ConflictException('Select an open session in this warehouse');
        return {
          id: await this.docs.idempotent(c, x, 'CHECKOUT', v.idempotencyKey, v, async () => {
            const input = saleInput.parse(
              Object.fromEntries(
                Object.entries(v).filter(
                  ([k]) =>
                    !['idempotencyKey', 'sessionId', 'payments', 'creditOverrideReason'].includes(k)
                )
              )
            );
            input.source = 'POS';
            const p = await this.docs.prepare(c, x, input, 'INVOICE');
            const d = await this.docs.insert(c, x, 'INVOICE', input, p);
            await c.query(
              'UPDATE sv_data.sales_document SET pos_session_id=$3 WHERE tenant_id=$1 AND id=$2',
              [x.tenantId, d.id, v.sessionId]
            );
            return this.posting.post(c, x, d.id, {
              version: d.version,
              payments: v.payments,
              creditOverrideReason: v.creditOverrideReason
            });
          })
        };
      },
      true,
      true
    );
  }
}
