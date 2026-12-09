import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  AuditLogDto,
  LicenseHistoryDto,
  TenantAuthEventDto,
  TenantSecuritySessionDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const revokeSessionSchema = z
  .object({
    userId: z.uuid(),
    sessionId: z.uuid().optional()
  })
  .strict();

@ApiTags('Tenant Security Center')
@ApiBearerAuth()
@Controller('v1/tenants/:id/security')
export class SecurityController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('sessions')
  @ApiOperation({
    summary: 'List active sessions and MFA posture for tenant members (never exposes session tokens or secrets)'
  })
  async listSessions(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<TenantSecuritySessionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.security',
        declaredChannel: extractDeclaredChannel(req)
      });

      return (
        await client.query<TenantSecuritySessionDto>(
          `SELECT session_id, user_id, email, display_name, aal, mfa_verified_at,
                  mfa_enabled, ip_address, user_agent, created_at, expires_at
           FROM sv_control.list_tenant_security_sessions($1)`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('sessions/revoke')
  @ApiOperation({ summary: 'Revoke active Better Auth sessions for a tenant user and append immutable audit' })
  async revokeSession(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ revokedCount: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(revokeSessionSchema, body);

    const revokedCount = await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.security',
        declaredChannel: extractDeclaredChannel(req)
      });

      const memberExists = await client.query(
        `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, data.userId]
      );
      if (!memberExists.rowCount) {
        throw new BadRequestException('Target user does not belong to this tenant');
      }

      try {
        const res = await client.query<{ revoked_count: number }>(
          `SELECT sv_control.revoke_tenant_user_session($1, $2, $3) AS revoked_count`,
          [tenantId, data.userId, data.sessionId ?? null]
        );
        return Number(res.rows[0]?.revoked_count ?? 0);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('PLATFORM_OPERATOR_SESSION_PROTECTED')) {
          throw new ForbiddenException('Tenant administrators cannot revoke platform operator sessions');
        }
        if (message.includes('TARGET_NOT_TENANT_MEMBER')) {
          throw new BadRequestException('Target user does not belong to this tenant');
        }
        throw error;
      }
    });

    if (revokedCount > 0) {
      try {
        await this.databaseService.withAuth(async (authClient) => {
          await authClient.query(
            `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
             SELECT id, COALESCE(email, ''), 'SESSION_REVOKED', $2, $3
             FROM sv_auth.user
             WHERE id = $1`,
            [
              data.userId,
              req.ip?.slice(0, 64) ?? null,
              req.headers['user-agent']?.slice(0, 256) ?? null
            ]
          );
        });
      } catch {
        // Non-blocking supplementary log; immutable audit in sv_control.audit already succeeded.
      }
    }

    return { revokedCount };
  }

  @Get('auth-events')
  @ApiOperation({ summary: 'List tenant-scoped login success, failure, MFA, and revocation events' })
  async listAuthEvents(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<TenantAuthEventDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.security',
        declaredChannel: extractDeclaredChannel(req)
      });

      return (
        await client.query<TenantAuthEventDto>(
          `SELECT id, user_id, email, event_type, ip_address, user_agent, created_at
           FROM sv_control.list_tenant_auth_events($1)
           LIMIT 200`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'List immutable tenant-scoped administrative and permission change audit records' })
  async listAuditLogs(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<AuditLogDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const category = typeof query['category'] === 'string' ? query['category'].toUpperCase() : 'ALL';

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.security',
        declaredChannel: extractDeclaredChannel(req)
      });

      if (category === 'PERMISSIONS') {
        return (
          await client.query<AuditLogDto>(
            `SELECT id::text, tenant_id, actor, action, entity_type, entity_id, outcome, reason, created_at
             FROM sv_control.audit
             WHERE tenant_id = $1
               AND (
                 action LIKE 'PROFILE_%'
                 OR action LIKE 'PERMISSION_SET_%'
                 OR action LIKE 'ROLE_%'
                 OR action LIKE 'MEMBERSHIP_%'
               )
             ORDER BY created_at DESC
             LIMIT 200`,
            [tenantId]
          )
        ).rows;
      }

      return (
        await client.query<AuditLogDto>(
          `SELECT id::text, tenant_id, actor, action, entity_type, entity_id, outcome, reason, created_at
           FROM sv_control.audit
           WHERE tenant_id = $1
           ORDER BY created_at DESC
           LIMIT 200`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Get('license-history')
  @ApiOperation({ summary: 'List immutable tenant license assignment, transfer, and revocation history' })
  async listLicenseHistory(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<LicenseHistoryDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.security',
        declaredChannel: extractDeclaredChannel(req)
      });

      return (
        await client.query<LicenseHistoryDto>(
          `SELECT id, tenant_id, user_id, license_type_id, action, actor, reason, created_at
           FROM sv_control.license_history
           WHERE tenant_id = $1
           ORDER BY created_at DESC
           LIMIT 200`,
          [tenantId]
        )
      ).rows;
    });
  }
}
