import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { executeIdempotent } from '@sv/database';
import { parseExactDecimalStrict } from '@sv/shared-types';

function formatExactDecimal(val: bigint, scale: number): string {
  const neg = val < 0n ? '-' : '';
  const abs = (val < 0n ? -val : val).toString().padStart(scale + 1, '0');
  const intPart = abs.slice(0, abs.length - scale);
  const fracPart = abs.slice(abs.length - scale);
  return scale > 0 ? `${neg}${intPart}.${fracPart}` : `${neg}${intPart}`;
}
import type { PoolClient } from 'pg';
import { AccountingService } from '../accounting/accounting.service.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import { parseCsvBoolean, parseCsvText, sanitizeCsvCell } from './csv-import.helper.js';
import { applyColumnMapping, suggestColumnMappings, type ColumnMappingSuggestion } from './column-mapping.helper.js';
import { toActionableImportError, type ActionableImportError } from './error-recovery.helper.js';
import { buildXlsxBuffer, parseXlsxBase64 } from './xlsx-ooxml.helper.js';

export type SmartImportEntity =
  | 'UNIT_OF_MEASURE'
  | 'CATEGORY'
  | 'BRAND'
  | 'TAX_RATE'
  | 'PRODUCT'
  | 'CUSTOMER'
  | 'SUPPLIER'
  | 'CUSTOMER_ADDRESS'
  | 'SUPPLIER_PRODUCT'
  | 'PRICE_BOOK'
  | 'OPENING_STOCK'
  | 'OPENING_CUSTOMER_BALANCE'
  | 'OPENING_SUPPLIER_BALANCE'
  | 'DISTRIBUTION_MASTER';

export type DuplicatePolicy = 'CREATE_ONLY' | 'UPDATE_EXISTING' | 'SKIP_EXISTING';

export interface MissingDependencySet {
  units: string[];
  categories: string[];
  brands: string[];
  taxRates: string[];
}

export interface SmartImportPreviewResponse {
  entity: SmartImportEntity;
  sourceFormat: 'CSV' | 'XLSX';
  sheetNames: string[];
  selectedSheet: string | null;
  totalRows: number;
  headers: string[];
  mappingSuggestions: ColumnMappingSuggestion[];
  sampleRows: Array<{ rowNumber: number; values: Record<string, string> }>;
}

export interface SmartImportResult {
  jobId: string;
  entity: SmartImportEntity;
  mode: 'VALIDATE' | 'COMMIT';
  sourceFormat: 'CSV' | 'XLSX';
  duplicatePolicy: DuplicatePolicy;
  replayed?: boolean;
  totalRows: number;
  validCount: number;
  errorCount: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  createdIds: string[];
  missingDependencies: MissingDependencySet;
  errors: ActionableImportError[];
  rejectedRowsCsv: string | null;
}

const SMART_TEMPLATES: Record<SmartImportEntity, { headers: string[]; sampleRow: string[] }> = {
  UNIT_OF_MEASURE: {
    headers: ['code', 'name', 'decimal_allowed', 'decimal_places'],
    sampleRow: ['DOZ', 'Dozen', 'false', '0']
  },
  CATEGORY: {
    headers: ['code', 'name', 'description'],
    sampleRow: ['BEV', 'Beverages', 'Packaged drinks and juices']
  },
  BRAND: {
    headers: ['code', 'name', 'manufacturer', 'description'],
    sampleRow: ['AIV', 'AIVOLVE Fresh', 'AIVOLVE Foods', 'Primary house brand']
  },
  TAX_RATE: {
    headers: ['tax_code', 'name', 'rate_percent', 'effective_from'],
    sampleRow: ['GST_18', 'GST 18%', '18.00', '2026-04-01']
  },
  PRODUCT: {
    headers: ['product_code', 'name', 'sku', 'primary_barcode', 'category_code', 'brand_code', 'hsn_sac_code', 'base_uom_code', 'tax_rate_code', 'tax_inclusive', 'purchase_price', 'selling_price', 'mrp', 'min_selling_price', 'description'],
    sampleRow: ['PRD-1001', 'Basmati Rice 5kg', 'SKU-1001', '8901234567890', 'BEV', 'AIV', '10063020', 'PCS', 'GST_5', 'false', '420.00', '495.00', '520.00', '460.00', 'Sample SKU']
  },
  CUSTOMER: {
    headers: ['customer_code', 'name', 'customer_type', 'contact_person', 'mobile', 'email', 'gstin', 'pan', 'credit_limit', 'credit_period_days', 'payment_terms', 'billing_line1', 'billing_city', 'billing_state', 'billing_postal_code', 'billing_country'],
    sampleRow: ['CUST-1001', 'Shree Ganesh Traders', 'RETAILER', 'Ramesh Kumar', '9876543210', 'orders@ganesh.example', '', '', '50000.00', '30', 'Net 30', '12 Market Road', 'Mumbai', 'Maharashtra', '400001', 'India']
  },
  SUPPLIER: {
    headers: ['supplier_code', 'name', 'contact_person', 'phone', 'email', 'gstin', 'pan', 'payment_terms', 'credit_period_days'],
    sampleRow: ['SUP-1001', 'Apex Foods Pvt Ltd', 'Suresh Mehta', '9811122233', 'supply@apex.example', '', '', 'Net 30', '30']
  },
  CUSTOMER_ADDRESS: {
    headers: ['customer_code', 'label', 'line1', 'city', 'state', 'postal_code', 'country', 'is_default'],
    sampleRow: ['CUST-1001', 'Shop 2', '45 Station Road', 'Pune', 'Maharashtra', '411001', 'India', 'false']
  },
  SUPPLIER_PRODUCT: {
    headers: ['supplier_code', 'product_code', 'supplier_sku', 'last_purchase_price', 'lead_time_days'],
    sampleRow: ['SUP-1001', 'PRD-1001', 'APX-RICE-5', '415.00', '3']
  },
  PRICE_BOOK: {
    headers: ['price_book_code', 'price_book_name', 'currency', 'product_code', 'uom_code', 'unit_price'],
    sampleRow: ['WHOLESALE_STD', 'Wholesale Standard', 'INR', 'PRD-1001', 'PCS', '470.00']
  },
  OPENING_STOCK: {
    headers: ['product_code', 'location_code', 'uom_code', 'quantity', 'unit_cost', 'batch_number', 'expiry_date'],
    sampleRow: ['PRD-1001', '', 'PCS', '50', '420.00', '', '']
  },
  OPENING_CUSTOMER_BALANCE: {
    headers: ['customer_code', 'balance_amount', 'balance_type', 'effective_date', 'narration'],
    sampleRow: ['CUST-1001', '12500.00', 'DEBIT', '2026-04-01', 'Opening Receivable Balance']
  },
  OPENING_SUPPLIER_BALANCE: {
    headers: ['supplier_code', 'balance_amount', 'balance_type', 'effective_date', 'narration'],
    sampleRow: ['SUP-1001', '18000.00', 'CREDIT', '2026-04-01', 'Opening Payable Balance']
  },
  DISTRIBUTION_MASTER: {
    headers: ['territory_code', 'territory_name', 'route_code', 'route_name'],
    sampleRow: ['TER-WEST', 'West Zone', 'RT-MUM-01', 'Mumbai Central Beat']
  }
};

function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

@Injectable()
export class SmartImportService {
  constructor(
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(MasterDataPartyService) private readonly party: MasterDataPartyService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(InventoryTransactionService) private readonly inventoryTx: InventoryTransactionService
  ) {}

  getTemplate(entity: SmartImportEntity, format: 'CSV' | 'XLSX', filled: boolean) {
    const def = SMART_TEMPLATES[entity];
    if (!def) throw new BadRequestException(`Unsupported import entity: ${entity}`);
    const rows = filled ? [def.headers, def.sampleRow] : [def.headers];
    const baseName = `smartvyapar_${entity.toLowerCase()}_${filled ? 'sample' : 'blank'}`;
    if (format === 'XLSX') {
      const buf = buildXlsxBuffer(entity.slice(0, 31), rows);
      return {
        entity,
        format: 'XLSX' as const,
        filename: `${baseName}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        base64Content: buf.toString('base64')
      };
    }
    const csv = rows.map((r) => r.map(sanitizeCsvCell).join(',')).join('\n');
    return {
      entity,
      format: 'CSV' as const,
      filename: `${baseName}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: csv
    };
  }

  previewUpload(input: {
    entity: SmartImportEntity;
    sourceFormat: 'CSV' | 'XLSX';
    csvText?: string;
    xlsxBase64?: string;
    sheetName?: string;
  }): SmartImportPreviewResponse {
    if (input.sourceFormat === 'XLSX') {
      if (!input.xlsxBase64) throw new BadRequestException('xlsxBase64 is required for XLSX preview');
      const parsed = parseXlsxBase64(input.xlsxBase64, input.sheetName);
      return {
        entity: input.entity,
        sourceFormat: 'XLSX',
        sheetNames: parsed.sheetNames,
        selectedSheet: parsed.selectedSheet,
        totalRows: parsed.rows.length,
        headers: parsed.rawHeaders,
        mappingSuggestions: suggestColumnMappings(input.entity, parsed.rawHeaders),
        sampleRows: parsed.rows.slice(0, 10)
      };
    }

    if (!input.csvText) throw new BadRequestException('csvText is required for CSV preview');
    const parsed = parseCsvText(input.csvText);
    return {
      entity: input.entity,
      sourceFormat: 'CSV',
      sheetNames: [],
      selectedSheet: null,
      totalRows: parsed.rows.length,
      headers: parsed.headers,
      mappingSuggestions: suggestColumnMappings(input.entity, parsed.headers),
      sampleRows: parsed.rows.slice(0, 10)
    };
  }

  async resolveMissingDependencies(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      categories?: Array<{ code: string; name: string }>;
      brands?: Array<{ code: string; name: string }>;
      units?: Array<{ code: string; name: string }>;
    }
  ) {
    const created: { categories: string[]; brands: string[]; units: string[] } = {
      categories: [],
      brands: [],
      units: []
    };

    for (const u of input.units ?? []) {
      const code = u.code.trim().toUpperCase();
      const name = u.name.trim();
      if (!code || !name) continue;
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [ctx.tenantId, code.toLowerCase()]
      );
      if (!existing.rows[0]) {
        const res = await this.catalog.createUnit(client, ctx.tenantId, ctx.userId, {
          code,
          name,
          unitCategory: 'COUNT'
        });
        created.units.push(res.id);
      }
    }

    for (const c of input.categories ?? []) {
      const code = c.code.trim().toUpperCase();
      const name = c.name.trim();
      if (!code || !name) continue;
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM sv_data.product_category WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [ctx.tenantId, code.toLowerCase()]
      );
      if (!existing.rows[0]) {
        const res = await this.catalog.createCategory(client, ctx.tenantId, ctx, { code, name });
        created.categories.push(res.id);
      }
    }

    for (const b of input.brands ?? []) {
      const code = b.code.trim().toUpperCase();
      const name = b.name.trim();
      if (!code || !name) continue;
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM sv_data.brand WHERE tenant_id = $1 AND normalized_code = $2 AND archived = false`,
        [ctx.tenantId, code.toLowerCase()]
      );
      if (!existing.rows[0]) {
        const res = await this.catalog.createBrand(client, ctx.tenantId, ctx, { code, name });
        created.brands.push(res.id);
      }
    }

    return created;
  }

  async executeImport(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      entity: SmartImportEntity;
      mode: 'VALIDATE' | 'COMMIT';
      sourceFormat: 'CSV' | 'XLSX';
      fileName?: string;
      sheetName?: string;
      csvText?: string;
      xlsxBase64?: string;
      duplicatePolicy?: DuplicatePolicy;
      columnMapping?: Record<string, string>;
      defaultOrganizationId?: string | null;
      defaultBranchId?: string | null;
      warehouseId?: string | null;
      effectiveDate?: string;
      idempotencyKey?: string;
    }
  ): Promise<SmartImportResult> {
    if (input.defaultOrganizationId && !ctx.allowedOrganizations.includes(input.defaultOrganizationId)) {
      throw new ConflictException('Organization is outside your authorized scope');
    }
    if (input.defaultBranchId && !ctx.allowedBranches.includes(input.defaultBranchId)) {
      throw new ConflictException('Branch is outside your authorized scope');
    }
    if (input.warehouseId && !ctx.allowedWarehouses.includes(input.warehouseId)) {
      throw new ConflictException('Warehouse is outside your authorized scope');
    }

    const parsed =
      input.sourceFormat === 'XLSX'
        ? parseXlsxBase64(input.xlsxBase64 ?? '', input.sheetName)
        : { ...parseCsvText(input.csvText ?? ''), sheetNames: [], selectedSheet: null, rawHeaders: [] };
    const rows = applyColumnMapping(parsed.rows, input.columnMapping);
    const duplicatePolicy: DuplicatePolicy = input.duplicatePolicy ?? 'CREATE_ONLY';

    if (input.mode === 'COMMIT') {
      if (!input.idempotencyKey?.trim()) {
        throw new BadRequestException('idempotencyKey is required for COMMIT mode');
      }
      const idem = await executeIdempotent(
        client,
        {
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey.trim(),
          operation: `m11.smart_import.${input.entity.toLowerCase()}`,
          requestHash: hashPayload({
            entity: input.entity,
            sourceFormat: input.sourceFormat,
            rows,
            duplicatePolicy,
            defaultOrganizationId: input.defaultOrganizationId ?? null,
            defaultBranchId: input.defaultBranchId ?? null,
            warehouseId: input.warehouseId ?? null,
            effectiveDate: input.effectiveDate ?? null
          })
        },
        async () => ({
          statusCode: 200,
          body: await this.runBatch(client, ctx, rows, {
            ...input,
            duplicatePolicy,
            selectedSheet: parsed.selectedSheet
          })
        })
      );
      return { ...idem.body, replayed: idem.replayed };
    }

    return this.runBatch(client, ctx, rows, {
      ...input,
      duplicatePolicy,
      selectedSheet: parsed.selectedSheet
    });
  }

  async listImportHistory(client: PoolClient, tenantId: string, limit = 25) {
    const res = await client.query(
      `SELECT id, entity_type, source_format, file_name, sheet_name, mode, duplicate_policy,
              total_rows, valid_count, error_count, created_count, updated_count, skipped_count,
              status, created_at, completed_at
       FROM sv_data.import_job
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [tenantId, Math.min(100, Math.max(1, limit))]
    );
    return res.rows;
  }

  async getImportJobDetail(client: PoolClient, tenantId: string, jobId: string) {
    const res = await client.query(
      `SELECT * FROM sv_data.import_job WHERE tenant_id = $1 AND id = $2`,
      [tenantId, jobId]
    );
    if (!res.rows[0]) throw new BadRequestException('Import job not found');
    return res.rows[0];
  }

  private async runBatch(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    rows: Array<{ rowNumber: number; values: Record<string, string> }>,
    input: {
      entity: SmartImportEntity;
      mode: 'VALIDATE' | 'COMMIT';
      sourceFormat: 'CSV' | 'XLSX';
      fileName?: string;
      selectedSheet: string | null;
      duplicatePolicy: DuplicatePolicy;
      columnMapping?: Record<string, string>;
      defaultOrganizationId?: string | null;
      defaultBranchId?: string | null;
      warehouseId?: string | null;
      effectiveDate?: string;
      idempotencyKey?: string;
    }
  ): Promise<SmartImportResult> {
    const errors: ActionableImportError[] = [];
    const createdIds: string[] = [];
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const missingUnits = new Set<string>();
    const missingCategories = new Set<string>();
    const missingBrands = new Set<string>();
    const missingTaxes = new Set<string>();
    const failedRawRows: Array<{ rowNumber: number; values: Record<string, string> }> = [];
    const rollbackAfter = input.mode === 'VALIDATE';

    // Preload lookup maps (code + unambiguous name)
    const [uomRows, catRows, brandRows, taxRows] = await Promise.all([
      client.query<{ id: string; code: string; name: string }>(
        `SELECT id, upper(code) AS code, upper(name) AS name FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ id: string; code: string; name: string }>(
        `SELECT id, upper(code) AS code, upper(name) AS name FROM sv_data.product_category WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ id: string; code: string; name: string }>(
        `SELECT id, upper(code) AS code, upper(name) AS name FROM sv_data.brand WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ id: string; code: string; name: string; rate_percent: string }>(
        `SELECT id, upper(tax_code) AS code, upper(name) AS name, rate_percent::text FROM sv_data.tax_rate WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      )
    ]);

    const buildResolver = (list: Array<{ id: string; code: string; name: string }>) => {
      const byCode = new Map(list.map((r) => [r.code, r.id]));
      const byName = new Map<string, string | 'AMBIGUOUS'>();
      for (const r of list) {
        if (byName.has(r.name) && byName.get(r.name) !== r.id) {
          byName.set(r.name, 'AMBIGUOUS');
        } else {
          byName.set(r.name, r.id);
        }
      }
      return (raw: string | undefined): string | 'AMBIGUOUS' | null => {
        const key = (raw ?? '').trim().toUpperCase();
        if (!key) return null;
        return byCode.get(key) ?? byName.get(key) ?? null;
      };
    };

    const resolveUom = buildResolver(uomRows.rows);
    const resolveCat = buildResolver(catRows.rows);
    const resolveBrand = buildResolver(brandRows.rows);
    const taxByCode = new Map(taxRows.rows.map((r) => [r.code, r.id]));
    const resolveTax = (raw: string | undefined): string | null => {
      const key = (raw ?? '').trim().toUpperCase();
      if (!key) return null;
      if (taxByCode.has(key)) return taxByCode.get(key)!;
      const numeric = key.replace(/%$/, '').replace(/^GST[_\s-]*/, '');
      const matched = taxRows.rows.filter((r) => Number(r.rate_percent) === Number(numeric));
      return matched.length === 1 ? matched[0]!.id : null;
    };

    await client.query('SAVEPOINT m11_smart_batch');
    try {
      for (const row of rows) {
        const v = row.values;
        const sp = `m11_row_${row.rowNumber}`;
        await client.query(`SAVEPOINT ${sp}`);
        try {
          if (input.entity === 'UNIT_OF_MEASURE') {
            const code = (v.code || '').trim().toUpperCase();
            const name = (v.name || '').trim();
            if (!code || !name) throw new BadRequestException('code and name are required');
            const exists = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.unit_of_measure WHERE tenant_id = $1 AND normalized_code = $2`,
              [ctx.tenantId, code.toLowerCase()]
            );
            if (exists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') {
                skippedCount++;
              } else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(
                  `UPDATE sv_data.unit_of_measure SET name = $3, normalized_name = $4, decimal_allowed = $5, decimal_places = $6, updated_by = $7 WHERE tenant_id = $1 AND id = $2`,
                  [ctx.tenantId, exists.rows[0].id, name, name.toLowerCase(), parseCsvBoolean(v.decimal_allowed, false), Number(v.decimal_places || '0'), ctx.userId]
                );
                updatedCount++;
              } else {
                throw new BadRequestException(`Duplicate code: ${code} already exists`);
              }
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.unit_of_measure (tenant_id, code, normalized_code, name, normalized_name, decimal_allowed, decimal_places, active, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $8) RETURNING id`,
                [ctx.tenantId, code, code.toLowerCase(), name, name.toLowerCase(), parseCsvBoolean(v.decimal_allowed, false), Number(v.decimal_places || '0'), ctx.userId]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'CATEGORY') {
            const code = (v.code || '').trim().toUpperCase();
            const name = (v.name || '').trim();
            if (!code || !name) throw new BadRequestException('code and name are required');
            const exists = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.product_category WHERE tenant_id = $1 AND normalized_code = $2`,
              [ctx.tenantId, code.toLowerCase()]
            );
            if (exists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.product_category SET name = $3, normalized_name = $4, description = $5, updated_by = $6 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, exists.rows[0].id, name, name.toLowerCase(), v.description || '', ctx.userId]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate category code: ${code} already exists`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.product_category (tenant_id, code, normalized_code, name, normalized_name, description, owner_user_id, active, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, true, $7, $7) RETURNING id`,
                [ctx.tenantId, code, code.toLowerCase(), name, name.toLowerCase(), v.description || '', ctx.userId]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'BRAND') {
            const code = (v.code || '').trim().toUpperCase();
            const name = (v.name || '').trim();
            if (!code || !name) throw new BadRequestException('code and name are required');
            const exists = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.brand WHERE tenant_id = $1 AND normalized_code = $2`,
              [ctx.tenantId, code.toLowerCase()]
            );
            if (exists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.brand SET name = $3, normalized_name = $4, manufacturer = $5, description = $6, updated_by = $7 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, exists.rows[0].id, name, name.toLowerCase(), v.manufacturer || '', v.description || '', ctx.userId]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate brand code: ${code} already exists`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.brand (tenant_id, code, normalized_code, name, normalized_name, manufacturer, description, owner_user_id, active, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $8, $8) RETURNING id`,
                [ctx.tenantId, code, code.toLowerCase(), name, name.toLowerCase(), v.manufacturer || '', v.description || '', ctx.userId]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'TAX_RATE') {
            const taxCode = (v.tax_code || '').trim().toUpperCase();
            const name = (v.name || '').trim();
            const rateBig = parseExactDecimalStrict(v.rate_percent || '', 2);
            const rate = formatExactDecimal(rateBig, 2);
            const half = formatExactDecimal(rateBig / 2n, 2);
            if (!taxCode || !name) throw new BadRequestException('tax_code and name are required');
            const exists = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.tax_rate WHERE tenant_id = $1 AND normalized_code = $2`,
              [ctx.tenantId, taxCode.toLowerCase()]
            );
            if (exists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(
                  `UPDATE sv_data.tax_rate SET name = $3, rate_percent = $4::numeric, cgst_percent = $5::numeric, sgst_percent = $5::numeric, igst_percent = $4::numeric, updated_by = $6 WHERE tenant_id = $1 AND id = $2`,
                  [ctx.tenantId, exists.rows[0].id, name, rate, half, ctx.userId]
                );
                updatedCount++;
              } else throw new BadRequestException(`Duplicate tax_code: ${taxCode} already exists`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.tax_rate (tenant_id, tax_code, normalized_code, name, tax_type, rate_percent, cgst_percent, sgst_percent, igst_percent, effective_from, owner_user_id, active, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, 'GST', $5::numeric, $6::numeric, $6::numeric, $5::numeric, $7, $8, true, $8, $8) RETURNING id`,
                [ctx.tenantId, taxCode, taxCode.toLowerCase(), name, rate, half, v.effective_from || '2026-04-01', ctx.userId]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'PRODUCT') {
            const productCode = (v.product_code || '').trim();
            const name = (v.name || '').trim();
            const rawUom = (v.base_uom_code || '').trim();
            if (!productCode || !name || !rawUom) {
              throw new BadRequestException('product_code, name, and base_uom_code are required');
            }
            const uomRes = resolveUom(rawUom);
            if (uomRes === 'AMBIGUOUS') throw new BadRequestException(`Ambiguous unit name "${rawUom}". Use exact unit code.`);
            if (!uomRes) {
              missingUnits.add(rawUom);
              throw new BadRequestException(`Unknown base_uom_code: ${rawUom}`);
            }
            let categoryId: string | null = null;
            if (v.category_code) {
              const catRes = resolveCat(v.category_code);
              if (catRes === 'AMBIGUOUS') throw new BadRequestException(`Ambiguous category "${v.category_code}". Use exact category code.`);
              if (!catRes) {
                missingCategories.add(v.category_code.trim());
                throw new BadRequestException(`Unknown category_code: ${v.category_code}`);
              }
              categoryId = catRes;
            }
            let brandId: string | null = null;
            if (v.brand_code) {
              const brandRes = resolveBrand(v.brand_code);
              if (brandRes === 'AMBIGUOUS') throw new BadRequestException(`Ambiguous brand "${v.brand_code}". Use exact brand code.`);
              if (!brandRes) {
                missingBrands.add(v.brand_code.trim());
                throw new BadRequestException(`Unknown brand_code: ${v.brand_code}`);
              }
              brandId = brandRes;
            }
            let taxRateId: string | null = null;
            if (v.tax_rate_code) {
              taxRateId = resolveTax(v.tax_rate_code);
              if (!taxRateId) {
                missingTaxes.add(v.tax_rate_code.trim());
                throw new BadRequestException(`Unknown tax_rate_code: ${v.tax_rate_code}`);
              }
            }

            const existing = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.product WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, productCode.toLowerCase()]
            );
            if (existing.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') {
                skippedCount++;
              } else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                const sellingPrice = v.selling_price?.trim() ? formatExactDecimal(parseExactDecimalStrict(v.selling_price, 4), 4) : null;
                const purchasePrice = v.purchase_price?.trim() ? formatExactDecimal(parseExactDecimalStrict(v.purchase_price, 4), 4) : null;
                const mrpVal = v.mrp?.trim() ? formatExactDecimal(parseExactDecimalStrict(v.mrp, 4), 4) : null;
                await client.query(
                  `UPDATE sv_data.product SET name = $3, normalized_name = $4, selling_price = COALESCE($5::numeric, selling_price), purchase_price = COALESCE($6::numeric, purchase_price), mrp = COALESCE($7::numeric, mrp), tax_rate_id = COALESCE($8, tax_rate_id), updated_by = $9 WHERE tenant_id = $1 AND id = $2`,
                  [ctx.tenantId, existing.rows[0].id, name, name.toLowerCase(), sellingPrice, purchasePrice, mrpVal, taxRateId, ctx.userId]
                );
                updatedCount++;
              } else {
                throw new BadRequestException(`Duplicate product_code: ${productCode} already exists`);
              }
            } else {
              const created = await this.catalog.createProduct(client, ctx.tenantId, ctx, {
                productCode,
                name,
                sku: v.sku || null,
                primaryBarcode: v.primary_barcode || null,
                categoryId,
                brandId,
                hsnSacCode: v.hsn_sac_code || null,
                baseUomId: uomRes,
                taxRateId,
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
                branchId: input.defaultBranchId ?? null
              });
              createdIds.push(created.id);
              createdCount++;
            }
          } else if (input.entity === 'CUSTOMER') {
            const customerCode = (v.customer_code || '').trim();
            const name = (v.name || '').trim();
            if (!customerCode || !name) throw new BadRequestException('customer_code and name are required');
            const existing = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.customer WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, customerCode.toLowerCase()]
            );
            if (existing.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.customer SET name = $3, normalized_name = $4, mobile = COALESCE($5, mobile), email = COALESCE($6, email), updated_by = $7 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, existing.rows[0].id, name, name.toLowerCase(), v.mobile || null, v.email || null, ctx.userId]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate customer_code: ${customerCode} already exists`);
            } else {
              const created = await this.party.createCustomer(client, ctx.tenantId, ctx, {
                customerCode,
                name,
                customerType: (v.customer_type || 'RETAILER').toUpperCase() as 'RETAILER' | 'DISTRIBUTOR' | 'WHOLESALER' | 'INDIVIDUAL' | 'BUSINESS',
                contactPerson: v.contact_person || '',
                mobile: v.mobile || null,
                email: v.email || null,
                gstin: v.gstin || null,
                pan: v.pan || null,
                creditLimit: v.credit_limit || '0',
                creditPeriodDays: v.credit_period_days ? Number(v.credit_period_days) : 0,
                paymentTerms: v.payment_terms || '',
                organizationId: input.defaultOrganizationId ?? null,
                branchId: input.defaultBranchId ?? null
              });
              createdIds.push(created.id);
              createdCount++;
            }
          } else if (input.entity === 'SUPPLIER') {
            const supplierCode = (v.supplier_code || '').trim();
            const name = (v.name || '').trim();
            if (!supplierCode || !name) throw new BadRequestException('supplier_code and name are required');
            const existing = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.supplier WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, supplierCode.toLowerCase()]
            );
            if (existing.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.supplier SET name = $3, normalized_name = $4, phone = COALESCE($5, phone), email = COALESCE($6, email), updated_by = $7 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, existing.rows[0].id, name, name.toLowerCase(), v.phone || null, v.email || null, ctx.userId]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate supplier_code: ${supplierCode} already exists`);
            } else {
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
              createdCount++;
            }
          } else if (input.entity === 'OPENING_CUSTOMER_BALANCE' || input.entity === 'OPENING_SUPPLIER_BALANCE') {
            if (!input.defaultOrganizationId) {
              throw new BadRequestException('defaultOrganizationId is required for opening balance import');
            }
            const isCust = input.entity === 'OPENING_CUSTOMER_BALANCE';
            const partyCode = (isCust ? v.customer_code : v.supplier_code) || '';
            const amountBig = parseExactDecimalStrict(v.balance_amount || '', 4);
            if (amountBig <= 0n) throw new BadRequestException('balance_amount must be greater than zero');
            const amount = formatExactDecimal(amountBig, 4);
            const partyTable = isCust ? 'sv_data.customer' : 'sv_data.supplier';
            const pRow = await client.query<{ id: string }>(
              `SELECT id FROM ${partyTable} WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, partyCode.trim().toLowerCase()]
            );
            if (!pRow.rows[0]) throw new BadRequestException(`Unknown ${isCust ? 'customer_code' : 'supplier_code'}: ${partyCode}`);
            const bookRow = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.accounting_book WHERE tenant_id = $1 AND organization_id = $2 LIMIT 1`,
              [ctx.tenantId, input.defaultOrganizationId]
            );
            if (!bookRow.rows[0]) throw new BadRequestException('Initialize accounting book before importing opening balances');
            const entryDate = v.effective_date || input.effectiveDate || new Date().toISOString().slice(0, 10);
            const periodRow = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.accounting_period
               WHERE tenant_id = $1 AND book_id = $2 AND status = 'OPEN'
                 AND starts_on <= $3::date AND ends_on >= $3::date
               ORDER BY starts_on ASC LIMIT 1`,
              [ctx.tenantId, bookRow.rows[0].id, entryDate]
            );
            if (!periodRow.rows[0]) throw new BadRequestException(`No OPEN accounting period covers ${entryDate}`);
            const balanceType = (v.balance_type || (isCust ? 'DEBIT' : 'CREDIT')).trim().toUpperCase();
            if (balanceType !== 'DEBIT' && balanceType !== 'CREDIT') {
              throw new BadRequestException(`Invalid balance_type "${v.balance_type}"; expected DEBIT or CREDIT`);
            }
            const accts = await client.query<{ id: string; code: string }>(
              `SELECT id, code FROM sv_data.account WHERE tenant_id = $1 AND book_id = $2 AND code IN ('1100','2000','3000')`,
              [ctx.tenantId, bookRow.rows[0].id]
            );
            const acctByCode = new Map(accts.rows.map((a) => [a.code, a.id]));
            const arApCode = isCust ? '1100' : '2000';
            const arApAcct = acctByCode.get(arApCode);
            const offsetAcct = acctByCode.get('3000');
            if (!arApAcct || !offsetAcct) throw new BadRequestException('Required control accounts (1100/2000 and 3000) not initialized');

            const journal = await this.accounting.createJournal(client, ctx, {
              bookId: bookRow.rows[0].id,
              organizationId: input.defaultOrganizationId,
              branchId: input.defaultBranchId ?? null,
              periodId: periodRow.rows[0].id,
              entryDate,
              narration: v.narration || `Opening balance ${partyCode}`,
              sourceType: 'OPENING_BALANCE_IMPORT',
              lines:
                balanceType === 'DEBIT'
                  ? [
                      { accountId: arApAcct, debit: amount, credit: '0', partyType: isCust ? 'CUSTOMER' : 'SUPPLIER', partyId: pRow.rows[0].id },
                      { accountId: offsetAcct, debit: '0', credit: amount }
                    ]
                  : [
                      { accountId: offsetAcct, debit: amount, credit: '0' },
                      { accountId: arApAcct, debit: '0', credit: amount, partyType: isCust ? 'CUSTOMER' : 'SUPPLIER', partyId: pRow.rows[0].id }
                    ]
            });
            await this.accounting.postJournal(client, ctx, journal.id);
            createdIds.push(journal.id);
            createdCount++;
          } else if (input.entity === 'CUSTOMER_ADDRESS') {
            const custCode = (v.customer_code || '').trim();
            const line1 = (v.line1 || '').trim();
            if (!custCode || !line1) throw new BadRequestException('customer_code and line1 are required');
            const cust = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.customer WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, custCode.toLowerCase()]
            );
            if (!cust.rows[0]) throw new BadRequestException(`Unknown customer_code: ${custCode}`);
            const addrType = ((v.address_type || 'SHIPPING').trim().toUpperCase() === 'BILLING' ? 'BILLING' : 'SHIPPING');
            const label = (v.label || 'Primary').trim();
            const existingAddr = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.customer_address
               WHERE tenant_id = $1 AND customer_id = $2 AND address_type = $3
                 AND lower(label) = lower($4) AND lower(line1) = lower($5) AND active = true LIMIT 1`,
              [ctx.tenantId, cust.rows[0].id, addrType, label, line1]
            );
            if (existingAddr.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(
                  `UPDATE sv_data.customer_address SET city = $3, state = $4, postal_code = $5, is_default = $6, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
                  [ctx.tenantId, existingAddr.rows[0].id, v.city || '', v.state || '', v.postal_code || '', parseCsvBoolean(v.is_default, false)]
                );
                updatedCount++;
              } else throw new BadRequestException(`Duplicate customer_address: ${custCode}/${label}`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.customer_address (tenant_id, customer_id, address_type, label, line1, city, state, postal_code, country, is_default, active)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'IN',$9,true) RETURNING id`,
                [ctx.tenantId, cust.rows[0].id, addrType, label, line1, v.city || '', v.state || '', v.postal_code || '', parseCsvBoolean(v.is_default, false)]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'SUPPLIER_PRODUCT') {
            const supCode = (v.supplier_code || '').trim();
            const prodCode = (v.product_code || '').trim();
            if (!supCode || !prodCode) throw new BadRequestException('supplier_code and product_code are required');
            const sup = await client.query<{ id: string }>(`SELECT id FROM sv_data.supplier WHERE tenant_id = $1 AND lower(normalized_code) = $2`, [ctx.tenantId, supCode.toLowerCase()]);
            if (!sup.rows[0]) throw new BadRequestException(`Unknown supplier_code: ${supCode}`);
            const prod = await client.query<{ id: string }>(`SELECT id FROM sv_data.product WHERE tenant_id = $1 AND lower(normalized_code) = $2`, [ctx.tenantId, prodCode.toLowerCase()]);
            if (!prod.rows[0]) throw new BadRequestException(`Unknown active product_code: ${prodCode}`);
            const price = v.last_purchase_price ? formatExactDecimal(parseExactDecimalStrict(v.last_purchase_price, 4), 4) : '0.0000';
            const exists = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.supplier_product WHERE tenant_id = $1 AND supplier_id = $2 AND product_id = $3`,
              [ctx.tenantId, sup.rows[0].id, prod.rows[0].id]
            );
            if (exists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.supplier_product SET supplier_sku = $4, last_quoted_price = $5::numeric WHERE tenant_id = $1 AND supplier_id = $2 AND product_id = $3`, [ctx.tenantId, sup.rows[0].id, prod.rows[0].id, v.supplier_sku || null, price]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate supplier_product: ${supCode}/${prodCode} already exists`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.supplier_product (tenant_id, supplier_id, product_id, supplier_sku, last_quoted_price, lead_time_days, active)
                 VALUES ($1,$2,$3,$4,$5::numeric,$6,true) RETURNING id`,
                [ctx.tenantId, sup.rows[0].id, prod.rows[0].id, v.supplier_sku || null, price, Number(v.lead_time_days || '0')]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'PRICE_BOOK') {
            const pbCode = (v.price_book_code || '').trim().toUpperCase();
            const pbName = (v.price_book_name || pbCode).trim();
            const prodCode = (v.product_code || '').trim();
            if (!pbCode || !prodCode) throw new BadRequestException('price_book_code and product_code are required');
            const prod = await client.query<{ id: string; base_uom_id: string }>(`SELECT id, base_uom_id FROM sv_data.product WHERE tenant_id = $1 AND lower(normalized_code) = $2`, [ctx.tenantId, prodCode.toLowerCase()]);
            if (!prod.rows[0]) throw new BadRequestException(`Unknown active product_code: ${prodCode}`);
            const unitPrice = formatExactDecimal(parseExactDecimalStrict(v.unit_price || '', 4), 4);
            let pb = await client.query<{ id: string }>(`SELECT id FROM sv_data.price_book WHERE tenant_id = $1 AND lower(normalized_code) = $2`, [ctx.tenantId, pbCode.toLowerCase()]);
            if (!pb.rows[0]) {
              pb = await client.query<{ id: string }>(
                `INSERT INTO sv_data.price_book (tenant_id, code, normalized_code, name, currency, organization_id, branch_id, owner_user_id, active, created_by, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$8,$8) RETURNING id`,
                [ctx.tenantId, pbCode, pbCode.toLowerCase(), pbName, (v.currency || 'INR').toUpperCase(), input.defaultOrganizationId ?? null, input.defaultBranchId ?? null, ctx.userId]
              );
            }
            const existingEntry = await client.query<{ id: string }>(
              `SELECT id FROM sv_data.price_book_entry
               WHERE tenant_id = $1 AND price_book_id = $2 AND product_id = $3
                 AND uom_id IS NOT DISTINCT FROM $4 AND effective_from = current_date AND active = true LIMIT 1`,
              [ctx.tenantId, pb.rows[0]!.id, prod.rows[0].id, prod.rows[0].base_uom_id]
            );
            if (existingEntry.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(
                  `UPDATE sv_data.price_book_entry SET selling_price = $3::numeric, updated_by = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
                  [ctx.tenantId, existingEntry.rows[0].id, unitPrice, ctx.userId]
                );
                updatedCount++;
              } else throw new BadRequestException(`Duplicate price_book_entry: ${pbCode}/${prodCode}`);
            } else {
              const entry = await client.query<{ id: string }>(
                `INSERT INTO sv_data.price_book_entry (tenant_id, price_book_id, product_id, uom_id, selling_price, effective_from, active, created_by, updated_by)
                 VALUES ($1,$2,$3,$4,$5::numeric,current_date,true,$6,$6) RETURNING id`,
                [ctx.tenantId, pb.rows[0]!.id, prod.rows[0].id, prod.rows[0].base_uom_id, unitPrice, ctx.userId]
              );
              createdIds.push(entry.rows[0]!.id);
              createdCount++;
            }
          } else if (input.entity === 'DISTRIBUTION_MASTER') {
            if (!input.defaultOrganizationId || !input.defaultBranchId) {
              throw new BadRequestException('defaultOrganizationId and defaultBranchId are required for DISTRIBUTION_MASTER');
            }
            const terCode = (v.territory_code || '').trim().toUpperCase();
            const terName = (v.territory_name || terCode).trim();
            const routeCode = (v.route_code || '').trim().toUpperCase();
            const routeName = (v.route_name || routeCode).trim();
            if (!terCode || !routeCode) throw new BadRequestException('territory_code and route_code are required');
            let ter = await client.query<{ id: string }>(`SELECT id FROM sv_data.distribution_territory WHERE tenant_id = $1 AND organization_id = $2 AND code = $3`, [ctx.tenantId, input.defaultOrganizationId, terCode]);
            if (!ter.rows[0]) {
              ter = await client.query<{ id: string }>(
                `INSERT INTO sv_data.distribution_territory (tenant_id, organization_id, branch_id, code, name, owner_user_id, created_by, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$6,$6) RETURNING id`,
                [ctx.tenantId, input.defaultOrganizationId, input.defaultBranchId, terCode, terName, ctx.userId]
              );
            }
            const routeExists = await client.query<{ id: string }>(`SELECT id FROM sv_data.distribution_route WHERE tenant_id = $1 AND territory_id = $2 AND code = $3`, [ctx.tenantId, ter.rows[0]!.id, routeCode]);
            if (routeExists.rows[0]) {
              if (input.duplicatePolicy === 'SKIP_EXISTING') skippedCount++;
              else if (input.duplicatePolicy === 'UPDATE_EXISTING') {
                await client.query(`UPDATE sv_data.distribution_route SET name = $3, updated_by = $4 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, routeExists.rows[0].id, routeName, ctx.userId]);
                updatedCount++;
              } else throw new BadRequestException(`Duplicate route_code: ${routeCode} already exists in territory ${terCode}`);
            } else {
              const ins = await client.query<{ id: string }>(
                `INSERT INTO sv_data.distribution_route (tenant_id, territory_id, code, name, created_by, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
                [ctx.tenantId, ter.rows[0]!.id, routeCode, routeName, ctx.userId]
              );
              createdIds.push(ins.rows[0]!.id);
              createdCount++;
            }
          } else {
            // OPENING_STOCK
            if (!input.warehouseId) throw new BadRequestException('warehouseId is required for OPENING_STOCK');
            const pCode = (v.product_code || '').trim();
            const prod = await client.query<{ id: string; base_uom_id: string }>(
              `SELECT id, base_uom_id FROM sv_data.product WHERE tenant_id = $1 AND lower(normalized_code) = $2`,
              [ctx.tenantId, pCode.toLowerCase()]
            );
            if (!prod.rows[0]) throw new BadRequestException(`Unknown active product_code: ${pCode}`);
            let inputUomId = prod.rows[0].base_uom_id;
            if (v.uom_code) {
              const uomResolved = resolveUom(v.uom_code);
              if (uomResolved === 'AMBIGUOUS') throw new BadRequestException(`Ambiguous uom_code "${v.uom_code}"`);
              if (!uomResolved) throw new BadRequestException(`Unknown uom_code: ${v.uom_code}`);
              inputUomId = uomResolved;
            }
            let locationId: string | null = null;
            if (v.location_code) {
              const locRes = await client.query<{ id: string }>(
                `SELECT id FROM sv_data.warehouse_location WHERE tenant_id = $1 AND warehouse_id = $2 AND upper(code) = $3 AND active = true`,
                [ctx.tenantId, input.warehouseId, v.location_code.trim().toUpperCase()]
              );
              if (!locRes.rows[0]) throw new BadRequestException(`Unknown warehouse location_code: ${v.location_code}`);
              locationId = locRes.rows[0].id;
            }
            const whScope = await client.query<{ organization_id: string; branch_id: string }>(
              `SELECT organization_id, branch_id FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2`,
              [ctx.tenantId, input.warehouseId]
            );
            const tx = await this.inventoryTx.createTransaction(client, ctx.tenantId, ctx, {
              transactionType: 'OPENING_STOCK',
              organizationId: input.defaultOrganizationId ?? whScope.rows[0]?.organization_id ?? ctx.allowedOrganizations[0]!,
              branchId: input.defaultBranchId ?? whScope.rows[0]?.branch_id ?? ctx.allowedBranches[0]!,
              warehouseId: input.warehouseId,
              effectiveDate: input.effectiveDate || new Date().toISOString().slice(0, 10),
              reason: 'Smart Import Opening Stock',
              postImmediately: true,
              idempotencyKey: `${input.idempotencyKey || 'val'}_${row.rowNumber}`,
              lines: [
                {
                  productId: prod.rows[0].id,
                  locationId,
                  batchNumber: v.batch_number ? v.batch_number.trim() : null,
                  expiryDate: v.expiry_date ? v.expiry_date.trim() : null,
                  inputUomId,
                  inputQuantity: formatExactDecimal(parseExactDecimalStrict(v.quantity || '', 6), 6),
                  unitCost: formatExactDecimal(parseExactDecimalStrict(v.unit_cost || '', 4), 4)
                }
              ]
            });
            createdIds.push(tx.id);
            createdCount++;
          }
          await client.query(`RELEASE SAVEPOINT ${sp}`);
        } catch (err) {
          await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          failedRawRows.push(row);
          const code = v.product_code || v.customer_code || v.supplier_code || v.code || v.tax_code || null;
          errors.push(
            toActionableImportError({
              rowNumber: row.rowNumber,
              code,
              field: 'row',
              rawMessage: err instanceof Error ? err.message : 'Row validation failed'
            })
          );
        }
      }

      if (input.mode === 'COMMIT' && errors.length > 0) {
        await client.query('ROLLBACK TO SAVEPOINT m11_smart_batch');
      } else if (!rollbackAfter) {
        await client.query('RELEASE SAVEPOINT m11_smart_batch');
      } else {
        await client.query('ROLLBACK TO SAVEPOINT m11_smart_batch');
      }

      const rejectedRowsCsv =
        failedRawRows.length > 0
          ? [
              [...Object.keys(failedRawRows[0]!.values), 'error_reason'].map(sanitizeCsvCell).join(','),
              ...failedRawRows.map((r, idx) =>
                [...Object.values(r.values), errors[idx]?.message ?? 'Invalid row'].map(sanitizeCsvCell).join(',')
              )
            ].join('\n')
          : null;

      const jobStatus =
        input.mode === 'VALIDATE' ? 'VALIDATED' : errors.length > 0 ? 'FAILED' : 'COMPLETED';
      const jobInsert = await client.query<{ id: string }>(
        `INSERT INTO sv_data.import_job (
           tenant_id, entity_type, source_format, file_name, sheet_name, mode, duplicate_policy,
           total_rows, valid_count, error_count, created_count, updated_count, skipped_count,
           status, idempotency_key, column_mapping_json, errors_json, rejected_rows_csv, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19)
         RETURNING id`,
        [
          ctx.tenantId,
          input.entity,
          input.sourceFormat,
          input.fileName || `import.${input.sourceFormat.toLowerCase()}`,
          input.selectedSheet,
          input.mode,
          input.duplicatePolicy,
          rows.length,
          rows.length - errors.length,
          errors.length,
          input.mode === 'COMMIT' && errors.length === 0 ? createdCount : 0,
          input.mode === 'COMMIT' && errors.length === 0 ? updatedCount : 0,
          input.mode === 'COMMIT' && errors.length === 0 ? skippedCount : 0,
          jobStatus,
          input.idempotencyKey ?? null,
          JSON.stringify(input.columnMapping ?? {}),
          JSON.stringify(errors),
          rejectedRowsCsv,
          ctx.userId
        ]
      );

      if (input.mode === 'COMMIT' && errors.length > 0) {
        throw new BadRequestException({
          message: `Import aborted: ${errors.length} row(s) failed validation`,
          jobId: jobInsert.rows[0]!.id,
          errors,
          rejectedRowsCsv
        });
      }

      return {
        jobId: jobInsert.rows[0]!.id,
        entity: input.entity,
        mode: input.mode,
        sourceFormat: input.sourceFormat,
        duplicatePolicy: input.duplicatePolicy,
        totalRows: rows.length,
        validCount: rows.length - errors.length,
        errorCount: errors.length,
        createdCount: rollbackAfter ? 0 : createdCount,
        updatedCount: rollbackAfter ? 0 : updatedCount,
        skippedCount: rollbackAfter ? 0 : skippedCount,
        createdIds: rollbackAfter ? [] : createdIds,
        missingDependencies: {
          units: [...missingUnits],
          categories: [...missingCategories],
          brands: [...missingBrands],
          taxRates: [...missingTaxes]
        },
        errors,
        rejectedRowsCsv
      };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      await client.query('ROLLBACK TO SAVEPOINT m11_smart_batch').catch(() => undefined);
      throw err;
    }
  }
}
