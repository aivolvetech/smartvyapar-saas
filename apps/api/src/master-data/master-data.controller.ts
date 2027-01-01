import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BrandDto,
  CustomerAddressDto,
  CustomerDto,
  DynamicObjectRuntimeBundleDto,
  PriceBookDto,
  PriceBookEntryDto,
  PriceRevisionHistoryDto,
  ProductBarcodeDto,
  ProductCategoryDto,
  ProductDto,
  ProductUomDto,
  ResolvedPriceDto,
  StandardMasterObjectApiName,
  SupplierDto,
  SupplierProductDto,
  TaxCalculationBreakdownDto,
  TaxRateDto,
  UnitOfMeasureDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { MasterDataCatalogService } from './master-data-catalog.service.js';
import { MasterDataPartyService } from './master-data-party.service.js';
import { PricingService } from './pricing.service.js';
import { StandardObjectAdapterService } from './standard-object-adapter.service.js';

const decimalStr = z
  .string()
  .trim()
  .regex(/^[0-9]+(\.[0-9]{1,6})?$/);
const dateStr = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/);
const standardObjectEnum = z.enum([
  'product',
  'customer',
  'supplier',
  'product_category',
  'brand',
  'tax_rate',
  'price_book',
  'warehouse_location',
  'inventory_transaction',
  'stock_transfer',
  'physical_stock_count',
  'sales_order',
  'sales_quotation',
  'sales_delivery',
  'sales_invoice',
  'sales_return',
  'sales_credit_note',
  'purchase_order',
  'goods_receipt',
  'purchase_invoice',
  'purchase_return',
  'supplier_debit_note'
]);

const categoryCreateSchema = z
  .object({
    parentCategoryId: z.uuid().nullable().optional(),
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    active: z.boolean().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const categoryUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    parentCategoryId: z.uuid().nullable().optional(),
    code: z.string().trim().min(1).max(32).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    active: z.boolean().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const brandCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(120),
    manufacturer: z.string().trim().max(120).optional(),
    description: z.string().trim().max(500).optional(),
    active: z.boolean().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const brandUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    code: z.string().trim().min(1).max(32).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    manufacturer: z.string().trim().max(120).optional(),
    description: z.string().trim().max(500).optional(),
    active: z.boolean().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const uomCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(24),
    name: z.string().trim().min(1).max(80),
    unitCategory: z.enum(['COUNT', 'WEIGHT', 'VOLUME', 'LENGTH', 'OTHER']),
    decimalAllowed: z.boolean().optional(),
    decimalPlaces: z.number().int().min(0).max(6).optional()
  })
  .strict();

const uomUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(80).optional(),
    decimalAllowed: z.boolean().optional(),
    decimalPlaces: z.number().int().min(0).max(6).optional(),
    active: z.boolean().optional()
  })
  .strict();

const uomConvertSchema = z
  .object({
    productId: z.uuid(),
    fromUomId: z.uuid(),
    toUomId: z.uuid(),
    quantity: z
      .string()
      .trim()
      .regex(/^[0-9]+(\.[0-9]{1,12})?$/)
  })
  .strict();

const taxCreateSchema = z
  .object({
    taxCode: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(120),
    taxType: z.enum(['GST', 'EXEMPT', 'ZERO_RATED', 'NIL_RATED', 'NON_GST']),
    ratePercent: decimalStr,
    cgstPercent: decimalStr.optional(),
    sgstPercent: decimalStr.optional(),
    igstPercent: decimalStr.optional(),
    cessPercent: decimalStr.optional(),
    roundingMode: z.enum(['HALF_UP', 'HALF_EVEN', 'CEILING', 'FLOOR', 'NEAREST_RUPEE']).optional(),
    roundingScale: z.number().int().min(0).max(4).optional(),
    effectiveFrom: dateStr,
    effectiveTo: dateStr.nullable().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const taxUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    effectiveTo: dateStr.nullable().optional(),
    active: z.boolean().optional(),
    roundingMode: z.enum(['HALF_UP', 'HALF_EVEN', 'CEILING', 'FLOOR', 'NEAREST_RUPEE']).optional(),
    roundingScale: z.number().int().min(0).max(4).optional()
  })
  .strict();

const taxCalculateSchema = z
  .object({
    taxRateId: z.uuid(),
    unitPrice: decimalStr,
    quantity: decimalStr.optional(),
    taxInclusive: z.boolean().optional(),
    supplyType: z.enum(['INTRA_STATE', 'INTER_STATE'])
  })
  .strict();

const productCreateSchema = z
  .object({
    productCode: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1).max(200),
    sku: z.string().trim().max(64).nullable().optional(),
    primaryBarcode: z.string().trim().min(2).max(64).nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
    subcategoryId: z.uuid().nullable().optional(),
    brandId: z.uuid().nullable().optional(),
    manufacturer: z.string().trim().max(120).optional(),
    hsnSacCode: z.string().trim().max(16).nullable().optional(),
    productType: z.enum(['GOODS', 'SERVICE']).optional(),
    baseUomId: z.uuid(),
    defaultSalesUomId: z.uuid().nullable().optional(),
    defaultPurchaseUomId: z.uuid().nullable().optional(),
    taxRateId: z.uuid().nullable().optional(),
    taxInclusive: z.boolean().optional(),
    purchasePrice: decimalStr.optional(),
    sellingPrice: decimalStr.optional(),
    mrp: decimalStr.optional(),
    minSellingPrice: decimalStr.nullable().optional(),
    batchTracking: z.boolean().optional(),
    expiryTracking: z.boolean().optional(),
    serialTracking: z.boolean().optional(),
    minStockLevel: decimalStr.optional(),
    maxStockLevel: decimalStr.nullable().optional(),
    reorderLevel: decimalStr.optional(),
    imageUrl: z.string().max(360_000).nullable().optional(),
    description: z.string().trim().max(2000).optional(),
    alternateUoms: z
      .array(
        z.object({
          uomId: z.uuid(),
          conversionFactor: decimalStr,
          salesAllowed: z.boolean().optional(),
          purchaseAllowed: z.boolean().optional()
        })
      )
      .max(20)
      .optional(),
    extraBarcodes: z
      .array(
        z.object({
          barcode: z.string().trim().min(2).max(64),
          uomId: z.uuid().nullable().optional(),
          barcodeType: z.enum(['EAN13', 'EAN8', 'UPC', 'CODE128', 'CUSTOM']).optional()
        })
      )
      .max(20)
      .optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const productUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    productCode: z.string().trim().min(1).max(40).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    sku: z.string().trim().max(64).nullable().optional(),
    primaryBarcode: z.string().trim().min(2).max(64).nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
    subcategoryId: z.uuid().nullable().optional(),
    brandId: z.uuid().nullable().optional(),
    manufacturer: z.string().trim().max(120).optional(),
    hsnSacCode: z.string().trim().max(16).nullable().optional(),
    productType: z.enum(['GOODS', 'SERVICE']).optional(),
    defaultSalesUomId: z.uuid().nullable().optional(),
    defaultPurchaseUomId: z.uuid().nullable().optional(),
    taxRateId: z.uuid().nullable().optional(),
    taxInclusive: z.boolean().optional(),
    purchasePrice: decimalStr.optional(),
    sellingPrice: decimalStr.optional(),
    mrp: decimalStr.optional(),
    minSellingPrice: decimalStr.nullable().optional(),
    batchTracking: z.boolean().optional(),
    expiryTracking: z.boolean().optional(),
    serialTracking: z.boolean().optional(),
    minStockLevel: decimalStr.optional(),
    maxStockLevel: decimalStr.nullable().optional(),
    reorderLevel: decimalStr.optional(),
    imageUrl: z.string().max(360_000).nullable().optional(),
    description: z.string().trim().max(2000).optional(),
    active: z.boolean().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const productCloneSchema = z
  .object({
    newProductCode: z.string().trim().min(1).max(40),
    newName: z.string().trim().min(1).max(200),
    newPrimaryBarcode: z.string().trim().min(2).max(64).nullable().optional()
  })
  .strict();

const replaceProductUomsSchema = z
  .object({
    uoms: z
      .array(
        z.object({
          uomId: z.uuid(),
          conversionFactor: decimalStr,
          salesAllowed: z.boolean().optional(),
          purchaseAllowed: z.boolean().optional()
        })
      )
      .max(20)
  })
  .strict();

const replaceProductBarcodesSchema = z
  .object({
    barcodes: z
      .array(
        z.object({
          barcode: z.string().trim().min(2).max(64),
          uomId: z.uuid().nullable().optional(),
          barcodeType: z.enum(['EAN13', 'EAN8', 'UPC', 'CODE128', 'CUSTOM']).optional(),
          isPrimary: z.boolean().optional()
        })
      )
      .max(25)
  })
  .strict();

const addressBodySchema = z
  .object({
    label: z.string().trim().max(80).optional(),
    line1: z.string().trim().min(1).max(240),
    line2: z.string().trim().max(240).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
    stateCode: z.string().trim().length(2).nullable().optional(),
    postalCode: z.string().trim().max(20).optional(),
    country: z.string().trim().min(2).max(2).optional(),
    isDefault: z.boolean().optional()
  })
  .strict();

const outletTypeEnum = z.enum([
  'KIRANA',
  'GENERAL_TRADE',
  'MODERN_TRADE',
  'CHEMIST',
  'HORECA',
  'WHOLESALE',
  'SUPERMARKET',
  'INSTITUTIONAL',
  'OTHER'
]);

const customerCreateSchema = z
  .object({
    customerCode: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(200),
    customerType: z
      .enum(['RETAILER', 'DISTRIBUTOR', 'WHOLESALER', 'INDIVIDUAL', 'BUSINESS'])
      .optional(),
    outletType: outletTypeEnum.nullable().optional(),
    parentDistributorId: z.uuid().nullable().optional(),
    contactPerson: z.string().trim().max(120).optional(),
    mobile: z.string().trim().max(24).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    gstin: z.string().trim().max(15).nullable().optional(),
    pan: z.string().trim().max(10).nullable().optional(),
    creditLimit: decimalStr.optional(),
    creditPeriodDays: z.number().int().min(0).max(3650).optional(),
    paymentTerms: z.string().trim().max(240).optional(),
    assignedPriceBookId: z.uuid().nullable().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional(),
    billingAddress: addressBodySchema.optional(),
    shippingAddresses: z.array(addressBodySchema).max(20).optional()
  })
  .strict();

const customerUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    customerCode: z.string().trim().min(1).max(32).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    customerType: z
      .enum(['RETAILER', 'DISTRIBUTOR', 'WHOLESALER', 'INDIVIDUAL', 'BUSINESS'])
      .optional(),
    outletType: outletTypeEnum.nullable().optional(),
    parentDistributorId: z.uuid().nullable().optional(),
    contactPerson: z.string().trim().max(120).optional(),
    mobile: z.string().trim().max(24).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    gstin: z.string().trim().max(15).nullable().optional(),
    pan: z.string().trim().max(10).nullable().optional(),
    creditLimit: decimalStr.optional(),
    creditPeriodDays: z.number().int().min(0).max(3650).optional(),
    paymentTerms: z.string().trim().max(240).optional(),
    assignedPriceBookId: z.uuid().nullable().optional(),
    active: z.boolean().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const customerAddAddressSchema = addressBodySchema
  .extend({
    addressType: z.enum(['BILLING', 'SHIPPING'])
  })
  .strict();

const supplierCreateSchema = z
  .object({
    supplierCode: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(200),
    contactPerson: z.string().trim().max(120).optional(),
    gstin: z.string().trim().max(15).nullable().optional(),
    pan: z.string().trim().max(10).nullable().optional(),
    phone: z.string().trim().max(24).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    billingAddressJson: z.record(z.string(), z.unknown()).optional(),
    shippingAddressJson: z.record(z.string(), z.unknown()).optional(),
    paymentTerms: z.string().trim().max(240).optional(),
    creditPeriodDays: z.number().int().min(0).max(3650).optional(),
    bankAccountHolder: z.string().trim().max(120).nullable().optional(),
    bankName: z.string().trim().max(120).nullable().optional(),
    bankAccountNumber: z.string().trim().max(40).nullable().optional(),
    bankIfsc: z.string().trim().max(20).nullable().optional(),
    bankBranch: z.string().trim().max(120).nullable().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const supplierUpdateSchema = supplierCreateSchema
  .omit({ organizationId: true, branchId: true })
  .partial()
  .extend({
    version: z.number().int().min(1),
    active: z.boolean().optional()
  })
  .strict();

const supplierProductSchema = z
  .object({
    supplierSku: z.string().trim().max(64).nullable().optional(),
    lastQuotedPrice: decimalStr.nullable().optional(),
    leadTimeDays: z.number().int().min(0).max(3650).optional(),
    isPreferred: z.boolean().optional()
  })
  .strict();

const priceBookCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(120),
    bookType: z.enum(['STANDARD', 'RETAIL', 'DISTRIBUTOR', 'WHOLESALE', 'CUSTOM']).optional(),
    description: z.string().trim().max(500).optional(),
    currency: z.string().trim().length(3).optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    effectiveFrom: dateStr.nullable().optional(),
    effectiveTo: dateStr.nullable().optional(),
    priority: z.number().int().min(1).max(10000).optional(),
    isDefault: z.boolean().optional(),
    recordTypeId: z.uuid().nullable().optional(),
    customData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const priceBookUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    effectiveFrom: dateStr.nullable().optional(),
    effectiveTo: dateStr.nullable().optional(),
    priority: z.number().int().min(1).max(10000).optional(),
    isDefault: z.boolean().optional(),
    active: z.boolean().optional()
  })
  .strict();

const priceBookCloneSchema = z
  .object({
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(120)
  })
  .strict();

const tierItemSchema = z
  .object({
    minQty: decimalStr,
    maxQty: decimalStr.nullable().optional(),
    unitPrice: decimalStr,
    discountPercent: decimalStr.nullable().optional()
  })
  .strict();

const priceEntryCreateSchema = z
  .object({
    productId: z.uuid(),
    uomId: z.uuid().nullable().optional(),
    purchasePrice: decimalStr.optional(),
    sellingPrice: decimalStr,
    mrp: decimalStr.optional(),
    minSellingPrice: decimalStr.nullable().optional(),
    wholesalePrice: decimalStr.nullable().optional(),
    maxDiscountPercent: decimalStr.optional(),
    taxInclusive: z.boolean().optional(),
    effectiveFrom: dateStr,
    effectiveTo: dateStr.nullable().optional(),
    reason: z.string().trim().max(300).optional(),
    tiers: z.array(tierItemSchema).max(20).optional()
  })
  .strict();

const priceEntryUpdateSchema = z
  .object({
    version: z.number().int().min(1),
    purchasePrice: decimalStr.optional(),
    sellingPrice: decimalStr.optional(),
    mrp: decimalStr.optional(),
    minSellingPrice: decimalStr.nullable().optional(),
    wholesalePrice: decimalStr.nullable().optional(),
    maxDiscountPercent: decimalStr.optional(),
    taxInclusive: z.boolean().optional(),
    effectiveFrom: dateStr.optional(),
    effectiveTo: dateStr.nullable().optional(),
    active: z.boolean().optional(),
    reason: z.string().trim().max(300).optional()
  })
  .strict();

const replaceTiersSchema = z
  .object({
    tiers: z.array(tierItemSchema).max(20)
  })
  .strict();

const resolvePriceSchema = z
  .object({
    productId: z.uuid(),
    customerId: z.uuid().nullable().optional(),
    uomId: z.uuid().nullable().optional(),
    quantity: z
      .string()
      .trim()
      .regex(/^[0-9]+(\.[0-9]{1,12})?$/)
      .optional(),
    asOfDate: dateStr.optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    currency: z.string().trim().length(3).optional(),
    supplyType: z.enum(['INTRA_STATE', 'INTER_STATE']).optional(),
    includeTaxBreakdown: z.boolean().optional()
  })
  .strict();

@ApiTags('Master Data & Pricing')
@ApiBearerAuth()
@Controller('v1/tenants/:id/master-data')
export class MasterDataController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(StandardObjectAdapterService) private readonly adapter: StandardObjectAdapterService,
    @Inject(MasterDataCatalogService) private readonly catalog: MasterDataCatalogService,
    @Inject(MasterDataPartyService) private readonly party: MasterDataPartyService,
    @Inject(PricingService) private readonly pricing: PricingService
  ) {}

  // ==================== Standard Object Metadata Integration ====================

  @Post('standard-objects/seed')
  @ApiOperation({
    summary: 'Ensure standard M10.1 business object metadata definitions exist for Object Manager'
  })
  async seedStandardObjects(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.adapter.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    });
  }

  @Get('standard-objects/:objectApiName/metadata')
  @ApiOperation({
    summary:
      'Resolve M07 standard object customization metadata (fields, layouts, record types, rules)'
  })
  async getStandardObjectMetadata(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') rawObj: string
  ): Promise<DynamicObjectRuntimeBundleDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectApiName = validateInput(standardObjectEnum, rawObj) as StandardMasterObjectApiName;

    const featureByObj: Record<
      StandardMasterObjectApiName,
      { feat: string; readPerm: string; prefix: string }
    > = {
      product: { feat: 'product_catalog', readPerm: 'products.read', prefix: 'products' },
      product_category: { feat: 'product_catalog', readPerm: 'products.read', prefix: 'products' },
      brand: { feat: 'product_catalog', readPerm: 'products.read', prefix: 'products' },
      customer: { feat: 'customer_management', readPerm: 'customers.read', prefix: 'customers' },
      supplier: { feat: 'supplier_management', readPerm: 'suppliers.read', prefix: 'suppliers' },
      price_book: { feat: 'pricing_management', readPerm: 'pricing.read', prefix: 'pricing' },
      tax_rate: { feat: 'tax_configuration', readPerm: 'tax.read', prefix: 'tax' },
      warehouse_location: {
        feat: 'warehouse_management',
        readPerm: 'inventory.read',
        prefix: 'inventory'
      },
      inventory_transaction: { feat: 'inventory', readPerm: 'inventory.read', prefix: 'inventory' },
      stock_transfer: {
        feat: 'warehouse_management',
        readPerm: 'inventory.read',
        prefix: 'inventory'
      },
      physical_stock_count: { feat: 'inventory', readPerm: 'inventory.read', prefix: 'inventory' },
      sales_order: { feat: 'sales_orders', readPerm: 'sales.read', prefix: 'sales' },
      sales_quotation: { feat: 'sales_orders', readPerm: 'sales.read', prefix: 'sales' },
      sales_delivery: { feat: 'sales_orders', readPerm: 'sales.read', prefix: 'sales' },
      sales_invoice: { feat: 'sales_invoices', readPerm: 'sales.read', prefix: 'sales' },
      sales_return: { feat: 'sales_returns', readPerm: 'sales.read', prefix: 'sales' },
      sales_credit_note: { feat: 'sales_returns', readPerm: 'sales.read', prefix: 'sales' },
      purchase_order: { feat: 'purchase_orders', readPerm: 'purchase.read', prefix: 'purchase' },
      goods_receipt: { feat: 'purchase_orders', readPerm: 'purchase.read', prefix: 'purchase' },
      purchase_invoice: {
        feat: 'purchase_invoices',
        readPerm: 'purchase.read',
        prefix: 'purchase'
      },
      purchase_return: { feat: 'purchase_returns', readPerm: 'purchase.read', prefix: 'purchase' },
      supplier_debit_note: {
        feat: 'purchase_returns',
        readPerm: 'purchase.read',
        prefix: 'purchase'
      }
    };
    const cfg = featureByObj[objectApiName];

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: cfg.feat,
        moduleCode: cfg.feat,
        requireModuleImplemented: true,
        requiredPermission: cfg.readPerm,
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.adapter.getStandardRuntimeBundle(client, tenantId, ctx, objectApiName, {
        canRead: ctx.effectivePermissions.includes(`${cfg.prefix}.read`),
        canCreate: ctx.effectivePermissions.includes(`${cfg.prefix}.create`),
        canUpdate: ctx.effectivePermissions.includes(`${cfg.prefix}.update`),
        canDelete: ctx.effectivePermissions.includes(`${cfg.prefix}.delete`)
      });
    });
  }

  // ==================== Categories ====================

  @Get('categories')
  async listCategories(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string
  ): Promise<ProductCategoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.listCategories(client, tenantId, ctx, {
        search,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true'
      });
    });
  }

  @Post('categories')
  async createCategory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ProductCategoryDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(categoryCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.createCategory(client, tenantId, ctx, data);
    });
  }

  @Patch('categories/:catId')
  async updateCategory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('catId') rawCatId: string,
    @Body() body: unknown
  ): Promise<ProductCategoryDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const catId = validateInput(uuidSchema, rawCatId);
    const data = validateInput(categoryUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.updateCategory(client, tenantId, ctx, catId, data);
    });
  }

  @Post('categories/:catId/archive')
  @HttpCode(200)
  async archiveCategory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('catId') rawCatId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const catId = validateInput(uuidSchema, rawCatId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setCategoryArchived(client, tenantId, ctx, catId, true);
    });
  }

  @Post('categories/:catId/restore')
  @HttpCode(200)
  async restoreCategory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('catId') rawCatId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const catId = validateInput(uuidSchema, rawCatId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setCategoryArchived(client, tenantId, ctx, catId, false);
    });
  }

  @Delete('categories/:catId')
  @HttpCode(204)
  async deleteCategory(@Req() req: Request, @Param('id') rawId: string, @Param('catId') rawCatId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const catId = validateInput(uuidSchema, rawCatId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE', featureCode: 'product_catalog', moduleCode: 'product_catalog',
        requireModuleImplemented: true, requiredPermission: 'products.delete', write: true, admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      await this.catalog.deleteCategory(client, tenantId, ctx, catId);
    });
  }

  // ==================== Brands ====================

  @Get('brands')
  async listBrands(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string
  ): Promise<BrandDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.listBrands(client, tenantId, ctx, {
        search,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true'
      });
    });
  }

  @Post('brands')
  async createBrand(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<BrandDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(brandCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.createBrand(client, tenantId, ctx, data);
    });
  }

  @Patch('brands/:brandId')
  async updateBrand(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('brandId') rawBrandId: string,
    @Body() body: unknown
  ): Promise<BrandDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const brandId = validateInput(uuidSchema, rawBrandId);
    const data = validateInput(brandUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.updateBrand(client, tenantId, ctx, brandId, data);
    });
  }

  @Post('brands/:brandId/archive')
  @HttpCode(200)
  async archiveBrand(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('brandId') rawBrandId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const brandId = validateInput(uuidSchema, rawBrandId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setBrandArchived(client, tenantId, ctx, brandId, true);
    });
  }

  @Post('brands/:brandId/restore')
  @HttpCode(200)
  async restoreBrand(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('brandId') rawBrandId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const brandId = validateInput(uuidSchema, rawBrandId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setBrandArchived(client, tenantId, ctx, brandId, false);
    });
  }

  @Delete('brands/:brandId')
  @HttpCode(204)
  async deleteBrand(@Req() req: Request, @Param('id') rawId: string, @Param('brandId') rawBrandId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const brandId = validateInput(uuidSchema, rawBrandId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE', featureCode: 'product_catalog', moduleCode: 'product_catalog',
        requireModuleImplemented: true, requiredPermission: 'products.delete', write: true, admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      await this.catalog.deleteBrand(client, tenantId, ctx, brandId);
    });
  }

  // ==================== Units of Measure ====================

  @Get('units')
  async listUnits(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string
  ): Promise<UnitOfMeasureDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.listUnits(client, tenantId, {
        search,
        activeOnly: activeOnly === 'true'
      });
    });
  }

  @Post('units/seed-defaults')
  async seedUnits(@Req() req: Request, @Param('id') rawId: string): Promise<UnitOfMeasureDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.seedDefaultUnits(client, tenantId, ctx.userId);
    });
  }

  @Post('units')
  async createUnit(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<UnitOfMeasureDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(uomCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.createUnit(client, tenantId, ctx.userId, data);
    });
  }

  @Patch('units/:uomId')
  async updateUnit(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('uomId') rawUomId: string,
    @Body() body: unknown
  ): Promise<UnitOfMeasureDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const uomId = validateInput(uuidSchema, rawUomId);
    const data = validateInput(uomUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.updateUnit(client, tenantId, ctx.userId, uomId, data);
    });
  }

  @Post('units/convert')
  @HttpCode(200)
  async convertQuantity(@Req() req: Request, @Param('id') rawId: string, @Body() body: unknown) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(uomConvertSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.convertProductQuantity(client, tenantId, data);
    });
  }

  // ==================== Tax Rates & GST Engine ====================

  @Get('tax-rates')
  async listTaxRates(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('activeOnly') activeOnly?: string
  ): Promise<TaxRateDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'tax_configuration',
        moduleCode: 'tax_configuration',
        requireModuleImplemented: true,
        requiredPermission: 'tax.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.listTaxRates(client, tenantId, ctx, {
        activeOnly: activeOnly === 'true'
      });
    });
  }

  @Post('tax-rates')
  async createTaxRate(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<TaxRateDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(taxCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'tax_configuration',
        moduleCode: 'tax_configuration',
        requireModuleImplemented: true,
        requiredPermission: 'tax.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.createTaxRate(client, tenantId, ctx, data);
    });
  }

  @Patch('tax-rates/:taxId')
  async updateTaxRate(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('taxId') rawTaxId: string,
    @Body() body: unknown
  ): Promise<TaxRateDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const taxId = validateInput(uuidSchema, rawTaxId);
    const data = validateInput(taxUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'tax_configuration',
        moduleCode: 'tax_configuration',
        requireModuleImplemented: true,
        requiredPermission: 'tax.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.updateTaxRate(client, tenantId, ctx, taxId, data);
    });
  }

  @Post('tax-rates/calculate')
  @HttpCode(200)
  async calculateTax(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<TaxCalculationBreakdownDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(taxCalculateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'tax_configuration',
        moduleCode: 'tax_configuration',
        requireModuleImplemented: true,
        requiredPermission: 'tax.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.calculateTax(client, tenantId, data);
    });
  }

  // ==================== Products ====================

  @Get('products')
  async listProducts(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('categoryId') categoryId?: string,
    @Query('brandId') brandId?: string,
    @Query('productType') productType?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ): Promise<{ items: ProductDto[]; total: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const catId = categoryId ? validateInput(uuidSchema, categoryId) : undefined;
    const brId = brandId ? validateInput(uuidSchema, brandId) : undefined;
    const pType = productType === 'GOODS' || productType === 'SERVICE' ? productType : undefined;

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.listProducts(client, tenantId, ctx, {
        search,
        categoryId: catId,
        brandId: brId,
        productType: pType,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true',
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined
      });
    });
  }

  @Get('products/barcode/:barcode')
  @ApiOperation({ summary: 'Lookup active product by exact barcode' })
  async lookupProductByBarcode(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('barcode') barcode: string
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.lookupProductByBarcode(client, tenantId, ctx, barcode);
    });
  }

  @Get('products/:productId')
  async getProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.getProduct(client, tenantId, ctx, productId);
    });
  }

  @Post('products')
  async createProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(productCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.createProduct(client, tenantId, ctx, data);
    });
  }

  @Patch('products/:productId')
  async updateProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string,
    @Body() body: unknown
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    const data = validateInput(productUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.updateProduct(client, tenantId, ctx, productId, data);
    });
  }

  @Post('products/:productId/clone')
  async cloneProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string,
    @Body() body: unknown
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    const data = validateInput(productCloneSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.cloneProduct(client, tenantId, ctx, productId, data);
    });
  }

  @Post('products/:productId/archive')
  @HttpCode(200)
  async archiveProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setProductArchived(client, tenantId, ctx, productId, true);
    });
  }

  @Post('products/:productId/restore')
  @HttpCode(200)
  async restoreProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string
  ): Promise<ProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.setProductArchived(client, tenantId, ctx, productId, false);
    });
  }

  @Put('products/:productId/uoms')
  async replaceProductUoms(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string,
    @Body() body: unknown
  ): Promise<ProductUomDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    const data = validateInput(replaceProductUomsSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.upsertProductUoms(client, tenantId, ctx, productId, data.uoms);
    });
  }

  @Put('products/:productId/barcodes')
  async replaceProductBarcodes(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProdId: string,
    @Body() body: unknown
  ): Promise<ProductBarcodeDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProdId);
    const data = validateInput(replaceProductBarcodesSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'product_catalog',
        moduleCode: 'product_catalog',
        requireModuleImplemented: true,
        requiredPermission: 'products.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.catalog.replaceProductBarcodes(client, tenantId, ctx, productId, data.barcodes);
    });
  }

  // ==================== Customers ====================

  @Get('customers')
  async listCustomers(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('customerType') customerType?: string,
    @Query('outletType') outletType?: string,
    @Query('territoryId') rawTerritoryId?: string,
    @Query('routeId') rawRouteId?: string,
    @Query('beatPlanId') rawBeatPlanId?: string,
    @Query('salesRepUserId') rawSalesRepUserId?: string,
    @Query('organizationId') rawOrganizationId?: string,
    @Query('branchId') rawBranchId?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ): Promise<{ items: CustomerDto[]; total: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const cType =
      customerType &&
      ['RETAILER', 'DISTRIBUTOR', 'WHOLESALER', 'INDIVIDUAL', 'BUSINESS'].includes(customerType)
        ? (customerType as 'RETAILER' | 'DISTRIBUTOR' | 'WHOLESALER' | 'INDIVIDUAL' | 'BUSINESS')
        : undefined;
    const oType = outletType ? validateInput(outletTypeEnum, outletType) : undefined;
    const territoryId = rawTerritoryId ? validateInput(uuidSchema, rawTerritoryId) : undefined;
    const routeId = rawRouteId ? validateInput(uuidSchema, rawRouteId) : undefined;
    const beatPlanId = rawBeatPlanId ? validateInput(uuidSchema, rawBeatPlanId) : undefined;
    const salesRepUserId = rawSalesRepUserId ? validateInput(uuidSchema, rawSalesRepUserId) : undefined;
    const organizationId = rawOrganizationId ? validateInput(uuidSchema, rawOrganizationId) : undefined;
    const branchId = rawBranchId ? validateInput(uuidSchema, rawBranchId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.listCustomers(client, tenantId, ctx, {
        search,
        customerType: cType,
        outletType: oType,
        territoryId,
        routeId,
        beatPlanId,
        salesRepUserId,
        organizationId,
        branchId,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true',
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined
      });
    });
  }

  @Get('customers/:customerId')
  async getCustomer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string
  ): Promise<CustomerDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.getCustomer(client, tenantId, ctx, customerId);
    });
  }

  @Post('customers')
  async createCustomer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<CustomerDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(customerCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.createCustomer(client, tenantId, ctx, data);
    });
  }

  @Patch('customers/:customerId')
  async updateCustomer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string,
    @Body() body: unknown
  ): Promise<CustomerDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    const data = validateInput(customerUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.updateCustomer(client, tenantId, ctx, customerId, data);
    });
  }

  @Post('customers/:customerId/archive')
  @HttpCode(200)
  async archiveCustomer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.setCustomerArchived(client, tenantId, ctx, customerId, true);
    });
  }

  @Post('customers/:customerId/restore')
  @HttpCode(200)
  async restoreCustomer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.setCustomerArchived(client, tenantId, ctx, customerId, false);
    });
  }

  @Post('customers/:customerId/addresses')
  async addCustomerAddress(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string,
    @Body() body: unknown
  ): Promise<CustomerAddressDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    const data = validateInput(customerAddAddressSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.addCustomerAddress(client, tenantId, ctx, customerId, data);
    });
  }

  @Delete('customers/:customerId/addresses/:addrId')
  async removeCustomerAddress(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('customerId') rawCustId: string,
    @Param('addrId') rawAddrId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const customerId = validateInput(uuidSchema, rawCustId);
    const addrId = validateInput(uuidSchema, rawAddrId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'customer_management',
        moduleCode: 'customer_management',
        requireModuleImplemented: true,
        requiredPermission: 'customers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.removeCustomerAddress(client, tenantId, ctx, customerId, addrId);
    });
  }

  // ==================== Suppliers ====================

  @Get('suppliers')
  async listSuppliers(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ): Promise<{ items: SupplierDto[]; total: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.listSuppliers(client, tenantId, ctx, {
        search,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true',
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined
      });
    });
  }

  @Get('suppliers/:supplierId')
  async getSupplier(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string
  ): Promise<SupplierDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.getSupplier(client, tenantId, ctx, supplierId);
    });
  }

  @Post('suppliers')
  async createSupplier(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<SupplierDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(supplierCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.createSupplier(client, tenantId, ctx, data);
    });
  }

  @Patch('suppliers/:supplierId')
  async updateSupplier(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string,
    @Body() body: unknown
  ): Promise<SupplierDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    const data = validateInput(supplierUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.updateSupplier(client, tenantId, ctx, supplierId, data);
    });
  }

  @Post('suppliers/:supplierId/archive')
  @HttpCode(200)
  async archiveSupplier(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.setSupplierArchived(client, tenantId, ctx, supplierId, true);
    });
  }

  @Post('suppliers/:supplierId/restore')
  @HttpCode(200)
  async restoreSupplier(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.setSupplierArchived(client, tenantId, ctx, supplierId, false);
    });
  }

  @Put('suppliers/:supplierId/products/:productId')
  async upsertSuppliedProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string,
    @Param('productId') rawProdId: string,
    @Body() body: unknown
  ): Promise<SupplierProductDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    const productId = validateInput(uuidSchema, rawProdId);
    const data = validateInput(supplierProductSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.upsertSuppliedProduct(client, tenantId, ctx, supplierId, productId, data);
    });
  }

  @Delete('suppliers/:supplierId/products/:productId')
  async removeSuppliedProduct(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('supplierId') rawSupId: string,
    @Param('productId') rawProdId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const supplierId = validateInput(uuidSchema, rawSupId);
    const productId = validateInput(uuidSchema, rawProdId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'supplier_management',
        moduleCode: 'supplier_management',
        requireModuleImplemented: true,
        requiredPermission: 'suppliers.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.party.removeSuppliedProduct(client, tenantId, ctx, supplierId, productId);
    });
  }

  // ==================== Price Books & Price Resolution ====================

  @Get('price-books')
  async listPriceBooks(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('bookType') bookType?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('includeArchived') includeArchived?: string
  ): Promise<PriceBookDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const bType =
      bookType && ['STANDARD', 'RETAIL', 'DISTRIBUTOR', 'WHOLESALE', 'CUSTOM'].includes(bookType)
        ? (bookType as 'STANDARD' | 'RETAIL' | 'DISTRIBUTOR' | 'WHOLESALE' | 'CUSTOM')
        : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.listPriceBooks(client, tenantId, ctx, {
        bookType: bType,
        activeOnly: activeOnly === 'true',
        includeArchived: includeArchived === 'true'
      });
    });
  }

  @Post('price-books')
  async createPriceBook(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<PriceBookDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(priceBookCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.create',
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.createPriceBook(client, tenantId, ctx, data);
    });
  }

  @Patch('price-books/:pbId')
  async updatePriceBook(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Body() body: unknown
  ): Promise<PriceBookDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const data = validateInput(priceBookUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.updatePriceBook(client, tenantId, ctx, pbId, data);
    });
  }

  @Post('price-books/:pbId/clone')
  async clonePriceBook(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Body() body: unknown
  ): Promise<PriceBookDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const data = validateInput(priceBookCloneSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.clonePriceBook(client, tenantId, ctx, pbId, data);
    });
  }

  @Post('price-books/:pbId/archive')
  @HttpCode(200)
  async archivePriceBook(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string
  ): Promise<PriceBookDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.delete',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.setPriceBookArchived(client, tenantId, ctx, pbId, true);
    });
  }

  @Get('price-books/:pbId/entries')
  async listPriceEntries(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Query('productId') productId?: string,
    @Query('activeOnly') activeOnly?: string
  ): Promise<PriceBookEntryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const pId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.listEntries(client, tenantId, ctx, pbId, {
        productId: pId,
        activeOnly: activeOnly === 'true'
      });
    });
  }

  @Post('price-books/:pbId/entries')
  async createPriceEntry(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Body() body: unknown
  ): Promise<PriceBookEntryDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const data = validateInput(priceEntryCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.createEntry(client, tenantId, ctx, pbId, data);
    });
  }

  @Patch('price-books/:pbId/entries/:entryId')
  async updatePriceEntry(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Param('entryId') rawEntryId: string,
    @Body() body: unknown
  ): Promise<PriceBookEntryDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const entryId = validateInput(uuidSchema, rawEntryId);
    const data = validateInput(priceEntryUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.updateEntry(client, tenantId, ctx, pbId, entryId, data);
    });
  }

  @Put('price-books/:pbId/entries/:entryId/tiers')
  async replaceEntryTiers(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('pbId') rawPbId: string,
    @Param('entryId') rawEntryId: string,
    @Body() body: unknown
  ): Promise<PriceBookEntryDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pbId = validateInput(uuidSchema, rawPbId);
    const entryId = validateInput(uuidSchema, rawEntryId);
    const data = validateInput(replaceTiersSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.update',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.replaceEntryTiers(client, tenantId, ctx, pbId, entryId, data.tiers);
    });
  }

  @Get('pricing/revisions')
  async listPriceRevisions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('productId') productId?: string,
    @Query('priceBookId') priceBookId?: string,
    @Query('limit') limit?: string
  ): Promise<PriceRevisionHistoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const pId = productId ? validateInput(uuidSchema, productId) : undefined;
    const pbId = priceBookId ? validateInput(uuidSchema, priceBookId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.listPriceRevisions(client, tenantId, {
        productId: pId,
        priceBookId: pbId,
        limit: limit ? Number(limit) : undefined
      });
    });
  }

  @Post('pricing/resolve')
  @HttpCode(200)
  async resolvePrice(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ResolvedPriceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(resolvePriceSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'pricing_management',
        moduleCode: 'pricing_management',
        requireModuleImplemented: true,
        requiredPermission: 'pricing.read',
        write: false,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.pricing.resolvePrice(client, tenantId, ctx, data);
    });
  }
}
