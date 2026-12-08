import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  LicenseTypeDto,
  TenantQuotaDto,
  TenantSubscriptionOverviewDto,
  UpgradeRequestDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const assignLicenseSchema = z
  .object({
    userId: z.uuid(),
    licenseTypeId: z.uuid().optional(),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
    reason: z.string().trim().max(300).optional()
  })
  .strict();

const revokeLicenseSchema = z
  .object({
    userId: z.uuid(),
    reason: z.string().trim().max(300).optional()
  })
  .strict();

const transferLicenseSchema = z
  .object({
    fromUserId: z.uuid(),
    toUserId: z.uuid(),
    reason: z.string().trim().max(300).optional()
  })
  .strict();

const upgradeRequestSchema = z
  .object({
    targetPlanId: z.uuid(),
    requestedSeats: z.number().int().min(1).max(100000),
    notes: z.string().trim().max(500).optional()
  })
  .strict();

@ApiTags('Tenant Licensing & Subscription')
@ApiBearerAuth()
@Controller('v1/tenants/:id')
export class TenantLicensingController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('subscription')
  @ApiOperation({ summary: 'Get tenant subscription, license capacity, enabled modules, quotas, and upgrade requests' })
  async getSubscriptionOverview(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<TenantSubscriptionOverviewDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });

      const subscription =
        (
          await client.query<NonNullable<TenantSubscriptionOverviewDto['subscription']>>(
            `SELECT s.id, s.plan_id, sp.name AS plan_name, s.status, s.billing_cycle,
                    s.starts_at, s.ends_at, s.grace_ends_at
             FROM sv_control.subscription s
             JOIN sv_control.subscription_plan sp ON sp.id = s.plan_id
             WHERE s.tenant_id = $1
             ORDER BY s.created_at DESC LIMIT 1`,
            [tenantId]
          )
        ).rows[0] ?? null;

      const licRow = (
        await client.query<{
          status: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';
          seats: number;
          expires_at: string;
          assigned: number;
        }>(
          `SELECT l.status, l.seats, l.expires_at,
                  (SELECT count(*)::int FROM sv_control.license_assignment la WHERE la.tenant_id = $1 AND la.status = 'ACTIVE' AND la.expires_at > now()) AS assigned
           FROM sv_control.license l WHERE l.tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];

      const licenseTypes = (
        await client.query<LicenseTypeDto>(
          `SELECT lt.id, lt.code, lt.name, lt.description, lt.allowed_modules, lt.max_permissions,
                  lt.default_validity_days, LEAST(lt.user_capacity, tla.allocated_seats) AS user_capacity,
                  lt.api_access, lt.desktop_access, lt.mobile_access, lt.is_read_only, lt.active
           FROM sv_control.license_type lt
           JOIN sv_control.tenant_license_allocation tla
             ON tla.license_type_id = lt.id AND tla.tenant_id = $1
           WHERE lt.active = true AND tla.active = true AND tla.allocated_seats > 0
           ORDER BY lt.name`,
          [tenantId]
        )
      ).rows;

      const enabledFeatures = (
        await client.query<{ feature_code: string }>(
          `SELECT feature_code FROM sv_control.entitlement WHERE tenant_id = $1 AND enabled = true`,
          [tenantId]
        )
      ).rows.map((r) => r.feature_code);

      const quotas = (
        await client.query<TenantQuotaDto>(
          `SELECT tenant_id, metric_code, used_count::text, limit_value::text, updated_at
           FROM sv_control.tenant_quota_usage WHERE tenant_id = $1 ORDER BY metric_code`,
          [tenantId]
        )
      ).rows;

      const upgradeRequests = (
        await client.query<UpgradeRequestDto>(
          `SELECT id, tenant_id, requested_by, target_plan_id, requested_seats, notes, status, created_at
           FROM sv_control.upgrade_request WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [tenantId]
        )
      ).rows;

      return {
        subscription,
        license: licRow
          ? {
              status: licRow.status,
              seats: licRow.seats,
              assigned: licRow.assigned,
              available: Math.max(0, licRow.seats - licRow.assigned),
              expires_at: licRow.expires_at
            }
          : null,
        licenseTypes,
        enabledFeatures,
        quotas,
        upgradeRequests
      };
    });
  }

  @Post('licenses/assign')
  @ApiOperation({ summary: 'Atomically assign an available license seat to a tenant user (requires admin MFA)' })
  async assignLicense(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(assignLicenseSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.licensing',
        declaredChannel: extractDeclaredChannel(req)
      });
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const targetMember = (
        await client.query<{ active: boolean; user_active: boolean }>(
          `SELECT m.active, sv_auth.is_user_active($2) AS user_active
           FROM sv_control.membership m
           WHERE m.tenant_id = $1 AND m.user_id = $2`,
          [tenantId, data.userId]
        )
      ).rows[0];
      if (!targetMember || !targetMember.active || !targetMember.user_active) {
        throw new BadRequestException('Target user must be an active member of this tenant');
      }

      const cap = (
        await client.query<{
          seats: number;
          expires_at: string;
          default_license_type_id: string | null;
          assigned: number;
        }>(
          `SELECT l.seats, l.expires_at, l.license_type_id AS default_license_type_id,
                  (SELECT count(*)::int FROM sv_control.license_assignment la
                   WHERE la.tenant_id = $1 AND la.status = 'ACTIVE' AND (la.expires_at IS NULL OR la.expires_at > now())) AS assigned
           FROM sv_control.license l
           WHERE l.tenant_id = $1 AND l.status = 'ACTIVE' AND l.expires_at > now()`,
          [tenantId]
        )
      ).rows[0];

      if (!cap || cap.assigned >= cap.seats) {
        throw new ConflictException('Purchased license capacity exhausted');
      }

      const resolvedLicenseTypeId = data.licenseTypeId ?? cap.default_license_type_id;
      if (!resolvedLicenseTypeId) {
        throw new BadRequestException('License type is required');
      }

      const ltRow = (
        await client.query<{
          id: string;
          active: boolean;
          default_validity_days: number;
          user_capacity: number;
          allocated_seats: number | null;
          allocation_active: boolean | null;
          type_assigned: number;
        }>(
          `SELECT lt.id, lt.active, lt.default_validity_days, lt.user_capacity,
                  tla.allocated_seats, tla.active AS allocation_active,
                  (SELECT count(*)::int FROM sv_control.license_assignment la
                   WHERE la.tenant_id = $1 AND la.license_type_id = lt.id AND la.status = 'ACTIVE'
                     AND (la.expires_at IS NULL OR la.expires_at > now())) AS type_assigned
           FROM sv_control.license_type lt
           LEFT JOIN sv_control.tenant_license_allocation tla
             ON tla.tenant_id = $1 AND tla.license_type_id = lt.id
           WHERE lt.id = $2`,
          [tenantId, resolvedLicenseTypeId]
        )
      ).rows[0];

      if (!ltRow || !ltRow.active) {
        throw new BadRequestException('Requested license type does not exist or is inactive');
      }
      if (ltRow.allocated_seats === null || !ltRow.allocation_active || ltRow.allocated_seats < 1) {
        throw new ForbiddenException('Tenant is not allocated the requested license type');
      }
      if (ltRow.type_assigned >= ltRow.allocated_seats || ltRow.type_assigned >= ltRow.user_capacity) {
        throw new ConflictException('License type seat capacity exhausted');
      }

      const existing = await client.query(
        `SELECT 1 FROM sv_control.license_assignment
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [tenantId, data.userId]
      );
      if (existing.rowCount) {
        throw new ConflictException('User already holds an active license');
      }

      const tenantLicenseExpiryMs = Date.parse(cap.expires_at);
      const defaultExpiryMs = Math.min(
        tenantLicenseExpiryMs,
        Date.now() + ltRow.default_validity_days * 86_400_000
      );
      const resolvedExpiryMs = data.expiresAt ? Date.parse(data.expiresAt) : defaultExpiryMs;
      if (!Number.isFinite(resolvedExpiryMs) || resolvedExpiryMs <= Date.now()) {
        throw new BadRequestException('License expiration must be in the future');
      }
      if (resolvedExpiryMs > tenantLicenseExpiryMs) {
        throw new BadRequestException('User license expiration cannot exceed tenant license expiration');
      }
      const resolvedExpiresAt = new Date(resolvedExpiryMs).toISOString();

      await assertAndConsumeQuota(client, tenantId, 'active_users', 1);

      await client.query(
        `INSERT INTO sv_control.license_assignment
           (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
         VALUES ($1, $2, 'ACTIVE', $3, $4, $5)`,
        [tenantId, data.userId, resolvedLicenseTypeId, resolvedExpiresAt, identity.id]
      );

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'ASSIGNED', $4, $5)`,
        [tenantId, data.userId, resolvedLicenseTypeId, identity.id, data.reason ?? '']
      );

      return { ok: true };
    });
  }

  @Post('licenses/revoke')
  @ApiOperation({ summary: 'Revoke a user license seat (requires admin MFA)' })
  async revokeLicense(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(revokeLicenseSchema, body);

    if (data.userId === identity.id) {
      throw new BadRequestException('Administrators cannot revoke their own active license');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.licensing',
        declaredChannel: extractDeclaredChannel(req)
      });
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const revoked = await client.query<{ license_type_id: string | null }>(
        `UPDATE sv_control.license_assignment
         SET status = 'REVOKED', revoked_at = now()
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         RETURNING license_type_id`,
        [tenantId, data.userId]
      );
      if (!revoked.rowCount) {
        throw new BadRequestException('No active license found for user');
      }

      await assertAndConsumeQuota(client, tenantId, 'active_users', -1);

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'REVOKED', $4, $5)`,
        [tenantId, data.userId, revoked.rows[0]?.license_type_id ?? null, identity.id, data.reason ?? '']
      );

      return { ok: true };
    });
  }

  @Post('licenses/transfer')
  @ApiOperation({ summary: 'Atomically transfer a license seat from one user to another within the same tenant' })
  async transferLicense(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(transferLicenseSchema, body);

    if (data.fromUserId === data.toUserId || data.fromUserId === identity.id) {
      throw new BadRequestException('Invalid transfer source/destination user');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.licensing',
        declaredChannel: extractDeclaredChannel(req)
      });
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const targetMember = (
        await client.query<{ active: boolean; user_active: boolean }>(
          `SELECT m.active, sv_auth.is_user_active($2) AS user_active
           FROM sv_control.membership m
           WHERE m.tenant_id = $1 AND m.user_id = $2`,
          [tenantId, data.toUserId]
        )
      ).rows[0];
      if (!targetMember || !targetMember.active || !targetMember.user_active) {
        throw new ForbiddenException('Destination user must hold an active membership in this tenant');
      }

      const targetAlreadyLicensed = await client.query(
        `SELECT 1 FROM sv_control.license_assignment
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [tenantId, data.toUserId]
      );
      if (targetAlreadyLicensed.rowCount) {
        throw new ConflictException('Destination user already holds an active license');
      }

      const revoked = await client.query<{ license_type_id: string | null; expires_at: string | null }>(
        `UPDATE sv_control.license_assignment
         SET status = 'REVOKED', revoked_at = now()
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         RETURNING license_type_id, expires_at`,
        [tenantId, data.fromUserId]
      );
      if (!revoked.rowCount) {
        throw new BadRequestException('Source user does not hold an active license');
      }

      const source = revoked.rows[0]!;
      if (!source.license_type_id || !source.expires_at || Date.parse(source.expires_at) <= Date.now()) {
        throw new BadRequestException('Source license assignment is expired or missing license type');
      }

      const typeCheck = (
        await client.query<{ active: boolean; alloc_active: boolean | null }>(
          `SELECT lt.active, tla.active AS alloc_active
           FROM sv_control.license_type lt
           LEFT JOIN sv_control.tenant_license_allocation tla
             ON tla.tenant_id = $1 AND tla.license_type_id = lt.id
           WHERE lt.id = $2`,
          [tenantId, source.license_type_id]
        )
      ).rows[0];
      if (!typeCheck?.active || !typeCheck.alloc_active) {
        throw new ForbiddenException('License type is inactive or not allocated for transfer');
      }

      await client.query(
        `INSERT INTO sv_control.license_assignment
           (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
         VALUES ($1, $2, 'ACTIVE', $3, $4, $5)`,
        [tenantId, data.toUserId, source.license_type_id, source.expires_at, identity.id]
      );

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'TRANSFERRED', $4, $5)`,
        [tenantId, data.toUserId, source.license_type_id, identity.id, data.reason ?? `From ${data.fromUserId}`]
      );

      return { ok: true };
    });
  }

  @Post('upgrade-requests')
  @ApiOperation({ summary: 'Submit a subscription upgrade or recovery request for platform review' })
  async submitUpgradeRequest(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<UpgradeRequestDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(upgradeRequestSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'SUBSCRIPTION_RECOVERY',
        requiredPermission: 'admin.subscription',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      const planExists = await client.query(
        `SELECT 1 FROM sv_control.subscription_plan WHERE id = $1 AND active = true`,
        [data.targetPlanId]
      );
      if (!planExists.rowCount) {
        throw new BadRequestException('Unknown or inactive target subscription plan');
      }
      return (
        await client.query<UpgradeRequestDto>(
          `INSERT INTO sv_control.upgrade_request
             (tenant_id, requested_by, target_plan_id, requested_seats, notes)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, tenant_id, requested_by, target_plan_id, requested_seats, notes, status, created_at`,
          [tenantId, identity.id, data.targetPlanId, data.requestedSeats, data.notes ?? '']
        )
      ).rows[0]!;
    });
  }
}
