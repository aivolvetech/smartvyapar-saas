import {
  Body,
  Controller,
  Get,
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
  InventoryBalanceDto,
  InventoryCostLayerDto,
  InventoryDashboardDto,
  InventoryReconciliationRowDto,
  InventorySettingsDto,
  InventoryTransactionDto,
  InventoryTransactionStatus,
  InventoryTransactionType,
  InventoryValuationHistoryDto,
  PhysicalStockCountDto,
  StockBatchDto,
  StockLedgerDto,
  StockReservationDto,
  StockSerialDto,
  StockSerialHistoryDto,
  StockTransferDto,
  StockTransferStatus,
  WarehouseLocationDto,
  WarehouseLocationType
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { InventoryLocationService } from './inventory-location.service.js';
import { InventoryOperationsService } from './inventory-operations.service.js';
import { InventoryTransactionService } from './inventory-transaction.service.js';

const decimalQtySchema = z.string().trim().regex(/^\d+(\.\d{1,12})?$/, 'Quantity must be a positive exact decimal');
const nonNegDecimalSchema = z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'Value must be a non-negative decimal');
const dateIsoSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const settingsUpdateSchema = z.object({
  defaultValuationMethod: z.enum(['FIFO', 'MOVING_WEIGHTED_AVERAGE']).optional(),
  allowNegativeStock: z.boolean().optional(),
  enforceFinancialYearOpening: z.boolean().optional(),
  defaultReservationExpiryHours: z.number().int().min(1).max(8760).optional(),
  nearExpiryAlertDays: z.number().int().min(1).max(3650).optional()
});

const migrateValuationSchema = z.object({
  targetMethod: z.enum(['FIFO', 'MOVING_WEIGHTED_AVERAGE']),
  reason: z.string().trim().min(5).max(300)
});

const locationCreateSchema = z.object({
  warehouseId: uuidSchema,
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  zone: z.string().trim().max(40).optional(),
  rack: z.string().trim().max(40).optional(),
  bin: z.string().trim().max(40).optional(),
  locationType: z.enum(['AVAILABLE', 'RESTRICTED', 'DAMAGED', 'EXPIRED', 'QUARANTINE']).optional(),
  isDefault: z.boolean().optional(),
  recordTypeId: uuidSchema.nullable().optional(),
  customData: z.record(z.string(), z.unknown()).optional()
});

const locationUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  zone: z.string().trim().max(40).optional(),
  rack: z.string().trim().max(40).optional(),
  bin: z.string().trim().max(40).optional(),
  locationType: z.enum(['AVAILABLE', 'RESTRICTED', 'DAMAGED', 'EXPIRED', 'QUARANTINE']).optional(),
  isDefault: z.boolean().optional(),
  active: z.boolean().optional(),
  version: z.number().int().positive().optional(),
  customData: z.record(z.string(), z.unknown()).optional()
});

const txLineSchema = z.object({
  productId: uuidSchema,
  locationId: uuidSchema.nullable().optional(),
  batchId: uuidSchema.nullable().optional(),
  batchNumber: z.string().trim().max(80).nullable().optional(),
  manufacturingDate: dateIsoSchema.nullable().optional(),
  expiryDate: dateIsoSchema.nullable().optional(),
  inputUomId: uuidSchema,
  inputQuantity: decimalQtySchema,
  direction: z.union([z.literal(1), z.literal(-1)]).optional(),
  targetBucket: z.enum(['SELLABLE', 'DAMAGED', 'EXPIRED', 'QUARANTINED', 'IN_TRANSIT']).optional(),
  unitCost: nonNegDecimalSchema.optional(),
  serialNumbers: z.array(z.string().trim().min(1).max(120)).optional(),
  reservationId: uuidSchema.nullable().optional(),
  notes: z.string().trim().max(300).optional()
});

const createTxSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(128),
  transactionType: z.enum([
    'OPENING_STOCK',
    'GOODS_RECEIPT',
    'GOODS_ISSUE',
    'STOCK_ADJUSTMENT',
    'TRANSFER_DISPATCH',
    'TRANSFER_RECEIPT',
    'DAMAGE',
    'EXPIRY',
    'LOSS',
    'SALES_RETURN_RECEIPT',
    'PURCHASE_RETURN_ISSUE',
    'RESERVATION',
    'RESERVATION_RELEASE',
    'REVERSAL'
  ]),
  subType: z.string().trim().max(40).nullable().optional(),
  organizationId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  warehouseId: uuidSchema,
  financialYearId: uuidSchema.nullable().optional(),
  effectiveDate: dateIsoSchema,
  referenceType: z.string().trim().max(60).nullable().optional(),
  referenceId: uuidSchema.nullable().optional(),
  referenceNumber: z.string().trim().max(80).nullable().optional(),
  reason: z.string().trim().max(300).optional(),
  remarks: z.string().trim().max(500).optional(),
  recordTypeId: uuidSchema.nullable().optional(),
  customData: z.record(z.string(), z.unknown()).optional(),
  postImmediately: z.boolean().optional(),
  lines: z.array(txLineSchema).min(1).max(200)
});

const reasonSchema = z.object({
  reason: z.string().trim().min(3).max(300)
});

const createReservationSchema = z.object({
  warehouseId: uuidSchema,
  locationId: uuidSchema.nullable().optional(),
  productId: uuidSchema,
  batchId: uuidSchema.nullable().optional(),
  serialId: uuidSchema.nullable().optional(),
  inputUomId: uuidSchema.nullable().optional(),
  quantity: decimalQtySchema,
  referenceType: z.string().trim().min(1).max(60),
  referenceId: uuidSchema.nullable().optional(),
  referenceNumber: z.string().trim().max(80).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(8760).optional()
});

const createTransferSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(128),
  sourceWarehouseId: uuidSchema,
  destWarehouseId: uuidSchema,
  notes: z.string().trim().max(400).optional(),
  recordTypeId: uuidSchema.nullable().optional(),
  customData: z.record(z.string(), z.unknown()).optional(),
  lines: z
    .array(
      z.object({
        productId: uuidSchema,
        sourceLocationId: uuidSchema.nullable().optional(),
        destLocationId: uuidSchema.nullable().optional(),
        batchId: uuidSchema.nullable().optional(),
        inputUomId: uuidSchema,
        quantity: decimalQtySchema,
        serialNumbers: z.array(z.string().trim().min(1).max(120)).optional()
      })
    )
    .min(1)
    .max(200)
});

const receiveTransferSchema = z.object({
  receiptKey: z.string().trim().max(128).optional(),
  effectiveDate: dateIsoSchema.optional(),
  notes: z.string().trim().max(400).optional(),
  lines: z
    .array(
      z.object({
        lineId: uuidSchema,
        receiveQty: nonNegDecimalSchema,
        shortageQty: nonNegDecimalSchema.optional(),
        damagedQty: nonNegDecimalSchema.optional(),
        destLocationId: uuidSchema.nullable().optional(),
        serialNumbers: z.array(z.string().trim().min(1).max(120)).optional(),
        damagedSerialNumbers: z.array(z.string().trim().min(1).max(120)).optional()
      })
    )
    .min(1)
    .max(200)
});

const createCountSchema = z.object({
  warehouseId: uuidSchema,
  locationId: uuidSchema.nullable().optional(),
  productIds: z.array(uuidSchema).optional(),
  notes: z.string().trim().max(400).optional()
});

const recordCountSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: uuidSchema,
        countedQty: nonNegDecimalSchema,
        recountRequired: z.boolean().optional(),
        notes: z.string().trim().max(300).optional()
      })
    )
    .min(1)
    .max(500)
});

@ApiTags('Inventory Management')
@ApiBearerAuth()
@Controller('v1/tenants/:id/inventory')
export class InventoryController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(InventoryLocationService) private readonly locService: InventoryLocationService,
    @Inject(InventoryTransactionService) private readonly txService: InventoryTransactionService,
    @Inject(InventoryOperationsService) private readonly opsService: InventoryOperationsService
  ) {}

  // ==================== Settings & Valuation Policy ====================

  @Get('settings')
  @ApiOperation({ summary: 'Get tenant inventory settings and valuation configuration' })
  async getSettings(@Req() req: Request, @Param('id') rawId: string): Promise<InventorySettingsDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.getOrInitSettings(client, tenantId);
    });
  }

  @Put('settings')
  @ApiOperation({ summary: 'Update tenant inventory settings (admin + MFA required)' })
  async updateSettings(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<InventorySettingsDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(settingsUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.valuation.manage',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.updateSettings(client, tenantId, ctx, data);
    });
  }

  @Post('settings/migrate-valuation')
  @ApiOperation({ summary: 'Controlled inventory valuation method migration (FIFO <-> Moving Weighted Average)' })
  async migrateValuation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ settings: InventorySettingsDto; migratedBalances: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(migrateValuationSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.valuation.manage',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.migrateValuationMethod(client, tenantId, ctx, data.targetMethod, data.reason);
    });
  }

  // ==================== Dashboard & Reconciliation ====================

  @Get('dashboard')
  @ApiOperation({ summary: 'Get real-time inventory dashboard metrics, low-stock and expiry alerts' })
  async getDashboard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string
  ): Promise<InventoryDashboardDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.getDashboard(client, tenantId, ctx, whId);
    });
  }

  @Get('reconciliation')
  @ApiOperation({ summary: 'Verify balance vs authoritative stock ledger and valuation reconciliation' })
  async getReconciliation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string
  ): Promise<InventoryReconciliationRowDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.getReconciliationReport(client, tenantId, ctx, whId);
    });
  }

  // ==================== Warehouse Locations ====================

  @Get('locations')
  async listLocations(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationType') locationType?: WarehouseLocationType,
    @Query('activeOnly') activeOnly?: string
  ): Promise<WarehouseLocationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.listLocations(client, tenantId, ctx, {
        warehouseId: whId,
        locationType,
        activeOnly: activeOnly === 'true'
      });
    });
  }

  @Post('locations')
  async createLocation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<WarehouseLocationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(locationCreateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.location.manage',
        write: true,
        admin: false,
        targetWarehouseId: data.warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.createLocation(client, tenantId, ctx, data);
    });
  }

  @Patch('locations/:locationId')
  async updateLocation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('locationId') rawLocId: string,
    @Body() body: unknown
  ): Promise<WarehouseLocationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const locationId = validateInput(uuidSchema, rawLocId);
    const data = validateInput(locationUpdateSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.location.manage',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.updateLocation(client, tenantId, ctx, locationId, data);
    });
  }

  // ==================== Balances, Batches, Serials & FEFO ====================

  @Get('balances')
  async listBalances(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationId') locationId?: string,
    @Query('productId') productId?: string,
    @Query('search') search?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ): Promise<{ items: InventoryBalanceDto[]; total: number; cost_visible: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const locId = locationId ? validateInput(uuidSchema, locationId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.listBalances(client, tenantId, ctx, {
        warehouseId: whId,
        locationId: locId,
        productId: prodId,
        search,
        lowStockOnly: lowStockOnly === 'true',
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined
      });
    });
  }

  @Get('balances/product/:productId')
  async getProductStockSummary(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('productId') rawProductId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const productId = validateInput(uuidSchema, rawProductId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.getProductStockSummary(client, tenantId, ctx, productId);
    });
  }

  @Get('fefo-pick')
  async getFefoPickRecommendation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId: string,
    @Query('productId') productId: string,
    @Query('requiredQty') requiredQty: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = validateInput(uuidSchema, warehouseId);
    const prodId = validateInput(uuidSchema, productId);
    const qty = validateInput(decimalQtySchema, requiredQty);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.recommendFefoBatches(client, tenantId, ctx, {
        warehouseId: whId,
        productId: prodId,
        requiredQty: qty
      });
    });
  }

  @Get('batches')
  async listBatches(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('productId') productId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('nearExpiryDays') nearExpiryDays?: string,
    @Query('expiredOnly') expiredOnly?: string
  ): Promise<StockBatchDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.listBatches(client, tenantId, ctx, {
        productId: prodId,
        warehouseId: whId,
        nearExpiryDays: nearExpiryDays ? Number(nearExpiryDays) : undefined,
        expiredOnly: expiredOnly === 'true'
      });
    });
  }

  @Get('serials')
  async listSerials(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('productId') productId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string
  ): Promise<StockSerialDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.listSerials(client, tenantId, ctx, {
        productId: prodId,
        warehouseId: whId,
        status,
        search
      });
    });
  }

  @Get('serials/:serialId/history')
  async getSerialHistory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('serialId') rawSerialId: string
  ): Promise<StockSerialHistoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const serialId = validateInput(uuidSchema, rawSerialId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.locService.getSerialHistory(client, tenantId, ctx, serialId);
    });
  }

  // ==================== Transactions, Ledger & Valuation ====================

  @Get('transactions')
  async listTransactions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('transactionType') transactionType?: InventoryTransactionType,
    @Query('status') status?: InventoryTransactionStatus
  ): Promise<InventoryTransactionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.listTransactions(client, tenantId, ctx, {
        warehouseId: whId,
        transactionType,
        status
      });
    });
  }

  @Get('transactions/:txId')
  async getTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.getTransaction(client, tenantId, ctx, txId);
    });
  }

  @Post('transactions')
  async createTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createTxSchema, body);
    const isAdj =
      data.transactionType === 'STOCK_ADJUSTMENT' ||
      data.transactionType === 'DAMAGE' ||
      data.transactionType === 'EXPIRY' ||
      data.transactionType === 'LOSS';
    const requiredPermission = isAdj ? 'inventory.adjustment.create' : 'inventory.transaction.create';
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission,
        write: true,
        admin: false,
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null,
        targetWarehouseId: data.warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.createTransaction(client, tenantId, ctx, {
        ...data,
        internalDomainCall: false
      });
    });
  }

  @Post('transactions/:txId/submit')
  async submitTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transaction.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.submitForApproval(client, tenantId, ctx, txId);
    });
  }

  @Post('transactions/:txId/approve')
  async approveTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.adjustment.approve',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.approveTransaction(client, tenantId, ctx, txId);
    });
  }

  @Post('transactions/:txId/post')
  async postTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      // Load tx type first so opening / adjustment / standard post permissions are checked cleanly inside verifyTenantContext + postTransaction
      const txMeta = (
        await client.query<{ transaction_type: InventoryTransactionType; warehouse_id: string }>(
          `SELECT transaction_type, warehouse_id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND id = $2`,
          [tenantId, txId]
        )
      ).rows[0];
      const reqPerm =
        txMeta?.transaction_type === 'OPENING_STOCK'
          ? 'inventory.opening.post'
          : txMeta && ['STOCK_ADJUSTMENT', 'DAMAGE', 'EXPIRY', 'LOSS'].includes(txMeta.transaction_type)
            ? 'inventory.adjustment.post'
            : 'inventory.post';

      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: reqPerm,
        write: true,
        admin: false,
        targetWarehouseId: txMeta?.warehouse_id ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.postTransaction(client, tenantId, ctx, txId);
    });
  }

  @Post('transactions/:txId/reverse')
  async reverseTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    const data = validateInput(reasonSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const txMeta = (
        await client.query<{ transaction_type: InventoryTransactionType; warehouse_id: string }>(
          `SELECT transaction_type, warehouse_id FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND id = $2`,
          [tenantId, txId]
        )
      ).rows[0];
      const reqPerm =
        txMeta && ['STOCK_ADJUSTMENT', 'DAMAGE', 'EXPIRY', 'LOSS'].includes(txMeta.transaction_type)
          ? 'inventory.adjustment.reverse'
          : 'inventory.reverse';
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: reqPerm,
        write: true,
        admin: false,
        targetWarehouseId: txMeta?.warehouse_id ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.reverseTransaction(client, tenantId, ctx, txId, data.reason);
    });
  }

  @Post('transactions/:txId/cancel')
  async cancelTransaction(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('txId') rawTxId: string
  ): Promise<InventoryTransactionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const txId = validateInput(uuidSchema, rawTxId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transaction.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.cancelTransaction(client, tenantId, ctx, txId);
    });
  }

  @Get('ledger')
  async listLedger(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productId') productId?: string,
    @Query('batchId') batchId?: string,
    @Query('transactionId') transactionId?: string
  ): Promise<StockLedgerDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    const bId = batchId ? validateInput(uuidSchema, batchId) : undefined;
    const txId = transactionId ? validateInput(uuidSchema, transactionId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.listLedger(client, tenantId, ctx, {
        warehouseId: whId,
        productId: prodId,
        batchId: bId,
        transactionId: txId
      });
    });
  }

  @Get('cost-layers')
  async listCostLayers(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productId') productId?: string,
    @Query('openOnly') openOnly?: string
  ): Promise<InventoryCostLayerDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.cost.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.listCostLayers(client, tenantId, ctx, {
        warehouseId: whId,
        productId: prodId,
        openOnly: openOnly === 'true'
      });
    });
  }

  @Get('valuation-history')
  async listValuationHistory(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productId') productId?: string
  ): Promise<InventoryValuationHistoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.cost.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.txService.listValuationHistory(client, tenantId, ctx, {
        warehouseId: whId,
        productId: prodId
      });
    });
  }

  // ==================== Stock Reservations ====================

  @Get('reservations')
  async listReservations(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('productId') productId?: string,
    @Query('status') status?: string
  ): Promise<StockReservationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    const prodId = productId ? validateInput(uuidSchema, productId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.listReservations(client, tenantId, ctx, {
        warehouseId: whId,
        productId: prodId,
        status
      });
    });
  }

  @Post('reservations')
  async createReservation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<StockReservationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createReservationSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.reservation.manage',
        write: true,
        admin: false,
        targetWarehouseId: data.warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.createReservation(client, tenantId, ctx, data);
    });
  }

  @Post('reservations/:resId/release')
  async releaseReservation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('resId') rawResId: string
  ): Promise<StockReservationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const resId = validateInput(uuidSchema, rawResId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.reservation.manage',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.releaseReservation(client, tenantId, ctx, resId, 'RELEASED');
    });
  }

  @Post('reservations/expire-stale')
  async expireStaleReservations(@Req() req: Request, @Param('id') rawId: string) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.reservation.manage',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.expireStaleReservations(client, tenantId, ctx);
    });
  }

  // ==================== Stock Transfers ====================

  @Get('transfers')
  async listTransfers(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('status') status?: StockTransferStatus,
    @Query('warehouseId') warehouseId?: string
  ): Promise<StockTransferDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.listTransfers(client, tenantId, ctx, { status, warehouseId: whId });
    });
  }

  @Get('transfers/:transferId')
  async getTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.getTransfer(client, tenantId, ctx, transferId);
    });
  }

  @Post('transfers')
  async createTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createTransferSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transfer.create',
        write: true,
        admin: false,
        targetWarehouseId: data.sourceWarehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.createTransfer(client, tenantId, ctx, data);
    });
  }

  @Post('transfers/:transferId/approve')
  async approveTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transfer.approve',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.approveTransfer(client, tenantId, ctx, transferId);
    });
  }

  @Post('transfers/:transferId/dispatch')
  async dispatchTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string,
    @Body() body?: unknown
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    const eff =
      body && typeof body === 'object' && 'effectiveDate' in body && typeof (body as { effectiveDate?: unknown }).effectiveDate === 'string'
        ? validateInput(dateIsoSchema, (body as { effectiveDate: string }).effectiveDate)
        : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transfer.dispatch',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.dispatchTransfer(client, tenantId, ctx, transferId, { effectiveDate: eff });
    });
  }

  @Post('transfers/:transferId/receive')
  async receiveTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string,
    @Body() body: unknown
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    const data = validateInput(receiveTransferSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transfer.receive',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.receiveTransfer(client, tenantId, ctx, transferId, data);
    });
  }

  @Post('transfers/:transferId/cancel')
  async cancelTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.transfer.create',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.cancelTransfer(client, tenantId, ctx, transferId);
    });
  }

  @Post('transfers/:transferId/reverse')
  async reverseTransfer(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('transferId') rawTransferId: string,
    @Body() body: unknown
  ): Promise<StockTransferDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const transferId = validateInput(uuidSchema, rawTransferId);
    const data = validateInput(reasonSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'warehouse_management',
        moduleCode: 'warehouse_management',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.reverse',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.reverseTransfer(client, tenantId, ctx, transferId, data.reason);
    });
  }

  // ==================== Physical Stock Counts ====================

  @Get('counts')
  async listCounts(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('warehouseId') warehouseId?: string
  ): Promise<PhysicalStockCountDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const whId = warehouseId ? validateInput(uuidSchema, warehouseId) : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        targetWarehouseId: whId ?? null,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.listCounts(client, tenantId, ctx, whId);
    });
  }

  @Get('counts/:countId')
  async getCount(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('countId') rawCountId: string
  ): Promise<PhysicalStockCountDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const countId = validateInput(uuidSchema, rawCountId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.getCount(client, tenantId, ctx, countId);
    });
  }

  @Post('counts')
  async createCount(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<PhysicalStockCountDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createCountSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.count.manage',
        write: true,
        admin: false,
        targetWarehouseId: data.warehouseId,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.createCount(client, tenantId, ctx, data);
    });
  }

  @Post('counts/:countId/record')
  async recordCountLines(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('countId') rawCountId: string,
    @Body() body: unknown
  ): Promise<PhysicalStockCountDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const countId = validateInput(uuidSchema, rawCountId);
    const data = validateInput(recordCountSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.count.manage',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.recordCountLines(client, tenantId, ctx, countId, data.lines);
    });
  }

  @Post('counts/:countId/approve')
  async approveCount(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('countId') rawCountId: string
  ): Promise<PhysicalStockCountDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const countId = validateInput(uuidSchema, rawCountId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.count.approve',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.approveCount(client, tenantId, ctx, countId);
    });
  }

  @Post('counts/:countId/post')
  async postCountAdjustment(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('countId') rawCountId: string
  ): Promise<PhysicalStockCountDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const countId = validateInput(uuidSchema, rawCountId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        featureCode: 'inventory',
        moduleCode: 'inventory',
        requireModuleImplemented: true,
        requiredPermission: 'inventory.adjustment.post',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.opsService.postCountAdjustment(client, tenantId, ctx, countId);
    });
  }
}
