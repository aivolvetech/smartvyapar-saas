import {
  BadRequestException,
  Body,
  ConflictException,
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
import { isValidSubscriptionTransition, type SubscriptionStatus } from '@sv/authorization';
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
    mobileAccess: z.boolean().default(false),
    isReadOnly: z.boolean().default(false)
  })
  .strict();

const updateLicenseTypeSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(400).optional(),
    allowedModules: z.array(z.string().min(1)).max(50).optional(),
    maxPermissions: z.number().int().min(1).max(2000).optional(),
    defaultValidityDays: z.number().int().min(1).max(3650).optional(),
    userCapacity: z.number().int().min(1).max(100000).optional(),
    apiAccess: z.boolean().optional(),
    desktopAccess: z.boolean().optional(),
    mobileAccess: z.boolean().optional(),
    isReadOnly: z.boolean().optional(),
    active: z.boolean().optional()
  })
  .strict();

const tenantLicenseAllocSchema = z
  .object({
    licenseTypeId: z.uuid(),
    allocatedSeats: z.number().int().min(0).max(100000),
    active: z.boolean().default(true)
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
    const identity = await this.authService.verifyPlatformRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<LicenseTypeDto>(
          `SELECT id, code, name, description, allowed_modules, max_permissions,
                  default_validity_days, user_capacity, api_access, desktop_access, mobile_access,
                  is_read_only, active
           FROM sv_control.license_type ORDER BY name`
        )
      ).rows;
    });
  }

  @Post('license-types')
  @ApiOperation({ summary: 'Create configurable license type' })
  async createLicenseType(@Req() req: Request, @Body() body: unknown): Promise<LicenseTypeDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const data = validateInput(createLicenseTypeSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      return (
        await client.query<LicenseTypeDto>(
          `INSERT INTO sv_control.license_type
             (code, name, description, allowed_modules, max_permissions, default_validity_days,
              user_capacity, api_access, desktop_access, mobile_access, is_read_only)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, code, name, description, allowed_modules, max_permissions,
                     default_validity_days, user_capacity, api_access, desktop_access, mobile_access,
                     is_read_only, active`,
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
            data.mobileAccess,
            data.isReadOnly
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('license-types/:typeId')
  @ApiOperation({ summary: 'Update or deactivate a configurable license type' })
  async updateLicenseType(
    @Req() req: Request,
    @Param('typeId') rawTypeId: string,
    @Body() body: unknown
  ): Promise<LicenseTypeDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const typeId = validateInput(uuidSchema, rawTypeId);
    const data = validateInput(updateLicenseTypeSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      const updated = (
        await client.query<LicenseTypeDto>(
          `UPDATE sv_control.license_type
           SET name = COALESCE($2, name),
               description = COALESCE($3, description),
               allowed_modules = COALESCE($4, allowed_modules),
               max_permissions = COALESCE($5, max_permissions),
               default_validity_days = COALESCE($6, default_validity_days),
               user_capacity = COALESCE($7, user_capacity),
               api_access = COALESCE($8, api_access),
               desktop_access = COALESCE($9, desktop_access),
               mobile_access = COALESCE($10, mobile_access),
               is_read_only = COALESCE($11, is_read_only),
               active = COALESCE($12, active)
           WHERE id = $1
           RETURNING id, code, name, description, allowed_modules, max_permissions,
                     default_validity_days, user_capacity, api_access, desktop_access, mobile_access,
                     is_read_only, active`,
          [
            typeId,
            data.name ?? null,
            data.description ?? null,
            data.allowedModules ?? null,
            data.maxPermissions ?? null,
            data.defaultValidityDays ?? null,
            data.userCapacity ?? null,
            data.apiAccess ?? null,
            data.desktopAccess ?? null,
            data.mobileAccess ?? null,
            data.isReadOnly ?? null,
            data.active ?? null
          ]
        )
      ).rows[0];
      if (!updated) {
        throw new BadRequestException('Unknown license type');
      }
      return updated;
    });
  }

  @Put('tenants/:id/license-allocations')
  @ApiOperation({ summary: 'Allocate purchased license types and per-type seat limits to a tenant' })
  async setTenantLicenseAllocation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(tenantLicenseAllocSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const lic = (
        await client.query<{ seats: number }>(
          `SELECT seats FROM sv_control.license WHERE tenant_id = $1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!lic) {
        throw new BadRequestException('Tenant license record not found');
      }

      const assignedOfType =
        (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM sv_control.license_assignment
             WHERE tenant_id = $1 AND license_type_id = $2 AND status = 'ACTIVE'`,
            [tenantId, data.licenseTypeId]
          )
        ).rows[0]?.n ?? 0;

      if (assignedOfType > data.allocatedSeats) {
        throw new ConflictException(
          `Currently assigned seats (${assignedOfType}) exceed requested allocation (${data.allocatedSeats})`
        );
      }

      await client.query(
        `INSERT INTO sv_control.tenant_license_allocation
           (tenant_id, license_type_id, allocated_seats, active, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (tenant_id, license_type_id)
         DO UPDATE SET allocated_seats = excluded.allocated_seats,
                       active = excluded.active,
                       updated_at = now()`,
        [tenantId, data.licenseTypeId, data.allocatedSeats, data.active]
      );
      return { ok: true };
    });
  }

  @Get('subscriptions')
  @ApiOperation({ summary: 'List tenant subscriptions' })
  async listSubscriptions(@Req() req: Request) {
    const identity = await this.authService.verifyPlatformRequest(req);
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
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(renewSubscriptionSchema, body);

    const endsMs = Date.parse(data.endsAt);
    if (!Number.isFinite(endsMs) || endsMs <= Date.now()) {
      throw new BadRequestException('Renewal expiration timestamp must be in the future');
    }

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const sub = (
        await client.query<{ id: string; status: SubscriptionStatus; plan_id: string }>(
          `SELECT id, status, plan_id FROM sv_control.subscription
           WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!sub) {
        throw new BadRequestException('No subscription found for tenant');
      }
      if (!isValidSubscriptionTransition(sub.status, 'ACTIVE')) {
        throw new BadRequestException(`Cannot renew subscription from terminal status ${sub.status}`);
      }

      await client.query(
        `UPDATE sv_control.subscription
         SET status = 'ACTIVE', ends_at = $2, grace_ends_at = NULL, updated_at = now()
         WHERE id = $1`,
        [sub.id, data.endsAt]
      );
      await client.query(
        `UPDATE sv_control.license SET status = 'ACTIVE', expires_at = $2 WHERE tenant_id = $1`,
        [tenantId, data.endsAt]
      );
      await client.query(
        `UPDATE sv_control.tenant
         SET status = 'ACTIVE', updated_at = now()
         WHERE id = $1 AND status IN ('TRIAL', 'EXPIRED')`,
        [tenantId]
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
  @ApiOperation({ summary: 'Upgrade or downgrade tenant subscription with capacity, feature & quota reconciliation' })
  async changePlan(
    @Req() req: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(changePlanSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const sub = (
        await client.query<{
          id: string;
          status: SubscriptionStatus;
          plan_id: string;
          prev_price: string;
        }>(
          `SELECT s.id, s.status, s.plan_id, sp.monthly_price_minor::text AS prev_price
           FROM sv_control.subscription s
           JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
           WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      const nextPlan = (
        await client.query<{
          id: string;
          code: string;
          monthly_price_minor: string;
          max_seats: number;
          max_organizations: number;
          max_branches: number;
          max_warehouses: number;
          max_custom_objects: number;
          max_custom_fields: number;
          max_automation_executions: number;
          storage_limit_mb: number;
        }>(
          `SELECT id, code, monthly_price_minor::text, max_seats, max_organizations,
                  max_branches, max_warehouses, max_custom_objects, max_custom_fields,
                  max_automation_executions, storage_limit_mb
           FROM sv_control.subscription_plan WHERE id = $1 AND active = true`,
          [data.planId]
        )
      ).rows[0];
      if (!sub || !nextPlan) {
        throw new BadRequestException('Unknown subscription or target plan');
      }
      if (sub.status === 'CANCELLED' || sub.status === 'SUSPENDED') {
        throw new BadRequestException(`Cannot change plan while subscription is ${sub.status}`);
      }

      const action =
        BigInt(nextPlan.monthly_price_minor) >= BigInt(sub.prev_price) ? 'UPGRADED' : 'DOWNGRADED';

      // Downgrade capacity & quota reconciliation (never silently revokes existing user licenses)
      const activeAssignedSeats =
        (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM sv_control.license_assignment
             WHERE tenant_id = $1 AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())`,
            [tenantId]
          )
        ).rows[0]?.n ?? 0;
      if (activeAssignedSeats > nextPlan.max_seats) {
        throw new ConflictException(
          `Incompatible downgrade: ${activeAssignedSeats} active licenses exceed plan max_seats (${nextPlan.max_seats}). Revoke excess seats explicitly first.`
        );
      }

      const usages = (
        await client.query<{ metric_code: string; used_count: string }>(
          `SELECT metric_code, used_count::text
           FROM sv_control.tenant_quota_usage
           WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows;
      const usageMap = new Map(usages.map((u) => [u.metric_code, Number(u.used_count)]));
      const limitChecks: Array<[string, number]> = [
        ['organizations', nextPlan.max_organizations],
        ['branches', nextPlan.max_branches],
        ['warehouses', nextPlan.max_warehouses],
        ['custom_objects', nextPlan.max_custom_objects],
        ['custom_fields', nextPlan.max_custom_fields],
        ['automation_executions', nextPlan.max_automation_executions],
        ['file_storage_mb', nextPlan.storage_limit_mb]
      ];
      for (const [metric, limit] of limitChecks) {
        const currentUsed = usageMap.get(metric) ?? 0;
        if (currentUsed > limit) {
          throw new ConflictException(
            `Incompatible downgrade: current ${metric} usage (${currentUsed}) exceeds target plan limit (${limit}). Reconcile resources first.`
          );
        }
      }

      await client.query(
        `UPDATE sv_control.subscription SET plan_id = $2, updated_at = now() WHERE id = $1`,
        [sub.id, nextPlan.id]
      );

      // Adjust purchased tenant seat ceiling cleanly within plan max_seats (without revoking active seats)
      const licUpdated = await client.query<{ seats: number; license_type_id: string | null }>(
        `UPDATE sv_control.license
         SET seats = LEAST(seats, $2)
         WHERE tenant_id = $1 AND seats > $2
         RETURNING seats, license_type_id`,
        [tenantId, nextPlan.max_seats]
      );
      if (licUpdated.rowCount) {
        await client.query(
          `UPDATE sv_control.tenant_license_allocation
           SET allocated_seats = LEAST(allocated_seats, $2), updated_at = now()
           WHERE tenant_id = $1 AND allocated_seats > $2`,
          [tenantId, nextPlan.max_seats]
        );
        await client.query(
          `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
           VALUES ($1, NULL, $2, 'RECONCILED', $3, $4)`,
          [
            tenantId,
            licUpdated.rows[0]?.license_type_id ?? null,
            identity.id,
            `Plan changed (${action}): seat limit reconciled to <= ${nextPlan.max_seats}`
          ]
        );
      }

      // Reconcile quota limits against the new plan
      const effectiveSeatLimit =
        (
          await client.query<{ seats: number }>(
            `SELECT seats FROM sv_control.license WHERE tenant_id = $1`,
            [tenantId]
          )
        ).rows[0]?.seats ?? nextPlan.max_seats;

      for (const [metric, newLimit] of [
        ['active_users', Math.min(effectiveSeatLimit, nextPlan.max_seats)],
        ['organizations', nextPlan.max_organizations],
        ['branches', nextPlan.max_branches],
        ['warehouses', nextPlan.max_warehouses],
        ['custom_objects', nextPlan.max_custom_objects],
        ['custom_fields', nextPlan.max_custom_fields],
        ['automation_executions', nextPlan.max_automation_executions],
        ['file_storage_mb', nextPlan.storage_limit_mb]
      ] as Array<[string, number]>) {
        await client.query(
          `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
           VALUES ($1, $2, 0, $3)
           ON CONFLICT (tenant_id, metric_code)
           DO UPDATE SET limit_value = excluded.limit_value, updated_at = now()`,
          [tenantId, metric, newLimit]
        );
      }

      // Reconcile commercial features defined on the target plan
      const planFeatures = (
        await client.query<{ feature_code: string; enabled: boolean }>(
          `SELECT feature_code, enabled FROM sv_control.plan_feature WHERE plan_id = $1`,
          [nextPlan.id]
        )
      ).rows;
      if (planFeatures.length > 0) {
        const enabledOnPlan = planFeatures.filter((f) => f.enabled).map((f) => f.feature_code);
        for (const fc of enabledOnPlan) {
          await client.query(
            `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled, updated_at)
             VALUES ($1, $2, true, now())
             ON CONFLICT (tenant_id, feature_code)
             DO UPDATE SET enabled = true, updated_at = now()`,
            [tenantId, fc]
          );
        }
        if (action === 'DOWNGRADED' && nextPlan.code !== 'custom') {
          await client.query(
            `UPDATE sv_control.entitlement
             SET enabled = false, updated_at = now()
             WHERE tenant_id = $1
               AND enabled = true
               AND NOT (feature_code = ANY($2::text[]))`,
            [tenantId, enabledOnPlan]
          );
        }
      }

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
  @ApiOperation({ summary: 'Transition subscription status (validated lifecycle + immediate access reconciliation)' })
  async updateSubscriptionStatus(
    @Req() req: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawTenantId);
    const data = validateInput(subStatusSchema, body);

    if (data.status === 'GRACE_PERIOD') {
      const graceMs = data.graceEndsAt ? Date.parse(data.graceEndsAt) : NaN;
      if (!Number.isFinite(graceMs) || graceMs <= Date.now()) {
        throw new BadRequestException('Future graceEndsAt timestamp is required for GRACE_PERIOD');
      }
    }

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const sub = (
        await client.query<{ id: string; status: SubscriptionStatus; plan_id: string }>(
          `SELECT id, status, plan_id FROM sv_control.subscription
           WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!sub) {
        throw new BadRequestException('No subscription found');
      }
      if (!isValidSubscriptionTransition(sub.status, data.status)) {
        throw new BadRequestException(
          `Invalid subscription transition from ${sub.status} to ${data.status}`
        );
      }

      await client.query(
        `UPDATE sv_control.subscription
         SET status = $2,
             grace_ends_at = CASE WHEN $2 = 'GRACE_PERIOD' THEN $3::timestamptz ELSE grace_ends_at END,
             cancelled_at = CASE WHEN $2 = 'CANCELLED' THEN now() ELSE cancelled_at END,
             updated_at = now()
         WHERE id = $1`,
        [sub.id, data.status, data.graceEndsAt ?? null]
      );

      if (data.status === 'SUSPENDED' || data.status === 'CANCELLED') {
        await client.query(`UPDATE sv_control.license SET status = 'SUSPENDED' WHERE tenant_id = $1`, [
          tenantId
        ]);
        await client.query(
          `UPDATE sv_control.tenant SET status = 'SUSPENDED', updated_at = now()
           WHERE id = $1 AND status <> 'ARCHIVED'`,
          [tenantId]
        );
      } else if (data.status === 'EXPIRED') {
        await client.query(
          `UPDATE sv_control.tenant SET status = 'EXPIRED', updated_at = now()
           WHERE id = $1 AND status NOT IN ('SUSPENDED', 'ARCHIVED')`,
          [tenantId]
        );
      } else if (data.status === 'ACTIVE') {
        await client.query(`UPDATE sv_control.license SET status = 'ACTIVE' WHERE tenant_id = $1`, [
          tenantId
        ]);
        await client.query(
          `UPDATE sv_control.tenant SET status = 'ACTIVE', updated_at = now()
           WHERE id = $1 AND status <> 'ARCHIVED'`,
          [tenantId]
        );
      }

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
    const identity = await this.authService.verifyPlatformRequest(req);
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
    const identity = await this.authService.verifyPlatformRequest(req);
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
    const identity = await this.authService.verifyPlatformRequest(req);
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
    const identity = await this.authService.verifyPlatformRequest(req);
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
    const identity = await this.authService.verifyPlatformRequest(req);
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
