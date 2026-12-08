import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
import { verifyTenantContext } from '../common/tenant-guard.helper.js';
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
      await verifyTenantContext(client, identity, tenantId);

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
                  (SELECT count(*)::int FROM sv_control.license_assignment la WHERE la.tenant_id = $1 AND la.status = 'ACTIVE') AS assigned
           FROM sv_control.license l WHERE l.tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];

      const licenseTypes = (
        await client.query<LicenseTypeDto>(
          `SELECT id, code, name, description, allowed_modules, max_permissions,
                  default_validity_days, user_capacity, api_access, desktop_access, mobile_access, active
           FROM sv_control.license_type WHERE active = true ORDER BY name`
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
      await verifyTenantContext(client, identity, tenantId, { write: true, admin: true });
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

      const cap = (
        await client.query<{ seats: number; assigned: number }>(
          `SELECT l.seats,
                  (SELECT count(*)::int FROM sv_control.license_assignment la WHERE la.tenant_id = $1 AND la.status = 'ACTIVE') AS assigned
           FROM sv_control.license l WHERE l.tenant_id = $1 AND l.status = 'ACTIVE' AND l.expires_at > now()`,
          [tenantId]
        )
      ).rows[0];

      if (!cap || cap.assigned >= cap.seats) {
        throw new ConflictException('Purchased license capacity exhausted');
      }

      const existing = await client.query(
        `SELECT 1 FROM sv_control.license_assignment WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [tenantId, data.userId]
      );
      if (existing.rowCount) {
        throw new ConflictException('User already holds an active license');
      }

      await client.query(
        `INSERT INTO sv_control.license_assignment
           (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
         VALUES ($1, $2, 'ACTIVE', $3, $4, $5)`,
        [tenantId, data.userId, data.licenseTypeId ?? null, data.expiresAt ?? null, identity.id]
      );

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'ASSIGNED', $4, $5)`,
        [tenantId, data.userId, data.licenseTypeId ?? null, identity.id, data.reason ?? '']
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
      await verifyTenantContext(client, identity, tenantId, { write: true, admin: true });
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

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'REVOKED', $4, $5)`,
        [tenantId, data.userId, revoked.rows[0]?.license_type_id ?? null, identity.id, data.reason ?? '']
      );

      return { ok: true };
    });
  }

  @Post('licenses/transfer')
  @ApiOperation({ summary: 'Atomically transfer a license seat from one user to another' })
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
      await verifyTenantContext(client, identity, tenantId, { write: true, admin: true });
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);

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
  @ApiOperation({ summary: 'Submit a subscription upgrade request for platform review' })
  async submitUpgradeRequest(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<UpgradeRequestDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(upgradeRequestSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { admin: true });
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
