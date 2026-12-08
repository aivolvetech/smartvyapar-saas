import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Patch,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { decide } from '@sv/authorization';
import type {
  SalesAccessProbeResponse,
  TenantContext,
  TenantSummary,
  UiMode
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const preferenceSchema = z
  .object({
    uiMode: z.enum(['CLASSIC', 'MODERN'])
  })
  .strict();

@ApiTags('Tenants')
@ApiBearerAuth()
@Controller('v1/tenants')
export class TenancyController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get()
  @ApiOperation({ summary: 'List active tenant memberships for the authenticated user' })
  async listTenants(@Req() req: Request): Promise<TenantSummary[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withTenant(identity.id, null, async (client) => {
      const result = await client.query<TenantSummary>(
        `SELECT t.id, t.name, m.role
         FROM sv_control.tenant t
         JOIN sv_control.membership m ON m.tenant_id = t.id
         WHERE m.user_id = $1 AND m.active
         ORDER BY t.name`,
        [identity.id]
      );
      return result.rows;
    });
  }

  @Get(':id/context')
  @ApiOperation({ summary: 'Fetch tenant membership, license, entitlements, and UI preference' })
  async getContext(@Req() req: Request, @Param('id') rawId: string): Promise<TenantContext> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const member = (
        await client.query<{ role: TenantContext['role']; grants: string[] }>(
          `SELECT role, grants
           FROM sv_control.membership
           WHERE tenant_id = $1 AND user_id = $2 AND active`,
          [tenantId, identity.id]
        )
      ).rows[0];

      if (!member) {
        throw new ForbiddenException();
      }

      const license =
        (
          await client.query<NonNullable<TenantContext['license']>>(
            `SELECT status, seats, expires_at
             FROM sv_control.license
             WHERE tenant_id = $1`,
            [tenantId]
          )
        ).rows[0] ?? null;

      const features = (
        await client.query<{ feature_code: string }>(
          `SELECT feature_code
           FROM sv_control.entitlement
           WHERE tenant_id = $1 AND enabled`,
          [tenantId]
        )
      ).rows.map((row) => row.feature_code);

      const pref = (
        await client.query<{ ui_mode: UiMode }>(
          `SELECT ui_mode
           FROM sv_data.user_preference
           WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, identity.id]
        )
      ).rows[0];

      return {
        tenantId,
        role: member.role,
        grants: member.grants,
        license,
        features,
        uiMode: pref?.ui_mode ?? 'CLASSIC'
      };
    });
  }

  @Patch(':id/preference')
  @ApiOperation({ summary: 'Update authenticated user UI mode preference (Classic or Modern)' })
  async updatePreference(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ uiMode: UiMode }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(preferenceSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const memberCount = (
        await client.query(
          `SELECT 1 FROM sv_control.membership
           WHERE tenant_id = $1 AND user_id = $2 AND active`,
          [tenantId, identity.id]
        )
      ).rowCount;

      const licenseCount = (
        await client.query(
          `SELECT 1 FROM sv_control.license
           WHERE tenant_id = $1 AND status = 'ACTIVE' AND expires_at > now()`,
          [tenantId]
        )
      ).rowCount;

      if (!memberCount || !licenseCount) {
        throw new ForbiddenException();
      }

      await client.query(
        `INSERT INTO sv_data.user_preference(tenant_id, user_id, ui_mode)
         VALUES ($1, $2, $3)
         ON CONFLICT(tenant_id, user_id)
         DO UPDATE SET ui_mode = excluded.ui_mode`,
        [tenantId, identity.id, data.uiMode]
      );

      return data;
    });
  }

  @Get(':id/sales/access')
  @ApiOperation({ summary: 'Deny-by-default authorization probe for future sales module' })
  async probeSalesAccess(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<SalesAccessProbeResponse> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const membership = (
        await client.query<{
          tenantId: string;
          userId: string;
          active: boolean;
          grants: string[];
        }>(
          `SELECT tenant_id AS "tenantId", user_id AS "userId", active, grants
           FROM sv_control.membership
           WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, identity.id]
        )
      ).rows[0];

      const license = (
        await client.query<{
          tenantId: string;
          status: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';
          expiresAt: string;
        }>(
          `SELECT tenant_id AS "tenantId", status, expires_at AS "expiresAt"
           FROM sv_control.license
           WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];

      const feature = (
        await client.query<{ tenantId: string; enabled: boolean }>(
          `SELECT tenant_id AS "tenantId", enabled
           FROM sv_control.entitlement
           WHERE tenant_id = $1 AND feature_code = 'sales'`,
          [tenantId]
        )
      ).rows[0];

      const decision = decide({
        identity,
        membership: membership ?? null,
        license: license
          ? { ...license, expiresAt: new Date(license.expiresAt).toISOString() }
          : null,
        feature: feature ?? null,
        permission: 'sales.read',
        grants: membership?.grants ?? [],
        targetTenantId: tenantId
      });

      if (decision !== 'ALLOW') {
        throw new ForbiddenException();
      }

      return {
        allowed: true,
        feature: 'sales',
        implementation: 'access-probe-only'
      };
    });
  }
}
