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
import { purchaseCatalog } from './purchase-catalog.js';
import { PurchaseImportService } from './purchase-import.service.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { PurchasePostingService } from './purchase-posting.service.js';
import { PurchaseReceiptService } from './purchase-receipt.service.js';
import { PurchaseSchemeService } from './purchase-scheme.service.js';
import { PurchaseTemplateService } from './purchase-template.service.js';
import { parseXlsxBase64 } from '../onboarding-readiness/xlsx-ooxml.helper.js';
import { parseCsvText } from '../onboarding-readiness/csv-import.helper.js';
import {
  createOrder,
  editOrder,
  orderInput,
  orderTransition,
  purchaseActions,
  purchaseKind,
  purchaseList,
  receiptInput,
  directPurchase,
  invoiceInput,
  returnInput,
  debitNoteInput,
  purchaseReversal,
  purchaseTemplateCreate,
  purchaseTemplateEdit,
  purchaseTemplateList,
  purchaseOrderImportPreviewSchema,
  purchaseSchemeCreateSchema,
  purchaseSchemeEditSchema,
  purchaseSchemeListSchema,
  purchaseSchemeTransitionSchema,
  purchaseSchemeEligibleQuerySchema,
  purchaseSchemePreviewSchema,
  purchaseApplyLineSchemeSchema,
  purchaseRemoveLineSchemeSchema,
  type PurchaseKind
} from './purchase.schemas.js';

@ApiTags('Purchase Management')
@ApiBearerAuth()
@UseGuards(TenantAuthGuard)
@Controller('v1/tenants/:tenantId/purchase')
export class PurchaseController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(PurchaseOrderService) private readonly orders: PurchaseOrderService,
    @Inject(PurchaseReceiptService) private readonly receipts: PurchaseReceiptService,
    @Inject(PurchasePostingService) private readonly posting: PurchasePostingService,
    @Inject(PurchaseTemplateService) private readonly templates: PurchaseTemplateService,
    @Inject(PurchaseImportService) private readonly imports: PurchaseImportService,
    @Inject(PurchaseSchemeService) private readonly schemes: PurchaseSchemeService
  ) {}

  private async run<T>(
    request: Request,
    rawTenantId: string,
    kind: PurchaseKind,
    permission: string,
    write: boolean,
    admin: boolean,
    callback: (client: PoolClient, ctx: VerifiedTenantContext) => Promise<T>,
    inventoryPermission?: string
  ): Promise<T> {
    const identity =
      (request as RequestWithTenantIdentity).svAuthIdentity ??
      (await this.auth.verifyRequest(request));
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const declaredChannel = extractDeclaredChannel(request);
    return this.db.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: purchaseCatalog[kind].feature,
        moduleCode: purchaseCatalog[kind].feature,
        requireModuleImplemented: true,
        requiredPermission: permission,
        write,
        admin,
        declaredChannel
      });
      if (inventoryPermission) {
        await verifyTenantContext(client, identity, tenantId, {
          category: 'COMMERCIAL_MODULE',
          featureCode: 'inventory',
          moduleCode: 'inventory',
          requireModuleImplemented: true,
          requiredPermission: inventoryPermission,
          write: true,
          admin: false,
          declaredChannel
        });
      }
      return callback(client, ctx);
    });
  }

  @Get('organizations/:id/matching')
  async readMatching(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string
  ) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.read',
      false,
      false,
      async (client, ctx) => {
        if (!ctx.allowedOrganizations.includes(id))
          throw new ForbiddenException('Organization is outside purchase scope');
        return { matching: await this.posting.matchingMode(client, ctx.tenantId, id) };
      }
    );
  }

  @Put('organizations/:id/matching')
  async configureMatching(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const { matching } = validateInput(
      z.strictObject({ matching: z.enum(['TWO_WAY', 'THREE_WAY']) }),
      raw
    );
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.settings.manage',
      true,
      true,
      (client, ctx) => this.posting.configureMatching(client, ctx, id, matching)
    );
  }

  @Get('documents')
  async list(@Req() request: Request, @Param('tenantId') tenantId: string, @Query() raw: unknown) {
    const query = validateInput(purchaseList, raw);
    return this.run(request, tenantId, query.kind, 'purchase.read', false, false, (client, ctx) =>
      this.orders.list(client, ctx, query)
    );
  }

  @Get('templates')
  async listTemplates(@Req() request: Request, @Param('tenantId') tenantId: string, @Query() raw: unknown) {
    const query = validateInput(purchaseTemplateList, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.read', false, false, (client, ctx) => this.templates.list(client, ctx, query));
  }

  @Get('templates/download/xlsx')
  async downloadTemplateXlsx(@Req() request: Request, @Param('tenantId') tenantId: string) {
    return this.run(request, tenantId, 'ORDER', 'purchase.template.read', false, false, async () =>
      this.imports.buildImportTemplate('XLSX')
    );
  }

  @Get('orders/import-template')
  async downloadOrderImportTemplate(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query('format') rawFormat?: string
  ) {
    const format = validateInput(z.enum(['CSV', 'XLSX']).default('XLSX'), rawFormat);
    return this.run(request, tenantId, 'ORDER', 'purchase.order.create', false, false, async () =>
      this.imports.buildImportTemplate(format)
    );
  }

  @Post('orders/import-preview')
  async previewOrderImport(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(purchaseOrderImportPreviewSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.order.create', false, false, (client, ctx) =>
      this.imports.previewOrderImport(client, ctx, input)
    );
  }

  @Get('schemes')
  async listSchemes(@Req() request: Request, @Param('tenantId') tenantId: string, @Query() raw: unknown) {
    const query = validateInput(purchaseSchemeListSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.read', false, false, (client, ctx) =>
      this.schemes.list(client, ctx, query)
    );
  }

  @Get('schemes/eligible')
  async discoverEligibleSchemes(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query() raw: unknown
  ) {
    const query = validateInput(purchaseSchemeEligibleQuerySchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.read', false, false, (client, ctx) =>
      this.schemes.discoverEligible(client, ctx, query)
    );
  }

  @Post('schemes/preview')
  async previewScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() raw: unknown
  ) {
    const input = validateInput(purchaseSchemePreviewSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.read', false, false, (client, ctx) =>
      this.schemes.previewBenefit(client, ctx, input)
    );
  }

  @Get('schemes/:schemeId')
  async getScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.read', false, false, (client, ctx) =>
      this.schemes.detail(client, ctx, schemeId)
    );
  }

  @Post('schemes')
  async createScheme(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(purchaseSchemeCreateSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.manage', true, false, (client, ctx) =>
      this.schemes.create(client, ctx, input)
    );
  }

  @Patch('schemes/:schemeId')
  async editScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const input = validateInput(purchaseSchemeEditSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.manage', true, false, (client, ctx) =>
      this.schemes.update(client, ctx, schemeId, input)
    );
  }

  @Post('schemes/:schemeId/submit')
  async submitScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const { version, reason } = validateInput(purchaseSchemeTransitionSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.manage', true, false, (client, ctx) =>
      this.schemes.transition(client, ctx, schemeId, 'SUBMIT', version, reason)
    );
  }

  @Post('schemes/:schemeId/approve')
  async approveScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const { version, reason } = validateInput(purchaseSchemeTransitionSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.approve', true, true, (client, ctx) =>
      this.schemes.transition(client, ctx, schemeId, 'APPROVE', version, reason)
    );
  }

  @Post('schemes/:schemeId/reject')
  async rejectScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const { version, reason } = validateInput(purchaseSchemeTransitionSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.approve', true, true, (client, ctx) =>
      this.schemes.transition(client, ctx, schemeId, 'REJECT', version, reason)
    );
  }

  @Post('schemes/:schemeId/activate')
  async activateScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const { version, reason } = validateInput(purchaseSchemeTransitionSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.activate', true, true, (client, ctx) =>
      this.schemes.transition(client, ctx, schemeId, 'ACTIVATE', version, reason)
    );
  }

  @Post('schemes/:schemeId/deactivate')
  async deactivateScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('schemeId') rawSchemeId: string,
    @Body() raw: unknown
  ) {
    const schemeId = validateInput(uuidSchema, rawSchemeId);
    const { version, reason } = validateInput(purchaseSchemeTransitionSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.scheme.activate', true, true, (client, ctx) =>
      this.schemes.transition(client, ctx, schemeId, 'DEACTIVATE', version, reason)
    );
  }

  @Post('orders/:id/lines/:lineId/scheme')
  async applyOrderLineScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Param('lineId') rawLineId: string,
    @Body() raw: unknown
  ) {
    const orderId = validateInput(uuidSchema, rawId);
    const lineId = validateInput(uuidSchema, rawLineId);
    const { schemeId, reason } = validateInput(purchaseApplyLineSchemeSchema, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.order.edit', true, false, (client, ctx) =>
      this.schemes.applyToOrderLine(client, ctx, orderId, lineId, schemeId, reason)
    );
  }

  @Delete('orders/:id/lines/:lineId/scheme')
  async removeOrderLineScheme(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Param('lineId') rawLineId: string,
    @Body() raw: unknown
  ) {
    const orderId = validateInput(uuidSchema, rawId);
    const lineId = validateInput(uuidSchema, rawLineId);
    const { schemeId, reason } = validateInput(purchaseRemoveLineSchemeSchema, raw ?? {});
    return this.run(request, tenantId, 'ORDER', 'purchase.order.edit', true, false, (client, ctx) =>
      this.schemes.removeFromOrderLine(client, ctx, orderId, lineId, schemeId, reason)
    );
  }

  @Post('orders/:id/recalculate-schemes')
  async recalculateOrderSchemes(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string
  ) {
    const orderId = validateInput(uuidSchema, rawId);
    return this.run(request, tenantId, 'ORDER', 'purchase.order.edit', true, false, (client, ctx) =>
      this.schemes.recalculateOrderSchemes(client, ctx, orderId)
    );
  }

  @Get('orders/:id/schemes/history')
  async listOrderSchemeHistory(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string
  ) {
    const orderId = validateInput(uuidSchema, rawId);
    return this.run(request, tenantId, 'ORDER', 'purchase.read', false, false, (client, ctx) =>
      this.schemes.appliedHistory(client, ctx, orderId)
    );
  }

  @Post('imports/preview')
  async previewPurchaseImport(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(z.strictObject({ sourceFormat: z.enum(['CSV', 'XLSX']), csvText: z.string().max(5_000_000).optional(), xlsxBase64: z.string().max(8_000_000).optional() }), raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.read', false, false, async () => {
      if (input.sourceFormat === 'CSV') {
        if (!input.csvText) throw new BadRequestException('csvText is required');
        const parsed = parseCsvText(input.csvText);
        return { headers: parsed.headers, rows: parsed.rows.map((row) => row.values), sourceFormat: 'CSV' as const };
      }
      if (!input.xlsxBase64) throw new BadRequestException('xlsxBase64 is required');
      const parsed = parseXlsxBase64(input.xlsxBase64);
      return { headers: parsed.headers, rows: parsed.rows.map((row) => row.values), sourceFormat: 'XLSX' as const };
    });
  }

  @Get('templates/:id')
  async templateDetail(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string) {
    const id = validateInput(uuidSchema, rawId);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.read', false, false, (client, ctx) => this.templates.detail(client, ctx, id));
  }

  @Post('templates')
  async createTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(purchaseTemplateCreate, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.create', true, false, (client, ctx) => this.templates.create(client, ctx, input));
  }

  @Patch('templates/:id')
  async editTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(purchaseTemplateEdit, raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.edit', true, false, (client, ctx) => this.templates.update(client, ctx, id, input));
  }

  @Post('templates/:id/archive')
  async archiveTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId);
    const { version } = validateInput(z.strictObject({ version: z.number().int().positive() }), raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.edit', true, false, (client, ctx) => this.templates.setStatus(client, ctx, id, 'ARCHIVED', version));
  }

  @Post('templates/:id/restore')
  async restoreTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId);
    const { version } = validateInput(z.strictObject({ version: z.number().int().positive() }), raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.edit', true, false, (client, ctx) => this.templates.setStatus(client, ctx, id, 'ACTIVE', version));
  }

  @Post('templates/:id/clone')
  async cloneTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId);
    const { name } = validateInput(z.strictObject({ name: z.string().trim().min(1).max(120) }), raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.create', true, false, (client, ctx) => this.templates.clone(client, ctx, id, name));
  }

  @Delete('templates/:id')
  async deleteTemplate(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('id') rawId: string, @Body() raw: unknown) {
    const id = validateInput(uuidSchema, rawId);
    const { version } = validateInput(z.strictObject({ version: z.number().int().positive() }), raw);
    return this.run(request, tenantId, 'ORDER', 'purchase.template.delete', true, false, (client, ctx) => this.templates.remove(client, ctx, id, version));
  }

  @Get('documents/:kind/:id')
  async detail(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('kind') rawKind: string,
    @Param('id') rawId: string
  ) {
    const kind = validateInput(purchaseKind, rawKind);
    const id = validateInput(uuidSchema, rawId);
    return this.run(request, tenantId, kind, 'purchase.read', false, false, (client, ctx) =>
      this.orders.detail(client, ctx, kind, id)
    );
  }

  @Post('quotes/:kind')
  async quote(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('kind') rawKind: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(z.enum(['ORDER', 'INVOICE']), rawKind);
    const input = validateInput(orderInput, raw);
    return this.run(request, tenantId, kind, 'purchase.cost.read', false, false, (client, ctx) =>
      this.orders.quote(client, ctx, input, kind)
    );
  }

  @Post('orders')
  async create(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const { idempotencyKey, ...input } = validateInput(createOrder, raw);
    return this.run(
      request,
      tenantId,
      'ORDER',
      'purchase.order.create',
      true,
      false,
      async (client, ctx) => ({
        id: await this.orders.idempotent(
          client,
          ctx,
          'PURCHASE_ORDER_CREATE',
          idempotencyKey,
          input,
          () => this.orders.saveOrder(client, ctx, input)
        )
      })
    );
  }

  @Patch('orders/:id')
  async edit(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const { version, ...input } = validateInput(editOrder, raw);
    const id = validateInput(uuidSchema, rawId);
    return this.run(
      request,
      tenantId,
      'ORDER',
      'purchase.order.edit',
      true,
      false,
      async (client, ctx) => {
        const order = await this.orders.document(client, ctx, 'ORDER', id, true);
        if (order.status !== 'DRAFT' || order.version !== version) {
          throw new ConflictException('Only the current draft version can be edited');
        }
        return { id: await this.orders.saveOrder(client, ctx, input, order) };
      }
    );
  }

  @Post('orders/:id/actions/:action')
  async transition(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Param('action') rawAction: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const action = validateInput(purchaseActions, rawAction);
    const { version, reason } = validateInput(orderTransition, raw);
    const approval = action === 'APPROVE';
    const permission = approval
      ? 'purchase.order.approve'
      : action === 'CANCEL'
        ? 'purchase.cancel'
        : 'purchase.order.edit';
    return this.run(
      request,
      tenantId,
      'ORDER',
      permission,
      true,
      approval || action === 'CANCEL',
      async (client, ctx) => {
        const order = await this.orders.document(client, ctx, 'ORDER', id, true);
        await this.orders.orderTransition(client, ctx, order, action, version, reason);
        return { id };
      }
    );
  }

  @Post('orders/:id/receipts')
  async receipt(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(receiptInput, raw);
    return this.run(
      request,
      tenantId,
      'RECEIPT',
      'purchase.receipt.post',
      true,
      false,
      async (client, ctx) => ({ id: await this.receipts.post(client, ctx, id, input) }),
      'inventory.post'
    );
  }

  @Post('orders/:id/invoices')
  async invoice(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(invoiceInput, raw);
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.invoice.post',
      true,
      false,
      async (client, ctx) => ({ id: await this.posting.invoice(client, ctx, id, input) })
    );
  }

  @Post('orders/:id/invoice-drafts')
  async invoiceDraft(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(invoiceInput, raw);
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.invoice.post',
      true,
      false,
      async (client, ctx) => ({ id: await this.posting.invoice(client, ctx, id, input, true) })
    );
  }

  @Post('invoice-drafts/:id/post')
  async postInvoiceDraft(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const { version } = validateInput(
      z.strictObject({ version: z.number().int().positive() }),
      raw
    );
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.invoice.post',
      true,
      false,
      async (client, ctx) => ({ id: await this.posting.postInvoiceDraft(client, ctx, id, version) })
    );
  }

  @Post('invoice-drafts/:id/cancel')
  async cancelInvoiceDraft(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const { version, reason } = validateInput(purchaseReversal, raw);
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.cancel',
      true,
      true,
      async (client, ctx) => ({
        id: await this.posting.cancelInvoiceDraft(client, ctx, id, version, reason)
      })
    );
  }

  @Post('direct')
  async direct(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() raw: unknown) {
    const input = validateInput(directPurchase, raw);
    return this.run(
      request,
      tenantId,
      'INVOICE',
      'purchase.invoice.post',
      true,
      false,
      async (client, ctx) => {
        if (!ctx.effectivePermissions.includes('purchase.receipt.post')) {
          throw new ForbiddenException('Direct purchase requires goods receipt posting permission');
        }
        return { id: await this.posting.direct(client, ctx, input) };
      },
      'inventory.post'
    );
  }

  @Post('receipts/:id/returns')
  async returnGoods(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(returnInput, raw);
    return this.run(
      request,
      tenantId,
      'RETURN',
      'purchase.return.post',
      true,
      false,
      async (client, ctx) => ({ id: await this.posting.returnGoods(client, ctx, id, input) }),
      'inventory.post'
    );
  }

  @Post('returns/:id/debit-notes')
  async debitNote(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const id = validateInput(uuidSchema, rawId);
    const input = validateInput(debitNoteInput, raw);
    return this.run(
      request,
      tenantId,
      'DEBIT_NOTE',
      'purchase.debit_note.create',
      true,
      false,
      async (client, ctx) => ({ id: await this.posting.debitNote(client, ctx, id, input) })
    );
  }

  @Post('documents/:kind/:id/reversal')
  async reverse(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('kind') rawKind: string,
    @Param('id') rawId: string,
    @Body() raw: unknown
  ) {
    const kind = validateInput(purchaseKind, rawKind);
    if (kind === 'ORDER') throw new BadRequestException('Purchase orders use cancellation');
    const id = validateInput(uuidSchema, rawId);
    const { version, reason } = validateInput(purchaseReversal, raw);
    return this.run(
      request,
      tenantId,
      kind,
      'purchase.reverse',
      true,
      true,
      async (client, ctx) => {
        await this.posting.reverse(client, ctx, kind, id, version, reason);
        return { id };
      },
      kind === 'RECEIPT' || kind === 'RETURN' ? 'inventory.reverse' : undefined
    );
  }
}
