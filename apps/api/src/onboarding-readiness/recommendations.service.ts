import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { VyaparAiRecommendationDto } from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { addDaysIso, getTenantCalendarContext } from './bi-date-scope.helper.js';
import { OnboardingReadinessService } from './onboarding-readiness.service.js';

@Injectable()
export class RecommendationsService {
  constructor(private readonly readiness: OnboardingReadinessService) {}

  async generate(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    organizationId?: string | null,
    warehouseId?: string | null
  ): Promise<VyaparAiRecommendationDto[]> {
    const items: VyaparAiRecommendationDto[] = [];
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const hasPerm = (p: string) => isAdmin || ctx.effectivePermissions.includes(p);
    const calendar = await getTenantCalendarContext(client, ctx.tenantId);

    // 1. Setup & Onboarding gaps
    const readinessReport = await this.readiness.evaluateReadiness(client, ctx, organizationId ?? null);
    if (!readinessReport.overallReady) {
      const missingCount = readinessReport.checks.filter((c) => c.status === 'MISSING').length;
      items.push({
        key: 'setup_incomplete',
        category: 'SETUP',
        severity: 'HIGH',
        title: `Business Go-Live Readiness at ${readinessReport.completionPercent}%`,
        evidence: `${missingCount} onboarding requirement(s) remain incomplete.`,
        route: 'setup-onboarding',
        suggestedPrompt: 'Diagnose why business setup is incomplete'
      });
    }

    // 2. Inventory: low stock & expiring batches
    if (hasPerm('inventory.read')) {
      const invRes = (
        await client.query<{ low_cnt: number; exp_cnt: number }>(
          `WITH bal AS (
             SELECT p.id, p.min_stock_level, coalesce(sum(ib.sellable_qty), 0) AS qty
             FROM sv_data.product p
             LEFT JOIN sv_data.inventory_balance ib ON ib.tenant_id = p.tenant_id AND ib.product_id = p.id
               AND ($2::boolean OR (ib.organization_id = ANY($3::uuid[]) AND ib.branch_id = ANY($4::uuid[]) AND ib.warehouse_id = ANY($5::uuid[])))
               AND ($6::uuid IS NULL OR ib.warehouse_id = $6)
             WHERE p.tenant_id = $1 AND p.archived = false AND p.active = true AND p.product_type = 'GOODS'
             GROUP BY p.id, p.min_stock_level
           )
           SELECT
             (SELECT count(*)::int FROM bal WHERE min_stock_level > 0 AND qty <= min_stock_level) AS low_cnt,
             (SELECT count(DISTINCT b.id)::int
              FROM sv_data.stock_batch b
              JOIN sv_data.inventory_balance ib ON ib.tenant_id = b.tenant_id AND ib.batch_id = b.id
              WHERE b.tenant_id = $1 AND b.expiry_date IS NOT NULL AND b.expiry_date <= $7::date AND ib.sellable_qty > 0
                AND ($2::boolean OR (ib.organization_id = ANY($3::uuid[]) AND ib.branch_id = ANY($4::uuid[]) AND ib.warehouse_id = ANY($5::uuid[])))
                AND ($6::uuid IS NULL OR ib.warehouse_id = $6)) AS exp_cnt`,
          [
            ctx.tenantId,
            isAdmin,
            ctx.allowedOrganizations,
            ctx.allowedBranches,
            ctx.allowedWarehouses,
            warehouseId ?? null,
            addDaysIso(calendar.todayIso, 30)
          ]
        )
      ).rows[0];
      if ((invRes?.low_cnt ?? 0) > 0) {
        items.push({
          key: 'low_stock_alert',
          category: 'INVENTORY',
          severity: 'WARNING',
          title: `${invRes!.low_cnt} product(s) at or below minimum stock level`,
          evidence: `Authorized inventory count shows ${invRes!.low_cnt} active product(s) needing replenishment review.`,
          route: 'stock-overview',
          suggestedPrompt: 'Show current low-stock inventory'
        });
      }
      if ((invRes?.exp_cnt ?? 0) > 0) {
        items.push({
          key: 'expiring_batches_alert',
          category: 'INVENTORY',
          severity: 'HIGH',
          title: `${invRes!.exp_cnt} batch(es) expiring within 30 days`,
          evidence: `FEFO stock monitor detected ${invRes!.exp_cnt} active batch(es) expiring on or before ${addDaysIso(calendar.todayIso, 30)}.`,
          route: 'stock-overview',
          suggestedPrompt: 'Show expiring batches'
        });
      }
    }

    // 3. Overdue Receivables & Payables
    if (hasPerm('accounting.read') || hasPerm('sales.read')) {
      const arCount = (
        await client.query<{ cnt: number; amt: string }>(
          `SELECT count(*)::int AS cnt, coalesce(sum(original_amount - allocated_amount), 0)::text AS amt
           FROM sv_data.accounting_open_item
           WHERE tenant_id = $1 AND party_type = 'CUSTOMER' AND status IN ('OPEN', 'PARTIALLY_ALLOCATED')
             AND due_date IS NOT NULL AND due_date < $2::date
             AND ($3::uuid IS NULL OR organization_id = $3)`,
          [ctx.tenantId, calendar.todayIso, organizationId ?? null]
        )
      ).rows[0];
      if ((arCount?.cnt ?? 0) > 0) {
        items.push({
          key: 'overdue_receivables',
          category: 'RECEIVABLES',
          severity: 'HIGH',
          title: `${arCount!.cnt} overdue customer receivable(s)`,
          evidence: `Total overdue receivables: ${calendar.currencyCode} ${Number(arCount!.amt).toFixed(2)}.`,
          route: 'accounting-dashboard',
          suggestedPrompt: 'Show customer outstanding receivables'
        });
      }
    }

    if (hasPerm('accounting.read') || hasPerm('purchase.read')) {
      const apCount = (
        await client.query<{ cnt: number; amt: string }>(
          `SELECT count(*)::int AS cnt, coalesce(sum(original_amount - allocated_amount), 0)::text AS amt
           FROM sv_data.accounting_open_item
           WHERE tenant_id = $1 AND party_type = 'SUPPLIER' AND status IN ('OPEN', 'PARTIALLY_ALLOCATED')
             AND due_date IS NOT NULL AND due_date < $2::date
             AND ($3::uuid IS NULL OR organization_id = $3)`,
          [ctx.tenantId, calendar.todayIso, organizationId ?? null]
        )
      ).rows[0];
      if ((apCount?.cnt ?? 0) > 0) {
        items.push({
          key: 'overdue_payables',
          category: 'PAYABLES',
          severity: 'WARNING',
          title: `${apCount!.cnt} overdue supplier payable(s)`,
          evidence: `Total overdue supplier dues: ${calendar.currencyCode} ${Number(apCount!.amt).toFixed(2)}.`,
          route: 'accounting-dashboard',
          suggestedPrompt: 'Show supplier payables'
        });
      }
    }

    // 4. Pending approvals & unfulfilled orders
    const [pendingAppr, openSales, failedImport] = await Promise.all([
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.approval_request WHERE tenant_id = $1 AND status = 'PENDING'`,
        [ctx.tenantId]
      ),
      hasPerm('sales.read')
        ? client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM sv_data.sales_document
             WHERE tenant_id = $1 AND kind = 'ORDER' AND status IN ('APPROVED', 'CONFIRMED', 'PARTIALLY_FULFILLED')`,
            [ctx.tenantId]
          )
        : Promise.resolve({ rows: [{ cnt: 0 }] }),
      hasPerm('import.history.read')
        ? client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM sv_data.import_job
             WHERE tenant_id = $1 AND (status = 'FAILED' OR error_count > 0)`,
            [ctx.tenantId]
          )
        : Promise.resolve({ rows: [{ cnt: 0 }] })
    ]);

    if ((pendingAppr.rows[0]?.cnt ?? 0) > 0) {
      items.push({
        key: 'pending_approvals',
        category: 'APPROVALS',
        severity: 'WARNING',
        title: `${pendingAppr.rows[0]!.cnt} pending approval request(s)`,
        evidence: 'Pending approvals block draft documents from final posting.',
        route: 'setup-approvals',
        suggestedPrompt: 'Diagnose pending approvals blocking posting'
      });
    }

    if ((openSales.rows[0]?.cnt ?? 0) > 0) {
      items.push({
        key: 'unfulfilled_sales_orders',
        category: 'ORDERS',
        severity: 'INFO',
        title: `${openSales.rows[0]!.cnt} approved sales order(s) awaiting fulfilment`,
        evidence: 'Approved orders remain open for delivery or billing.',
        route: 'sales-orders',
        suggestedPrompt: 'Show this month sales summary'
      });
    }

    if ((failedImport.rows[0]?.cnt ?? 0) > 0) {
      items.push({
        key: 'failed_imports',
        category: 'IMPORTS',
        severity: 'WARNING',
        title: `${failedImport.rows[0]!.cnt} Smart Import job(s) recorded row errors`,
        evidence: 'Download rejected rows and fix missing master references before re-importing.',
        route: 'setup-onboarding',
        suggestedPrompt: 'Diagnose why my import failed'
      });
    }

    return items;
  }
}
