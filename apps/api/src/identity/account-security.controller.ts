import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type {
  PersonalSecuritySessionDto,
  SecurityAlertDto,
  TenantAuthEventDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AccountSecurityService } from '../auth/account-security.service.js';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(10).max(128),
    revokeOtherSessions: z.boolean().optional()
  })
  .strict();

@ApiTags('Personal Account Security')
@ApiBearerAuth()
@Controller('v1/account/security')
export class AccountSecurityController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(AccountSecurityService) private readonly accountSecurityService: AccountSecurityService
  ) {}

  @Get('sessions')
  @ApiOperation({ summary: 'List active sessions for the authenticated user (never exposes raw session tokens)' })
  async listMySessions(@Req() req: Request): Promise<PersonalSecuritySessionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.accountSecurityService.listPersonalSessions(identity.id, identity.sessionId);
  }

  @Delete('sessions/:sessionId')
  @ApiOperation({ summary: 'Revoke a specific personal active session owned by the authenticated user' })
  async revokeMySession(
    @Req() req: Request,
    @Param('sessionId') rawSessionId: string
  ): Promise<{ ok: true; revokedCount: number }> {
    const identity = await this.authService.verifyRequest(req);
    const sessionId = validateInput(uuidSchema, rawSessionId);
    return this.accountSecurityService.revokePersonalSession(
      identity.id,
      sessionId,
      identity.email ?? '',
      req.ip ?? null,
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null
    );
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke all active sessions except the current session' })
  async revokeOtherSessions(@Req() req: Request): Promise<{ ok: true; revokedCount: number }> {
    const identity = await this.authService.verifyRequest(req);
    return this.accountSecurityService.revokeOtherPersonalSessions(
      identity.id,
      identity.sessionId,
      identity.email ?? '',
      req.ip ?? null,
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null
    );
  }

  @Get('login-history')
  @ApiOperation({ summary: 'View personal login, MFA, and session security event history' })
  async listMyLoginHistory(
    @Req() req: Request,
    @Query('limit') rawLimit?: string
  ): Promise<TenantAuthEventDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const limit = Number(rawLimit ?? 50) || 50;
    return this.accountSecurityService.listPersonalLoginHistory(identity.id, limit);
  }

  @Get('alerts')
  @ApiOperation({ summary: 'List personal security & suspicious activity alerts' })
  async listMyAlerts(
    @Req() req: Request,
    @Query('limit') rawLimit?: string
  ): Promise<SecurityAlertDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const limit = Number(rawLimit ?? 50) || 50;
    return this.accountSecurityService.listPersonalSecurityAlerts(identity.id, limit);
  }

  @Post('alerts/:alertId/ack')
  @HttpCode(200)
  @ApiOperation({ summary: 'Acknowledge a personal security alert' })
  async acknowledgeAlert(
    @Req() req: Request,
    @Param('alertId') rawAlertId: string
  ): Promise<{ ok: true }> {
    const identity = await this.authService.verifyRequest(req);
    const alertId = validateInput(uuidSchema, rawAlertId);
    return this.accountSecurityService.acknowledgeSecurityAlert(identity.id, alertId);
  }

  @Post('change-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Change personal password with enterprise strength + breached-password screening and session invalidation'
  })
  async changePassword(
    @Req() req: Request,
    @Body() body: unknown
  ): Promise<{ ok: true; sessionsRevoked: number }> {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(changePasswordSchema, body);
    return this.accountSecurityService.changePersonalPassword(
      identity.id,
      identity.sessionId,
      data,
      req.ip ?? null,
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null
    );
  }
}
