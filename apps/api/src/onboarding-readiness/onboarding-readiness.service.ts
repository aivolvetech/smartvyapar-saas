import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { executeIdempotent } from '@sv/database';
import { parseExactDecimalStrict } from '@sv/shared-types';
import type { PoolClient } from 'pg';
import { AccountingService } from '../accounting/accounting.service.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { InventoryTransactionService, type CreateInventoryTxLineInput } from '../inventory/inventory-transaction.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { importMasterCode, matchImportedMaster, parseImportedGst } from './product-import.helper.js';
import { parseCsvBoolean, parseCsvText, sanitizeCsvCell } from './csv-import.helper.js';

export type ImportEntityType = 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER' | 'OPENING_STOCK';
export type ImportMode = 'VALIDATE' | 'COMMIT';
type LookupAuthorization = (feature: 'tax_configuration' | 'supplier_management', permission: 'tax.read' | 'tax.create' | 'suppliers.read' | 'suppliers.create', write: boolean) => Promise<VerifiedTenantContext>;

export interface ReadinessCheckItem {
  key: string;
  label: string;
  category: 'COMPANY' | 'ORGANIZATION' | 'ACCOUNTING' | 'MASTER_DATA' | 'INVENTORY' | 'ACCESS';
  status: 'COMPLETE' | 'MISSING' | 'OPTIONAL';
  count: number;
  requiredForGoLive: boolean;
  setupRoute: string;
  message: string;
}

export interface TenantReadinessReport {
  tenantId: string;
  organizationId: string | null;
  overallReady: boolean;
  completionPercent: number;
  requiredCompleted: number;
  requiredTotal: number;
  checks: ReadinessCheckItem[];
  nextActions: string[];
}

export interface CsvImportRowError {
  rowNumber: number;
  code: string | null;
  field: string;
  message: string;
}

export interface MasterDataCsvImportResult {
  entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
  mode: ImportMode;
  replayed?: boolean;
  totalRows: number;
  validCount: number;
  errorCount: number;
  createdIds: string[];
  errors: CsvImportRowError[];
}

export interface OpeningStockCsvImportResult {
  entity: 'OPENING_STOCK';
  mode: ImportMode;
  replayed?: boolean;
  warehouseId: string;
  totalRows: number;
  validCount: number;
  errorCount: number;
  transactionId: string | null;
  transactionNumber: string | null;
  errors: CsvImportRowError[];
}

const IMPORT_TEMPLATES: Record<ImportEntityType, { headers: string[]; sampleRow: string[] }> = {
  PRODUCT: {
    headers: [
      'product_code',
      'name',
      'sku',
      'primary_barcode',
      'category_code',
      'brand_code',
      'category_name',
      'brand_name',
      'manufacturer',
      'supplier_code',
      'supplier_name',
      'product_scheme_value',
      'hsn_sac_code',
      'base_uom_code',
      'base_uom_name',
      'uom_category',
      'uom_decimal_allowed',
      'tax_rate_code',
      'gst_rate',
      'tax_inclusive',
      'purchase_price',
      'selling_price',
      'mrp',
      'min_selling_price',
      'batch_tracking',
      'expiry_tracking',
      'serial_tracking',
      'reorder_level',
      'description'
    ],
    sampleRow: [
      'PRD-1001',
      'Sample Basmati Rice 5kg',
      'SKU-1001',
      '8901234567890',
      '',
      '',
      'Rice',
      'Sample Brand',
      'Sample Manufacturer',
      '',
      '',
      '10+1',
      '10063020',
      'PCS',
      'Piece',
      'COUNT',
      'false',
      'GST_5',
      '5',
      'false',
      '420.00',
      '495.00',
      '520.00',
      '460.00',
      'false',
      'false',
      'false',
      '10',
      'Initial catalog item'
    ]
  },
  CUSTOMER: {
    headers: [
      'customer_code',
      'name',
      'customer_type',
      'contact_person',
      'mobile',
      'email',
      'gstin',
      'pan',
      'credit_limit',
      'credit_period_days',
      'payment_terms',
      'billing_line1',
      'billing_city',
      'billing_state',
      'billing_postal_code',
      'billing_country'
    ],
    sampleRow: [
      'CUST-1001',
      'Shree Ganesh Traders',
      'RETAILER',
      'Ramesh Kumar',
      '9876543210',
      'orders@ganeshtraders.example',
      '',
      '',
      '50000.00',
      '30',
      'Net 30',
      '12 Market Road',
      'Jaipur',
      'Rajasthan',
      '302001',
      'India'
    ]
  },
  SUPPLIER: {
    headers: [
      'supplier_code',
      'name',
      'contact_person',
      'phone',
      'email',
      'gstin',
      'pan',
      'payment_terms',
      'credit_period_days'
    ],
    sampleRow: [
      'SUP-1001',
      'Apex Agro Distributors',
      'Suresh Patel',
      '9820011223',
      'supply@apexagro.example',
      '',
      '',
      'Net 15',
      '15'
    ]
  },
  OPENING_STOCK: {
    headers: [
      'product_code',
      'location_code',
      'uom_code',
      'quantity',
      'unit_cost',
      'batch_number',
      'manufacturing_date',
      'expiry_date',
      'serial_numbers',
      'notes'
    ],
    sampleRow: [
      'PRD-1001',
      'DEFAULT',
      'PCS',
      '50',
      '420.00',
      '',
      '',
      '',
      '',
      'Go-live opening balance'
    ]
  }
};

function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

@Injectable()
export class OnboardingReadinessService {
  constructor(
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(MasterDataPartyService) private readonly party: MasterDataPartyService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(InventoryTransactionService) private readonly inventoryTx: InventoryTransactionService
  ) {}

  getCsvTemplate(entity: ImportEntityType): { filename: string; content: string } {
    const tpl = IMPORT_TEMPLATES[entity];
    const headerLine = tpl.headers.map(sanitizeCsvCell).join(',');
    const sampleLine = tpl.sampleRow.map(sanitizeCsvCell).join(',');
    return {
      filename: `smartvyapar-${entity.toLowerCase()}-template.csv`,
      content: `${headerLine}\r\n${sampleLine}\r\n`
    };
  }

  /**
   * Evaluates live tenant operational readiness from persisted PostgreSQL state.
   */
  async evaluateReadiness(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    organizationId?: string | null
  ): Promise<TenantReadinessReport> {
    if (organizationId && !ctx.allowedOrganizations.includes(organizationId)) {
      throw new ConflictException('Requested organization is outside your authorized scope');
    }

    const allowedOrgs = organizationId ? [organizationId] : ctx.allowedOrganizations;
    const allowedBranches = ctx.allowedBranches;
    const allowedWarehouses = ctx.allowedWarehouses;

    const [
      profileRes,
      orgRes,
      branchRes,
      whRes,
      locRes,
      fyRes,
      bookRes,
      accRes,
      periodRes,
      seqRes,
      uomRes,
      taxRes,
      pbRes,
      prodRes,
      custRes,
      supRes,
      openStockRes,
      userRes,
      roleRes
    ] = await Promise.all([
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.company_profile WHERE tenant_id = $1 AND coalesce(trim(legal_name), '') <> ''`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.organization WHERE tenant_id = $1 AND active = true AND id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedOrgs]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.branch WHERE tenant_id = $1 AND active = true AND organization_id = ANY($2::uuid[]) AND id = ANY($3::uuid[])`,
        [ctx.tenantId, allowedOrgs, allowedBranches]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.warehouse w WHERE w.tenant_id = $1 AND w.active = true AND w.organization_id = ANY($2::uuid[]) AND w.id = ANY($3::uuid[])`,
        [ctx.tenantId, allowedOrgs, allowedWarehouses]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.warehouse_location WHERE tenant_id = $1 AND active = true AND warehouse_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedWarehouses]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.financial_year WHERE tenant_id = $1 AND status = 'OPEN' AND CURRENT_DATE BETWEEN starts_on AND ends_on AND organization_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedOrgs]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.accounting_book WHERE tenant_id = $1 AND organization_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedOrgs]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.account a JOIN sv_data.accounting_book b ON b.tenant_id = a.tenant_id AND b.id = a.book_id WHERE a.tenant_id = $1 AND a.active = true AND b.organization_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedOrgs]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.accounting_period p JOIN sv_data.accounting_book b ON b.tenant_id = p.tenant_id AND b.id = p.book_id WHERE p.tenant_id = $1 AND p.status = 'OPEN' AND b.organization_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedOrgs]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.number_sequence WHERE tenant_id = $1`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.tax_rate WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.price_book WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.product WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.customer WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.supplier WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND transaction_type = 'OPENING_STOCK' AND status = 'POSTED' AND warehouse_id = ANY($2::uuid[])`,
        [ctx.tenantId, allowedWarehouses]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_control.membership WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM sv_data.role WHERE tenant_id = $1`,
        [ctx.tenantId]
      )
    ]);

    const num = (r: { rows: Array<{ cnt: string }> }) => Number(r.rows[0]?.cnt ?? 0);

    const checks: ReadinessCheckItem[] = [
      {
        key: 'company_profile',
        label: 'Company Profile & Legal Details',
        category: 'COMPANY',
        status: num(profileRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(profileRes),
        requiredForGoLive: true,
        setupRoute: 'setup-company',
        message: num(profileRes) > 0 ? 'Legal company profile configured.' : 'Configure legal company name, GSTIN, and address.'
      },
      {
        key: 'organizations',
        label: 'Active Organizations',
        category: 'ORGANIZATION',
        status: num(orgRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(orgRes),
        requiredForGoLive: true,
        setupRoute: 'setup-organization',
        message: num(orgRes) > 0 ? `${num(orgRes)} active organization(s) in scope.` : 'Create at least one active organization.'
      },
      {
        key: 'branches',
        label: 'Active Branches',
        category: 'ORGANIZATION',
        status: num(branchRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(branchRes),
        requiredForGoLive: true,
        setupRoute: 'setup-organization',
        message: num(branchRes) > 0 ? `${num(branchRes)} active branch(es) in scope.` : 'Create at least one active branch.'
      },
      {
        key: 'warehouses',
        label: 'Active Warehouses',
        category: 'ORGANIZATION',
        status: num(whRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(whRes),
        requiredForGoLive: true,
        setupRoute: 'setup-organization',
        message: num(whRes) > 0 ? `${num(whRes)} active warehouse(s) in scope.` : 'Create at least one active warehouse.'
      },
      {
        key: 'warehouse_locations',
        label: 'Warehouse Storage Locations',
        category: 'INVENTORY',
        status: num(locRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(locRes),
        requiredForGoLive: false,
        setupRoute: 'inventory-locations',
        message: num(locRes) > 0 ? `${num(locRes)} storage location(s) configured.` : 'Default storage locations are initialized automatically on first inventory operation.'
      },
      {
        key: 'financial_years',
        label: 'Open Financial Year',
        category: 'ACCOUNTING',
        status: num(fyRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(fyRes),
        requiredForGoLive: true,
        setupRoute: 'setup-organization',
        message: num(fyRes) > 0 ? `${num(fyRes)} open financial year(s) found.` : 'Create an open financial year before initializing accounting.'
      },
      {
        key: 'accounting_book',
        label: 'Accounting Book & Starter Chart of Accounts',
        category: 'ACCOUNTING',
        status: num(bookRes) > 0 && num(accRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(accRes),
        requiredForGoLive: true,
        setupRoute: 'accounting',
        message:
          num(bookRes) > 0 && num(accRes) > 0
            ? `Accounting book initialized with ${num(accRes)} active account(s) and ${num(periodRes)} open period(s).`
            : 'Run Operational Bootstrap or Accounting Initialize to create the book and starter accounts.'
      },
      {
        key: 'number_sequences',
        label: 'Document Number Sequences',
        category: 'ORGANIZATION',
        status: num(seqRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(seqRes),
        requiredForGoLive: false,
        setupRoute: 'setup-organization',
        message: num(seqRes) > 0 ? `${num(seqRes)} custom sequence(s) configured.` : 'Built-in document sequences are active; customize prefixes if needed.'
      },
      {
        key: 'units_of_measure',
        label: 'Units of Measure',
        category: 'MASTER_DATA',
        status: num(uomRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(uomRes),
        requiredForGoLive: true,
        setupRoute: 'products',
        message: num(uomRes) > 0 ? `${num(uomRes)} unit(s) of measure configured.` : 'Run Operational Bootstrap to seed standard UOMs.'
      },
      {
        key: 'tax_rates',
        label: 'GST Tax Rates',
        category: 'MASTER_DATA',
        status: num(taxRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(taxRes),
        requiredForGoLive: true,
        setupRoute: 'products',
        message: num(taxRes) > 0 ? `${num(taxRes)} active tax rate(s) configured.` : 'Run Operational Bootstrap or configure GST tax rates.'
      },
      {
        key: 'price_books',
        label: 'Price Books',
        category: 'MASTER_DATA',
        status: num(pbRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(pbRes),
        requiredForGoLive: false,
        setupRoute: 'price-books',
        message: num(pbRes) > 0 ? `${num(pbRes)} active price book(s) configured.` : 'Seed or create a default price book for sales pricing.'
      },
      {
        key: 'products',
        label: 'Product Catalog',
        category: 'MASTER_DATA',
        status: num(prodRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(prodRes),
        requiredForGoLive: true,
        setupRoute: 'products',
        message: num(prodRes) > 0 ? `${num(prodRes)} active product(s) loaded.` : 'Import or create at least one active product.'
      },
      {
        key: 'customers',
        label: 'Customer Master',
        category: 'MASTER_DATA',
        status: num(custRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(custRes),
        requiredForGoLive: false,
        setupRoute: 'customers',
        message: num(custRes) > 0 ? `${num(custRes)} active customer(s) loaded.` : 'Import or create customers before B2B billing.'
      },
      {
        key: 'suppliers',
        label: 'Supplier Master',
        category: 'MASTER_DATA',
        status: num(supRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(supRes),
        requiredForGoLive: false,
        setupRoute: 'suppliers',
        message: num(supRes) > 0 ? `${num(supRes)} active supplier(s) loaded.` : 'Import or create suppliers before purchase orders.'
      },
      {
        key: 'opening_stock',
        label: 'Posted Opening Stock',
        category: 'INVENTORY',
        status: num(openStockRes) > 0 ? 'COMPLETE' : 'OPTIONAL',
        count: num(openStockRes),
        requiredForGoLive: false,
        setupRoute: 'inventory',
        message: num(openStockRes) > 0 ? `${num(openStockRes)} posted opening stock transaction(s).` : 'Upload opening stock balances via bulk import or Inventory.'
      },
      {
        key: 'users_and_roles',
        label: 'Users & Role Hierarchy',
        category: 'ACCESS',
        status: num(userRes) > 0 && num(roleRes) > 0 ? 'COMPLETE' : 'MISSING',
        count: num(userRes),
        requiredForGoLive: true,
        setupRoute: 'setup-users',
        message: `${num(userRes)} active user(s) and ${num(roleRes)} role(s) configured.`
      }
    ];

    const requiredChecks = checks.filter((c) => c.requiredForGoLive);
    const requiredCompleted = requiredChecks.filter((c) => c.status === 'COMPLETE').length;
    const requiredTotal = requiredChecks.length;
    const completionPercent = requiredTotal === 0 ? 100 : Math.round((requiredCompleted / requiredTotal) * 100);

    return {
      tenantId: ctx.tenantId,
      organizationId: organizationId ?? null,
      overallReady: requiredCompleted === requiredTotal,
      completionPercent,
      requiredCompleted,
      requiredTotal,
      checks,
      nextActions: checks.filter((c) => c.status === 'MISSING').map((c) => c.message)
    };
  }

  /**
   * Idempotently seeds starter UOMs, standard objects, GST tax rates, default price book,
   * and initializes Accounting (when an open financial year exists) for the target organization.
   */
  async bootstrapOperationalDefaults(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      organizationId: string;
      seedUoms?: boolean;
      seedStandardObjects?: boolean;
      seedDefaultTaxRates?: boolean;
      seedDefaultPriceBook?: boolean;
      initializeAccounting?: boolean;
      idempotencyKey?: string;
    }
  ) {
    if (!ctx.allowedOrganizations.includes(input.organizationId)) {
      throw new ConflictException('Organization is outside your authorized scope');
    }

    const orgCheck = await client.query<{ id: string }>(
      `SELECT id FROM sv_data.organization WHERE tenant_id = $1 AND id = $2 AND active = true`,
      [ctx.tenantId, input.organizationId]
    );
    if (!orgCheck.rows[0]) {
      throw new BadRequestException('Active organization not found for tenant');
    }

    const runBootstrap = async () => {
      const results: Record<string, unknown> = {};

      if (input.seedStandardObjects !== false) {
        await this.adapter.ensureStandardObjectsSeeded(client, ctx.tenantId, ctx.userId);
        results.standardObjects = { seeded: true };
      }

      if (input.seedUoms !== false) {
        const units = await this.catalog.seedDefaultUnits(client, ctx.tenantId, ctx.userId);
        results.unitsOfMeasure = { count: units.length };
      }

      if (input.seedDefaultTaxRates !== false) {
        const existingTax = await client.query<{ tax_code: string }>(
          `SELECT tax_code FROM sv_data.tax_rate WHERE tenant_id = $1`,
          [ctx.tenantId]
        );
        const existingCodes = new Set(existingTax.rows.map((r) => r.tax_code.toUpperCase()));
        const defaults = [
          { code: 'GST_0', name: 'GST 0% (Nil)', rate: '0.00', half: '0.00' },
          { code: 'GST_5', name: 'GST 5%', rate: '5.00', half: '2.50' },
          { code: 'GST_12', name: 'GST 12%', rate: '12.00', half: '6.00' },
          { code: 'GST_18', name: 'GST 18%', rate: '18.00', half: '9.00' },
          { code: 'GST_28', name: 'GST 28%', rate: '28.00', half: '14.00' }
        ];
        let created = 0;
        for (const t of defaults) {
          if (!existingCodes.has(t.code)) {
            await client.query(
              `INSERT INTO sv_data.tax_rate (tenant_id, tax_code, normalized_code, name, tax_type, rate_percent, cgst_percent, sgst_percent, igst_percent, effective_from, owner_user_id, active, created_by, updated_by)
               VALUES ($1, $2, $3, $4, 'GST', $5::numeric, $6::numeric, $6::numeric, $5::numeric, '2026-04-01', $7, true, $7, $7)`,
              [ctx.tenantId, t.code, t.code.toLowerCase(), t.name, t.rate, t.half, ctx.userId]
            );
            created++;
          }
        }
        results.taxRates = { created, existing: existingCodes.size };
      }

      if (input.seedDefaultPriceBook !== false) {
        const existingPb = await client.query<{ id: string }>(
          `SELECT id FROM sv_data.price_book WHERE tenant_id = $1 AND is_default = true AND active = true LIMIT 1`,
          [ctx.tenantId]
        );
        if (!existingPb.rows[0]) {
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO sv_data.price_book (tenant_id, code, normalized_code, name, currency, organization_id, is_default, owner_user_id, active, created_by, updated_by)
             VALUES ($1, 'STD_DEFAULT', 'std_default', 'Standard Price Book', 'INR', $2, true, $3, true, $3, $3)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [ctx.tenantId, input.organizationId, ctx.userId]
          );
          results.priceBook = { created: Boolean(inserted.rows[0]), id: inserted.rows[0]?.id ?? null };
        } else {
          results.priceBook = { created: false, id: existingPb.rows[0].id };
        }
      }

      if (input.initializeAccounting !== false) {
        const openFy = await client.query<{ id: string }>(
          `SELECT id FROM sv_data.financial_year WHERE tenant_id = $1 AND organization_id = $2 AND status = 'OPEN' LIMIT 1`,
          [ctx.tenantId, input.organizationId]
        );
        if (openFy.rows[0]) {
          const summary = await this.accounting.initialize(client, ctx, input.organizationId);
          results.accounting = { initialized: true, bookId: summary.book?.id ?? null };
        } else {
          results.accounting = { initialized: false, skippedReason: 'NO_OPEN_FINANCIAL_YEAR' };
        }
      }

      const readiness = await this.evaluateReadiness(client, ctx, input.organizationId);
      return {
        organizationId: input.organizationId,
        results,
        readiness
      };
    };

    if (input.idempotencyKey?.trim()) {
      const idem = await executeIdempotent(
        client,
        {
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey.trim(),
          operation: 'm10_9.onboarding.bootstrap',
          requestHash: hashPayload({ ...input, idempotencyKey: undefined })
        },
        async () => ({ statusCode: 200, body: await runBootstrap() })
      );
      return { ...idem.body, replayed: idem.replayed };
    }

    return { ...(await runBootstrap()), replayed: false };
  }

  /**
   * Validates or commits bulk CSV imports for PRODUCT, CUSTOMER, or SUPPLIER
   * through authoritative MasterData services.
   */
  async importMasterDataCsv(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
      mode: ImportMode;
      csvText: string;
      idempotencyKey?: string;
      defaultOrganizationId?: string | null;
      defaultBranchId?: string | null;
    },
    authorizeLookup?: LookupAuthorization
  ): Promise<MasterDataCsvImportResult> {
    if (input.defaultOrganizationId && !ctx.allowedOrganizations.includes(input.defaultOrganizationId)) {
      throw new ConflictException('Default organization is outside your authorized scope');
    }
    if (input.defaultBranchId && !ctx.allowedBranches.includes(input.defaultBranchId)) {
      throw new ConflictException('Default branch is outside your authorized scope');
    }

    const parsed = parseCsvText(input.csvText);
    if (input.mode === 'COMMIT') {
      if (!input.idempotencyKey?.trim()) {
        throw new BadRequestException('idempotencyKey is required for COMMIT mode');
      }
      const idem = await executeIdempotent(
        client,
        {
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey.trim(),
          operation: `m10_9.import.${input.entity.toLowerCase()}`,
          requestHash: hashPayload({
            entity: input.entity,
            csvText: input.csvText,
            defaultOrganizationId: input.defaultOrganizationId ?? null,
            defaultBranchId: input.defaultBranchId ?? null
          })
        },
        async () => ({
          statusCode: 200,
          body: await this.executeMasterDataImport(client, ctx, parsed.rows, input, false, authorizeLookup)
        })
      );
      return { ...idem.body, replayed: idem.replayed };
    }

    return this.executeMasterDataImport(client, ctx, parsed.rows, input, true, authorizeLookup);
  }

  private async resolveProductImportMasters(client: PoolClient, ctx: VerifiedTenantContext, v: Record<string,string>, org: string | null, authorize?: LookupAuthorization) {
    const tenantId = ctx.tenantId;
    const scope = { organizationId: org, branchId: null };
    await this.adapter.resolveScopeAndAssert(client,tenantId,ctx,scope);
    const checkScope = (row: { organization_id?: string | null; branch_id?: string | null }) => {
      if ((row.organization_id && row.organization_id !== org) || row.branch_id) throw new BadRequestException('Master is outside the organization-wide product scope');
    };
    for (const [field, max] of [['manufacturer',120], ['product_scheme_value',120], ['category_name',200], ['brand_name',120], ['base_uom_name',80], ['supplier_name',200]] as const) {
      if ((v[field]?.length ?? 0) > max) throw new BadRequestException(field + ' exceeds maximum length ' + max);
    }
    const base = v.base_uom_code || v.base_uom_name || v.uom || v.base_uom || '';
    const units = (await client.query<{id:string; code:string; name:string; active:boolean; archived:boolean}>(`SELECT id,code,name,active,archived FROM sv_data.unit_of_measure WHERE tenant_id=$1 AND NOT archived`, [tenantId])).rows;
    const unit = matchImportedMaster(units,base) ?? matchImportedMaster(units,v.base_uom_name || v.uom || base);
    if (unit && !unit.active) throw new BadRequestException('UOM is inactive: '+base);
    const unitCategory = (v.uom_category || 'OTHER').toUpperCase();
    if (!['COUNT','WEIGHT','VOLUME','LENGTH','OTHER'].includes(unitCategory)) throw new BadRequestException('Invalid uom_category');
    const baseUomId = unit?.id ?? (await this.catalog.createUnit(client,tenantId,ctx.userId,{
      code: importMasterCode(v.base_uom_code || base,24), name: v.base_uom_name || base,
      unitCategory: unitCategory as 'COUNT'|'WEIGHT'|'VOLUME'|'LENGTH'|'OTHER',
      decimalAllowed: parseCsvBoolean(v.uom_decimal_allowed,unitCategory !== 'COUNT'),
      decimalPlaces: 3
    })).id;
    type Lookup = {id:string; code:string; name:string; organization_id:string|null; branch_id:string|null; active:boolean; archived:boolean};
    let categoryId: string | null = null;
    const category = v.category_code || v.category_name || v.category;
    if (category) {
      const rows = (await client.query<Lookup>(`SELECT id,code,name,organization_id,branch_id,active,archived FROM sv_data.product_category WHERE tenant_id=$1 AND parent_category_id IS NULL AND NOT archived`,[tenantId])).rows;
      const hit = matchImportedMaster(rows,category) ?? matchImportedMaster(rows,v.category_name || v.category || category);
      if (hit) { checkScope(hit); if (!hit.active) throw new BadRequestException('Category is inactive'); categoryId=hit.id; }
      else categoryId=(await this.catalog.createCategory(client,tenantId,ctx,{...scope, code:importMasterCode(v.category_code || category,32),name:v.category_name || v.category || category})).id;
    }
    let brandId: string | null = null;
    const brand=v.brand_code || v.brand_name || v.brand;
    if (brand) {
      const rows=(await client.query<Lookup>(`SELECT id,code,name,organization_id,branch_id,active,archived FROM sv_data.brand WHERE tenant_id=$1 AND NOT archived`,[tenantId])).rows;
      const hit=matchImportedMaster(rows,brand) ?? matchImportedMaster(rows,v.brand_name || v.brand || brand);
      if(hit) {checkScope(hit); if(!hit.active) throw new BadRequestException('Brand is inactive'); brandId=hit.id;}
      else brandId=(await this.catalog.createBrand(client,tenantId,ctx,{...scope,code:importMasterCode(v.brand_code || brand,32),name:v.brand_name || v.brand || brand,manufacturer:v.manufacturer || ''})).id;
    }
    let taxRateId: string | null = null;
    const gst = v.gst_rate || v.gst || v.gst_percent || v.gst_percentage;
    const taxCode = v.tax_rate_code;
    if (gst || taxCode) {
      if (!authorize) throw new BadRequestException('Tax lookup authorization unavailable');
      const taxCtx = await authorize('tax_configuration','tax.read',false);
      const rate = parseImportedGst(gst || taxCode || '');
      if (gst && rate === null) throw new BadRequestException('GST rate must be numeric');
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0,10);
      const canonical = rate === null ? '' : 'GST_' + rate.replace(/\.?0+$/,'');
      const taxes = await this.catalog.listTaxRates(client,tenantId,taxCtx,{activeOnly:true});
      const applicable = taxes.filter(t => t.effective_from <= today && (!t.effective_to || t.effective_to >= today) && !t.branch_id && (!t.organization_id || t.organization_id === org));
      const wantedCode=taxCode || canonical;
      const exact = applicable.filter(t => t.tax_code.toUpperCase() === wantedCode.toUpperCase());
      if (exact.length > 1) throw new BadRequestException('Ambiguous active GST configuration');
      const equivalent = !taxCode && rate !== null ? applicable.filter(t => t.tax_type === 'GST' && parseImportedGst(t.rate_percent) === rate && parseImportedGst(t.cess_percent) === '0.0000') : [];
      if (!exact.length && equivalent.length > 1) throw new BadRequestException('Multiple matching GST rates; specify tax_rate_code');
      const existing = exact[0] ?? equivalent[0];
      if (existing) {
        if (rate !== null && (existing.tax_type !== 'GST' || parseImportedGst(existing.rate_percent) !== rate)) throw new BadRequestException('GST rate conflicts with existing tax rule');
        taxRateId=existing.id;
      } else {
        if (rate === null) throw new BadRequestException('Unknown tax rate code; supply explicit gst_rate');
        const createCtx=await authorize('tax_configuration','tax.create',true);
        taxRateId=(await this.catalog.createTaxRate(client,tenantId,createCtx,{...scope,taxCode:importMasterCode(wantedCode,32),name:'GST '+rate+'%',taxType:'GST',ratePercent:rate,effectiveFrom:today})).id;
      }
    }
    let primarySupplierId: string | undefined;
    const supplier = v.supplier_code || v.supplier_name || v.supplier;
    if (supplier) {
      if (!authorize) throw new BadRequestException('Supplier lookup authorization unavailable');
      const supplierCtx=await authorize('supplier_management','suppliers.read',false);
      const rows=(await client.query<Lookup>(`SELECT id,supplier_code AS code,name,organization_id,branch_id,active,archived FROM sv_data.supplier WHERE tenant_id=$1 AND NOT archived`,[tenantId])).rows;
      const hit=matchImportedMaster(rows,supplier) ?? matchImportedMaster(rows,v.supplier_name || v.supplier || supplier);
      if(hit) { checkScope(hit); this.adapter.assertRecordScope(supplierCtx,hit); if(!hit.active) throw new BadRequestException('Supplier is inactive'); primarySupplierId=hit.id; }
      else {
        if (!v.supplier_name && !v.supplier) throw new BadRequestException('Supply supplier_name to create a missing supplier');
        const createCtx=await authorize('supplier_management','suppliers.create',true);
        primarySupplierId=(await this.party.createSupplier(client,tenantId,createCtx,{...scope,supplierCode:importMasterCode(v.supplier_code || supplier,32),name:v.supplier_name || v.supplier || supplier})).id;
      }
    }
    return {baseUomId,categoryId,brandId,taxRateId,primarySupplierId};
  }

  private async executeMasterDataImport(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    rows: Array<{ rowNumber: number; values: Record<string, string> }>,
    input: {
      entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
      mode: ImportMode;
      defaultOrganizationId?: string | null;
      defaultBranchId?: string | null;
    },
    rollbackAfterValidation: boolean,
    authorizeLookup?: LookupAuthorization
  ): Promise<MasterDataCsvImportResult> {
    const errors: CsvImportRowError[] = [];
    const createdIds: string[] = [];

    await client.query('SAVEPOINT m10_9_csv_batch');

    try {
      if (input.entity === 'PRODUCT') {
        // Serialize catalog import attempts within the tenant. No cached IDs survive a failed row savepoint.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`product-import:${ctx.tenantId}`]);
      }
      for (const row of rows) {
        const v = row.values;
        const rowSavepoint = `m10_9_row_${row.rowNumber}`;
        await client.query(`SAVEPOINT ${rowSavepoint}`);
        try {
          if (input.entity === 'PRODUCT') {
            const productCode = v.product_code || '';
            const name = v.name || v.product_name || '';
            const uomValue = v.base_uom_code || v.base_uom_name || v.uom || v.base_uom || '';
            if (!productCode || !name || !uomValue) throw new BadRequestException('product_code, name, and base_uom_code (or uom) are required');
            const refs = await this.resolveProductImportMasters(client, ctx, v, input.defaultOrganizationId ?? null, authorizeLookup);
            const created = await this.catalog.createProduct(client, ctx.tenantId, ctx, {
              productCode,
              name,
              sku: v.sku || null,
              primaryBarcode: v.primary_barcode || null,
              ...refs,
              manufacturer: v.manufacturer || '',
              ...(v.product_scheme_value || v.product_scheme ? { productSchemeValue: v.product_scheme_value || v.product_scheme } : {}),
              hsnSacCode: v.hsn_sac_code || v.hsn || null,
              taxInclusive: parseCsvBoolean(v.tax_inclusive, false),
              purchasePrice: v.purchase_price || '0',
              sellingPrice: v.selling_price || '0',
              mrp: v.mrp || '0',
              minSellingPrice: v.min_selling_price || null,
              batchTracking: parseCsvBoolean(v.batch_tracking, false),
              expiryTracking: parseCsvBoolean(v.expiry_tracking, false),
              serialTracking: parseCsvBoolean(v.serial_tracking, false),
              reorderLevel: v.reorder_level || '0',
              description: v.description || '',
              organizationId: input.defaultOrganizationId ?? null,
              branchId: null
            });
            createdIds.push(created.id);
          } else if (input.entity === 'CUSTOMER') {
            const customerCode = v.customer_code || '';
            const name = v.name || '';
            if (!customerCode || !name) {
              throw new BadRequestException('customer_code and name are required');
            }
            const customerType = (v.customer_type || 'RETAILER').toUpperCase() as
              | 'RETAILER'
              | 'DISTRIBUTOR'
              | 'WHOLESALER'
              | 'INDIVIDUAL'
              | 'BUSINESS';
            const created = await this.party.createCustomer(client, ctx.tenantId, ctx, {
              customerCode,
              name,
              customerType,
              contactPerson: v.contact_person || '',
              mobile: v.mobile || null,
              email: v.email || null,
              gstin: v.gstin || null,
              pan: v.pan || null,
              creditLimit: v.credit_limit || '0',
              creditPeriodDays: v.credit_period_days ? Number(v.credit_period_days) : 0,
              paymentTerms: v.payment_terms || '',
              organizationId: input.defaultOrganizationId ?? null,
              branchId: input.defaultBranchId ?? null,
              billingAddress: v.billing_line1
                ? {
                    line1: v.billing_line1,
                    city: v.billing_city || '',
                    state: v.billing_state || '',
                    postalCode: v.billing_postal_code || '',
                    country: v.billing_country || 'India'
                  }
                : undefined
            });
            createdIds.push(created.id);
          } else {
            const supplierCode = v.supplier_code || '';
            const name = v.name || '';
            if (!supplierCode || !name) {
              throw new BadRequestException('supplier_code and name are required');
            }
            const created = await this.party.createSupplier(client, ctx.tenantId, ctx, {
              supplierCode,
              name,
              contactPerson: v.contact_person || '',
              phone: v.phone || null,
              email: v.email || null,
              gstin: v.gstin || null,
              pan: v.pan || null,
              paymentTerms: v.payment_terms || '',
              creditPeriodDays: v.credit_period_days ? Number(v.credit_period_days) : 0,
              organizationId: input.defaultOrganizationId ?? null,
              branchId: input.defaultBranchId ?? null
            });
            createdIds.push(created.id);
          }
          await client.query(`RELEASE SAVEPOINT ${rowSavepoint}`);
        } catch (err) {
          await client.query(`ROLLBACK TO SAVEPOINT ${rowSavepoint}`);
          const code =
            v.product_code || v.customer_code || v.supplier_code || null;
          errors.push({
            rowNumber: row.rowNumber,
            code,
            field: 'row',
            message: err instanceof Error ? err.message : 'Row validation failed'
          });
        }
      }

      if (input.mode === 'COMMIT' && errors.length > 0) {
        await client.query('ROLLBACK TO SAVEPOINT m10_9_csv_batch');
        throw new BadRequestException({
          message: `CSV commit aborted: ${errors.length} row(s) failed validation`,
          errors
        });
      }

      if (!rollbackAfterValidation) {
        await client.query('RELEASE SAVEPOINT m10_9_csv_batch');
      }

      return {
        entity: input.entity,
        mode: input.mode,
        totalRows: rows.length,
        validCount: rows.length - errors.length,
        errorCount: errors.length,
        createdIds: rollbackAfterValidation ? [] : createdIds,
        errors
      };
    } finally {
      if (rollbackAfterValidation) {
        await client.query('ROLLBACK TO SAVEPOINT m10_9_csv_batch');
      }
    }
  }

  /**
   * Validates or commits bulk OPENING_STOCK import through InventoryTransactionService.
   * Never mutates inventory_balance directly.
   */
  async importOpeningStockCsv(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      mode: ImportMode;
      csvText: string;
      warehouseId: string;
      effectiveDate: string;
      organizationId?: string | null;
      branchId?: string | null;
      financialYearId?: string | null;
      reason?: string;
      idempotencyKey?: string;
    }
  ): Promise<OpeningStockCsvImportResult> {
    if (!ctx.allowedWarehouses.includes(input.warehouseId)) {
      throw new ConflictException('Warehouse is outside your authorized scope');
    }

    const parsed = parseCsvText(input.csvText);
    const errors: CsvImportRowError[] = [];

    const [prodRows, locRows, uomRows] = await Promise.all([
      client.query<{ id: string; product_code: string; base_uom_id: string }>(
        `SELECT id, upper(product_code) AS product_code, base_uom_id FROM sv_data.product WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ id: string; code: string }>(
        `SELECT id, upper(code) AS code FROM sv_data.warehouse_location WHERE tenant_id = $1 AND warehouse_id = $2 AND active = true`,
        [ctx.tenantId, input.warehouseId]
      ),
      client.query<{ id: string; code: string }>(
        `SELECT id, upper(code) AS code FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      )
    ]);

    const prodByCode = new Map(prodRows.rows.map((r) => [r.product_code, r]));
    const locByCode = new Map(locRows.rows.map((r) => [r.code, r.id]));
    const uomByCode = new Map(uomRows.rows.map((r) => [r.code, r.id]));

    const lines: CreateInventoryTxLineInput[] = [];
    for (const row of parsed.rows) {
      const v = row.values;
      const pCode = (v.product_code || '').toUpperCase();
      if (!pCode) {
        errors.push({ rowNumber: row.rowNumber, code: null, field: 'product_code', message: 'product_code is required' });
        continue;
      }
      const product = prodByCode.get(pCode);
      if (!product) {
        errors.push({ rowNumber: row.rowNumber, code: v.product_code ?? null, field: 'product_code', message: `Unknown active product_code: ${v.product_code}` });
        continue;
      }

      let locationId: string | null = null;
      if (v.location_code) {
        locationId = locByCode.get(v.location_code.toUpperCase()) ?? null;
        if (!locationId) {
          errors.push({ rowNumber: row.rowNumber, code: v.product_code ?? null, field: 'location_code', message: `Unknown warehouse location_code: ${v.location_code}` });
          continue;
        }
      }

      let inputUomId = product.base_uom_id;
      if (v.uom_code) {
        const foundUom = uomByCode.get(v.uom_code.toUpperCase());
        if (!foundUom) {
          errors.push({ rowNumber: row.rowNumber, code: v.product_code ?? null, field: 'uom_code', message: `Unknown uom_code: ${v.uom_code}` });
          continue;
        }
        inputUomId = foundUom;
      }

      try {
        const qty = parseExactDecimalStrict(v.quantity || '', 6);
        if (qty <= 0n) {
          throw new Error('quantity must be greater than 0');
        }
        const cost = parseExactDecimalStrict(v.unit_cost || '0', 4);
        if (cost < 0n) {
          throw new Error('unit_cost cannot be negative');
        }
      } catch (err) {
        errors.push({
          rowNumber: row.rowNumber,
          code: v.product_code ?? null,
          field: 'quantity',
          message: err instanceof Error ? err.message : 'Invalid quantity or unit_cost'
        });
        continue;
      }

      const serialNumbers = v.serial_numbers
        ? v.serial_numbers.split(/[|;]/).map((s) => s.trim()).filter(Boolean)
        : undefined;

      lines.push({
        productId: product.id,
        locationId,
        inputUomId,
        inputQuantity: v.quantity!,
        unitCost: v.unit_cost || '0',
        batchNumber: v.batch_number || null,
        manufacturingDate: v.manufacturing_date || null,
        expiryDate: v.expiry_date || null,
        serialNumbers,
        notes: v.notes || undefined
      });
    }

    if (errors.length > 0) {
      if (input.mode === 'COMMIT') {
        throw new BadRequestException({
          message: `Opening stock import aborted: ${errors.length} row(s) failed validation`,
          errors
        });
      }
      return {
        entity: 'OPENING_STOCK',
        mode: 'VALIDATE',
        warehouseId: input.warehouseId,
        totalRows: parsed.rows.length,
        validCount: parsed.rows.length - errors.length,
        errorCount: errors.length,
        transactionId: null,
        transactionNumber: null,
        errors
      };
    }

    if (input.mode === 'VALIDATE') {
      await client.query('SAVEPOINT m10_9_opening_validate');
      try {
        await this.inventoryTx.createTransaction(client, ctx.tenantId, ctx, {
          idempotencyKey: `validate-${Date.now()}-${Math.random()}`,
          transactionType: 'OPENING_STOCK',
          organizationId: input.organizationId ?? null,
          branchId: input.branchId ?? null,
          warehouseId: input.warehouseId,
          financialYearId: input.financialYearId ?? null,
          effectiveDate: input.effectiveDate,
          reason: input.reason || 'M10.9 Opening Stock Validation',
          postImmediately: true,
          lines
        });
        return {
          entity: 'OPENING_STOCK',
          mode: 'VALIDATE',
          warehouseId: input.warehouseId,
          totalRows: parsed.rows.length,
          validCount: parsed.rows.length,
          errorCount: 0,
          transactionId: null,
          transactionNumber: null,
          errors: []
        };
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT m10_9_opening_validate');
      }
    }

    if (!input.idempotencyKey?.trim()) {
      throw new BadRequestException('idempotencyKey is required for COMMIT mode');
    }

    const idem = await executeIdempotent(
      client,
      {
        tenantId: ctx.tenantId,
        idempotencyKey: input.idempotencyKey.trim(),
        operation: 'm10_9.import.opening_stock',
        requestHash: hashPayload({
          warehouseId: input.warehouseId,
          effectiveDate: input.effectiveDate,
          organizationId: input.organizationId ?? null,
          branchId: input.branchId ?? null,
          financialYearId: input.financialYearId ?? null,
          csvText: input.csvText
        })
      },
      async () => {
        const tx = await this.inventoryTx.createTransaction(client, ctx.tenantId, ctx, {
          idempotencyKey: input.idempotencyKey!.trim(),
          transactionType: 'OPENING_STOCK',
          organizationId: input.organizationId ?? null,
          branchId: input.branchId ?? null,
          warehouseId: input.warehouseId,
          financialYearId: input.financialYearId ?? null,
          effectiveDate: input.effectiveDate,
          reason: input.reason || 'M10.9 Bulk Opening Stock Import',
          postImmediately: true,
          lines
        });
        return {
          statusCode: 200,
          body: {
            entity: 'OPENING_STOCK' as const,
            mode: 'COMMIT' as const,
            warehouseId: input.warehouseId,
            totalRows: parsed.rows.length,
            validCount: parsed.rows.length,
            errorCount: 0,
            transactionId: tx.id,
            transactionNumber: tx.transaction_number,
            errors: []
          }
        };
      }
    );

    return { ...idem.body, replayed: idem.replayed };
  }
}
