import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  formatScaledDecimal,
  parseDecimalScaled,
  type PurchaseOrderImportPreviewResponse,
  type PurchaseOrderImportPreviewRowError,
  type PurchaseOrderImportValidatedLine
} from '@sv/shared-types';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { parseCsvText, sanitizeCsvCell } from '../onboarding-readiness/csv-import.helper.js';
import { buildXlsxBuffer, parseXlsxBase64 } from '../onboarding-readiness/xlsx-ooxml.helper.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { PurchaseSchemeService } from './purchase-scheme.service.js';
import type { PurchaseOrderImportPreviewInput } from './purchase.schemas.js';

export const MAX_PO_IMPORT_ROWS = 500;
export const MAX_PO_CSV_BYTES = 1_500_000;

const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/;
const QUANTITY_RE = /^\d{1,12}(\.\d{1,6})?$/;
const MONEY_RE = /^\d{1,10}(\.\d{1,4})?$/;

const PO_TEMPLATE_HEADERS = [
  'Product Code',
  'Product Name',
  'Quantity',
  'UOM',
  'Purchase Rate',
  'Discount',
  'Scheme Code',
  'Remarks'
] as const;

const PO_TEMPLATE_SAMPLE = ['SKU-001', 'Example Goods Item', '10', 'EA', '100.00', '0.00', '', 'Optional note'];

function firstMatchingHeader(row: Record<string, string>, aliases: string[]): string {
  for (const key of aliases) {
    if (key in row && row[key] !== undefined && row[key] !== '') {
      return row[key]!.trim();
    }
  }
  return '';
}

function rejectDangerousFormula(val: string, field: string): string | null {
  if (val && FORMULA_PREFIX_PATTERN.test(val)) {
    return `${field} starts with a formula prefix and was rejected for spreadsheet safety`;
  }
  return null;
}

@Injectable()
export class PurchaseImportService {
  constructor(
    @Inject(PurchaseOrderService) private readonly orders: PurchaseOrderService,
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(PurchaseSchemeService) private readonly schemes: PurchaseSchemeService
  ) {}

  buildImportTemplate(format: 'CSV' | 'XLSX') {
    if (format === 'CSV') {
      const csv = [
        PO_TEMPLATE_HEADERS.map(sanitizeCsvCell).join(','),
        PO_TEMPLATE_SAMPLE.map(sanitizeCsvCell).join(',')
      ].join('\n');
      return {
        filename: 'purchase-order-import-template.csv',
        mimeType: 'text/csv; charset=utf-8',
        base64Content: Buffer.from(csv, 'utf8').toString('base64')
      };
    }
    const xlsxBuf = buildXlsxBuffer('Purchase Order Import', [
      [...PO_TEMPLATE_HEADERS],
      [...PO_TEMPLATE_SAMPLE]
    ]);
    return {
      filename: 'purchase-order-import-template.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64Content: xlsxBuf.toString('base64')
    };
  }

  async previewOrderImport(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: PurchaseOrderImportPreviewInput
  ): Promise<PurchaseOrderImportPreviewResponse> {
    const scope = await this.orders.assertScope(client, ctx, input.warehouseId);
    if (scope.organizationId !== input.organizationId || scope.branchId !== input.branchId) {
      throw new BadRequestException('Organization and branch must match the selected warehouse');
    }

    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, 'purchase_order', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Purchase order');
    const canReadCost =
      ctx.effectivePermissions.includes('purchase.cost.read') &&
      this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'unit_price');
    const unitPricePerm = meta.flsMap.get('unit_price');
    const unitDiscountPerm = meta.flsMap.get('unit_discount');
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const canEditPrice =
      canReadCost &&
      (isAdmin ||
        ((!unitPricePerm || (unitPricePerm.can_read && unitPricePerm.can_edit)) &&
          (!unitDiscountPerm || (unitDiscountPerm.can_read && unitDiscountPerm.can_edit))));

    const supplier = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.supplier
         WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
           AND (organization_id IS NULL OR organization_id = $3)
           AND (branch_id IS NULL OR branch_id = $4)`,
        [ctx.tenantId, input.supplierId, input.organizationId, input.branchId]
      )
    ).rows[0];
    if (!supplier) {
      throw new BadRequestException('Selected supplier is inactive or outside purchase scope');
    }
    await this.orders.financialYear(client, ctx.tenantId, input.organizationId, input.documentDate);

    // Check if supplier has explicit supplier_product catalog mappings configured
    const supplierCatalogCount = (
      await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.supplier_product WHERE tenant_id=$1 AND supplier_id=$2`,
        [ctx.tenantId, input.supplierId]
      )
    ).rows[0]?.cnt ?? 0;

    let headers: string[] = [];
    let rows: Array<{ rowNumber: number; values: Record<string, string> }> = [];
    if (input.sourceFormat === 'CSV') {
      if (!input.csvText) throw new BadRequestException('csvText is required for CSV preview');
      if (Buffer.byteLength(input.csvText, 'utf8') > MAX_PO_CSV_BYTES) {
        throw new BadRequestException(`CSV exceeds ${MAX_PO_CSV_BYTES} byte limit`);
      }
      const parsed = parseCsvText(input.csvText);
      headers = parsed.headers;
      rows = parsed.rows;
    } else {
      if (!input.xlsxBase64) throw new BadRequestException('xlsxBase64 is required for XLSX preview');
      const parsed = parseXlsxBase64(input.xlsxBase64);
      headers = parsed.headers;
      rows = parsed.rows;
    }

    if (rows.length === 0) {
      throw new BadRequestException('Import file contains no data rows');
    }
    if (rows.length > MAX_PO_IMPORT_ROWS) {
      throw new BadRequestException(`Purchase order import supports at most ${MAX_PO_IMPORT_ROWS} rows per file`);
    }

    const hasProductCol = headers.some((h) => ['product_code', 'sku', 'item_code'].includes(h));
    const hasQtyCol = headers.some((h) => ['quantity', 'qty'].includes(h));
    if (!hasProductCol || !hasQtyCol) {
      throw new BadRequestException('Missing required columns: Product Code and Quantity');
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          sourceFormat: input.sourceFormat,
          organizationId: input.organizationId,
          branchId: input.branchId,
          warehouseId: input.warehouseId,
          supplierId: input.supplierId,
          documentDate: input.documentDate,
          idempotencyKey: input.idempotencyKey ?? null,
          rowCount: rows.length,
          firstRow: rows[0]?.values ?? null
        })
      )
      .digest('hex');

    const errors: PurchaseOrderImportPreviewRowError[] = [];
    const seenPairs = new Set<string>();
    const validCandidates: Array<{
      rowNumber: number;
      productId: string;
      productCode: string;
      productName: string;
      uomId: string;
      uomCode: string;
      quantity: string;
      baseQuantity: string;
      unitPrice: string;
      unitDiscount: string;
      rateSource: 'IMPORTED' | 'SUPPLIER_LAST_QUOTED' | 'CATALOG_DEFAULT';
      remarks: string;
      requestedSchemeCode: string | null;
      eligibleSchemeId: string | null;
      eligibleSchemeName: string | null;
      eligibleSchemeBenefitPreview: string | null;
      eligibleFreeQuantityPreview: string | null;
    }> = [];

    for (const row of rows) {
      const code = firstMatchingHeader(row.values, ['product_code', 'sku', 'item_code']);
      const qtyRaw = firstMatchingHeader(row.values, ['quantity', 'qty']);
      const uomCodeRaw = firstMatchingHeader(row.values, ['uom', 'uom_code', 'unit']);
      const rateRaw = firstMatchingHeader(row.values, ['purchase_rate', 'unit_price', 'rate', 'price']);
      const discountRaw = firstMatchingHeader(row.values, ['discount', 'unit_discount']);
      const schemeCodeRaw = firstMatchingHeader(row.values, ['scheme_code', 'offer_code']);
      const remarksRaw = firstMatchingHeader(row.values, ['remarks', 'notes']);

      const formulaErr =
        rejectDangerousFormula(code, 'Product Code') ??
        rejectDangerousFormula(uomCodeRaw, 'UOM') ??
        rejectDangerousFormula(schemeCodeRaw, 'Scheme Code') ??
        rejectDangerousFormula(remarksRaw, 'Remarks');
      if (formulaErr) {
        errors.push({ rowNumber: row.rowNumber, productCode: code, field: 'security', message: formulaErr });
        continue;
      }
      if (!code) {
        errors.push({ rowNumber: row.rowNumber, field: 'product_code', message: 'Product Code is required' });
        continue;
      }
      if (!QUANTITY_RE.test(qtyRaw) || parseDecimalScaled(qtyRaw, 6) <= 0n) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: code,
          field: 'quantity',
          message: 'Quantity must be a positive decimal with up to 6 decimal places'
        });
        continue;
      }
      const normalizedQty = formatScaledDecimal(parseDecimalScaled(qtyRaw, 6), 6, 6);

      const prod = (
        await client.query<{
          id: string;
          product_code: string;
          name: string;
          base_uom_id: string;
          base_uom_code: string;
          purchase_price: string;
        }>(
          `SELECT p.id, p.product_code, p.name, p.base_uom_id, u.code AS base_uom_code, p.purchase_price::text
           FROM sv_data.product p
           JOIN sv_data.unit_of_measure u ON (u.tenant_id, u.id) = (p.tenant_id, p.base_uom_id)
           WHERE p.tenant_id=$1 AND p.normalized_code=lower(btrim($2))
             AND p.active AND NOT p.archived AND p.product_type='GOODS'
             AND (p.organization_id IS NULL OR p.organization_id = $3)
             AND (p.branch_id IS NULL OR p.branch_id = $4)`,
          [ctx.tenantId, code, input.organizationId, input.branchId]
        )
      ).rows[0];
      if (!prod) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: code,
          field: 'product_code',
          message: `Product "${code}" does not exist or is not an active GOODS item in this branch scope`
        });
        continue;
      }

      // Check supplier_product mapping: block deactivated mapping, and enforce whitelist when supplier catalog exists
      const sp = (
        await client.query<{ active: boolean; last_quoted_price: string | null }>(
          `SELECT active, last_quoted_price::text FROM sv_data.supplier_product
           WHERE tenant_id=$1 AND supplier_id=$2 AND product_id=$3`,
          [ctx.tenantId, input.supplierId, prod.id]
        )
      ).rows[0];
      if (sp && !sp.active) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'supplier_product',
          message: `Product "${prod.product_code}" is disabled for the selected supplier`
        });
        continue;
      }
      if (supplierCatalogCount > 0 && !sp) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'supplier_product',
          message: `Product "${prod.product_code}" is not mapped in the selected supplier's product catalog`
        });
        continue;
      }

      // Resolve UOM & purchase_allowed
      let uomId = prod.base_uom_id;
      let uomCode = prod.base_uom_code;
      if (uomCodeRaw && uomCodeRaw.toUpperCase() !== prod.base_uom_code.toUpperCase()) {
        const uomRow = (
          await client.query<{ id: string; code: string }>(
            `SELECT u.id, u.code FROM sv_data.unit_of_measure u
             JOIN sv_data.product_uom pu ON (pu.tenant_id, pu.uom_id) = (u.tenant_id, u.id)
             WHERE u.tenant_id=$1 AND u.normalized_code=lower(btrim($2)) AND u.active
               AND pu.product_id=$3 AND pu.purchase_allowed AND pu.active`,
            [ctx.tenantId, uomCodeRaw, prod.id]
          )
        ).rows[0];
        if (!uomRow) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'uom',
            message: `UOM "${uomCodeRaw}" is invalid or not enabled for purchasing "${prod.product_code}"`
          });
          continue;
        }
        uomId = uomRow.id;
        uomCode = uomRow.code;
      }

      let baseQtyFormatted: string;
      try {
        const conv = await this.catalog.convertProductQuantity(client, ctx.tenantId, {
          productId: prod.id,
          fromUomId: uomId,
          toUomId: prod.base_uom_id,
          quantity: normalizedQty
        });
        if (parseDecimalScaled(conv.baseQuantity, 6) <= 0n) {
          throw new Error('non-positive');
        }
        baseQtyFormatted = formatScaledDecimal(parseDecimalScaled(conv.baseQuantity, 6), 6, 6);
      } catch {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'uom',
          message: `Quantity "${qtyRaw}" does not convert cleanly into base UOM "${prod.base_uom_code}"`
        });
        continue;
      }

      const dupKey = `${prod.id}:${uomId}`;
      if (seenPairs.has(dupKey)) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'duplicate',
          message: `Duplicate product & UOM combination (${prod.product_code} / ${uomCode}) in upload`
        });
        continue;
      }
      seenPairs.add(dupKey);

      if ((rateRaw || discountRaw) && !canEditPrice) {
        throw new ForbiddenException('Missing permission or field access to override Purchase Rate / Discount');
      }

      let unitPrice: string;
      let rateSource: 'IMPORTED' | 'SUPPLIER_LAST_QUOTED' | 'CATALOG_DEFAULT';
      if (rateRaw) {
        if (!MONEY_RE.test(rateRaw)) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'unit_price',
            message: 'Purchase Rate must be a valid non-negative decimal (max 4 decimals)'
          });
          continue;
        }
        unitPrice = formatScaledDecimal(parseDecimalScaled(rateRaw, 4), 4, 4);
        rateSource = 'IMPORTED';
      } else if (sp?.last_quoted_price) {
        unitPrice = formatScaledDecimal(parseDecimalScaled(sp.last_quoted_price, 4), 4, 4);
        rateSource = 'SUPPLIER_LAST_QUOTED';
      } else {
        unitPrice = formatScaledDecimal(parseDecimalScaled(prod.purchase_price, 4), 4, 4);
        rateSource = 'CATALOG_DEFAULT';
      }

      let unitDiscount = '0.0000';
      if (discountRaw) {
        if (!MONEY_RE.test(discountRaw)) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'unit_discount',
            message: 'Discount must be a valid non-negative decimal (max 4 decimals)'
          });
          continue;
        }
        unitDiscount = formatScaledDecimal(parseDecimalScaled(discountRaw, 4), 4, 4);
        if (parseDecimalScaled(unitDiscount, 4) > parseDecimalScaled(unitPrice, 4)) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'unit_discount',
            message: 'Unit discount cannot exceed unit purchase rate'
          });
          continue;
        }
      }

      let eligibleSchemeId: string | null = null;
      let eligibleSchemeName: string | null = null;
      let eligibleSchemeBenefitPreview: string | null = null;
      let eligibleFreeQuantityPreview: string | null = null;

      if (schemeCodeRaw) {
        const schemeRow = await this.schemes.findActiveByCode(
          client,
          ctx,
          schemeCodeRaw,
          input.organizationId,
          input.supplierId
        );
        if (!schemeRow) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'scheme_code',
            message: `Scheme "${schemeCodeRaw}" not found for selected supplier & organization`
          });
          continue;
        }
        const benefit = await this.schemes.previewBenefit(client, ctx, {
          schemeId: schemeRow.id,
          organizationId: input.organizationId,
          branchId: input.branchId,
          supplierId: input.supplierId,
          productId: prod.id,
          uomId,
          quantity: normalizedQty,
          unitPrice,
          documentDate: input.documentDate
        });
        if (!benefit.eligible) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'scheme_code',
            message: benefit.reason ?? `Scheme "${schemeCodeRaw}" is not eligible for this row`
          });
          continue;
        }
        eligibleSchemeId = schemeRow.id;
        eligibleSchemeName = schemeRow.name;
        eligibleSchemeBenefitPreview = benefit.previewDiscountAmount;
        eligibleFreeQuantityPreview = benefit.previewFreeQuantity;
      }

      validCandidates.push({
        rowNumber: row.rowNumber,
        productId: prod.id,
        productCode: prod.product_code,
        productName: prod.name,
        uomId,
        uomCode,
        quantity: normalizedQty,
        baseQuantity: baseQtyFormatted,
        unitPrice,
        unitDiscount,
        rateSource,
        remarks: remarksRaw.slice(0, 200),
        requestedSchemeCode: schemeCodeRaw || null,
        eligibleSchemeId,
        eligibleSchemeName,
        eligibleSchemeBenefitPreview,
        eligibleFreeQuantityPreview
      });
    }

    let authoritativeQuote: { currency: string; tax: string | null; total: string | null } | null = null;
    const quotedLineMap = new Map<string, { taxAmount: string; grossAmount: string }>();

    if (validCandidates.length > 0) {
      const terms = await this.orders.orderTerms(client, ctx, {
        organizationId: input.organizationId,
        branchId: input.branchId,
        warehouseId: input.warehouseId,
        supplierId: input.supplierId,
        documentDate: input.documentDate,
        freight: input.freight,
        additionalCharges: input.additionalCharges,
        lines: validCandidates.map((c) => ({
          productId: c.productId,
          uomId: c.uomId,
          quantity: c.quantity,
          unitPrice: c.unitPrice,
          unitDiscount: c.unitDiscount
        }))
      });
      for (const quotedLine of terms.lines) {
        quotedLineMap.set(`${quotedLine.productId}:${quotedLine.uomId}`, {
          taxAmount: quotedLine.tax.total_tax_amount,
          grossAmount: quotedLine.tax.gross_amount
        });
      }
      const totalTax = formatScaledDecimal(
        terms.lines.reduce((sum, l) => sum + parseDecimalScaled(l.tax.total_tax_amount, 4), 0n),
        4,
        4
      );
      authoritativeQuote = {
        currency: terms.currency,
        tax: canReadCost ? totalTax : null,
        total: canReadCost ? terms.total : null
      };
    }

    const validLines: PurchaseOrderImportValidatedLine[] = validCandidates.map((c) => {
      const quoted = quotedLineMap.get(`${c.productId}:${c.uomId}`);
      return {
        rowNumber: c.rowNumber,
        productId: c.productId,
        productCode: c.productCode,
        productName: c.productName,
        uomId: c.uomId,
        uomCode: c.uomCode,
        quantity: c.quantity,
        baseQuantity: c.baseQuantity,
        unitPrice: canReadCost ? c.unitPrice : null,
        unitDiscount: canReadCost ? c.unitDiscount : null,
        rateSource: canReadCost ? c.rateSource : 'RESTRICTED',
        remarks: c.remarks,
        requestedSchemeCode: c.requestedSchemeCode,
        eligibleSchemeId: c.eligibleSchemeId,
        eligibleSchemeName: c.eligibleSchemeName,
        eligibleSchemeBenefitPreview: canReadCost ? c.eligibleSchemeBenefitPreview : null,
        eligibleFreeQuantityPreview: c.eligibleFreeQuantityPreview,
        lineTaxAmount: canReadCost ? (quoted?.taxAmount ?? null) : null,
        lineGrossAmount: canReadCost ? (quoted?.grossAmount ?? null) : null
      };
    });

    return {
      sourceFormat: input.sourceFormat,
      requestHash,
      mutatedDatabase: false,
      totalRows: rows.length,
      validCount: validLines.length,
      errorCount: errors.length,
      headers,
      validLines,
      errors,
      authoritativeQuote
    };
  }
}
