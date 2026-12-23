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
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  type SalesOrderMonthlySummary,
  type TaxRateDto
} from '@sv/shared-types';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { PurchaseOrderService } from '../purchase/purchase-order.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { PricingService } from '../master-data/pricing.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { salesCatalog, type SaleInput, type SalesKind } from './sales.schemas.js';

export const dec = (v: string | null | undefined) => parseDecimalScaled(v ?? '0', 4);
export const qty = (v: string) => parseDecimalScaled(v, 6);
export const moneyText = (v: bigint) => formatScaledDecimal(v, 4, 4);
export const qtyText = (v: bigint) => formatScaledDecimal(v, 6, 6);
export type SalesTax = ReturnType<typeof calculateGstTaxBreakdown>;
export interface SalesDocument {
  id: string;
  kind: SalesKind;
  status: string;
  number: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  customer_id: string | null;
  financial_year_id: string;
  document_date: string;
  version: number;
  owner_user_id: string;
  currency: string;
  total: string;
  freight: string;
  additional_charges: string;
  rounding: string;
  source_document_id: string | null;
  order_id: string | null;
  inventory_transaction_id: string | null;
  pos_session_id: string | null;
  due_date: string | null;
  party_snapshot: Record<string, unknown>;
  organization_snapshot: Record<string, unknown>;
  terms_snapshot: Record<string, unknown>;
  input_json: Record<string, unknown>;
  custom_data_json: Record<string, unknown>;
  record_type_id: string | null;
  remarks: string;
  payment_terms: string;
}
export interface SalesLine {
  id: string;
  line_number: number;
  product_id: string;
  uom_id: string;
  quantity: string;
  base_quantity: string;
  unit_price: string;
  unit_discount: string;
  gross_amount: string;
  tax_snapshot: SalesTax;
  product_snapshot: Record<string, unknown>;
  location_id: string | null;
  batch_id: string | null;
  serial_numbers: string[];
  issue_line_id: string | null;
  issue_cost: string;
}
@Injectable()
export class SalesDocumentService {
  constructor(
    @Inject(PurchaseOrderService) readonly common: PurchaseOrderService,
    @Inject(StandardObjectAdapterService) readonly adapter: StandardObjectAdapterService,
    @Inject(PricingService) readonly pricing: PricingService,
    @Inject(MasterDataCatalogService) readonly catalog: MasterDataCatalogService
  ) {}
  async metadata(
    c: PoolClient,
    x: VerifiedTenantContext,
    kind: SalesKind,
    action: 'read' | 'create' | 'update'
  ) {
    const feature = salesCatalog[kind].feature;
    if (
      !x.allowedModules.includes(feature) ||
      (
        await c.query(
          `SELECT 1 FROM sv_control.entitlement e JOIN sv_control.feature_catalog f ON f.code=e.feature_code WHERE e.tenant_id=$1 AND e.feature_code=$2 AND e.enabled AND f.implementation_available AND(e.expires_at IS NULL OR e.expires_at>now())`,
          [x.tenantId, feature]
        )
      ).rowCount !== 1
    )
      throw new ForbiddenException('Sales source feature access denied');
    const m = await this.adapter.resolveStandardMetadata(
      c,
      x.tenantId,
      salesCatalog[kind].object,
      x
    );
    this.adapter.assertStandardObjectAction(m, action, 'Sales document');
    return m;
  }
  async document(
    c: PoolClient,
    x: VerifiedTenantContext,
    id: string,
    lock = false
  ): Promise<SalesDocument> {
    const d = (
      await c.query<SalesDocument>(
        `SELECT *,document_date::text,due_date::text FROM sv_data.sales_document WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`,
        [x.tenantId, id]
      )
    ).rows[0];
    if (!d) throw new NotFoundException('Sales document not found');
    const scope = await this.common.assertScope(c, x, d.warehouse_id);
    if (scope.organizationId !== d.organization_id || scope.branchId !== d.branch_id)
      throw new ConflictException('Document warehouse hierarchy changed');
    await this.metadata(c, x, d.kind, 'read');
    return d;
  }
  async lines(c: PoolClient, t: string, id: string) {
    return (
      await c.query<SalesLine>(
        'SELECT * FROM sv_data.sales_document_line WHERE tenant_id=$1 AND document_id=$2 ORDER BY line_number',
        [t, id]
      )
    ).rows;
  }
  async detail(c: PoolClient, x: VerifiedTenantContext, id: string) {
    const d = await this.document(c, x, id);
    const m = await this.metadata(c, x, d.kind, 'read');
    const readable = (f: string) => this.adapter.isCoreFieldReadable(x, m.flsMap, f);
    const amounts = ['unit_price', 'unit_discount', 'tax_snapshot', 'total'].every(readable);
    const lines = await this.lines(c, x.tenantId, id);
    const history = (
      await c.query(
        'SELECT action,status,version,reason,created_at FROM sv_data.sales_document_history WHERE tenant_id=$1 AND document_id=$2 ORDER BY version',
        [x.tenantId, id]
      )
    ).rows;
    const { input_json: input, ...header } = d;

    return {
      ...header,
      draft_input:
        d.status === 'DRAFT' &&
        !d.source_document_id &&
        amounts &&
        readable('customer_id') &&
        readable('remarks')
          ? { ...input, customData: this.adapter.sanitizeCustomData(x, m, d.custom_data_json) }
          : null,
      number: readable('number') ? d.number : 'Restricted',
      total: amounts ? d.total : null,
      freight: amounts ? d.freight : null,
      additional_charges: amounts ? d.additional_charges : null,
      rounding: amounts ? d.rounding : null,
      terms_snapshot: amounts ? d.terms_snapshot : {},
      party_snapshot: readable('customer_id') ? d.party_snapshot : {},
      remarks: readable('remarks') ? d.remarks : '',
      custom_data_json: this.adapter.sanitizeCustomData(x, m, d.custom_data_json),
      lines: lines.map((l) => ({
        ...l,
        issue_cost: x.effectivePermissions.includes('sales.cost.read') ? l.issue_cost : null,
        product_snapshot: amounts
          ? l.product_snapshot
          : {
              name: l.product_snapshot.name,
              uom: l.product_snapshot.uom,
              hsn: l.product_snapshot.hsn
            },
        unit_price: amounts ? l.unit_price : null,
        unit_discount: amounts ? l.unit_discount : null,
        gross_amount: amounts ? l.gross_amount : null,
        tax_snapshot: amounts ? l.tax_snapshot : null
      })),
      history: history.map((h) => ({ ...h, reason: readable('remarks') ? h.reason : null })),
      payments: amounts
        ? (
            await c.query(
              'SELECT method,amount,tendered,reference,verification_status FROM sv_data.sales_payment_reference WHERE tenant_id=$1 AND document_id=$2 ORDER BY created_at',
              [x.tenantId, id]
            )
          ).rows
        : [],
      balance: amounts ? await this.balance(c, x.tenantId, id) : null
    };
  }
  async list(
    c: PoolClient,
    x: VerifiedTenantContext,
    q: {
      kind: SalesKind;
      warehouseId: string;
      search: string;
      status?: string;
      source?: string;
      fromDate?: string;
      toDate?: string;
      offset: number;
      limit: number;
      sort: string;
    }
  ) {
    await this.common.assertScope(c, x, q.warehouseId);
    const m = await this.metadata(c, x, q.kind, 'read');
    const read = (f: string) => this.adapter.isCoreFieldReadable(x, m.flsMap, f);
    if (q.fromDate && q.toDate && q.fromDate > q.toDate) throw new BadRequestException('From date must precede to date');
    const order =
      q.sort === 'DATE_ASC'
        ? 'document_date ASC,id'
        : q.sort === 'NUMBER'
          ? 'number,id'
          : 'document_date DESC,id DESC';
    const rows = (
      await c.query(
        `SELECT id,kind,status,number,document_date::text,total,version,customer_id,CASE WHEN $9 THEN party_snapshot->>'name' ELSE NULL END customer_name FROM sv_data.sales_document WHERE tenant_id=$1 AND warehouse_id=$2 AND kind=$3 AND ($4='' OR ($8 AND strpos(lower(number),lower($4))>0) OR ($9 AND strpos(lower(coalesce(party_snapshot->>'name','')),lower($4))>0)) AND ($5::text IS NULL OR status=$5) AND ($10::date IS NULL OR document_date >= $10) AND ($11::date IS NULL OR document_date <= $11) AND ($12::text IS NULL OR source=$12) ORDER BY ${order} LIMIT $6 OFFSET $7`,
        [
          x.tenantId,
          q.warehouseId,
          q.kind,
          q.search,
          q.status ?? null,
          q.limit + 1,
          q.offset,
          read('number'),
          read('customer_id'),
          q.fromDate ?? null,
          q.toDate ?? null,
          q.source ?? null
        ]
      )
    ).rows;
    return {
      items: rows.slice(0, q.limit).map((d) => ({
        ...d,
        number: read('number') ? d.number : 'Restricted',
        total: read('total') ? d.total : null,
        customer_id: read('customer_id') ? d.customer_id : null
      })),
      hasMore: rows.length > q.limit
    };
  }
  async monthlyOrders(
    c: PoolClient,
    x: VerifiedTenantContext,
    warehouseId: string,
    year: number
  ): Promise<SalesOrderMonthlySummary> {
    await this.common.assertScope(c, x, warehouseId);
    const meta = await this.metadata(c, x, 'ORDER', 'read');
    const orderAmountReadable = this.adapter.isCoreFieldReadable(x, meta.flsMap, 'total');
    let invoiceAmountReadable = false;
    try {
      const invoiceMeta = await this.metadata(c, x, 'INVOICE', 'read');
      invoiceAmountReadable = this.adapter.isCoreFieldReadable(x, invoiceMeta.flsMap, 'total');
    } catch (e) {
      if (!(e instanceof ForbiddenException)) throw e;
    }
    const args = [x.tenantId, warehouseId, `${year}-01-01`, `${year + 1}-01-01`];
    const orders = (await c.query<{ month: number; status: string; count: number; total: string | null }>(
      `SELECT extract(month from document_date)::int month, status, count(*)::int count,
        CASE WHEN $5::boolean THEN sum(total)::text ELSE NULL END total
        FROM sv_data.sales_document
        WHERE tenant_id=$1 AND warehouse_id=$2 AND kind='ORDER'
          AND document_date >= $3::date AND document_date < $4::date
        GROUP BY 1,2`, [...args, orderAmountReadable]
    )).rows;
    const invoices = invoiceAmountReadable ? (await c.query<{ month: number; total: string }>(
      `SELECT extract(month from inv.document_date)::int month, sum(inv.total)::text total
        FROM sv_data.sales_document inv
        WHERE inv.tenant_id=$1 AND inv.warehouse_id=$2 AND inv.kind='INVOICE' AND inv.status='POSTED'
          AND inv.document_date >= $3::date AND inv.document_date < $4::date
          AND EXISTS (SELECT 1 FROM sv_data.sales_document ord
            WHERE ord.tenant_id=inv.tenant_id AND ord.id=inv.order_id AND ord.kind='ORDER'
              AND ord.warehouse_id=inv.warehouse_id)
        GROUP BY 1`, args
    )).rows : [];
    return {
      year,
      months: Array.from({ length: 12 }, (_, index) => {
        const month = index + 1;
        const states = orders.filter((row) => row.month === month);
        return {
          month,
          states: states.map(({ status, count }) => ({ status, count })),
          orderAmount: orderAmountReadable ? moneyText(states.reduce((sum, row) => sum + dec(row.total), 0n)) : null,
          linkedPostedInvoiceAmount: invoiceAmountReadable ? moneyText(dec(invoices.find((row) => row.month === month)?.total)) : null
        };
      })
    };
  }
  async idempotent(
    c: PoolClient,
    x: VerifiedTenantContext,
    op: string,
    key: string,
    body: unknown,
    work: () => Promise<string>
  ) {
    const k = `sales:${key}`,
      hash = createHash('sha256')
        .update(JSON.stringify([op, x.userId, body]))
        .digest('hex');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${x.tenantId}:${k}`]);
    const prior = (
      await c.query(
        'SELECT request_hash FROM sv_data.idempotency_record WHERE tenant_id=$1 AND idempotency_key=$2',
        [x.tenantId, k]
      )
    ).rows[0];
    if (prior && prior.request_hash !== hash)
      throw new ConflictException('Idempotency key belongs to another request');
    const r = await executeIdempotent(
      c,
      { tenantId: x.tenantId, idempotencyKey: k, operation: op, requestHash: hash },
      async () => ({ statusCode: 201, body: { id: await work() } })
    );
    const d = await this.document(c, x, r.body.id);
    await this.metadata(c, x, d.kind, 'create');
    return d.id;
  }
  async number(
    c: PoolClient,
    x: VerifiedTenantContext,
    d: { organizationId: string; branchId: string; financialYearId: string },
    kind: SalesKind
  ) {
    const type = `SALES_${kind}_${d.financialYearId.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    const prefix = {
      ORDER: 'SO',
      QUOTATION: 'SQ',
      DELIVERY: 'DC',
      INVOICE: 'SI',
      RETURN: 'SR',
      CREDIT_NOTE: 'CN'
    }[kind];
    // FY-specific counter, capped to 16 invoice characters (Rule 46).
    const fy = (
      await c.query<{ y: string }>(
        "SELECT to_char(starts_on,'YY') AS y FROM sv_data.financial_year WHERE tenant_id=$1 AND id=$2",
        [x.tenantId, d.financialYearId]
      )
    ).rows[0]!.y;
    await c.query(
      `INSERT INTO sv_data.number_sequence(tenant_id,organization_id,branch_id,document_type,prefix) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,organization_id,branch_id,document_type) DO NOTHING`,
      [x.tenantId, d.organizationId, d.branchId, type, `${prefix}${fy}-`]
    );
    const number = await allocateDocumentNumber(c, {
      tenantId: x.tenantId,
      organizationId: d.organizationId,
      branchId: d.branchId,
      documentType: type
    });
    if (number.length > 16)
      throw new ConflictException('Configured invoice sequence exceeds 16 characters');
    return number;
  }
  async history(
    c: PoolClient,
    x: VerifiedTenantContext,
    d: SalesDocument,
    action: string,
    status: string,
    reason?: string
  ) {
    await c.query(
      'INSERT INTO sv_data.sales_document_history(tenant_id,document_id,version,action,status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [x.tenantId, d.id, d.version, action, status, reason ?? null, x.userId]
    );
    const m = await this.metadata(c, x, d.kind, 'read');
    await this.adapter.emitTrigger(c, x.tenantId, m, {
      eventType: action === 'CREATE' ? 'RECORD_CREATED' : 'RECORD_UPDATED',
      recordId: d.id,
      version: d.version,
      actorUserId: x.userId,
      ownerUserId: d.owner_user_id,
      beforeData: action === 'CREATE' ? null : { status: d.status },
      afterData: { status, number: d.number },
      changedFields: ['status']
    });
  }
  async status(
    c: PoolClient,
    x: VerifiedTenantContext,
    d: SalesDocument,
    status: string,
    action = status,
    reason?: string
  ) {
    await c.query(
      'UPDATE sv_data.sales_document SET status=$3,version=version+1 WHERE tenant_id=$1 AND id=$2',
      [x.tenantId, d.id, status]
    );
    await this.history(c, x, { ...d, version: d.version + 1 }, action, status, reason);
  }
  async balance(c: PoolClient, t: string, id: string) {
    const r = (
      await c.query<{ amount: string; allocated: string; paid: string }>(
        `SELECT d.total::text amount,
   coalesce((SELECT sum(CASE WHEN a.reversal_of IS NULL THEN a.amount ELSE -a.amount END) FROM sv_data.sales_credit_allocation a WHERE a.tenant_id=d.tenant_id AND (a.invoice_id=d.id OR a.credit_id=d.id)),0)::text allocated,
   coalesce((SELECT sum(p.amount) FROM sv_data.sales_payment_reference p WHERE p.tenant_id=d.tenant_id AND p.document_id=d.id),0)::text paid
   FROM sv_data.sales_document d WHERE tenant_id=$1 AND id=$2`,
        [t, id]
      )
    ).rows[0];
    if (!r) throw new NotFoundException('Sales document not found');
    return {
      amount: r.amount,
      allocated: r.allocated,
      paid: r.paid,
      remaining: moneyText(dec(r.amount) - dec(r.allocated) - dec(r.paid)),
      basis: 'OPERATIONAL_SALES_RECORDS'
    };
  }
  async prepare(c: PoolClient, x: VerifiedTenantContext, input: SaleInput, kind: SalesKind, approvedPromotionLineIndexes?: ReadonlySet<number>) {
    const scope = await this.common.assertScope(c, x, input.warehouseId);
    if (scope.organizationId !== input.organizationId || scope.branchId !== input.branchId)
      throw new BadRequestException('Warehouse must match organization and branch');
    const meta = await this.metadata(c, x, kind, 'create');
    this.adapter.assertCoreFieldEditsPermitted(x, meta, [
      'customer_id',
      'warehouse_id',
      'document_date',
      'unit_price',
      'unit_discount',
      'remarks'
    ]);
    const extension = await this.adapter.validateCustomFieldsRecordTypeAndRules(
      c,
      x.tenantId,
      x,
      meta,
      {
        isCreate: true,
        recordTypeId: input.recordTypeId,
        suppliedCustomData: input.customData,
        mergedCoreValues: {
          customer_id: input.customerId,
          status: 'DRAFT',
          document_date: input.documentDate,
          remarks: input.remarks
        }
      }
    );
    if (input.dueDate && input.dueDate < input.documentDate)
      throw new BadRequestException('Due date precedes document date');
    const fy = await this.common.financialYear(
      c,
      x.tenantId,
      input.organizationId,
      input.documentDate,
      input.financialYearId
    );
    const org = (
      await c.query(
        `SELECT o.legal_name,o.name,o.gstin,o.address_json,o.phone,coalesce(s.base_currency,'INR') currency,cp.logo_url FROM sv_data.organization o LEFT JOIN sv_data.organization_settings s ON(s.tenant_id,s.organization_id)=(o.tenant_id,o.id) LEFT JOIN sv_data.company_profile cp ON cp.tenant_id=o.tenant_id WHERE o.tenant_id=$1 AND o.id=$2 AND o.active`,
        [x.tenantId, input.organizationId]
      )
    ).rows[0];
    if (!org || org.currency !== 'INR')
      throw new BadRequestException('Sales currently supports INR organizations');
    if (!/^(0[1-9]|[12][0-9]|3[0-8])$/.test(input.placeOfSupply))
      throw new BadRequestException('Select a supported Indian place of supply');
    const customer = input.customerId
      ? (
          await c.query(
            `SELECT id,name,customer_code,customer_type,gstin,payment_terms,credit_period_days FROM sv_data.customer WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND (organization_id IS NULL OR organization_id=$3) AND(branch_id IS NULL OR branch_id=$4)`,
            [x.tenantId, input.customerId, input.organizationId, input.branchId]
          )
        ).rows[0]
      : null;
    if (input.customerId && !customer)
      throw new BadRequestException('Active customer is outside sales scope');
    if (
      input.salespersonId &&
      !(
        await c.query(
          'SELECT 1 FROM sv_control.membership WHERE tenant_id=$1 AND user_id=$2 AND active',
          [x.tenantId, input.salespersonId]
        )
      ).rowCount
    )
      throw new BadRequestException('Salesperson must be an active tenant member');
    const addresses = customer
      ? (
          await c.query(
            'SELECT * FROM sv_data.customer_address WHERE tenant_id=$1 AND customer_id=$2 AND active AND is_default',
            [x.tenantId, customer.id]
          )
        ).rows
      : [];
    const billing =
      input.billingAddress ?? addresses.find((a) => a.address_type === 'BILLING') ?? null;
    const shipping =
      input.shippingAddress ?? addresses.find((a) => a.address_type === 'SHIPPING') ?? billing;
    if (shipping?.state_code && shipping.state_code !== input.placeOfSupply)
      throw new BadRequestException(
        'Place of supply must match delivery destination for supported goods supplies'
      );
    const party = { ...(customer ?? { name: 'Walk-in customer' }), billing, shipping };
    const prepared = [];
    let netTotal = 0n;
    for (const [lineIndex, l] of input.lines.entries()) {
      const p = (
        await c.query(
          `SELECT p.id,p.name,p.product_code,p.hsn_sac_code,p.base_uom_id,p.tax_rate_id,p.product_type,u.code AS uom_code FROM sv_data.product p JOIN sv_data.unit_of_measure u ON(u.tenant_id,u.id)=(p.tenant_id,$3) WHERE p.tenant_id=$1 AND p.id=$2 AND p.active AND NOT p.archived AND p.product_type='GOODS' AND(p.organization_id IS NULL OR p.organization_id=$4) AND(p.branch_id IS NULL OR p.branch_id=$5) AND(p.base_uom_id=$3 OR EXISTS(SELECT 1 FROM sv_data.product_uom pu WHERE pu.tenant_id=p.tenant_id AND pu.product_id=p.id AND pu.uom_id=$3 AND pu.active AND pu.sales_allowed))`,
          [x.tenantId, l.productId, l.uomId, input.organizationId, input.branchId]
        )
      ).rows[0];
      if (!p) throw new BadRequestException('Select active goods and a permitted sales UOM');
      if (l.reservationId)
        throw new BadRequestException(
          'Direct sales cannot consume order reservations; use order fulfilment'
        );
      const price = await this.pricing.resolvePrice(c, x.tenantId, x, {
        productId: l.productId,
        customerId: input.customerId,
        uomId: l.uomId,
        quantity: l.quantity,
        organizationId: input.organizationId,
        branchId: input.branchId,
        asOfDate: input.documentDate,
        currency: 'INR'
      });
      if (
        l.unitPrice !== undefined &&
        dec(l.unitPrice) !== dec(price.unit_selling_price) &&
        !x.effectivePermissions.includes('sales.price.override') && !approvedPromotionLineIndexes?.has(lineIndex)
      )
        throw new ForbiddenException('Price override permission required');
      const unit = l.unitPrice ?? price.unit_selling_price,
        discount = l.unitDiscount ?? '0';
      if (dec(discount) > 0n && !x.effectivePermissions.includes('sales.discount.override') && !approvedPromotionLineIndexes?.has(lineIndex))
        throw new ForbiddenException('Discount permission required');
      if (dec(discount) > dec(unit)) throw new BadRequestException('Discount exceeds price');
      if (dec(price.mrp) > 0n && dec(unit) > dec(price.mrp))
        throw new BadRequestException('Price exceeds MRP');
      // Read the authoritative floor server-side even when the caller cannot view it.
      const floor = (
        await c.query<{ floor: string | null }>(
          `SELECT coalesce((SELECT min_selling_price FROM sv_data.price_book_entry WHERE tenant_id=$1 AND id=$2),p.min_selling_price)::text AS floor FROM sv_data.product p WHERE tenant_id=$1 AND id=$3`,
          [x.tenantId, price.price_book_entry_id, l.productId]
        )
      ).rows[0]?.floor;
      const floor4 = floor
        ? divideBigIntWithRounding(
            dec(floor) *
              (price.derivation_mode === 'EXPLICIT_UOM' ? 1000000n : qty(price.conversion_factor)),
            1000000n,
            'HALF_UP'
          )
        : 0n;
      const converted = await this.catalog.convertProductQuantity(c, x.tenantId, {
        productId: l.productId,
        fromUomId: l.uomId,
        toUomId: p.base_uom_id,
        quantity: l.quantity
      });
      if (
        !/^\d+(?:\.\d{1,6}0*)?$/.test(converted.baseQuantity) ||
        qty(converted.baseQuantity) <= 0n
      )
        throw new BadRequestException('Quantity cannot be represented in stock precision');
      const tax = p.tax_rate_id
        ? (
            await c.query<TaxRateDto>(
              `SELECT * FROM sv_data.tax_rate WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived AND effective_from<=$3::date AND(effective_to IS NULL OR effective_to>=$3::date) AND(organization_id IS NULL OR organization_id=$4) AND(branch_id IS NULL OR branch_id=$5)`,
              [x.tenantId, p.tax_rate_id, input.documentDate, input.organizationId, input.branchId]
            )
          ).rows[0]
        : null;
      if (p.tax_rate_id && !tax) throw new BadRequestException('No applicable tax configuration');
      if (tax?.tax_type === 'GST' && (!org.gstin || !p.hsn_sac_code))
        throw new BadRequestException('GST invoice needs seller GSTIN and product HSN');
      if (tax && ['ZERO_RATED'].includes(tax.tax_type))
        throw new BadRequestException('Export and SEZ statutory workflows are not enabled');
      const net = divideBigIntWithRounding(
        (dec(unit) - dec(discount)) * qty(l.quantity),
        1000000n,
        'HALF_UP'
      );
      netTotal += net;
      prepared.push({
        l,
        p,
        price,
        unit,
        discount,
        tax,
        base: converted.baseQuantity,
        net,
        floor4
      });
    }
    const docDiscount = dec(input.documentDiscount);
    if (docDiscount > 0n && !x.effectivePermissions.includes('sales.discount.override'))
      throw new ForbiddenException('Document discount permission required');
    if (docDiscount > netTotal)
      throw new BadRequestException('Document discount exceeds goods value');
    const charges = dec(input.freight) + dec(input.additionalCharges);
    let remainder = docDiscount,
      chargeRemainder = charges,
      weight = netTotal,
      total = 0n;
    const lines = [];
    for (const [i, r] of prepared.entries()) {
      const allocation =
        i === prepared.length - 1
          ? remainder
          : weight
            ? divideBigIntWithRounding(remainder * r.net, weight, 'HALF_UP')
            : 0n;
      const charge =
        i === prepared.length - 1
          ? chargeRemainder
          : weight
            ? divideBigIntWithRounding(chargeRemainder * r.net, weight, 'HALF_UP')
            : 0n;
      remainder -= allocation;
      chargeRemainder -= charge;
      weight -= r.net;
      const net = r.net - allocation;
      if (
        net * 1000000n < r.floor4 * qty(r.l.quantity) &&
        !x.effectivePermissions.includes('pricing.override_min_price') && !approvedPromotionLineIndexes?.has(i)
      )
        throw new ForbiddenException('Discounted price is below its minimum selling price');
      const t = r.tax;
      // Calculate the exact extended line once; quantity/UOM snapshots stay separate.
      const tax = calculateGstTaxBreakdown({
        taxRateId: t?.id ?? '',
        taxCode: t?.tax_code ?? 'NON_GST',
        taxType: t?.tax_type ?? 'NON_GST',
        ratePercent: t?.rate_percent ?? '0',
        cgstPercent: t?.cgst_percent ?? '0',
        sgstPercent: t?.sgst_percent ?? '0',
        igstPercent: t?.igst_percent ?? '0',
        cessPercent: t?.cess_percent ?? '0',
        roundingMode: 'HALF_UP',
        roundingScale: 2,
        unitPrice: moneyText(net + charge),
        quantity: '1',
        taxInclusive: r.price.tax_inclusive,
        supplyType: org.gstin?.slice(0, 2) === input.placeOfSupply ? 'INTRA_STATE' : 'INTER_STATE'
      });
      total += dec(tax.gross_amount);
      lines.push({
        product_id: r.l.productId,
        uom_id: r.l.uomId,
        quantity: r.l.quantity,
        base_quantity: r.base,
        unit_price: r.unit,
        unit_discount: r.discount,
        gross_amount: tax.gross_amount,
        tax_snapshot: tax,
        product_snapshot: {
          name: r.p.name,
          code: r.p.product_code,
          hsn: r.p.hsn_sac_code,
          uom: r.p.uom_code,
          baseUomId: r.p.base_uom_id,
          conversionFactor: r.price.conversion_factor,
          documentDiscount: moneyText(allocation),
          charges: moneyText(charge),
          priceSource: r.price.resolution_source
        },
        location_id: r.l.locationId ?? null,
        batch_id: r.l.batchId ?? null,
        serial_numbers: r.l.serialNumbers ?? [],
        issue_line_id: null,
        issue_cost: '0'
      });
    }
    total += dec(input.rounding);
    if (total < 0n) throw new BadRequestException('Negative invoice total');
    return {
      lines,
      total: moneyText(total),
      financialYearId: fy,
      currency: 'INR',
      party,
      org,
      extension,
      paymentTerms: input.paymentTerms ?? customer?.payment_terms ?? '',
      dueDate:
        input.dueDate ??
        (
          await c.query<{ date: string }>('SELECT ($1::date+$2::integer)::text date', [
            input.documentDate,
            customer?.credit_period_days ?? 0
          ])
        ).rows[0]!.date,
      terms: {
        placeOfSupply: input.placeOfSupply,
        documentDiscount: input.documentDiscount,
        creditPeriodDays: customer?.credit_period_days ?? 0
      }
    };
  }
  async insert(
    c: PoolClient,
    x: VerifiedTenantContext,
    kind: SalesKind,
    input: SaleInput,
    prepared: Awaited<ReturnType<SalesDocumentService['prepare']>>
  ) {
    const number = await this.number(
      c,
      x,
      { ...input, financialYearId: prepared.financialYearId },
      kind
    );
    const d = (
      await c.query<SalesDocument>(
        `INSERT INTO sv_data.sales_document(tenant_id,kind,number,status,organization_id,branch_id,warehouse_id,customer_id,financial_year_id,document_date,expected_delivery_date,payment_terms,reference,currency,freight,additional_charges,rounding,total,owner_user_id,record_type_id,custom_data_json,source,salesperson_id,due_date,party_snapshot,organization_snapshot,terms_snapshot,input_json,remarks) VALUES($1,$2,$3,'DRAFT',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING *,document_date::text`,
        [
          x.tenantId,
          kind,
          number,
          input.organizationId,
          input.branchId,
          input.warehouseId,
          input.customerId ?? null,
          prepared.financialYearId,
          input.documentDate,
          input.expectedDeliveryDate ?? null,
          prepared.paymentTerms,
          input.reference ?? null,
          prepared.currency,
          input.freight,
          input.additionalCharges,
          input.rounding,
          prepared.total,
          x.userId,
          prepared.extension.resolvedRecordTypeId,
          JSON.stringify(prepared.extension.normalizedCustomData),
          input.source,
          input.salespersonId ?? null,
          prepared.dueDate,
          JSON.stringify(prepared.party),
          JSON.stringify(prepared.org),
          JSON.stringify(prepared.terms),
          JSON.stringify(input),
          input.remarks
        ]
      )
    ).rows[0]!;
    for (const [i, l] of prepared.lines.entries())
      await this.insertLine(c, x.tenantId, d.id, i + 1, l);
    await this.history(c, x, d, 'CREATE', 'DRAFT');
    return d;
  }
  async insertLine(
    c: PoolClient,
    t: string,
    id: string,
    index: number,
    l: Omit<SalesLine, 'id' | 'line_number'>
  ) {
    return (
      await c.query<SalesLine>(
        `INSERT INTO sv_data.sales_document_line(tenant_id,document_id,line_number,product_id,uom_id,quantity,base_quantity,unit_price,unit_discount,gross_amount,tax_snapshot,product_snapshot,location_id,batch_id,serial_numbers,issue_line_id,issue_cost) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
        [
          t,
          id,
          index,
          l.product_id,
          l.uom_id,
          l.quantity,
          l.base_quantity,
          l.unit_price,
          l.unit_discount,
          l.gross_amount,
          JSON.stringify(l.tax_snapshot),
          JSON.stringify(l.product_snapshot),
          l.location_id,
          l.batch_id,
          l.serial_numbers,
          l.issue_line_id,
          l.issue_cost
        ]
      )
    ).rows[0]!;
  }
}
