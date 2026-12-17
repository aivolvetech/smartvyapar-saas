import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { AccountingService } from '../accounting/accounting.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import { InventoryTransactionService } from '../inventory/inventory-transaction.service.js';

export type OnboardingEntity = 'products' | 'customers' | 'suppliers';
export type OperationType =
  | 'BOOTSTRAP'
  | 'IMPORT_PRODUCTS'
  | 'IMPORT_CUSTOMERS'
  | 'IMPORT_SUPPLIERS'
  | 'OPENING_STOCK_IMPORT';

export type CsvImportInput = {
  sourceName: string;
  contentBase64: string;
  dryRunOperationId?: string;
  options?: { organizationId?: string; branchId?: string | null; duplicatePolicy?: 'REJECT' | 'UPDATE_EXISTING' };
};

export type OpeningStockRow = {
  warehouseId: string;
  locationId?: string | null;
  financialYearId: string;
  productId: string;
  inputUomId: string;
  organizationId?: string | null;
  branchId?: string | null;
  effectiveDate: string;
  quantity: string;
  unitCost: string;
  batchNumber?: string;
  expiryDate?: string;
  referenceNumber?: string;
};

export type BootstrapInput = {
  organization: { code: string; name: string; legalName: string; taxId?: string };
  branch: { code: string; name: string };
  warehouse: { code: string; name: string };
  financialYear: { code: string; startsOn: string; endsOn: string };
  initializeAccounting?: boolean;
};

type Operation = {
  id: string;
  created_by: string;
  operation_type: OperationType;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  result_json: Record<string, unknown>;
  error_json: unknown[];
  payload_sha256: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

type CsvRow = Record<string, string>;
type RowError = { row: number; field?: string; code: string; message: string };

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 64;

function decodeCsvBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) throw new BadRequestException('contentBase64 must be valid base64');
  const content = Buffer.from(value, 'base64');
  if (!content.length) throw new BadRequestException('CSV must be non-empty');
  return content;
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseCsv(content: string): { headers: string[]; rows: CsvRow[]; errors: RowError[] } {
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]!;
    const next = content[i + 1];
    if (ch === '"') {
      if (quoted && next === '"') {
        cell += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && next === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) lines.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (quoted) return { headers: [], rows: [], errors: [{ row: 1, code: 'CSV_QUOTE', message: 'Unclosed quoted field' }] };
  if (cell !== '' || row.length) {
    row.push(cell.trim());
    if (row.some((v) => v !== '')) lines.push(row);
  }
  if (!lines.length) return { headers: [], rows: [], errors: [{ row: 1, code: 'CSV_EMPTY', message: 'CSV contains no rows' }] };
  const headers = lines[0]!.map((v) => v.trim().toLowerCase());
  const errors: RowError[] = [];
  if (headers.length > MAX_COLUMNS) errors.push({ row: 1, code: 'COLUMN_LIMIT', message: `CSV may contain at most ${MAX_COLUMNS} columns` });
  const duplicateHeaders = headers.filter((h, i) => h && headers.indexOf(h) !== i);
  if (duplicateHeaders.length) errors.push({ row: 1, code: 'DUPLICATE_HEADER', field: duplicateHeaders[0], message: 'CSV headers must be unique' });
  const rows = lines.slice(1).map((values) => Object.fromEntries(headers.map((h, i) => [h, (values[i] ?? '').trim()])));
  if (rows.length > MAX_ROWS) errors.push({ row: MAX_ROWS + 2, code: 'ROW_LIMIT', message: `CSV may contain at most ${MAX_ROWS} data rows` });
  return { headers, rows: rows.slice(0, MAX_ROWS), errors };
}

function required(row: CsvRow, field: string, index: number, errors: RowError[]): string {
  const value = (row[field] ?? '').trim();
  if (!value) errors.push({ row: index + 2, field, code: 'REQUIRED', message: `${field} is required` });
  return value;
}

function decimal(value: string, field: string, index: number, errors: RowError[], scale: number): string {
  if (!/^\d+(\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > scale) {
    errors.push({ row: index + 2, field, code: 'DECIMAL', message: `${field} must be a non-negative decimal with at most ${scale} places` });
  }
  return value;
}

function dateValue(value: string, field: string, index: number, errors: RowError[]): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) errors.push({ row: index + 2, field, code: 'DATE', message: `${field} must be YYYY-MM-DD` });
  return value;
}

@Injectable()
export class OnboardingService {
  constructor(
    private readonly accounting: AccountingService,
    private readonly catalog: MasterDataCatalogService,
    private readonly party: MasterDataPartyService,
    private readonly inventory: InventoryTransactionService
  ) {}

  private async beginOperation(
    client: PoolClient,
    tenantId: string,
    userId: string,
    type: OperationType,
    key: string,
    payload: string
  ): Promise<{ operation: Operation; replayed: boolean }> {
    const digest = sha256(payload);
    const inserted = await client.query<Operation>(
      `INSERT INTO sv_data.onboarding_operation
       (tenant_id,operation_type,idempotency_key,payload_sha256,created_by,updated_by)
       VALUES ($1,$2,$3,$4,$5,$5)
       ON CONFLICT (tenant_id,operation_type,idempotency_key) DO NOTHING
       RETURNING *`,
      [tenantId, type, key, digest, userId]
    );
    const operation = inserted.rows[0] ?? (await client.query<Operation>(
      `SELECT * FROM sv_data.onboarding_operation
       WHERE tenant_id=$1 AND operation_type=$2 AND idempotency_key=$3 FOR UPDATE`,
      [tenantId, type, key]
    )).rows[0];
    if (!operation) throw new ConflictException('Unable to create onboarding operation');
    if (operation.payload_sha256 !== digest) throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
    if (operation.status === 'SUCCEEDED') return { operation, replayed: true };
    if (operation.status === 'PENDING' && !inserted.rows[0]) throw new ConflictException('Operation is already in progress');
    if (operation.status === 'FAILED' && !inserted.rows[0]) throw new ConflictException('Operation failed; use a new idempotency key');
    return { operation, replayed: false };
  }

  private async finish(
    client: PoolClient,
    tenantId: string,
    operationId: string,
    userId: string,
    status: 'SUCCEEDED' | 'FAILED',
    result: Record<string, unknown>,
    errors: RowError[] = [],
    counts?: { total: number; valid: number; invalid: number }
  ): Promise<void> {
    await client.query(
      `UPDATE sv_data.onboarding_operation
       SET status=$3,result_json=$4::jsonb,error_json=$5::jsonb,total_rows=$6,valid_rows=$7,invalid_rows=$8,
           updated_by=$2,updated_at=now(),completed_at=now()
       WHERE tenant_id=$1 AND id=$9`,
      [tenantId, userId, status, JSON.stringify(result), JSON.stringify(errors), counts?.total ?? 0, counts?.valid ?? 0, counts?.invalid ?? errors.length, operationId]
    );
  }

  async getOperation(client: PoolClient, tenantId: string, id: string): Promise<Operation> {
    const op = (await client.query<Operation>('SELECT * FROM sv_data.onboarding_operation WHERE tenant_id=$1 AND id=$2', [tenantId, id])).rows[0];
    if (!op) throw new NotFoundException('Onboarding operation not found');
    return op;
  }

  async readiness(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext): Promise<Record<string, unknown>> {
    const isTenantAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const organizations = isTenantAdmin ? null : ctx.allowedOrganizations;
    const branches = isTenantAdmin ? null : ctx.allowedBranches;
    const warehouses = isTenantAdmin ? null : ctx.allowedWarehouses;
    const counts = (await client.query<{ profile: string; organizations: string; branches: string; warehouses: string; years: string; books: string; products: string; customers: string; suppliers: string; pendingOperations: string; failedOperations: string }>(
      `SELECT
        (SELECT count(*) FROM sv_data.company_profile
          WHERE tenant_id=$1
            AND (NULLIF(trim(legal_name), '') IS NOT NULL OR NULLIF(trim(display_name), '') IS NOT NULL)
            AND currency_code IS NOT NULL)::text profile,
        (SELECT count(*) FROM sv_data.organization WHERE tenant_id=$1 AND active AND ($2::uuid[] IS NULL OR id=ANY($2::uuid[])))::text organizations,
        (SELECT count(*) FROM sv_data.branch WHERE tenant_id=$1 AND active AND ($3::uuid[] IS NULL OR id=ANY($3::uuid[])))::text branches,
        (SELECT count(*) FROM sv_data.warehouse WHERE tenant_id=$1 AND active AND ($4::uuid[] IS NULL OR id=ANY($4::uuid[])))::text warehouses,
        (SELECT count(*) FROM sv_data.financial_year WHERE tenant_id=$1 AND status='OPEN' AND CURRENT_DATE BETWEEN starts_on AND ends_on AND ($2::uuid[] IS NULL OR organization_id=ANY($2::uuid[])))::text years,
        (SELECT count(*) FROM sv_data.accounting_book WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR organization_id=ANY($2::uuid[])))::text books,
        (SELECT count(*) FROM sv_data.product WHERE tenant_id=$1 AND active AND NOT archived AND ($2::uuid[] IS NULL OR organization_id IS NULL OR organization_id=ANY($2::uuid[])) AND ($3::uuid[] IS NULL OR branch_id IS NULL OR branch_id=ANY($3::uuid[])))::text products,
        (SELECT count(*) FROM sv_data.customer WHERE tenant_id=$1 AND NOT archived AND ($2::uuid[] IS NULL OR organization_id IS NULL OR organization_id=ANY($2::uuid[])) AND ($3::uuid[] IS NULL OR branch_id IS NULL OR branch_id=ANY($3::uuid[])))::text customers,
        (SELECT count(*) FROM sv_data.supplier WHERE tenant_id=$1 AND NOT archived AND ($2::uuid[] IS NULL OR organization_id IS NULL OR organization_id=ANY($2::uuid[])) AND ($3::uuid[] IS NULL OR branch_id IS NULL OR branch_id=ANY($3::uuid[])))::text suppliers,
        (SELECT count(*) FROM sv_data.onboarding_operation WHERE tenant_id=$1 AND status='PENDING')::text "pendingOperations",
        (SELECT count(*) FROM sv_data.onboarding_operation WHERE tenant_id=$1 AND status='FAILED')::text "failedOperations"`, [tenantId, organizations, branches, warehouses])).rows[0]!;
    const checks = [
      ['COMPANY_PROFILE', Number(counts.profile) > 0, 'SETUP_COMPANY_PROFILE'],
      ['ACTIVE_ORGANIZATION', Number(counts.organizations) > 0, 'SETUP_STRUCTURE'],
      ['ACTIVE_BRANCH', Number(counts.branches) > 0, 'SETUP_STRUCTURE'],
      ['ACTIVE_WAREHOUSE', Number(counts.warehouses) > 0, 'SETUP_STRUCTURE'],
      ['OPEN_FINANCIAL_YEAR', Number(counts.years) > 0, 'SETUP_FINANCIAL_YEAR'],
      ['ACCOUNTING_BOOK', Number(counts.books) > 0, 'INITIALIZE_ACCOUNTING'],
      ['MASTER_DATA', Number(counts.products) + Number(counts.customers) + Number(counts.suppliers) > 0, 'IMPORT_MASTER_DATA'],
      ['ONBOARDING_OPERATIONS_CLEAR', Number(counts.pendingOperations) === 0 && Number(counts.failedOperations) === 0, 'REVIEW_ONBOARDING_OPERATIONS']
    ].map(([code, pass, action]) => ({ code, severity: 'REQUIRED', status: pass ? 'PASS' : 'FAIL', summary: pass ? 'Configured' : 'Action required', action, count: pass ? 1 : 0 }));
    const status = checks.some((c) => c.status === 'FAIL') ? 'ACTION_REQUIRED' : 'READY';
    return { status, evaluatedAt: new Date().toISOString(), checks, counts: { ...counts } };
  }

  async bootstrap(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, input: BootstrapInput, key: string) {
    const payload = JSON.stringify(input);
    const started = await this.beginOperation(client, tenantId, ctx.userId, 'BOOTSTRAP', key, payload);
    if (started.replayed) return { operationId: started.operation.id, status: started.operation.status, replayed: true, result: started.operation.result_json };
    try {
      await client.query('SAVEPOINT onboarding_operation_work');
      const existingOrg = (await client.query<{ id: string; active: boolean }>(
        `SELECT id, active FROM sv_data.organization WHERE tenant_id=$1 AND code=$2 FOR UPDATE`,
        [tenantId, input.organization.code]
      )).rows[0];
      if (!existingOrg || !existingOrg.active) await assertAndConsumeQuota(client, tenantId, 'organizations', 1);
      const org = (await client.query<{ id: string }>(
        `INSERT INTO sv_data.organization(tenant_id,code,name,legal_name,tax_id)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,code) DO UPDATE SET name=EXCLUDED.name, legal_name=EXCLUDED.legal_name, tax_id=EXCLUDED.tax_id, active=true
         RETURNING id`, [tenantId, input.organization.code, input.organization.name, input.organization.legalName, input.organization.taxId ?? null])).rows[0]!;
      await client.query('INSERT INTO sv_data.organization_settings(tenant_id,organization_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [tenantId, org.id]);
      const existingBranch = (await client.query<{ id: string; active: boolean }>(
        `SELECT id, active FROM sv_data.branch WHERE tenant_id=$1 AND organization_id=$2 AND code=$3 FOR UPDATE`,
        [tenantId, org.id, input.branch.code]
      )).rows[0];
      if (!existingBranch || !existingBranch.active) await assertAndConsumeQuota(client, tenantId, 'branches', 1);
      const branch = (await client.query<{ id: string }>(
        `INSERT INTO sv_data.branch(tenant_id,organization_id,code,name) VALUES($1,$2,$3,$4)
         ON CONFLICT (tenant_id,organization_id,code) DO UPDATE SET name=EXCLUDED.name, active=true RETURNING id`, [tenantId, org.id, input.branch.code, input.branch.name])).rows[0]!;
      const existingWarehouse = (await client.query<{ id: string; active: boolean }>(
        `SELECT id, active FROM sv_data.warehouse WHERE tenant_id=$1 AND organization_id=$2 AND code=$3 FOR UPDATE`,
        [tenantId, org.id, input.warehouse.code]
      )).rows[0];
      if (!existingWarehouse || !existingWarehouse.active) await assertAndConsumeQuota(client, tenantId, 'warehouses', 1);
      const warehouse = (await client.query<{ id: string }>(
        `INSERT INTO sv_data.warehouse(tenant_id,organization_id,branch_id,code,name) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id,organization_id,code) DO UPDATE SET name=EXCLUDED.name,branch_id=EXCLUDED.branch_id,active=true RETURNING id`, [tenantId, org.id, branch.id, input.warehouse.code, input.warehouse.name])).rows[0]!;
      const fy = (await client.query<{ id: string }>(
        `INSERT INTO sv_data.financial_year(tenant_id,organization_id,code,starts_on,ends_on) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id,organization_id,code) DO UPDATE SET starts_on=EXCLUDED.starts_on,ends_on=EXCLUDED.ends_on RETURNING id`, [tenantId, org.id, input.financialYear.code, input.financialYear.startsOn, input.financialYear.endsOn])).rows[0]!;
      if (input.initializeAccounting !== false) {
        // The admin context was resolved before the idempotent upsert. Extend only
        // the already-authorized organization scope so AccountingService can reuse
        // its normal scope guard for the newly-created organization.
        const accountingCtx = ctx.allowedOrganizations.includes(org.id)
          ? ctx
          : { ...ctx, allowedOrganizations: [...ctx.allowedOrganizations, org.id] };
        await this.accounting.initialize(client, accountingCtx, org.id);
      }
      const result = { organizationId: org.id, branchId: branch.id, warehouseId: warehouse.id, financialYearId: fy.id };
      await this.finish(client, tenantId, started.operation.id, ctx.userId, 'SUCCEEDED', result);
      return { operationId: started.operation.id, status: 'SUCCEEDED', replayed: false, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Bootstrap failed';
      await client.query('ROLLBACK TO SAVEPOINT onboarding_operation_work');
      await this.finish(client, tenantId, started.operation.id, ctx.userId, 'FAILED', {}, [{ row: 0, code: 'BOOTSTRAP_FAILED', message }]);
      return { operationId: started.operation.id, status: 'FAILED', replayed: false, errors: [{ row: 0, code: 'BOOTSTRAP_FAILED', message }] };
    }
  }

  private validateImport(entity: OnboardingEntity, parsed: { headers: string[]; rows: CsvRow[]; errors: RowError[] }, scope: { organizationId?: string | null; branchId?: string | null }) {
    const errors = [...parsed.errors];
    const requiredHeaders: Record<OnboardingEntity, string[]> = {
      products: ['product_code', 'name', 'base_uom_id'],
      customers: ['customer_code', 'name'],
      suppliers: ['supplier_code', 'name']
    };
    for (const field of requiredHeaders[entity]) if (!parsed.headers.includes(field)) errors.push({ row: 1, field, code: 'HEADER_REQUIRED', message: `${field} header is required` });
    const valid: CsvRow[] = [];
    parsed.rows.forEach((r, index) => {
      const rowErrors: RowError[] = [];
      if (entity === 'products') {
        required(r, 'product_code', index, rowErrors); required(r, 'name', index, rowErrors); required(r, 'base_uom_id', index, rowErrors);
        if (r.purchase_price) decimal(r.purchase_price, 'purchase_price', index, rowErrors, 6);
        if (r.selling_price) decimal(r.selling_price, 'selling_price', index, rowErrors, 6);
      } else if (entity === 'customers') {
        required(r, 'customer_code', index, rowErrors); required(r, 'name', index, rowErrors);
        if (r.credit_limit) decimal(r.credit_limit, 'credit_limit', index, rowErrors, 6);
      } else {
        required(r, 'supplier_code', index, rowErrors); required(r, 'name', index, rowErrors);
        if (r.credit_period_days && !/^\d+$/.test(r.credit_period_days)) rowErrors.push({ row: index + 2, field: 'credit_period_days', code: 'INTEGER', message: 'credit_period_days must be an integer' });
      }
      if (rowErrors.length) errors.push(...rowErrors); else valid.push({ ...r, organization_id: r.organization_id || scope.organizationId || '', branch_id: r.branch_id || scope.branchId || '' });
    });
    return { errors, valid };
  }

  async dryRunImport(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, entity: OnboardingEntity, input: CsvImportInput, key: string) {
    if (input.options?.duplicatePolicy === 'UPDATE_EXISTING') throw new BadRequestException('UPDATE_EXISTING is not supported in M10.9; use duplicatePolicy=REJECT');
    const content = decodeCsvBase64(input.contentBase64);
    if (content.length > MAX_CSV_BYTES) throw new BadRequestException('CSV must be at most 5 MiB');
    const text = content.toString('utf8');
    const parsed = parseCsv(text);
    const validation = this.validateImport(entity, parsed, input.options ?? {});
    const opType = `IMPORT_${entity.toUpperCase()}` as OperationType;
    const sourceSha256 = sha256(content);
    const payload = JSON.stringify({ entity, sourceSha256, sourceName: input.sourceName, rows: parsed.rows });
    const started = await this.beginOperation(client, tenantId, ctx.userId, opType, key, payload);
    if (!started.replayed) await this.finish(client, tenantId, started.operation.id, ctx.userId, validation.errors.length ? 'FAILED' : 'SUCCEEDED', { entity, sourceName: input.sourceName, sourceSha256, headers: parsed.headers }, validation.errors, { total: parsed.rows.length, valid: validation.valid.length, invalid: validation.errors.length });
    return { operationId: started.operation.id, status: started.replayed ? started.operation.status : (validation.errors.length ? 'FAILED' : 'SUCCEEDED'), replayed: started.replayed, sourceSha256, headers: parsed.headers, totalRows: parsed.rows.length, validRows: validation.valid.length, invalidRows: validation.errors.length, duplicateRows: 0, errors: validation.errors };
  }

  async commitImport(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, entity: OnboardingEntity, input: CsvImportInput & { dryRunOperationId: string }, key: string) {
    if (input.options?.duplicatePolicy === 'UPDATE_EXISTING') throw new BadRequestException('UPDATE_EXISTING is not supported in M10.9; use duplicatePolicy=REJECT');
    const content = decodeCsvBase64(input.contentBase64);
    if (content.length > MAX_CSV_BYTES) throw new BadRequestException('CSV must be at most 5 MiB');
    const parsed = parseCsv(content.toString('utf8'));
    const validation = this.validateImport(entity, parsed, input.options ?? {});
    if (validation.errors.length) throw new BadRequestException({ code: 'VALIDATION_FAILED', errors: validation.errors });
    const sourceSha256 = sha256(content);
    const dry = await this.getOperation(client, tenantId, input.dryRunOperationId);
    if (dry.status !== 'SUCCEEDED' || dry.result_json['sourceSha256'] !== sourceSha256) throw new ConflictException('Dry-run source does not match commit source');
    const opType = `IMPORT_${entity.toUpperCase()}` as OperationType;
    const started = await this.beginOperation(client, tenantId, ctx.userId, opType, key, JSON.stringify({ entity, sourceSha256, rows: parsed.rows }));
    if (started.replayed) return { operationId: started.operation.id, status: started.operation.status, replayed: true, result: started.operation.result_json };
    const created: string[] = [];
    try {
      await client.query('SAVEPOINT onboarding_operation_work');
      for (const row of validation.valid) {
        const common = { organizationId: row.organization_id || null, branchId: row.branch_id || null };
        if (entity === 'products') {
          const item = await this.catalog.createProduct(client, tenantId, ctx, { productCode: row.product_code!, name: row.name!, baseUomId: row.base_uom_id!, purchasePrice: row.purchase_price || undefined, sellingPrice: row.selling_price || undefined, ...common });
          created.push(item.id);
        } else if (entity === 'customers') {
          const item = await this.party.createCustomer(client, tenantId, ctx, { customerCode: row.customer_code!, name: row.name!, creditLimit: row.credit_limit || undefined, creditPeriodDays: row.credit_period_days ? Number(row.credit_period_days) : undefined, ...common });
          created.push(item.id);
        } else {
          const item = await this.party.createSupplier(client, tenantId, ctx, { supplierCode: row.supplier_code!, name: row.name!, creditPeriodDays: row.credit_period_days ? Number(row.credit_period_days) : undefined, ...common });
          created.push(item.id);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Import failed';
      await client.query('ROLLBACK TO SAVEPOINT onboarding_operation_work');
      await this.finish(client, tenantId, started.operation.id, ctx.userId, 'FAILED', { entity, sourceSha256 }, [{ row: 0, code: 'IMPORT_FAILED', message }], { total: parsed.rows.length, valid: 0, invalid: parsed.rows.length });
      return { operationId: started.operation.id, status: 'FAILED', replayed: false, errors: [{ row: 0, code: 'IMPORT_FAILED', message }] };
    }
    const result = { entity, sourceSha256, createdCount: created.length, createdIds: created };
    await this.finish(client, tenantId, started.operation.id, ctx.userId, 'SUCCEEDED', result, [], { total: parsed.rows.length, valid: created.length, invalid: 0 });
    return { operationId: started.operation.id, status: 'SUCCEEDED', replayed: false, result };
  }

  async dryRunOpeningStock(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, rows: OpeningStockRow[], key: string) {
    const errors: RowError[] = [];
    rows.forEach((r, i) => {
      const csvRow: CsvRow = Object.fromEntries(Object.entries(r).map(([key, value]) => [key, value ?? '']));
      required(csvRow, 'warehouseId', i, errors); required(csvRow, 'productId', i, errors); required(csvRow, 'inputUomId', i, errors);
      decimal(r.quantity ?? '', 'quantity', i, errors, 12); decimal(r.unitCost ?? '0', 'unitCost', i, errors, 4);
      if (r.effectiveDate) dateValue(r.effectiveDate, 'effectiveDate', i, errors);
    });
    const payload = JSON.stringify(rows);
    const started = await this.beginOperation(client, tenantId, ctx.userId, 'OPENING_STOCK_IMPORT', key, payload);
    const sourceSha256 = sha256(payload);
    if (!started.replayed) await this.finish(client, tenantId, started.operation.id, ctx.userId, errors.length ? 'FAILED' : 'SUCCEEDED', { rows, sourceSha256 }, errors, { total: rows.length, valid: rows.length - errors.length, invalid: errors.length });
    return { operationId: started.operation.id, status: errors.length ? 'FAILED' : 'SUCCEEDED', replayed: started.replayed, totalRows: rows.length, validRows: rows.length - errors.length, invalidRows: errors.length, errors };
  }

  async commitOpeningStock(client: PoolClient, tenantId: string, ctx: VerifiedTenantContext, rows: OpeningStockRow[], dryRunOperationId: string, key: string) {
    const dry = await this.getOperation(client, tenantId, dryRunOperationId);
    const sourceSha256 = sha256(JSON.stringify(rows));
    if (dry.operation_type !== 'OPENING_STOCK_IMPORT' || dry.status !== 'SUCCEEDED' || dry.result_json['sourceSha256'] !== sourceSha256) throw new ConflictException('Opening stock dry-run source does not match commit source');
    const started = await this.beginOperation(client, tenantId, ctx.userId, 'OPENING_STOCK_IMPORT', key, JSON.stringify(rows));
    if (started.replayed) return { operationId: started.operation.id, status: started.operation.status, replayed: true, result: started.operation.result_json };
    const ids: string[] = [];
    try {
      await client.query('SAVEPOINT onboarding_operation_work');
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i]!;
        const tx = await this.inventory.createTransaction(client, tenantId, ctx, {
          idempotencyKey: `m10.9-opening-${started.operation.id}-${i + 1}`,
          transactionType: 'OPENING_STOCK', organizationId: r.organizationId || null, branchId: r.branchId || null,
          warehouseId: r.warehouseId!, financialYearId: r.financialYearId || null, effectiveDate: r.effectiveDate!,
          referenceType: 'ONBOARDING_OPENING_STOCK', referenceNumber: r.referenceNumber || undefined,
          lines: [{ productId: r.productId!, locationId: r.locationId || null, inputUomId: r.inputUomId!, inputQuantity: r.quantity!, unitCost: r.unitCost || '0', batchNumber: r.batchNumber || undefined, expiryDate: r.expiryDate || undefined }], postImmediately: true
        });
        ids.push(tx.id);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Opening stock import failed';
      await client.query('ROLLBACK TO SAVEPOINT onboarding_operation_work');
      await this.finish(client, tenantId, started.operation.id, ctx.userId, 'FAILED', { sourceSha256 }, [{ row: 0, code: 'OPENING_STOCK_FAILED', message }], { total: rows.length, valid: 0, invalid: rows.length });
      return { operationId: started.operation.id, status: 'FAILED', replayed: false, errors: [{ row: 0, code: 'OPENING_STOCK_FAILED', message }] };
    }
    const result = { postedCount: ids.length, transactionIds: ids };
    await this.finish(client, tenantId, started.operation.id, ctx.userId, 'SUCCEEDED', result, [], { total: rows.length, valid: ids.length, invalid: 0 });
    return { operationId: started.operation.id, status: 'SUCCEEDED', replayed: false, result };
  }

  async retryOperation(client: PoolClient, tenantId: string, id: string, key: string) {
    const op = await this.getOperation(client, tenantId, id);
    if (op.status !== 'FAILED') throw new ConflictException('Only FAILED operations may be retried');
    return { operationId: id, status: op.status, retryKey: key, message: 'Retry authorized; resubmit the original operation with the new idempotency key' };
  }
}
