import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  formatScaledDecimal,
  parseDecimalScaled,
  type SalesAppliedSchemeSummaryDto,
  type SalesOrderImportPreviewResponse,
  type SalesOrderImportPreviewRowError,
  type SalesOrderImportValidatedLine
} from '@sv/shared-types';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { DistributionService } from '../distribution/distribution.service.js';
import { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import { PricingService } from '../master-data/pricing.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { parseCsvText, sanitizeCsvCell } from '../onboarding-readiness/csv-import.helper.js';
import { buildXlsxBuffer, parseXlsxBase64 } from '../onboarding-readiness/xlsx-ooxml.helper.js';
import { SalesDocumentService } from './sales-document.service.js';
import type { SalesImportPreviewInput, SaleInput } from './sales.schemas.js';

export const MAX_SO_IMPORT_ROWS = 500;
export const MAX_SO_CSV_BYTES = 1_500_000;

const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/;
const QUANTITY_RE = /^\d{1,12}(\.\d{1,6})?$/;
const MONEY_RE = /^\d{1,10}(\.\d{1,4})?$/;

const SO_TEMPLATE_HEADERS = [
  'Product Code',
  'Product Name',
  'Quantity',
  'UOM',
  'Selling Rate',
  'Discount',
  'Scheme Code',
  'Remarks'
] as const;

const SO_TEMPLATE_SAMPLE = [
  'SKU-001',
  'Example Goods Item',
  '10',
  'EA',
  '',
  '0.00',
  '',
  'Optional line note'
];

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
export class SalesImportService {
  constructor(
    @Inject(SalesDocumentService) private readonly docs: SalesDocumentService,
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(PricingService) private readonly pricing: PricingService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(DistributionService) private readonly distribution: DistributionService
  ) {}

  buildImportTemplate(format: 'CSV' | 'XLSX') {
    if (format === 'CSV') {
      const csv = [
        SO_TEMPLATE_HEADERS.map(sanitizeCsvCell).join(','),
        SO_TEMPLATE_SAMPLE.map(sanitizeCsvCell).join(',')
      ].join('\n');
      return {
        filename: 'sales-order-import-template.csv',
        mimeType: 'text/csv; charset=utf-8',
        base64Content: Buffer.from(csv, 'utf8').toString('base64')
      };
    }
    const xlsxBuf = buildXlsxBuffer('Sales Order Import', [
      [...SO_TEMPLATE_HEADERS],
      [...SO_TEMPLATE_SAMPLE]
    ]);
    return {
      filename: 'sales-order-import-template.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64Content: xlsxBuf.toString('base64')
    };
  }

  async previewOrderImport(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: SalesImportPreviewInput
  ): Promise<SalesOrderImportPreviewResponse> {
    const scope = await this.docs.common.assertScope(client, ctx, input.warehouseId);
    if (scope.organizationId !== input.organizationId || scope.branchId !== input.branchId) {
      throw new BadRequestException('Organization and branch must match the selected warehouse');
    }

    const meta = await this.adapter.resolveStandardMetadata(client, ctx.tenantId, 'sales_order', ctx);
    this.adapter.assertStandardObjectAction(meta, 'create', 'Sales document');
    const canReadPrice = this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'unit_price');
    const canReadDiscount = this.adapter.isCoreFieldReadable(ctx, meta.flsMap, 'unit_discount');
    const canOverridePrice = ctx.effectivePermissions.includes('sales.price.override');
    const canOverrideDiscount = ctx.effectivePermissions.includes('sales.discount.override');

    if (input.customerId) {
      const customer = (
        await client.query<{ id: string }>(
          `SELECT id FROM sv_data.customer
           WHERE tenant_id=$1 AND id=$2 AND active AND NOT archived
             AND (organization_id IS NULL OR organization_id = $3)
             AND (branch_id IS NULL OR branch_id = $4)`,
          [ctx.tenantId, input.customerId, input.organizationId, input.branchId]
        )
      ).rows[0];
      if (!customer) {
        throw new BadRequestException('Selected customer is inactive or outside sales scope');
      }
    }

    await this.docs.common.financialYear(client, ctx.tenantId, input.organizationId, input.documentDate);

    let headers: string[] = [];
    let rows: Array<{ rowNumber: number; values: Record<string, string> }> = [];
    if (input.sourceFormat === 'CSV') {
      if (!input.csvText) throw new BadRequestException('csvText is required for CSV preview');
      if (Buffer.byteLength(input.csvText, 'utf8') > MAX_SO_CSV_BYTES) {
        throw new BadRequestException(`CSV exceeds ${MAX_SO_CSV_BYTES} byte limit`);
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
    if (rows.length > MAX_SO_IMPORT_ROWS) {
      throw new BadRequestException(`Sales order import supports at most ${MAX_SO_IMPORT_ROWS} rows per file`);
    }

    const hasProductCol = headers.some((h) => ['product_code', 'sku', 'item_code', 'barcode'].includes(h));
    const hasQtyCol = headers.some((h) => ['quantity', 'qty'].includes(h));
    if (!hasProductCol || !hasQtyCol) {
      throw new BadRequestException('Import file must contain Product Code (or SKU/Barcode) and Quantity columns');
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          tenantId: ctx.tenantId,
          organizationId: input.organizationId,
          branchId: input.branchId,
          warehouseId: input.warehouseId,
          customerId: input.customerId ?? null,
          documentDate: input.documentDate,
          placeOfSupply: input.placeOfSupply,
          sourceFormat: input.sourceFormat,
          contentHash: createHash('sha256')
            .update(input.sourceFormat === 'CSV' ? (input.csvText ?? '') : (input.xlsxBase64 ?? ''))
            .digest('hex'),
          idempotencyKey: input.idempotencyKey ?? null
        })
      )
      .digest('hex');

    const errors: SalesOrderImportPreviewRowError[] = [];
    const seenKeys = new Set<string>();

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
      rateSource: 'IMPORTED' | 'CUSTOMER_PRICE_BOOK' | 'CATALOG_DEFAULT';
      remarks: string;
      requestedSchemeCode: string | null;
      selectedSchemeId: string | null;
    }> = [];

    for (const row of rows) {
      const productCodeRaw = firstMatchingHeader(row.values, ['product_code', 'item_code', 'sku', 'barcode']);
      const qtyRaw = firstMatchingHeader(row.values, ['quantity', 'qty']);
      const uomRaw = firstMatchingHeader(row.values, ['uom', 'uom_code', 'unit']);
      const rateRaw = firstMatchingHeader(row.values, [
        'selling_rate',
        'unit_price',
        'rate',
        'price',
        'selling_price'
      ]);
      const discountRaw = firstMatchingHeader(row.values, ['discount', 'unit_discount']);
      const schemeCodeRaw = firstMatchingHeader(row.values, ['scheme_code', 'scheme', 'offer_code']);
      const remarksRaw = firstMatchingHeader(row.values, ['remarks', 'notes', 'note']);

      const danger =
        rejectDangerousFormula(productCodeRaw, 'product_code') ??
        rejectDangerousFormula(qtyRaw, 'quantity') ??
        rejectDangerousFormula(uomRaw, 'uom') ??
        rejectDangerousFormula(rateRaw, 'selling_rate') ??
        rejectDangerousFormula(discountRaw, 'discount') ??
        rejectDangerousFormula(schemeCodeRaw, 'scheme_code') ??
        rejectDangerousFormula(remarksRaw, 'remarks');
      if (danger) {
        errors.push({ rowNumber: row.rowNumber, productCode: productCodeRaw || undefined, field: 'security', message: danger });
        continue;
      }

      if (!productCodeRaw) {
        errors.push({ rowNumber: row.rowNumber, field: 'product_code', message: 'Product Code is required' });
        continue;
      }

      const prod = (
        await client.query<{
          id: string;
          product_code: string;
          name: string;
          base_uom_id: string;
          default_sales_uom_id: string | null;
        }>(
          `SELECT id, product_code, name, base_uom_id, default_sales_uom_id
           FROM sv_data.product
           WHERE tenant_id=$1 AND active AND NOT archived AND product_type='GOODS'
             AND (organization_id IS NULL OR organization_id = $3)
             AND (branch_id IS NULL OR branch_id = $4)
             AND (upper(product_code)=upper(btrim($2)) OR upper(coalesce(sku,''))=upper(btrim($2)) OR upper(coalesce(primary_barcode,''))=upper(btrim($2)))
           LIMIT 1`,
          [ctx.tenantId, productCodeRaw, input.organizationId, input.branchId]
        )
      ).rows[0];
      if (!prod) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: productCodeRaw,
          field: 'product_code',
          message: `Active goods product '${productCodeRaw}' was not found in tenant catalog scope`
        });
        continue;
      }

      if (!qtyRaw || !QUANTITY_RE.test(qtyRaw) || parseDecimalScaled(qtyRaw, 6) <= 0n) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'quantity',
          message: 'Quantity must be a positive decimal with up to 6 fractional digits'
        });
        continue;
      }
      const normalizedQty = formatScaledDecimal(parseDecimalScaled(qtyRaw, 6), 6, 6);

      let uomId = prod.default_sales_uom_id ?? prod.base_uom_id;
      let uomCode = '';
      if (uomRaw) {
        const matchedUom = (
          await client.query<{ id: string; code: string }>(
            `SELECT u.id, u.code FROM sv_data.unit_of_measure u
             WHERE u.tenant_id=$1 AND u.active AND upper(u.code)=upper(btrim($2))
               AND (
                 u.id = $4 OR EXISTS (
                   SELECT 1 FROM sv_data.product_uom pu
                   WHERE pu.tenant_id=$1 AND pu.product_id=$3 AND pu.uom_id=u.id
                     AND pu.active AND pu.sales_allowed
                 )
               )
             LIMIT 1`,
            [ctx.tenantId, uomRaw, prod.id, prod.base_uom_id]
          )
        ).rows[0];
        if (!matchedUom) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'uom',
            message: `UOM '${uomRaw}' is not permitted for sales of '${prod.product_code}'`
          });
          continue;
        }
        uomId = matchedUom.id;
        uomCode = matchedUom.code;
      } else {
        const baseUom = (
          await client.query<{ id: string; code: string }>(
            `SELECT u.id, u.code FROM sv_data.unit_of_measure u
             WHERE u.tenant_id=$1 AND u.id=$2 AND u.active
               AND (
                 u.id = $4 OR EXISTS (
                   SELECT 1 FROM sv_data.product_uom pu
                   WHERE pu.tenant_id=$1 AND pu.product_id=$3 AND pu.uom_id=u.id
                     AND pu.active AND pu.sales_allowed
                 )
               )`,
            [ctx.tenantId, uomId, prod.id, prod.base_uom_id]
          )
        ).rows[0];
        if (!baseUom) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'uom',
            message: 'Default sales UOM is inactive or disallowed for this product'
          });
          continue;
        }
        uomCode = baseUom.code;
      }

      const dupKey = `${prod.id}:${uomId}`;
      if (seenKeys.has(dupKey)) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'duplicate',
          message: `Duplicate row for product '${prod.product_code}' and UOM '${uomCode}'`
        });
        continue;
      }
      seenKeys.add(dupKey);

      const converted = await this.catalog.convertProductQuantity(client, ctx.tenantId, {
        productId: prod.id,
        fromUomId: uomId,
        toUomId: prod.base_uom_id,
        quantity: normalizedQty
      });
      if (!/^\d+(?:\.\d{1,6}0*)?$/.test(converted.baseQuantity) || parseDecimalScaled(converted.baseQuantity, 6) <= 0n) {
        errors.push({
          rowNumber: row.rowNumber,
          productCode: prod.product_code,
          field: 'quantity',
          message: 'Converted stock base quantity precision is unsupported'
        });
        continue;
      }

      const authoritativePrice = await this.pricing.resolvePrice(client, ctx.tenantId, ctx, {
        productId: prod.id,
        customerId: input.customerId,
        uomId,
        quantity: normalizedQty,
        organizationId: input.organizationId,
        branchId: input.branchId,
        asOfDate: input.documentDate,
        currency: 'INR'
      });

      let unitPrice = formatScaledDecimal(parseDecimalScaled(authoritativePrice.unit_selling_price, 4), 4, 4);
      let rateSource: 'IMPORTED' | 'CUSTOMER_PRICE_BOOK' | 'CATALOG_DEFAULT' = [
        'CUSTOMER_PRICE_BOOK',
        'BRANCH_PRICE_BOOK',
        'ORG_PRICE_BOOK'
      ].includes(authoritativePrice.resolution_source)
        ? 'CUSTOMER_PRICE_BOOK'
        : 'CATALOG_DEFAULT';

      if (rateRaw) {
        if (!MONEY_RE.test(rateRaw)) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'selling_rate',
            message: 'Selling Rate must be a valid non-negative decimal with up to 4 decimals'
          });
          continue;
        }
        const supplied4 = parseDecimalScaled(rateRaw, 4);
        const auth4 = parseDecimalScaled(unitPrice, 4);
        if (supplied4 !== auth4) {
          if (!canOverridePrice || !canReadPrice) {
            throw new ForbiddenException('Price override permission required to import custom selling rates');
          }
          unitPrice = formatScaledDecimal(supplied4, 4, 4);
          rateSource = 'IMPORTED';
        }
      }

      let unitDiscount = '0.0000';
      if (discountRaw) {
        if (!MONEY_RE.test(discountRaw)) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'discount',
            message: 'Discount must be a valid non-negative decimal with up to 4 decimals'
          });
          continue;
        }
        const disc4 = parseDecimalScaled(discountRaw, 4);
        if (disc4 > 0n) {
          if (!canOverrideDiscount || !canReadDiscount) {
            throw new ForbiddenException('Discount permission required to import manual discounts');
          }
          if (disc4 > parseDecimalScaled(unitPrice, 4)) {
            errors.push({
              rowNumber: row.rowNumber,
              productCode: prod.product_code,
              field: 'discount',
              message: 'Line discount cannot exceed selling rate'
            });
            continue;
          }
          unitDiscount = formatScaledDecimal(disc4, 4, 4);
        }
      }

      let requestedSchemeId: string | null = null;
      if (schemeCodeRaw) {
        const schemeRow = (
          await client.query<{ id: string }>(
            `SELECT id FROM sv_data.distribution_scheme
             WHERE tenant_id=$1 AND organization_id=$2 AND branch_id=$3
               AND status='ACTIVE' AND upper(code)=upper(btrim($4))
             LIMIT 1`,
            [ctx.tenantId, input.organizationId, input.branchId, schemeCodeRaw]
          )
        ).rows[0];
        if (!schemeRow) {
          errors.push({
            rowNumber: row.rowNumber,
            productCode: prod.product_code,
            field: 'scheme_code',
            message: `Active distribution scheme '${schemeCodeRaw}' was not found in scope`
          });
          continue;
        }
        requestedSchemeId = schemeRow.id;
      }

      validCandidates.push({
        rowNumber: row.rowNumber,
        productId: prod.id,
        productCode: prod.product_code,
        productName: prod.name,
        uomId,
        uomCode,
        quantity: normalizedQty,
        baseQuantity: converted.baseQuantity,
        unitPrice,
        unitDiscount,
        rateSource,
        remarks: remarksRaw.slice(0, 200),
        requestedSchemeCode: schemeCodeRaw || null,
        selectedSchemeId: requestedSchemeId
      });
    }

    let authoritativeQuote: SalesOrderImportPreviewResponse['authoritativeQuote'] = null;
    const quotedLineMap = new Map<string, { taxAmount: string; grossAmount: string }>();
    const appliedSchemeByPaidLine = new Map<number, SalesAppliedSchemeSummaryDto>();

    if (validCandidates.length > 0) {
      const hasAnyExplicitScheme = validCandidates.some((c) => c.selectedSchemeId !== null);
      const quoteSaleInput: SaleInput = {
        organizationId: input.organizationId,
        branchId: input.branchId,
        warehouseId: input.warehouseId,
        customerId: input.customerId,
        documentDate: input.documentDate,
        placeOfSupply: input.placeOfSupply,
        source: 'MANUAL',
        documentDiscount: '0',
        freight: input.freight ?? '0',
        additionalCharges: input.additionalCharges ?? '0',
        rounding: '0',
        remarks: 'Import preview',
        lines: validCandidates.map((c) => ({
          productId: c.productId,
          uomId: c.uomId,
          quantity: c.quantity,
          unitPrice: c.rateSource === 'IMPORTED' ? c.unitPrice : undefined,
          unitDiscount: parseDecimalScaled(c.unitDiscount, 4) > 0n ? c.unitDiscount : undefined,
          selectedSchemeIds: c.selectedSchemeId ? [c.selectedSchemeId] : hasAnyExplicitScheme ? [] : undefined
        }))
      };

      const baseline = await this.docs.prepare(client, ctx, quoteSaleInput, 'ORDER');
      const promotion = await this.distribution.evaluateSalesOrderSchemes(
        client,
        ctx,
        quoteSaleInput,
        baseline,
        false
      );

      // If any row explicitly specified a schemeCode that wasn't eligible, report row-level scheme error
      if (hasAnyExplicitScheme) {
        const filteredCandidates: typeof validCandidates = [];
        for (const [idx, candidate] of validCandidates.entries()) {
          if (candidate.selectedSchemeId) {
            const avail = promotion.availableSchemes.find(
              (a) => a.lineIndex === idx && a.schemeId === candidate.selectedSchemeId
            );
            if (!avail || !avail.eligible) {
              errors.push({
                rowNumber: candidate.rowNumber,
                productCode: candidate.productCode,
                field: 'scheme_code',
                message: avail?.ineligibleReason ?? `Scheme '${candidate.requestedSchemeCode}' is not eligible for this row`
              });
              continue;
            }
          }
          filteredCandidates.push(candidate);
        }
        if (filteredCandidates.length !== validCandidates.length) {
          validCandidates.length = 0;
          validCandidates.push(...filteredCandidates);
        }
      }

      if (validCandidates.length > 0) {
        const finalInput: SaleInput = {
          ...quoteSaleInput,
          lines: validCandidates.map((c) => ({
            productId: c.productId,
            uomId: c.uomId,
            quantity: c.quantity,
            unitPrice: c.rateSource === 'IMPORTED' ? c.unitPrice : undefined,
            unitDiscount: parseDecimalScaled(c.unitDiscount, 4) > 0n ? c.unitDiscount : undefined,
            selectedSchemeIds: c.selectedSchemeId ? [c.selectedSchemeId] : hasAnyExplicitScheme ? [] : undefined
          }))
        };
        const finalBaseline = await this.docs.prepare(client, ctx, finalInput, 'ORDER');
        const finalPromo = await this.distribution.evaluateSalesOrderSchemes(
          client,
          ctx,
          finalInput,
          finalBaseline,
          false
        );
        const prepared = finalPromo.applied.length
          ? await this.docs.prepare(
              client,
              ctx,
              { ...finalInput, lines: finalPromo.lines },
              'ORDER',
              finalPromo.approvedIndexes
            )
          : finalBaseline;

        for (const [idx, quotedLine] of prepared.lines.entries()) {
          if (idx < validCandidates.length) {
            quotedLineMap.set(`${quotedLine.product_id}:${quotedLine.uom_id}`, {
              taxAmount: quotedLine.tax_snapshot.total_tax_amount,
              grossAmount: quotedLine.gross_amount
            });
          }
        }
        const totalTax = formatScaledDecimal(
          prepared.lines.reduce(
            (sum, l) => sum + parseDecimalScaled(l.tax_snapshot.total_tax_amount, 4),
            0n
          ),
          4,
          4
        );
        const appliedSummaries: SalesAppliedSchemeSummaryDto[] = finalPromo.applied.map((item) => {
          const summary: SalesAppliedSchemeSummaryDto = {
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
          };
          if (!appliedSchemeByPaidLine.has(item.paidLine)) {
            appliedSchemeByPaidLine.set(item.paidLine, summary);
          }
          return summary;
        });

        authoritativeQuote = {
          currency: prepared.currency,
          tax: canReadPrice ? totalTax : null,
          total: canReadPrice ? prepared.total : null,
          appliedSchemes: appliedSummaries
        };
      }
    }

    const validLines: SalesOrderImportValidatedLine[] = validCandidates.map((c, idx) => {
      const quoted = quotedLineMap.get(`${c.productId}:${c.uomId}`);
      const schemeApplied = appliedSchemeByPaidLine.get(idx + 1);
      return {
        rowNumber: c.rowNumber,
        productId: c.productId,
        productCode: c.productCode,
        productName: c.productName,
        uomId: c.uomId,
        uomCode: c.uomCode,
        quantity: c.quantity,
        baseQuantity: c.baseQuantity,
        unitPrice: canReadPrice ? c.unitPrice : null,
        unitDiscount: canReadPrice && canReadDiscount ? c.unitDiscount : null,
        rateSource: canReadPrice ? c.rateSource : 'RESTRICTED',
        remarks: c.remarks,
        requestedSchemeCode: c.requestedSchemeCode,
        eligibleSchemeId: schemeApplied?.id ?? null,
        eligibleSchemeName: schemeApplied?.name ?? null,
        eligibleSchemeBenefitPreview: canReadPrice ? (schemeApplied?.monetaryBenefit ?? null) : null,
        eligibleFreeQuantityPreview: schemeApplied?.freeQuantity ?? null,
        lineTaxAmount: canReadPrice ? (quoted?.taxAmount ?? null) : null,
        lineGrossAmount: canReadPrice ? (quoted?.grossAmount ?? null) : null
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
