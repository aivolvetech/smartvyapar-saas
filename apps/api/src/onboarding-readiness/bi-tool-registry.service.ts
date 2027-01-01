import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { VyaparAiToolExecutionSummary } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { AccountingService } from '../accounting/accounting.service.js';
import { DistributionReportService } from '../distribution/distribution-report.service.js';
import { InventoryOperationsService } from '../inventory/inventory-operations.service.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import {
  getTenantCalendarContext,
  resolveAuthorizedBiScope,
  resolveDateRangeFromText,
  type AuthorizedBiScope,
  type ResolvedDateRange,
  type TenantCalendarContext
} from './bi-date-scope.helper.js';
import {
  executePeriodComparisonTool,
  executePurchaseSummaryTool,
  executeSalesSummaryTool,
  type BiToolResult
} from './bi-sales-purchase-tools.helper.js';
import {
  executeAccountingSummaryTool,
  executeInventorySummaryTool,
  executePartyOutstandingTool
} from './bi-inventory-accounting-tools.helper.js';
import {
  executeDistributionPerformanceTool,
  executeRecordLookupTool
} from './bi-distribution-lookup-tools.helper.js';

export const BI_TOOL_NAMES = [
  'get_sales_summary',
  'get_purchase_summary',
  'get_inventory_summary',
  'get_accounting_summary',
  'get_party_outstanding',
  'get_distribution_performance',
  'lookup_business_record',
  'compare_business_periods'
] as const;

export type BiToolName = (typeof BI_TOOL_NAMES)[number];

const isoDateOpt = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();

export const BI_TOOL_SCHEMAS: Record<BiToolName, z.ZodTypeAny> = {
  get_sales_summary: z.strictObject({
    from: isoDateOpt,
    to: isoDateOpt,
    groupBy: z.enum(['none', 'branch', 'customer', 'product', 'day']).optional(),
    customerHint: z.string().trim().max(100).optional(),
    productHint: z.string().trim().max(100).optional(),
    branchHint: z.string().trim().max(80).optional(),
    limit: z.number().int().min(1).max(25).optional()
  }),
  get_purchase_summary: z.strictObject({
    from: isoDateOpt,
    to: isoDateOpt,
    groupBy: z.enum(['none', 'supplier', 'branch']).optional(),
    branchHint: z.string().trim().max(80).optional(),
    limit: z.number().int().min(1).max(25).optional()
  }),
  get_inventory_summary: z.strictObject({
    focus: z
      .enum([
        'overview',
        'warehouse',
        'low_stock',
        'out_of_stock',
        'expiring_batches',
        'movements',
        'fast_moving',
        'slow_moving',
        'transfers'
      ])
      .optional(),
    productHint: z.string().trim().max(100).optional(),
    warehouseHint: z.string().trim().max(80).optional(),
    limit: z.number().int().min(1).max(25).optional()
  }),
  get_accounting_summary: z.strictObject({
    from: isoDateOpt,
    to: isoDateOpt,
    focus: z.enum(['overview', 'cash_bank', 'pnl', 'balance_sheet', 'vouchers']).optional(),
    branchHint: z.string().trim().max(80).optional()
  }),
  get_party_outstanding: z.strictObject({
    partyType: z.enum(['CUSTOMER', 'SUPPLIER']),
    asOf: isoDateOpt,
    partyHint: z.string().trim().max(100).optional(),
    overdueOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(25).optional()
  }),
  get_distribution_performance: z.strictObject({
    from: isoDateOpt,
    to: isoDateOpt,
    focus: z
      .enum(['overview', 'distributor', 'retailer', 'route', 'outlet_coverage', 'schemes', 'claims', 'targets', 'collections'])
      .optional(),
    branchHint: z.string().trim().max(80).optional(),
    limit: z.number().int().min(1).max(25).optional()
  }),
  lookup_business_record: z.strictObject({
    entityType: z.enum(['PRODUCT', 'CUSTOMER', 'SUPPLIER', 'SALES_INVOICE', 'SALES_ORDER', 'PURCHASE_ORDER']),
    query: z.string().trim().min(1).max(120),
    limit: z.number().int().min(1).max(20).optional()
  }),
  compare_business_periods: z.strictObject({
    from: isoDateOpt,
    to: isoDateOpt,
    domain: z.enum(['sales', 'purchase', 'sales_vs_purchase']).optional(),
    branchHint: z.string().trim().max(80).optional()
  })
};

interface ToolPolicySpec {
  featureCode: string;
  requiredPermissions: string[];
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}

export const BI_TOOL_SPECS: Record<BiToolName, ToolPolicySpec> = {
  get_sales_summary: {
    featureCode: 'sales_invoices',
    requiredPermissions: ['sales.read'],
    description:
      'Read-only posted sales invoices, returns, credit notes, open approved sales orders, GST breakdown, and branch/customer/product/daily summaries.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Optional YYYY-MM-DD start date' },
        to: { type: 'string', description: 'Optional YYYY-MM-DD end date' },
        groupBy: { type: 'string', enum: ['none', 'branch', 'customer', 'product', 'day'] },
        customerHint: { type: 'string' },
        productHint: { type: 'string' },
        branchHint: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 25 }
      }
    }
  },
  get_purchase_summary: {
    featureCode: 'purchase_orders',
    requiredPermissions: ['purchase.read'],
    description:
      'Read-only purchase lifecycle counts and totals: purchase orders, pending receipts, goods receipts (GRN), posted purchase invoices, returns, and debit notes.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        groupBy: { type: 'string', enum: ['none', 'supplier', 'branch'] },
        branchHint: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 25 }
      }
    }
  },
  get_inventory_summary: {
    featureCode: 'inventory',
    requiredPermissions: ['inventory.read'],
    description:
      'Read-only current stock, available/reserved quantities, warehouse balances, low-stock/out-of-stock SKUs, expiring batches, transfers, and stock movements.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        focus: {
          type: 'string',
          enum: [
            'overview',
            'warehouse',
            'low_stock',
            'out_of_stock',
            'expiring_batches',
            'movements',
            'fast_moving',
            'slow_moving',
            'transfers'
          ]
        },
        productHint: { type: 'string' },
        warehouseHint: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 25 }
      }
    }
  },
  get_accounting_summary: {
    featureCode: 'accounting',
    requiredPermissions: ['accounting.read'],
    description:
      'Read-only authoritative accounting metrics from Trial Balance, P&L, Balance Sheet, Cash/Bank Books, Open AR/AP, and voucher summaries.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        focus: { type: 'string', enum: ['overview', 'cash_bank', 'pnl', 'balance_sheet', 'vouchers'] },
        branchHint: { type: 'string' }
      }
    }
  },
  get_party_outstanding: {
    featureCode: 'accounting',
    requiredPermissions: ['accounting.read'],
    description: 'Read-only customer receivable or supplier payable open balances and aging buckets.',
    parametersJsonSchema: {
      type: 'object',
      required: ['partyType'],
      properties: {
        partyType: { type: 'string', enum: ['CUSTOMER', 'SUPPLIER'] },
        asOf: { type: 'string' },
        partyHint: { type: 'string' },
        overdueOnly: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 25 }
      }
    }
  },
  get_distribution_performance: {
    featureCode: 'distribution',
    requiredPermissions: ['distribution.report.read'],
    description:
      'Read-only distribution performance: distributor/retailer sales, secondary orders, collections, route sales, schemes, claims, targets, and outlet coverage.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        focus: {
          type: 'string',
          enum: ['overview', 'distributor', 'retailer', 'route', 'outlet_coverage', 'schemes', 'claims', 'targets', 'collections']
        },
        branchHint: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 25 }
      }
    }
  },
  lookup_business_record: {
    featureCode: 'inventory',
    requiredPermissions: ['products.read'],
    description: 'FLS-filtered read-only lookup for products, customers, suppliers, sales invoices, sales orders, or purchase orders.',
    parametersJsonSchema: {
      type: 'object',
      required: ['entityType', 'query'],
      properties: {
        entityType: {
          type: 'string',
          enum: ['PRODUCT', 'CUSTOMER', 'SUPPLIER', 'SALES_INVOICE', 'SALES_ORDER', 'PURCHASE_ORDER']
        },
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 20 }
      }
    }
  },
  compare_business_periods: {
    featureCode: 'sales_invoices',
    requiredPermissions: ['sales.read'],
    description: 'Compares sales, purchases, or sales vs purchases across periods with exact growth % and zero-denominator disclosure.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        domain: { type: 'string', enum: ['sales', 'purchase', 'sales_vs_purchase'] },
        branchHint: { type: 'string' }
      }
    }
  }
};

@Injectable()
export class BiToolRegistryService {
  constructor(
    @Inject(AccountingService) private readonly accounting: AccountingService,
    @Inject(InventoryOperationsService) private readonly inventoryOps: InventoryOperationsService,
    @Inject(DistributionReportService) private readonly distReports: DistributionReportService,
    @Inject(StandardObjectAdapterService) private readonly objectAdapter: StandardObjectAdapterService
  ) {}

  private resolveLookupPolicy(entityType: string): { featureCode: string; permission: string } {
    switch (entityType) {
      case 'CUSTOMER':
        return { featureCode: 'customer_management', permission: 'customers.read' };
      case 'SUPPLIER':
        return { featureCode: 'supplier_management', permission: 'suppliers.read' };
      case 'SALES_INVOICE':
        return { featureCode: 'sales_invoices', permission: 'sales.read' };
      case 'SALES_ORDER':
        return { featureCode: 'sales_orders', permission: 'sales.read' };
      case 'PURCHASE_ORDER':
        return { featureCode: 'purchase_orders', permission: 'purchase.read' };
      case 'PRODUCT':
      default:
        return { featureCode: 'product_catalog', permission: 'products.read' };
    }
  }

  async authorizeTool(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    toolName: BiToolName,
    rawArgs: Record<string, unknown>
  ): Promise<void> {
    let featureCode = BI_TOOL_SPECS[toolName].featureCode;
    const perms = [...BI_TOOL_SPECS[toolName].requiredPermissions];

    if (toolName === 'lookup_business_record') {
      const entityType = String(rawArgs.entityType ?? 'PRODUCT');
      const resolved = this.resolveLookupPolicy(entityType);
      featureCode = resolved.featureCode;
      perms.splice(0, perms.length, resolved.permission);
    } else if (toolName === 'compare_business_periods' && rawArgs.domain === 'purchase') {
      featureCode = 'purchase_orders';
      perms.splice(0, perms.length, 'purchase.read');
    } else if (toolName === 'get_distribution_performance') {
      if (rawArgs.focus === 'claims') perms.splice(0, perms.length, 'distribution.claim.read');
      else if (rawArgs.focus === 'targets') perms.splice(0, perms.length, 'distribution.target.read');
      else if (rawArgs.focus === 'schemes') perms.splice(0, perms.length, 'distribution.scheme.read');
    }

    const entRes = await client.query<{
      enabled: boolean;
      implementation_available: boolean;
    }>(
      `SELECT coalesce(e.enabled, false) AS enabled, fc.implementation_available
       FROM sv_control.feature_catalog fc
       LEFT JOIN sv_control.entitlement e ON e.tenant_id = $1 AND e.feature_code = fc.code
       WHERE fc.code = $2`,
      [ctx.tenantId, featureCode]
    );
    const featRow = entRes.rows[0];
    const moduleEnabled = Boolean(featRow?.enabled && featRow?.implementation_available);
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

    if (ctx.licenseStatus === 'SUSPENDED') {
      throw new ForbiddenException(`Access denied for BI tool ${toolName}: LICENSE_SUSPENDED`);
    }
    if (!moduleEnabled) {
      throw new ForbiddenException(`Access denied for BI tool ${toolName}: feature "${featureCode}" is disabled or unavailable`);
    }
    if (ctx.allowedModules.length > 0 && !ctx.allowedModules.includes(featureCode)) {
      throw new ForbiddenException(`Access denied for BI tool ${toolName}: license does not include module "${featureCode}"`);
    }
    if (!isAdmin) {
      for (const perm of perms) {
        if (!ctx.effectivePermissions.includes(perm)) {
          throw new ForbiddenException(`Access denied for BI tool ${toolName}: missing permission ${perm}`);
        }
      }
    }

    // Additional cross-permission check for customer/supplier outstanding
    if (toolName === 'get_party_outstanding') {
      const partyPerm = rawArgs.partyType === 'SUPPLIER' ? 'suppliers.read' : 'customers.read';
      if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.effectivePermissions.includes(partyPerm)) {
        throw new ForbiddenException(`Missing permission: ${partyPerm}`);
      }
    }
    if (toolName === 'compare_business_periods' && rawArgs.domain === 'sales_vs_purchase') {
      if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && !ctx.effectivePermissions.includes('purchase.read')) {
        throw new ForbiddenException('Missing permission: purchase.read');
      }
    }
  }

  async executeTool(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    toolName: string,
    rawArgs: Record<string, unknown>,
    userMessageForRange: string,
    explicitScope: {
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      branchHint?: string | null;
      warehouseHint?: string | null;
    }
  ): Promise<{
    result: BiToolResult;
    summary: VyaparAiToolExecutionSummary;
    scope: AuthorizedBiScope;
    range: ResolvedDateRange;
    calendar: TenantCalendarContext;
  }> {
    if (!BI_TOOL_NAMES.includes(toolName as BiToolName)) {
      throw new ForbiddenException(`Tool "${toolName}" is not in the read-only BI tool registry`);
    }
    const name = toolName as BiToolName;
    const validatedArgs = BI_TOOL_SCHEMAS[name].parse(rawArgs) as Record<string, unknown>;
    const started = Date.now();

    // Re-evaluate RBAC & commercial entitlements before executing any query
    await this.authorizeTool(client, ctx, name, validatedArgs);

    const calendar = await getTenantCalendarContext(client, ctx.tenantId);
    const scope = await resolveAuthorizedBiScope(client, ctx, {
      organizationId: explicitScope.organizationId,
      branchId: explicitScope.branchId,
      warehouseId: explicitScope.warehouseId,
      branchHint: (validatedArgs.branchHint as string | undefined) ?? explicitScope.branchHint,
      warehouseHint: (validatedArgs.warehouseHint as string | undefined) ?? explicitScope.warehouseHint
    });
    const range = resolveDateRangeFromText(
      userMessageForRange,
      calendar,
      (validatedArgs.from as string | undefined) ?? null,
      (validatedArgs.to as string | undefined) ?? (validatedArgs.asOf as string | undefined) ?? null
    );

    // Bounded query timeout (5 seconds max inside transaction)
    await client.query(`SET LOCAL statement_timeout = '5000ms'`);
    let result: BiToolResult;
    try {
      switch (name) {
        case 'get_sales_summary':
          result = await executeSalesSummaryTool(client, ctx, scope, range, calendar.currencyCode, {
            groupBy: validatedArgs.groupBy as 'none' | 'branch' | 'customer' | 'product' | 'day' | undefined,
            customerHint: validatedArgs.customerHint as string | undefined,
            productHint: validatedArgs.productHint as string | undefined,
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'get_purchase_summary':
          result = await executePurchaseSummaryTool(client, ctx, scope, range, calendar.currencyCode, {
            groupBy: validatedArgs.groupBy as 'none' | 'supplier' | 'branch' | undefined,
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'get_inventory_summary':
          result = await executeInventorySummaryTool(client, ctx, scope, calendar, this.inventoryOps, {
            focus: validatedArgs.focus as Parameters<typeof executeInventorySummaryTool>[5]['focus'],
            productHint: validatedArgs.productHint as string | undefined,
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'get_accounting_summary':
          result = await executeAccountingSummaryTool(client, ctx, scope, range, this.accounting, {
            focus: validatedArgs.focus as Parameters<typeof executeAccountingSummaryTool>[5]['focus']
          });
          break;
        case 'get_party_outstanding':
          result = await executePartyOutstandingTool(client, ctx, scope, range, this.accounting, {
            partyType: validatedArgs.partyType as 'CUSTOMER' | 'SUPPLIER',
            partyHint: validatedArgs.partyHint as string | undefined,
            overdueOnly: validatedArgs.overdueOnly as boolean | undefined,
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'get_distribution_performance':
          result = await executeDistributionPerformanceTool(client, ctx, scope, range, calendar.currencyCode, this.distReports, {
            focus: validatedArgs.focus as Parameters<typeof executeDistributionPerformanceTool>[6]['focus'],
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'lookup_business_record':
          result = await executeRecordLookupTool(client, ctx, scope, calendar.currencyCode, this.objectAdapter, {
            entityType: validatedArgs.entityType as Parameters<typeof executeRecordLookupTool>[5]['entityType'],
            query: String(validatedArgs.query),
            limit: validatedArgs.limit as number | undefined
          });
          break;
        case 'compare_business_periods':
          result = await executePeriodComparisonTool(
            client,
            ctx,
            scope,
            range,
            calendar.currencyCode,
            (validatedArgs.domain as 'sales' | 'purchase' | 'sales_vs_purchase' | undefined) ?? 'sales'
          );
          break;
      }
    } finally {
      await client.query(`SET LOCAL statement_timeout = DEFAULT`);
    }

    return {
      result,
      summary: {
        toolName: name,
        status: result.responseType === 'NO_DATA' ? 'NO_DATA' : 'SUCCESS',
        durationMs: Date.now() - started,
        rowCount: result.rowCount
      },
      scope,
      range,
      calendar
    };
  }
}
