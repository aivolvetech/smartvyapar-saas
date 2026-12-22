import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Patch,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  SalesAccessProbeResponse,
  TenantContext,
  TenantSummary,
  UiMode
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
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
      const userActive = (
        await client.query<{ ok: boolean }>('SELECT sv_auth.is_user_active($1) AS ok', [identity.id])
      ).rows[0]?.ok;
      if (!userActive) {
        throw new ForbiddenException('Active user account required');
      }

      const result = await client.query<TenantSummary>(
        `SELECT t.id, t.name, m.role
         FROM sv_control.tenant t
         JOIN sv_control.membership m ON m.tenant_id = t.id
         WHERE m.user_id = $1 AND m.active AND t.status IN ('ACTIVE', 'TRIAL')
         ORDER BY t.name`,
        [identity.id]
      );
      return result.rows;
    });
  }

  @Get(':id/context')
  @ApiOperation({ summary: 'Fetch verified tenant membership, license, entitlements, and UI preference' })
  async getContext(@Req() req: Request, @Param('id') rawId: string): Promise<TenantContext> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });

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
        role: ctx.role,
        grants: ctx.grants,
        effectivePermissions: ctx.effectivePermissions,
        isReadOnly: ctx.isReadOnly,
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
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.preference.write',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });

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
  @ApiOperation({ summary: 'Centralized deny-by-default authorization probe for sales module, scope & field checks' })
  async probeSalesAccess(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<SalesAccessProbeResponse> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const organizationId =
      typeof query['organizationId'] === 'string' && query['organizationId'].length > 0
        ? validateInput(uuidSchema, query['organizationId'])
        : null;
    const branchId =
      typeof query['branchId'] === 'string' && query['branchId'].length > 0
        ? validateInput(uuidSchema, query['branchId'])
        : null;
    const warehouseId =
      typeof query['warehouseId'] === 'string' && query['warehouseId'].length > 0
        ? validateInput(uuidSchema, query['warehouseId'])
        : null;
    const objectName =
      typeof query['objectName'] === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(query['objectName'])
        ? query['objectName']
        : null;
    const fieldName =
      typeof query['fieldName'] === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(query['fieldName'])
        ? query['fieldName']
        : null;
    const fieldMode = query['fieldMode'] === 'EDIT' ? 'EDIT' : 'READ';
    const write = query['write'] === 'true';
    const channelParam =
      typeof query['channel'] === 'string' &&
      ['WEB', 'API', 'DESKTOP', 'MOBILE'].includes(query['channel'].toUpperCase())
        ? (query['channel'].toUpperCase() as 'WEB' | 'API' | 'DESKTOP' | 'MOBILE')
        : undefined;

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'COMMERCIAL_MODULE',
        write,
        admin: false,
        featureCode: 'sales',
        moduleCode: 'sales_orders',
        requireModuleImplemented: false,
        requiredPermission: write ? 'sales.create' : 'sales.read',
        channel: channelParam,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: organizationId,
        targetBranchId: branchId,
        targetWarehouseId: warehouseId,
        targetField:
          objectName && fieldName
            ? { objectName, fieldName, mode: fieldMode }
            : null
      });

      return {
        allowed: true,
        feature: 'sales',
        implementation: 'access-probe-only'
      };
    });
  }
}
