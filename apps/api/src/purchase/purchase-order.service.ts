import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { allocateDocumentNumber, executeIdempotent } from '@sv/database';
import {
  calculateGstTaxBreakdown,
  formatScaledDecimal,
  parseDecimalScaled,
  type TaxRoundingMode,
  type TaxType
} from '@sv/shared-types';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ApprovalService } from '../automation/approval.service.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { InventoryLocationService } from '../inventory/inventory-location.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { purchaseCatalog } from './purchase-catalog.js';
import type { OrderInput, PurchaseAction, PurchaseKind } from './purchase.schemas.js';

export interface PurchaseDocument {
  id: string;
  kind: PurchaseKind;
  number: string;
  status: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  financial_year_id: string;
  document_date: string;
  expected_delivery_date: string | null;
  reference: string | null;
  payment_terms: string;
  remarks: string;
  currency: string;
  freight: string;
  additional_charges: string;
  rounding: string;
  total: string;
  version: number;
  owner_user_id: string;
  order_id: string | null;
  source_document_id: string | null;
  inventory_transaction_id: string | null;
  record_type_id: string | null;
  custom_data_json: Record<string, unknown>;
}

export interface PurchaseLine {
  id: string;
  line_number: number;
  product_id: string;
  uom_id: string;
  quantity: string;
  base_quantity: string;
  outstanding_base_quantity?: string;
  unit_price: string;
  unit_discount: string;
  gross_amount: string;
  tax_snapshot: Record<string, unknown>;
  location_id: string | null;
  batch_id: string | null;
  serial_numbers: string[];
}

const transitions: Record<PurchaseAction, { from: string[]; to: string }> = {
  SUBMIT: { from: ['DRAFT'], to: 'PENDING_APPROVAL' },
  APPROVE: { from: ['PENDING_APPROVAL'], to: 'APPROVED' },
  CONFIRM: { from: ['APPROVED'], to: 'CONFIRMED' },
  CLOSE: { from: ['FULLY_RECEIVED'], to: 'CLOSED' },
  CANCEL: { from: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'CONFIRMED'], to: 'CANCELLED' }
};

const documentPrefixes: Record<PurchaseKind, string> = {
  ORDER: 'PO-',
  RECEIPT: 'GRN-',
  INVOICE: 'PI-',
  RETURN: 'PR-',
  DEBIT_NOTE: 'PDN-'
};

@Injectable()
export class PurchaseOrderService {
  constructor(
    @Inject(InventoryLocationService) private readonly locations: InventoryLocationService,
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService
  ) {}

  async assertScope(client: PoolClient, ctx: VerifiedTenantContext, warehouseId: string) {
    const scope = await this.locations.assertWarehouseHierarchyAndScope(
      client,
      ctx.tenantId,
      ctx,
      warehouseId
    );
    if (
      ctx.role !== 'OWNER' &&
      ctx.role !== 'ADMIN' &&
      (!ctx.allowedBranches.includes(scope.branchId) ||
        !ctx.allowedWarehouses.includes(warehouseId))
    ) {
      throw new ForbiddenException(
        'Purchase operations require assigned branch and warehouse scope'
      );
    }
    return scope;
  }

  async document(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    kind: PurchaseKind,
    id: string,
    lock = false
  ): Promise<PurchaseDocument> {
    const result = await client.query<PurchaseDocument>(
      `SELECT *, document_date::text, expected_delivery_date::text, freight::text,
              additional_charges::text, rounding::text, total::text
       FROM sv_data.purchase_document WHERE tenant_id = $1 AND kind = $2 AND id = $3
       ${lock ? 'FOR UPDATE' : ''}`,
      [ctx.tenantId, kind, id]
    );
    const document = result.rows[0];
    if (!document) throw new NotFoundException('Purchase document not found');
    const scope = await this.assertScope(client, ctx, document.warehouse_id);
    if (
      scope.organizationId !== document.organization_id ||
      scope.branchId !== document.branch_id
    ) {
      throw new ConflictException('Purchase document warehouse hierarchy has changed');
    }
    return document;
  }

  async lines(client: PoolClient, tenantId: string, documentId: string): Promise<PurchaseLine[]> {
    return (
      await client.query<PurchaseLine>(
        `SELECT *, quantity::text, base_quantity::text, unit_price::text, unit_discount::text, gross_amount::text
       FROM sv_data.purchase_document_line
       WHERE tenant_id = $1 AND document_id = $2 ORDER BY line_number`,
        [tenantId, documentId]
      )
    ).rows;
  }

  async detail(client: PoolClient, ctx: VerifiedTenantContext, kind: PurchaseKind, id: string) {
    const document = await this.document(client, ctx, kind, id);
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      ctx.tenantId,
      purchaseCatalog[kind].object,
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'read', 'Purchase document');
    const lines = await this.lines(client, ctx.tenantId, id);
    if (kind === 'ORDER') {
      const progress = (
        await client.query<{ id: string; outstanding: string }>(
          `SELECT l.id, (l.base_quantity - coalesce(sum(m.base_quantity) FILTER (
           WHERE child.status='POSTED' AND child.kind='RECEIPT'),0))::text AS outstanding
         FROM sv_data.purchase_document_line l
         LEFT JOIN sv_data.purchase_document_match m ON (m.tenant_id,m.matched_line_id)=(l.tenant_id,l.id)
         LEFT JOIN sv_data.purchase_document_line ml ON (ml.tenant_id,ml.id)=(m.tenant_id,m.line_id)
         LEFT JOIN sv_data.purchase_document child ON (child.tenant_id,child.id)=(ml.tenant_id,ml.document_id)
         WHERE l.tenant_id=$1 AND l.document_id=$2 GROUP BY l.id`,
          [ctx.tenantId, id]
        )
      ).rows;
      const outstanding = new Map(progress.map((line) => [line.id, line.outstanding]));
      for (const line of lines) line.outstanding_base_quantity = outstanding.get(line.id);
    }
    const history = (
      await client.query(
        `SELECT version, action, status, reason, actor_user_id, created_at
       FROM sv_data.purchase_document_history WHERE tenant_id = $1 AND document_id = $2
       ORDER BY version`,
        [ctx.tenantId, id]
      )
    ).rows;
    return {
      ...this.maskAmounts(ctx, meta, document),
      custom_data_json: this.adapter.sanitizeCustomData(ctx, meta, document.custom_data_json),
      lines: lines.map((line) =>
        this.canReadCost(ctx, meta)
          ? line
          : {
              ...line,
              unit_price: null,
              unit_discount: null,
              gross_amount: null,
              tax_snapshot: null
            }
      ),
      history: history.map((entry) =>
        this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'remarks')
          ? entry
          : { ...entry, reason: null }
      )
    };
  }

  private canReadCost(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>
  ): boolean {
    return (
      ctx.effectivePermissions.includes('purchase.cost.read') &&
      [
        'unit_price',
        'unit_discount',
        'tax_snapshot',
        'freight',
        'additional_charges',
        'rounding',
        'total'
      ].every((field) => this.adapter.isCoreFieldReadable(ctx, meta.flsMap, field))
    );
  }

  private maskAmounts(
    ctx: VerifiedTenantContext,
    meta: Awaited<ReturnType<StandardObjectAdapterService['resolveStandardMetadata']>>,
    document: PurchaseDocument
  ) {
    const { custom_data_json: customData, ...header } = document;
    void customData;
    const readable = (field: string) => this.adapter.isCoreFieldReadable(ctx, meta.flsMap, field);
    const masked = {
      ...header,
      number: readable('number') ? header.number : 'Restricted',
      reference: readable('reference') ? header.reference : null,
      payment_terms: readable('payment_terms') ? header.payment_terms : '',
      remarks: readable('remarks') ? header.remarks : ''
    };
    return this.canReadCost(ctx, meta)
      ? masked
      : { ...masked, freight: null, additional_charges: null, rounding: null, total: null };
  }

  async list(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    query: {
      kind: PurchaseKind;
      warehouseId: string;
      search?: string;
      orderId?: string;
      status?: string;
      needsInvoiceMatching?: boolean;
      offset: number;
      limit: number;
    }
  ) {
    await this.assertScope(client, ctx, query.warehouseId);
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      ctx.tenantId,
      purchaseCatalog[query.kind].object,
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'read', 'Purchase document');
    const readNumber = this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'number');
    const readReference = this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'reference');
    const rows = (
      await client.query<PurchaseDocument>(
        `SELECT *, document_date::text, expected_delivery_date::text, freight::text,
              additional_charges::text, rounding::text, total::text
       FROM sv_data.purchase_document p
       WHERE tenant_id = $1 AND kind = $2 AND warehouse_id = $3
         AND ($4::text = '' OR ($9::boolean AND strpos(lower(number), lower($4)) > 0)
           OR ($10::boolean AND strpos(lower(coalesce(reference, '')), lower($4)) > 0))
         AND ($7::uuid IS NULL OR order_id = $7)
         AND ($8::text IS NULL OR status = $8)
         AND (NOT $11::boolean OR (
           p.kind='RECEIPT' AND p.status='POSTED' AND p.order_id IS NOT NULL
           AND coalesce((SELECT os.purchase_invoice_matching FROM sv_data.organization_settings os
             WHERE (os.tenant_id,os.organization_id)=(p.tenant_id,p.organization_id)), 'THREE_WAY')='THREE_WAY'
           AND EXISTS (
             SELECT 1 FROM sv_data.purchase_document_line rl
             WHERE (rl.tenant_id,rl.document_id)=(p.tenant_id,p.id) AND rl.base_quantity > coalesce((
               SELECT sum(m.base_quantity) FROM sv_data.purchase_document_match m
               JOIN sv_data.purchase_document_line dl ON (dl.tenant_id,dl.id)=(m.tenant_id,m.line_id)
               JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(dl.tenant_id,dl.document_id)
               WHERE (m.tenant_id,m.matched_line_id)=(rl.tenant_id,rl.id)
                 AND d.status='POSTED' AND d.kind IN ('INVOICE','RETURN')
             ),0)
           )
         ))
       ORDER BY p.document_date DESC, p.id DESC LIMIT $5 OFFSET $6`,
        [
          ctx.tenantId,
          query.kind,
          query.warehouseId,
          query.search ?? '',
          query.limit + 1,
          query.offset,
          query.orderId ?? null,
          query.status ?? null,
          readNumber,
          readReference,
          query.needsInvoiceMatching ?? false
        ]
      )
    ).rows;
    return {
      items: rows.slice(0, query.limit).map((row) => this.maskAmounts(ctx, meta, row)),
      hasMore: rows.length > query.limit
    };
  }

  async financialYear(
    client: PoolClient,
    tenantId: string,
    organizationId: string,
    date: string,
    id?: string
  ) {
    const rows = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.financial_year
       WHERE tenant_id = $1 AND organization_id = $2 AND $3::date BETWEEN starts_on AND ends_on
         AND status = 'OPEN' AND ($4::uuid IS NULL OR id = $4)
       ORDER BY id LIMIT 2 FOR SHARE`,
        [tenantId, organizationId, date, id ?? null]
      )
    ).rows;
    if (rows.length !== 1)
      throw new BadRequestException('Select an open financial year covering the purchase date');
    return rows[0]!.id;
  }

  async number(
    client: PoolClient,
    tenantId: string,
    organizationId: string,
    branchId: string,
    kind: PurchaseKind
  ) {
    const documentType = `PURCHASE_${kind}`;
    await client.query(
      `INSERT INTO sv_data.number_sequence (tenant_id, organization_id, branch_id, document_type, prefix)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, organization_id, branch_id, document_type) DO NOTHING`,
      [tenantId, organizationId, branchId, documentType, documentPrefixes[kind]]
    );
    return allocateDocumentNumber(client, { tenantId, organizationId, branchId, documentType });
  }

  async history(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    action: string,
    status: string,
    version: number,
    reason?: string
  ) {
    await client.query(
      `INSERT INTO sv_data.purchase_document_history
        (tenant_id, document_id, action, status, version, reason, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [ctx.tenantId, id, action, status, version, reason ?? null, ctx.userId]
    );
  }

  async idempotent(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    operation: string,
    key: string,
    body: unknown,
    work: () => Promise<string>
  ) {
    const idempotencyKey = `purchase:${key}`;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([operation, ctx.userId, body]))
      .digest('hex');
    // Serialize the absent-row case before calling the shared idempotency utility.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${ctx.tenantId}:${idempotencyKey}`
    ]);
    const existing = (
      await client.query<{ request_hash: string }>(
        'SELECT request_hash FROM sv_data.idempotency_record WHERE tenant_id = $1 AND idempotency_key = $2',
        [ctx.tenantId, idempotencyKey]
      )
    ).rows[0];
    if (existing && existing.request_hash !== requestHash) {
      throw new ConflictException('Idempotency key was already used for another purchase request');
    }
    const result = await executeIdempotent(
      client,
      { tenantId: ctx.tenantId, idempotencyKey, operation, requestHash },
      async () => ({ statusCode: 201, body: { id: await work() } })
    );
    // Replays must re-evaluate current scope and object authorization too.
    const replayDoc = (
      await client.query<{ kind: PurchaseKind }>(
        'SELECT kind FROM sv_data.purchase_document WHERE tenant_id=$1 AND id=$2',
        [ctx.tenantId, result.body.id]
      )
    ).rows[0];
    if (!replayDoc) throw new NotFoundException('Purchase document not found');
    await this.document(client, ctx, replayDoc.kind, result.body.id);
    const replayMeta = await this.adapter.resolveStandardMetadata(
      client,
      ctx.tenantId,
      purchaseCatalog[replayDoc.kind].object,
      ctx
    );
    this.adapter.assertStandardObjectAction(replayMeta, 'create', 'Purchase document');
    return result.body.id;
  }

  async orderTerms(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: OrderInput,
    current?: PurchaseDocument,
    object: 'purchase_order' | 'goods_receipt' = 'purchase_order'
  ) {
    const scope = await this.assertScope(client, ctx, input.warehouseId);
    if (scope.organizationId !== input.organizationId || scope.branchId !== input.branchId) {
      throw new BadRequestException('Organization and branch must match the selected warehouse');
    }
    if (input.expectedDeliveryDate && input.expectedDeliveryDate < input.documentDate) {
      throw new BadRequestException('Expected delivery cannot precede the purchase date');
    }

    const supplier = (
      await client.query<{ name: string; supplier_code: string; gstin: string | null; payment_terms: string }>(
        `SELECT name, supplier_code, gstin, payment_terms FROM sv_data.supplier
       WHERE tenant_id = $1 AND id = $2 AND active AND NOT archived
         AND (organization_id IS NULL OR organization_id = $3) AND (branch_id IS NULL OR branch_id = $4)`,
        [ctx.tenantId, input.supplierId, input.organizationId, input.branchId]
      )
    ).rows[0];
    if (!supplier) throw new BadRequestException('Select an active supplier in the purchase scope');
    const org = (
      await client.query<{ code: string; name: string; gstin: string | null; currency: string }>(
        `SELECT o.code, o.name, o.gstin, coalesce(s.base_currency, 'INR') AS currency
       FROM sv_data.organization o
       LEFT JOIN sv_data.organization_settings s ON (s.tenant_id, s.organization_id) = (o.tenant_id, o.id)
       WHERE o.tenant_id = $1 AND o.id = $2 AND o.active`,
        [ctx.tenantId, input.organizationId]
      )
    ).rows[0];
    if (!org) throw new BadRequestException('Purchase organization is inactive');
    const financialYearId = await this.financialYear(
      client,
      ctx.tenantId,
      input.organizationId,
      input.documentDate,
      input.financialYearId
    );
    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, object, ctx);
    this.adapter.assertStandardObjectAction(meta, current ? 'update' : 'create', 'Purchase order');
    this.adapter.assertCoreFieldEditsPermitted(ctx, meta, [
      'supplier_id',
      'organization_id',
      'branch_id',
      'warehouse_id',
      'document_date',
      'expected_delivery_date',
      'payment_terms',
      'freight',
      'additional_charges',
      'remarks',
      'unit_price',
      'unit_discount'
    ]);
    const extension = await this.adapter.validateCustomFieldsRecordTypeAndRules(
      client,
      ctx.tenantId,
      ctx,
      meta,
      {
        isCreate: !current,
        recordTypeId: input.recordTypeId ?? current?.record_type_id,
        suppliedCustomData: input.customData,
        existingCustomData: current?.custom_data_json,
        mergedCoreValues: {
          supplier_id: input.supplierId,
          organization_id: input.organizationId,
          branch_id: input.branchId,
          warehouse_id: input.warehouseId,
          document_date: input.documentDate,
          remarks: input.remarks ?? ''
        }
      }
    );
    const lines = [];
    let total =
      parseDecimalScaled(input.freight ?? '0', 4) +
      parseDecimalScaled(input.additionalCharges ?? '0', 4);
    for (const line of input.lines) {
      const result = await this.calculateLine(
        client,
        ctx.tenantId,
        input,
        line,
        supplier.gstin,
        org.gstin,
        `${supplier.name} (${supplier.supplier_code})`,
        `${org.name} (${org.code})`
      );
      total += parseDecimalScaled(result.tax.gross_amount, 4);
      lines.push(result);
    }
    return {
      meta,
      extension,
      lines,
      total: formatScaledDecimal(total, 4, 4),
      financialYearId,
      currency: org.currency,
      paymentTerms: input.paymentTerms ?? supplier.payment_terms
    };
  }

  private async calculateLine(
    client: PoolClient,
    tenantId: string,
    input: OrderInput,
    line: OrderInput['lines'][number],
    supplierGstin: string | null,
    organizationGstin: string | null,
    supplierLabel: string,
    organizationLabel: string
  ) {
    const row = (
      await client.query<{
        base_uom_id: string;
        tax_inclusive: boolean;
        rate_id: string | null;
        tax_code: string;
        tax_type: TaxType;
        rate_percent: string;
        cgst_percent: string;
        sgst_percent: string;
        igst_percent: string;
        cess_percent: string;
        rounding_mode: TaxRoundingMode;
        rounding_scale: number;
        tax_rate_id: string | null;
      }>(
        `SELECT p.base_uom_id, p.tax_inclusive, p.tax_rate_id, t.id AS rate_id, t.tax_code, t.tax_type,
              t.rate_percent, t.cgst_percent, t.sgst_percent, t.igst_percent, t.cess_percent, t.rounding_mode, t.rounding_scale
       FROM sv_data.product p
       LEFT JOIN sv_data.tax_rate t ON (t.tenant_id, t.id) = (p.tenant_id,p.tax_rate_id)
         AND t.active AND NOT t.archived AND t.effective_from <= $6::date
         AND (t.effective_to IS NULL OR t.effective_to >= $6::date)
         AND (t.organization_id IS NULL OR t.organization_id = $4)
         AND (t.branch_id IS NULL OR t.branch_id = $5)
       WHERE p.tenant_id = $1 AND p.id = $2 AND p.active AND NOT p.archived AND p.product_type = 'GOODS'
         AND (p.organization_id IS NULL OR p.organization_id = $4)
         AND (p.branch_id IS NULL OR p.branch_id = $5)
         AND (p.base_uom_id = $3 OR EXISTS (
           SELECT 1 FROM sv_data.product_uom u WHERE (u.tenant_id,u.product_id) = (p.tenant_id,p.id)
             AND u.uom_id = $3 AND u.purchase_allowed AND u.active))`,
        [
          tenantId,
          line.productId,
          line.uomId,
          input.organizationId,
          input.branchId,
          input.documentDate
        ]
      )
    ).rows[0];
    if (!row)
      throw new BadRequestException(
        'Select an active stock product and its permitted purchase UOM'
      );
    if (row.tax_rate_id && !row.rate_id)
      throw new BadRequestException('Product has no applicable active tax rate');
    if (row.tax_type === 'GST' && (!supplierGstin || !organizationGstin)) {
      if (!supplierGstin && !organizationGstin) {
        throw new BadRequestException(
          'GST purchase requires supplier and buying organization GSTINs'
        );
      }
      if (!organizationGstin) {
        throw new BadRequestException(
          `GST purchase requires a GSTIN on buying organization ${organizationLabel}. Configure it under Setup -> Company & Organizations -> Organization Structure (Company Legal GSTIN does not auto-assign an organization GSTIN).`
        );
      }
      throw new BadRequestException(
        `GST purchase requires a GSTIN on supplier ${supplierLabel}.`
      );
    }
    const unitDiscount = line.unitDiscount ?? '0';
    const netUnit = parseDecimalScaled(line.unitPrice, 4) - parseDecimalScaled(unitDiscount, 4);
    if (netUnit < 0n) throw new BadRequestException('Unit discount exceeds unit price');
    const converted = await this.catalog.convertProductQuantity(client, tenantId, {
      productId: line.productId,
      fromUomId: line.uomId,
      toUomId: row.base_uom_id,
      quantity: line.quantity
    });
    const baseQuantity = parseDecimalScaled(converted.baseQuantity, 6);
    if (baseQuantity <= 0n || !/^\d+(?:\.\d{1,6}0*)?$/.test(converted.baseQuantity)) {
      throw new BadRequestException(
        'Purchase quantity must convert exactly to a positive inventory quantity'
      );
    }
    const taxInputs = {
      taxRateId: row.rate_id ?? '',
      taxCode: row.tax_code ?? 'NON_GST',
      taxType: row.tax_type ?? 'NON_GST',
      ratePercent: row.rate_percent ?? '0',
      cgstPercent: row.cgst_percent ?? '0',
      sgstPercent: row.sgst_percent ?? '0',
      igstPercent: row.igst_percent ?? '0',
      cessPercent: row.cess_percent ?? '0',
      roundingMode: row.rounding_mode ?? 'HALF_UP',
      roundingScale: row.rounding_scale ?? 2,
      unitPrice: formatScaledDecimal(netUnit, 4, 4),
      taxInclusive: Boolean(row.rate_id && row.tax_inclusive),
      supplyType:
        supplierGstin?.slice(0, 2) === organizationGstin?.slice(0, 2)
          ? ('INTRA_STATE' as const)
          : ('INTER_STATE' as const)
    };
    return {
      ...line,
      baseUomId: row.base_uom_id,
      unitDiscount,
      baseQuantity: formatScaledDecimal(baseQuantity, 6, 6),
      taxInputs,
      tax: calculateGstTaxBreakdown({ ...taxInputs, quantity: line.quantity })
    };
  }

  async quote(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: OrderInput,
    kind: 'ORDER' | 'INVOICE'
  ) {
    const terms = await this.orderTerms(
      client,
      ctx,
      input,
      undefined,
      kind === 'ORDER' ? 'purchase_order' : 'goods_receipt'
    );
    return {
      currency: terms.currency,
      total: terms.total,
      tax: formatScaledDecimal(
        terms.lines.reduce(
          (sum, line) => sum + parseDecimalScaled(line.tax.total_tax_amount, 4),
          0n
        ),
        4,
        4
      )
    };
  }

  async saveOrder(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: OrderInput,
    current?: PurchaseDocument
  ): Promise<string> {
    if (
      current &&
      (current.warehouse_id !== input.warehouseId ||
        current.organization_id !== input.organizationId ||
        current.branch_id !== input.branchId)
    ) {
      throw new BadRequestException('A draft order cannot move between warehouses or branches');
    }
    const terms = await this.orderTerms(client, ctx, input, current);
    const values = [
      input.supplierId,
      terms.financialYearId,
      input.documentDate,
      input.expectedDeliveryDate ?? null,
      terms.paymentTerms,
      terms.currency,
      input.freight ?? '0',
      input.additionalCharges ?? '0',
      terms.total,
      input.remarks ?? '',
      terms.extension.resolvedRecordTypeId,
      JSON.stringify(terms.extension.normalizedCustomData)
    ];
    const number =
      current?.number ??
      (await this.number(client, ctx.tenantId, input.organizationId, input.branchId, 'ORDER'));
    const id =
      current?.id ??
      (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.purchase_document
        (tenant_id, number, kind, status, organization_id, branch_id, warehouse_id, owner_user_id,
         supplier_id, financial_year_id, document_date, expected_delivery_date, payment_terms, currency,
         freight, additional_charges, total, remarks, record_type_id, custom_data_json)
       VALUES ($1,$2,'ORDER','DRAFT',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
          [
            ctx.tenantId,
            number,
            input.organizationId,
            input.branchId,
            input.warehouseId,
            ctx.userId,
            ...values
          ]
        )
      ).rows[0]!.id;
    if (current) {
      await client.query(
        `UPDATE sv_data.purchase_document SET
           supplier_id=$3, financial_year_id=$4, document_date=$5, expected_delivery_date=$6,
           payment_terms=$7, currency=$8, freight=$9, additional_charges=$10, total=$11, remarks=$12,
           record_type_id=$13, custom_data_json=$14, version=version+1
         WHERE tenant_id=$1 AND id=$2`,
        [ctx.tenantId, id, ...values]
      );
      await client.query(
        'DELETE FROM sv_data.purchase_document_line WHERE tenant_id=$1 AND document_id=$2',
        [ctx.tenantId, id]
      );
    }
    for (const [index, line] of terms.lines.entries()) {
      await client.query(
        `INSERT INTO sv_data.purchase_document_line
          (tenant_id, document_id, line_number, product_id, uom_id, quantity, base_quantity,
           unit_price, unit_discount, gross_amount, tax_snapshot)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          ctx.tenantId,
          id,
          index + 1,
          line.productId,
          line.uomId,
          line.quantity,
          line.baseQuantity,
          line.unitPrice,
          line.unitDiscount,
          line.tax.gross_amount,
          JSON.stringify({ ...line.tax, calculation: line.taxInputs })
        ]
      );
    }
    const version = (current?.version ?? 0) + 1;
    await this.history(client, ctx, id, current ? 'EDIT' : 'CREATE', 'DRAFT', version);
    await this.adapter.emitTrigger(client, ctx.tenantId, terms.meta, {
      eventType: current ? 'RECORD_UPDATED' : 'RECORD_CREATED',
      recordId: id,
      version,
      actorUserId: ctx.userId,
      ownerUserId: current?.owner_user_id ?? ctx.userId,
      beforeData: current ? { supplier_id: current.supplier_id } : null,
      afterData: { supplier_id: input.supplierId, status: 'DRAFT', number },
      changedFields: current?.supplier_id === input.supplierId ? [] : ['supplier_id']
    });
    return id;
  }

  async emitStatus(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    document: PurchaseDocument,
    status: string,
    version: number,
    prior: string | null
  ) {
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      ctx.tenantId,
      purchaseCatalog[document.kind].object,
      ctx
    );
    await this.adapter.emitTrigger(client, ctx.tenantId, meta, {
      eventType: prior ? 'RECORD_UPDATED' : 'RECORD_CREATED',
      recordId: document.id,
      version,
      actorUserId: ctx.userId,
      ownerUserId: document.owner_user_id,
      beforeData: prior ? { status: prior } : null,
      afterData: { status },
      changedFields: ['status']
    });
  }

  async setStatus(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    document: PurchaseDocument,
    action: string,
    activeStatus: string,
    reason?: string
  ) {
    await client.query(
      'UPDATE sv_data.purchase_document SET status=$3, version=version+1 WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, document.id, activeStatus]
    );
    await this.history(
      client,
      ctx,
      document.id,
      action,
      activeStatus,
      document.version + 1,
      reason
    );
    await this.emitStatus(
      client,
      ctx,
      document,
      activeStatus,
      document.version + 1,
      document.status
    );
  }

  async orderTransition(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    document: PurchaseDocument,
    action: PurchaseAction,
    version: number,
    reason?: string
  ) {
    if (document.version !== version)
      throw new ConflictException('Purchase order changed; reload before retrying');
    const { from, to } = transitions[action];
    if (!from.includes(document.status))
      throw new ConflictException('Action is unavailable in this purchase order status');
    if (action === 'CANCEL' && !reason)
      throw new BadRequestException('Cancellation reason is required');
    if (action === 'APPROVE' && document.owner_user_id === ctx.userId) {
      throw new ForbiddenException('A purchase order requires a different approver');
    }
    const meta = await this.adapter.resolveStandardMetadata(
      client,
      ctx.tenantId,
      'purchase_order',
      ctx
    );
    this.adapter.assertStandardObjectAction(meta, 'update', 'Purchase order');
    if (meta.object && action === 'SUBMIT') {
      const configured = (
        await client.query<{ id: string }>(
          'SELECT id FROM sv_data.approval_process_definition WHERE tenant_id=$1 AND object_id=$2 AND active ORDER BY id LIMIT 2',
          [ctx.tenantId, meta.object.id]
        )
      ).rows;
      if (configured.length > 1)
        throw new ConflictException('Configure one active approval process for purchase orders');
      if (configured[0])
        await this.approvals.submitApproval(client, ctx.tenantId, ctx, {
          processId: configured[0].id,
          objectId: meta.object.id,
          recordId: document.id,
          purchaseOrder: true
        });
    }
    if (action === 'APPROVE' || action === 'CANCEL') {
      const pending = (
        await client.query(
          "SELECT 1 FROM sv_data.approval_request WHERE tenant_id=$1 AND purchase_order_id=$2 AND status='PENDING'",
          [ctx.tenantId, document.id]
        )
      ).rowCount;
      if (pending)
        throw new ConflictException('Complete or recall this order from My Approvals & Tasks');
    }
    await this.setStatus(client, ctx, document, action, to, reason);
  }
}
