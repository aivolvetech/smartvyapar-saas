import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  LicenseHistoryDto,
  LicenseTypeDto,
  TenantQuotaDto,
  UpgradeRequestDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { verifyPlatformOperator } from '../platform/platform-guard.helper.js';

const createLicenseTypeSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).optional(),
    allowedModules: z.array(z.string().min(1)).max(50),
    maxPermissions: z.number().int().min(1).max(2000).default(100),
    defaultValidityDays: z.number().int().min(1).max(3650).default(365),
    userCapacity: z.number().int().min(1).max(100000).default(100),
    apiAccess: z.boolean().default(false),
    desktopAccess: z.boolean().default(false),
    mobileAccess: z.boolean().default(false)
  })
  .strict();

const renewSubscriptionSchema = z
  .object({
    endsAt: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(5).max(300)
  })
  .strict();

const changePlanSchema = z
  .object({
    planId: z.uuid(),
    reason: z.string().trim().min(5).max(300)
  })
  .strict();

const subStatusSchema = z
  .object({
    status: z.enum([
      'TRIAL',
      'ACTIVE',
      'GRACE_PERIOD',
      'PAST_DUE',
      'SUSPENDED',
      'EXPIRED',
      'CANCELLED'
    ]),
    graceEndsAt: z.iso.datetime({ offset: true }).optional(),
    reason: z.string().trim().min(5).max(300)
  })
  .strict();

const quotaUpdateSchema = z
  .object({
    metricCode: z.enum([
      'active_users',
      'organizations',
      'branches',
      'warehouses',
      'custom_objects',
      'custom_fields',
      'api_requests',
      'file_storage_mb',
      'automation_executions'
    ]),
    limitValue: z.number().int().min(0).max(1_000_000_000)
  })
  .strict();

const reviewUpgradeSchema = z
  .object({
    status: z.enum(['APPROVED', 'REJECTED'])
  })
  .strict();

@ApiTags('Platform Licensing & Subscriptions')
@ApiBearerAuth()
@Controller('v1/platform')
export class PlatformLicensingController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('license-types')
  @ApiOperation({ summary: 'List configurable license types' })
  async listLicenseTypes(@Req() req: Request): Promise<LicenseTypeDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<LicenseTypeDto>(
          `SELECT id, code, name, description, allowed_modules, max_permissions,
                  default_validity_days, user_capacity, api_access, desktop_access, mobile_access, active
           FROM sv_control.license_type ORDER BY name`
        )
      ).rows;
    });
  }

  @Post('license-types')
  @ApiOperation({ summary: 'Create configurable license type' })
  async createLicenseType(@Req() req: Request, @Body() body: unknown): Promise<LicenseTypeDto> {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(createLicenseTypeSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      return (
        await client.query<LicenseTypeDto>(
          `INSERT INTO sv_control.license_type
             (code, name, description, allowed_modules, max_permissions, default_validity_days,
              user_capacity, api_access, desktop_access, mobile_access)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, code, name, description, allowed_modules, max_permissions,
                     default_validity_days, user_capacity, api_access, desktop_access, mobile_access, active`,
          [
            data.code,
            data.name,
            data.description ?? '',
            data.allowedModules,
            data.maxPermissions,
            data.defaultValidityDays,
            data.userCapacity,
            data.apiAccess,
            data.desktopAccess,
            data.mobileAccess
          ]
        )
      ).rows[0]!;
    });
  }

  @Get('subscriptions')
  @ApiOperation({ summary: 'List tenant subscriptions' })
  async listSubscriptions(@Req() req: Request) {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query(
          `SELECT s.id, s.tenant_id, t.name AS tenant_name, sp.name AS plan_name,
                  s.status, s.billing_cycle, s.starts_at, s.ends_at, s.grace_ends_at
           FROM sv_control.subscription s
           JOIN sv_control.tenant t ON t.id = s.tenant_id
           JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
           ORDER BY s.ends_at ASC
           LIMIT 200`
        )
      ).rows;
    });
  }

  @Post('subscriptions/:tenantId/renew')
  @ApiOperation({ summary: 'Renew tenant subscription and extend license expiry' })
  async renewSubscription(
    @Req() req: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(renewSubscriptionSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      const sub = (
        await client.query<{ id: string; status: string; plan_id: string }>(
          `SELECT id, status, plan_id FROM sv_control.subscription
           WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!sub) {
        throw new BadRequestException('No subscription found for tenant');
      }

      await client.query(
        `UPDATE sv_control.subscription
         SET status = 'ACTIVE', ends_at = $2, updated_at = now()
         WHERE id = $1`,
        [sub.id, data.endsAt]
      );
      await client.query(
        `UPDATE sv_control.license SET status = 'ACTIVE', expires_at = $2 WHERE tenant_id = $1`,
        [tenantId, data.endsAt]
      );
      await client.query(
        `INSERT INTO sv_control.subscription_history
           (tenant_id, subscription_id, action, previous_plan_id, new_plan_id, previous_status, new_status, actor, reason)
         VALUES ($1, $2, 'RENEWED', $3, $3, $4, 'ACTIVE', $5, $6)`,
        [tenantId, sub.id, sub.plan_id, sub.status, identity.id, data.reason]
      );
      return { ok: true };
    });
  }

  @Post('subscriptions/:tenantId/change-plan')
  @ApiOperation({ summary: 'Upgrade or downgrade tenant subscription plan' })
  async changePlan(
    @Req() req: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(changePlanSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      const sub = (
        await client.query<{ id: string; status: string; plan_id: string; prev_price: string }>(
          `SELECT s.id, s.status, s.plan_id, sp.monthly_price_minor::text AS prev_price
           FROM sv_control.subscription s
           JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
           WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      const nextPlan = (
        await client.query<{ id: string; monthly_price_minor: string; max_seats: number }>(
          `SELECT id, monthly_price_minor::text, max_seats FROM sv_control.subscription_plan WHERE id = $1 AND active = true`,
          [data.planId]
        )
      ).rows[0];
      if (!sub || !nextPlan) {
        throw new BadRequestException('Unknown subscription or target plan');
      }

      const action =
        BigInt(nextPlan.monthly_price_minor) >= BigInt(sub.prev_price) ? 'UPGRADED' : 'DOWNGRADED';

      await client.query(
        `UPDATE sv_control.subscription SET plan_id = $2, updated_at = now() WHERE id = $1`,
        [sub.id, nextPlan.id]
      );
      await client.query(
        `INSERT INTO sv_control.subscription_history
           (tenant_id, subscription_id, action, previous_plan_id, new_plan_id, previous_status, new_status, actor, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)`,
        [tenantId, sub.id, action, sub.plan_id, nextPlan.id, sub.status, identity.id, data.reason]
      );
      return { ok: true };
    });
  }

  @Patch('subscriptions/:tenantId/status')
  @ApiOperation({ summary: 'Transition subscription status (grace period, suspend, cancel, expire)' })
  async updateSubscriptionStatus(
    @Req() req: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(subStatusSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      const sub = (
        await client.query<{ id: string; status: string; plan_id: string }>(
          `SELECT id, status, plan_id FROM sv_control.subscription
           WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!sub) {
        throw new BadRequestException('No subscription found');
      }

      await client.query(
        `UPDATE sv_control.subscription
         SET status = $2,
             grace_ends_at = COALESCE($3, grace_ends_at),
             cancelled_at = CASE WHEN $2 = 'CANCELLED' THEN now() ELSE cancelled_at END,
             updated_at = now()
         WHERE id = $1`,
        [sub.id, data.status, data.graceEndsAt ?? null]
      );

      const actionMap: Record<string, string> = {
        SUSPENDED: 'SUSPENDED',
        CANCELLED: 'CANCELLED',
        EXPIRED: 'EXPIRED',
        GRACE_PERIOD: 'GRACE_ENTERED'
      };
      const histAction = actionMap[data.status] ?? 'RENEWED';
      await client.query(
        `INSERT INTO sv_control.subscription_history
           (tenant_id, subscription_id, action, previous_plan_id, new_plan_id, previous_status, new_status, actor, reason)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8)`,
        [tenantId, sub.id, histAction, sub.plan_id, sub.status, data.status, identity.id, data.reason]
      );
      return { ok: true };
    });
  }

  @Get('tenants/:id/license-history')
  @ApiOperation({ summary: 'View tenant license assignment and capacity history' })
  async listLicenseHistory(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<LicenseHistoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<LicenseHistoryDto>(
          `SELECT id, tenant_id, user_id, license_type_id, action, actor, reason, created_at
           FROM sv_control.license_history WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Get('tenants/:id/quotas')
  @ApiOperation({ summary: 'List tenant usage quotas' })
  async listQuotas(@Req() req: Request, @Param('id') rawId: string): Promise<TenantQuotaDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<TenantQuotaDto>(
          `SELECT tenant_id, metric_code, used_count::text, limit_value::text, updated_at
           FROM sv_control.tenant_quota_usage WHERE tenant_id = $1 ORDER BY metric_code`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Put('tenants/:id/quotas')
  @ApiOperation({ summary: 'Configure tenant quota limit' })
  async setQuota(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(quotaUpdateSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query(
        `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
         VALUES ($1, $2, 0, $3)
         ON CONFLICT (tenant_id, metric_code)
         DO UPDATE SET limit_value = excluded.limit_value, updated_at = now()`,
        [tenantId, data.metricCode, data.limitValue]
      );
      return { ok: true };
    });
  }

  @Get('upgrade-requests')
  @ApiOperation({ summary: 'List client-submitted upgrade requests' })
  async listUpgradeRequests(@Req() req: Request): Promise<UpgradeRequestDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<UpgradeRequestDto>(
          `SELECT id, tenant_id, requested_by, target_plan_id, requested_seats, notes, status, created_at
           FROM sv_control.upgrade_request ORDER BY created_at DESC LIMIT 100`
        )
      ).rows;
    });
  }

  @Patch('upgrade-requests/:reqId')
  @ApiOperation({ summary: 'Approve or reject a client upgrade request' })
  async reviewUpgradeRequest(
    @Req() req: Request,
    @Param('reqId') rawReqId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const reqId = validateInput(uuidSchema, rawReqId);
    const data = validateInput(reviewUpgradeSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query(
        `UPDATE sv_control.upgrade_request
         SET status = $2, reviewed_by = $3, updated_at = now()
         WHERE id = $1`,
        [reqId, data.status, identity.id]
      );
      return { ok: true };
    });
  }
}
