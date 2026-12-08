import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { canPlatformAdmin } from '@sv/authorization';
import type { AuthenticatedIdentity, PlatformTenantSummary } from '@sv/shared-types';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const licenseUpdateSchema = z
  .object({
    status: z.enum(['ACTIVE', 'READ_ONLY', 'SUSPENDED']),
    seats: z.number().int().min(1).max(100000),
    expiresAt: z.string().datetime({ offset: true })
  })
  .strict();

const featureUpdateSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
    enabled: z.boolean()
  })
  .strict();

@ApiTags('Platform Admin')
@ApiBearerAuth()
@Controller('v1/platform/tenants')
export class PlatformController {
  constructor(
    private readonly authService: AuthService,
    private readonly databaseService: DatabaseService
  ) {}

  private async runAsPlatformOperator<T>(
    identity: AuthenticatedIdentity,
    work: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    return this.databaseService.withPlatform(async (client) => {
      const operator = (
        await client.query<{ userId: string; active: boolean }>(
          `SELECT user_id AS "userId", active
           FROM sv_control.operator
           WHERE user_id = $1`,
          [identity.id]
        )
      ).rows[0];

      if (!canPlatformAdmin(identity, operator ?? null)) {
        throw new ForbiddenException('Platform operator MFA required');
      }

      return work(client);
    });
  }

  @Get()
  @ApiOperation({ summary: 'List tenants and license summary (requires active operator + MFA)' })
  async listTenants(@Req() req: Request): Promise<PlatformTenantSummary[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.runAsPlatformOperator(identity, async (client) => {
      const result = await client.query<PlatformTenantSummary>(
        `SELECT t.id, t.name, l.status, l.seats, l.expires_at,
          (SELECT count(*)::int FROM sv_control.membership m WHERE m.tenant_id = t.id AND m.active) AS assigned
         FROM sv_control.tenant t
         LEFT JOIN sv_control.license l ON l.tenant_id = t.id
         ORDER BY t.name
         LIMIT 200`
      );
      return result.rows;
    });
  }

  @Patch(':id/license')
  @ApiOperation({ summary: 'Update tenant license status, seat limit, and expiry' })
  async updateLicense(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(licenseUpdateSchema, body);

    return this.runAsPlatformOperator(identity, async (client) => {
      const tenant = await client.query('SELECT id FROM sv_control.tenant WHERE id = $1', [tenantId]);
      if (!tenant.rowCount) {
        throw new BadRequestException('Unknown tenant');
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);
      const used = (
        await client.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM sv_control.membership WHERE tenant_id = $1 AND active',
          [tenantId]
        )
      ).rows[0]?.n ?? 0;

      if (used > data.seats) {
        throw new ConflictException('Assigned seats exceed new limit');
      }

      await client.query(
        `INSERT INTO sv_control.license(tenant_id, status, seats, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(tenant_id)
         DO UPDATE SET status = excluded.status, seats = excluded.seats, expires_at = excluded.expires_at`,
        [tenantId, data.status, data.seats, data.expiresAt]
      );

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, details)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, identity.id, 'LICENSE_UPDATED', JSON.stringify(data)]
      );

      return { ok: true };
    });
  }

  @Patch(':id/feature')
  @ApiOperation({ summary: 'Toggle tenant feature entitlement from catalog' })
  async updateFeature(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(featureUpdateSchema, body);

    return this.runAsPlatformOperator(identity, async (client) => {
      const exists = await client.query(
        `SELECT 1 FROM sv_control.tenant
         WHERE id = $1 AND EXISTS(SELECT 1 FROM sv_control.feature_catalog WHERE code = $2)`,
        [tenantId, data.code]
      );

      if (!exists.rowCount) {
        throw new BadRequestException('Unknown tenant or feature');
      }

      await client.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         VALUES ($1, $2, $3)
         ON CONFLICT(tenant_id, feature_code)
         DO UPDATE SET enabled = excluded.enabled`,
        [tenantId, data.code, data.enabled]
      );

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, details)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, identity.id, 'FEATURE_UPDATED', JSON.stringify(data)]
      );

      return { ok: true };
    });
  }
}
