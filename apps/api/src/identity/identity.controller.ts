import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type {
  EffectiveAccessReportDto,
  InvitationDto,
  InvitationPreviewDto,
  TenantLifecycleStatus,
  TenantRole,
  TenantUserDetailDto,
  TenantUserDto
} from '@sv/shared-types';
import { hashPassword } from 'better-auth/crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { EmailService, type EmailDeliveryResult } from '../notifications/email.service.js';

const createInvitationSchema = z
  .object({
    email: z.email().max(320),
    role: z.enum(['OWNER', 'ADMIN', 'OPERATOR']),
    recipientName: z.string().trim().min(1).max(120).optional()
  })
  .strict();

const acceptInvitationSchema = z
  .object({
    token: z.string().min(32).max(256),
    displayName: z.string().trim().min(1).max(120)
  })
  .strict();

const registerInvitationSchema = z
  .object({
    token: z.string().min(32).max(256),
    displayName: z.string().trim().min(1).max(120),
    password: z.string().min(12).max(128)
  })
  .strict();

const updateUserStatusSchema = z
  .object({
    active: z.boolean()
  })
  .strict();

const updateUserRoleSchema = z
  .object({
    role: z.enum(['OWNER', 'ADMIN', 'OPERATOR'])
  })
  .strict();

function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

@ApiTags('Identity & Invitations')
@ApiBearerAuth()
@Controller('v1')
export class IdentityController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(EmailService) private readonly emailService?: EmailService
  ) {}

  @Get('tenants/:id/users')
  @ApiOperation({ summary: 'List tenant users, membership status, and access assignments' })
  async listUsers(@Req() req: Request, @Param('id') rawId: string): Promise<TenantUserDto[]> {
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
      const result = await client.query<TenantUserDto>(
        `SELECT m.user_id,
                COALESCE(u.email, '') AS email,
                COALESCE(u.display_name, '') AS display_name,
                COALESCE(u.status, 'ACTIVE') AS user_status,
                m.role,
                m.active,
                ua.profile_id,
                ua.role_id
         FROM sv_control.membership m
         LEFT JOIN sv_auth.user u ON u.id = m.user_id
         LEFT JOIN sv_data.user_access_assignment ua
           ON ua.tenant_id = m.tenant_id AND ua.user_id = m.user_id
         WHERE m.tenant_id = $1
         ORDER BY email, m.user_id`,
        [tenantId]
      );
      return result.rows;
    });
  }

  @Get('tenants/:id/invitations')
  @ApiOperation({ summary: 'List tenant invitations (requires tenant admin MFA)' })
  async listInvitations(@Req() req: Request, @Param('id') rawId: string): Promise<InvitationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });
      const result = await client.query<InvitationDto>(
        `SELECT id, tenant_id, email, recipient_name, role, status, expires_at, created_at,
                email_delivery_status, email_sent_at, email_error, resend_count, last_resent_at
         FROM sv_auth.user_invitation
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [tenantId]
      );
      return result.rows;
    });
  }

  @Post('tenants/:id/invitations')
  @ApiOperation({ summary: 'Create an invitation bounded by license seats (requires tenant admin MFA)' })
  async createInvitation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ id: string; token: string; expiresAt: string; emailDelivery: EmailDeliveryResult }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createInvitationSchema, body);
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashInvitationToken(rawToken);

    const created = await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      if (data.role === 'OWNER' && ctx.role !== 'OWNER') {
        throw new BadRequestException('Only OWNER can invite another OWNER');
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);
      const seatStats = (
        await client.query<{ seats: number; assigned: number }>(
          `SELECT l.seats,
                  (SELECT count(*)::int FROM sv_control.membership m WHERE m.tenant_id = $1 AND m.active) AS assigned
           FROM sv_control.license l
           WHERE l.tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];

      if (!seatStats || seatStats.assigned >= seatStats.seats) {
        throw new ConflictException('No available license seats for this tenant');
      }

      await client.query(
        `UPDATE sv_auth.user_invitation
         SET status = 'EXPIRED'
         WHERE tenant_id = $1 AND lower(email) = lower($2) AND status = 'PENDING' AND expires_at <= now()`,
        [tenantId, data.email]
      );

      const existingPending = await client.query<{ id: string }>(
        `SELECT id FROM sv_auth.user_invitation
         WHERE tenant_id = $1 AND lower(email) = lower($2) AND status = 'PENDING'
         LIMIT 1`,
        [tenantId, data.email]
      );
      if (existingPending.rowCount && existingPending.rowCount > 0) {
        throw new ConflictException(
          'An active pending invitation already exists for this email. Use Resend or Revoke.'
        );
      }

      const tenantRow = (
        await client.query<{ company_name: string }>(
          `SELECT company_name FROM sv_control.tenant WHERE id = $1`,
          [tenantId]
        )
      ).rows[0];

      const inserted = (
        await client.query<{ id: string; expires_at: string }>(
          `INSERT INTO sv_auth.user_invitation
             (tenant_id, email, recipient_name, role, token_hash, status, invited_by, expires_at)
           VALUES ($1, lower($2), $3, $4, $5, 'PENDING', $6, now() + interval '72 hours')
           RETURNING id, expires_at`,
          [tenantId, data.email, data.recipientName ?? null, data.role, tokenHash, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_CREATED', 'user_invitation', $3, $4)`,
        [tenantId, identity.id, inserted.id, JSON.stringify({ email: data.email, role: data.role })]
      );

      return {
        id: inserted.id,
        expiresAt: inserted.expires_at,
        companyName: tenantRow?.company_name ?? 'Smart Vyapar Workspace'
      };
    });

    const emailDelivery: EmailDeliveryResult = this.emailService
      ? await this.emailService.sendInvitationEmail({
          toEmail: data.email.toLowerCase(),
          recipientName: data.recipientName ?? null,
          companyName: created.companyName,
          role: data.role,
          activationToken: rawToken,
          expiresAt: created.expiresAt
        })
      : {
          status: 'NOT_CONFIGURED',
          provider: 'none',
          error: 'Email service unavailable.'
        };

    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await client.query(
        `UPDATE sv_auth.user_invitation
         SET email_delivery_status = $3,
             email_sent_at = CASE WHEN $3 = 'SENT' THEN now() ELSE email_sent_at END,
             email_error = $4
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, created.id, emailDelivery.status, emailDelivery.error ?? null]
      );
    });

    return {
      id: created.id,
      token: rawToken,
      expiresAt: created.expiresAt,
      emailDelivery
    };
  }

  @Post('tenants/:id/invitations/:invitationId/resend')
  @ApiOperation({ summary: 'Rotate token and resend a pending tenant invitation email' })
  async resendInvitation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('invitationId') rawInvId: string
  ): Promise<{ id: string; expiresAt: string; emailDelivery: EmailDeliveryResult }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const invitationId = validateInput(uuidSchema, rawInvId);
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashInvitationToken(rawToken);

    const updated = await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      const tenantRow = (
        await client.query<{ company_name: string }>(
          `SELECT company_name FROM sv_control.tenant WHERE id = $1`,
          [tenantId]
        )
      ).rows[0];

      const row = (
        await client.query<{
          id: string;
          email: string;
          recipient_name: string | null;
          role: string;
          expires_at: string;
        }>(
          `UPDATE sv_auth.user_invitation
           SET token_hash = $3,
               status = 'PENDING',
               expires_at = now() + interval '72 hours',
               resend_count = resend_count + 1,
               last_resent_at = now(),
               email_delivery_status = 'PENDING',
               email_error = NULL
           WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'EXPIRED')
           RETURNING id, email, recipient_name, role, expires_at`,
          [tenantId, invitationId, tokenHash]
        )
      ).rows[0];

      if (!row) {
        throw new NotFoundException('Pending or expired invitation not found');
      }

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_RESENT', 'user_invitation', $3, $4)`,
        [tenantId, identity.id, row.id, JSON.stringify({ email: row.email, role: row.role })]
      );

      return { ...row, companyName: tenantRow?.company_name ?? 'Smart Vyapar Workspace' };
    });

    const emailDelivery: EmailDeliveryResult = this.emailService
      ? await this.emailService.sendInvitationEmail({
          toEmail: updated.email,
          recipientName: updated.recipient_name,
          companyName: updated.companyName,
          role: updated.role,
          activationToken: rawToken,
          expiresAt: updated.expires_at
        })
      : {
          status: 'NOT_CONFIGURED',
          provider: 'none',
          error: 'Email service unavailable.'
        };

    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await client.query(
        `UPDATE sv_auth.user_invitation
         SET email_delivery_status = $3,
             email_sent_at = CASE WHEN $3 = 'SENT' THEN now() ELSE email_sent_at END,
             email_error = $4
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, updated.id, emailDelivery.status, emailDelivery.error ?? null]
      );
    });

    return {
      id: updated.id,
      expiresAt: updated.expires_at,
      emailDelivery
    };
  }

  @Delete('tenants/:id/invitations/:invitationId')
  @ApiOperation({ summary: 'Revoke a pending invitation' })
  async revokeInvitation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('invitationId') rawInvId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const invitationId = validateInput(uuidSchema, rawInvId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });
      await client.query(
        `UPDATE sv_auth.user_invitation
         SET status = 'REVOKED'
         WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
        [tenantId, invitationId]
      );
      return { ok: true };
    });
  }

  @Get('invitations/preview')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Validate an invitation token and return non-sensitive workspace metadata' })
  async previewInvitation(@Query('token') rawToken?: string): Promise<InvitationPreviewDto> {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (token.length < 32 || token.length > 256) {
      return {
        valid: false,
        status: 'INVALID',
        reason: 'Invitation token is missing or malformed.',
        accountExists: false
      };
    }
    const tokenHash = hashInvitationToken(token);
    return this.databaseService.withAuth(async (client) => {
      const row = (
        await client.query<{
          valid: boolean;
          status: string;
          reason: string | null;
          company_name: string | null;
          tenant_name: string | null;
          email: string | null;
          recipient_name: string | null;
          role: TenantRole | null;
          expires_at: string | null;
          account_exists: boolean;
        }>(`SELECT * FROM sv_auth.preview_invitation($1)`, [tokenHash])
      ).rows[0];
      if (!row) {
        return {
          valid: false,
          status: 'INVALID',
          reason: 'Invitation token is invalid.',
          accountExists: false
        };
      }
      return {
        valid: row.valid,
        status: row.status,
        reason: row.reason,
        companyName: row.company_name,
        tenantName: row.tenant_name,
        email: row.email,
        recipientName: row.recipient_name,
        role: row.role,
        expiresAt: row.expires_at,
        accountExists: row.account_exists
      };
    });
  }

  @Post('invitations/register')
  @ApiOperation({
    summary:
      'Create an invitation-only Better Auth account bound strictly to a pending non-expired invitation token'
  })
  async registerFromInvitation(
    @Body() body: unknown
  ): Promise<{ email: string; registered: boolean }> {
    const data = validateInput(registerInvitationSchema, body);
    const tokenHash = hashInvitationToken(data.token);
    const passwordHash = await hashPassword(data.password);

    return this.databaseService.withAuth(async (client) => {
      const invitation = (
        await client.query<{
          id: string;
          email: string;
          status: string;
          expires_at: string;
          quota_consumed_at: string | null;
        }>(
          `SELECT id, email, status, expires_at, quota_consumed_at
           FROM sv_auth.user_invitation
           WHERE token_hash = $1
           FOR UPDATE`,
          [tokenHash]
        )
      ).rows[0];

      if (
        !invitation ||
        invitation.status !== 'PENDING' ||
        invitation.quota_consumed_at !== null ||
        Date.parse(invitation.expires_at) <= Date.now()
      ) {
        throw new BadRequestException('Invitation is invalid, expired, or already used.');
      }

      const normalizedEmail = invitation.email.toLowerCase();
      const existingBa = await client.query<{ id: string }>(
        `SELECT id FROM sv_auth.ba_user WHERE lower(email) = $1 LIMIT 1`,
        [normalizedEmail]
      );
      if (existingBa.rowCount && existingBa.rowCount > 0) {
        throw new ConflictException(
          'An account already exists for this invited email. Please sign in and accept the invitation.'
        );
      }

      const existingCore = await client.query<{ id: string }>(
        `SELECT id FROM sv_auth.user WHERE lower(email) = $1 LIMIT 1`,
        [normalizedEmail]
      );
      const userId = existingCore.rows[0]?.id ?? randomUUID();

      await client.query(
        `INSERT INTO sv_auth.ba_user (id, name, email, "emailVerified", "twoFactorEnabled")
         VALUES ($1, $2, $3, true, false)`,
        [userId, data.displayName, normalizedEmail]
      );

      await client.query(
        `INSERT INTO sv_auth.ba_account (id, "userId", "accountId", "providerId", password)
         VALUES ($1, $2, $3, 'credential', $4)`,
        [randomUUID(), userId, userId, passwordHash]
      );

      await client.query(
        `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
         VALUES ($1, $2, $3, 'ACTIVE', false)
         ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE'`,
        [userId, normalizedEmail, data.displayName]
      );

      return { email: normalizedEmail, registered: true };
    });
  }

  @Post('invitations/accept')
  @ApiOperation({ summary: 'Accept a valid invitation using the authenticated external identity' })
  async acceptInvitation(
    @Req() req: Request,
    @Body() body: unknown
  ): Promise<{ tenantId: string; role: string }> {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(acceptInvitationSchema, body);
    const tokenHash = hashInvitationToken(data.token);

    return this.databaseService.withTenant(identity.id, null, async (client) => {
      try {
        const res = await client.query<{ tenant_id: string; role: string }>(
          `SELECT tenant_id, role FROM sv_control.accept_tenant_invitation($1, $2)`,
          [tokenHash, data.displayName]
        );
        const row = res.rows[0];
        if (!row) {
          throw new BadRequestException('Invitation could not be accepted.');
        }
        return { tenantId: row.tenant_id, role: row.role };
      } catch (error: unknown) {
        if (error instanceof BadRequestException || error instanceof ConflictException || error instanceof ForbiddenException) {
          throw error;
        }
        const message = error instanceof Error ? error.message : '';
        if (message.startsWith('QUOTA_EXCEEDED:')) {
          const [, metric, used, limit] = message.split(':');
          throw new ConflictException(
            `Tenant seat or license capacity exceeded for ${metric ?? 'active_users'} (${used ?? '?'} / ${limit ?? '?'})`
          );
        }
        if (
          message.startsWith('USER_ALREADY_HAS_ACTIVE_LICENSE') ||
          message.startsWith('ACTIVE_TENANT_SUBSCRIPTION_REQUIRED')
        ) {
          throw new ConflictException(
            'Tenant subscription is inactive or user already holds an active license.'
          );
        }
        if (message.startsWith('INVITATION_RECIPIENT_MISMATCH')) {
          throw new ForbiddenException('Authenticated email does not match invitation recipient.');
        }
        if (
          message.startsWith('ACTIVE_USER_REQUIRED') ||
          message.startsWith('ACTIVE_LICENSE_TYPE_REQUIRED') ||
          message.startsWith('INVITATION_ACCEPT_CONTEXT_REQUIRED')
        ) {
          throw new ForbiddenException('User account or tenant license configuration is not active.');
        }
        if (
          message.startsWith('VALID_PENDING_INVITATION_REQUIRED') ||
          message.startsWith('INVITATION_QUOTA_ALREADY_CONSUMED')
        ) {
          throw new BadRequestException('Invitation is invalid, expired, or already used.');
        }
        throw error;
      }
    });
  }

  @Patch('tenants/:id/users/:userId/status')
  @ApiOperation({ summary: 'Suspend or reactivate a tenant membership (requires tenant admin MFA)' })
  async updateUserStatus(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetUserId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(updateUserStatusSchema, body);

    if (targetUserId === identity.id && !data.active) {
      throw new BadRequestException('Administrators cannot suspend their own membership');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      const targetMembership = (
        await client.query<{ role: TenantRole; active: boolean }>(
          `SELECT role, active
           FROM sv_control.membership
           WHERE tenant_id = $1 AND user_id = $2
           FOR UPDATE`,
          [tenantId, targetUserId]
        )
      ).rows[0];

      if (!targetMembership) {
        throw new NotFoundException('Tenant membership not found');
      }
      if (targetMembership.role === 'OWNER' && ctx.role !== 'OWNER') {
        throw new ForbiddenException('Only a tenant OWNER can modify another OWNER');
      }
      if (!data.active && targetMembership.role === 'OWNER' && targetMembership.active) {
        const owners = await client.query<{ user_id: string }>(
          `SELECT user_id
           FROM sv_control.membership
           WHERE tenant_id = $1 AND role = 'OWNER' AND active = true
           FOR UPDATE`,
          [tenantId]
        );
        if ((owners.rowCount ?? 0) <= 1) {
          throw new ConflictException('Cannot deactivate the last active tenant OWNER');
        }
      }

      await client.query(
        `UPDATE sv_control.membership
         SET active = $3
         WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, targetUserId, data.active]
      );

      if (!data.active) {
        const rev = await client.query<{ license_type_id: string | null }>(
          `UPDATE sv_control.license_assignment
           SET status = 'REVOKED', revoked_at = now()
           WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
           RETURNING license_type_id`,
          [tenantId, targetUserId]
        );
        if (rev.rowCount) {
          await assertAndConsumeQuota(client, tenantId, 'active_users', -1);
          await client.query(
            `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
             VALUES ($1, $2, $3, 'REVOKED', $4, 'Membership suspended')`,
            [tenantId, targetUserId, rev.rows[0]?.license_type_id ?? null, identity.id]
          );
        }
      }

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'MEMBERSHIP_STATUS_UPDATED', 'membership', $3, $4)`,
        [tenantId, identity.id, targetUserId, JSON.stringify(data)]
      );

      return { ok: true };
    });
  }

  @Patch('tenants/:id/users/:userId/role')
  @ApiOperation({ summary: 'Update a tenant user membership role with last-owner and anti-escalation guards' })
  async updateUserRole(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ user_id: string; role: TenantRole }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetUserId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(updateUserRoleSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      try {
        const updated = await client.query<{ user_id: string; role: TenantRole }>(
          `SELECT user_id, role FROM sv_control.update_tenant_member_role($1, $2, $3)`,
          [tenantId, targetUserId, data.role]
        );
        return updated.rows[0]!;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('SELF_ROLE_CHANGE_FORBIDDEN')) {
          throw new BadRequestException('Administrators cannot alter their own membership role');
        }
        if (message.includes('OWNER_PRIVILEGE_REQUIRED')) {
          throw new ForbiddenException('Only a tenant OWNER can assign or modify OWNER memberships');
        }
        if (message.includes('LAST_OWNER_PROTECTED')) {
          throw new ConflictException('Cannot demote the last active tenant OWNER');
        }
        if (message.includes('TARGET_NOT_TENANT_MEMBER')) {
          throw new NotFoundException('Target user membership not found in this tenant');
        }
        throw error;
      }
    });
  }

  @Get('tenants/:id/users/:userId/details')
  @ApiOperation({ summary: 'Inspect comprehensive tenant user details (no credentials or session tokens)' })
  async getUserDetails(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string
  ): Promise<TenantUserDetailDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetUserId = validateInput(uuidSchema, rawUserId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      const base = (
        await client.query<{
          user_id: string;
          email: string;
          display_name: string;
          user_status: string;
          mfa_enabled: boolean;
          role: TenantRole;
          active: boolean;
          grants: string[];
          profile_id: string | null;
          profile_code: string | null;
          profile_name: string | null;
          role_id: string | null;
          role_code: string | null;
          role_name: string | null;
        }>(
          `SELECT m.user_id,
                  COALESCE(u.email, '') AS email,
                  COALESCE(u.display_name, '') AS display_name,
                  COALESCE(u.status, 'ACTIVE') AS user_status,
                  COALESCE(u.mfa_enabled, false) AS mfa_enabled,
                  m.role,
                  m.active,
                  m.grants,
                  p.id AS profile_id,
                  p.code AS profile_code,
                  p.name AS profile_name,
                  r.id AS role_id,
                  r.code AS role_code,
                  r.name AS role_name
           FROM sv_control.membership m
           LEFT JOIN sv_auth.user u ON u.id = m.user_id
           LEFT JOIN sv_data.user_access_assignment ua ON ua.tenant_id = m.tenant_id AND ua.user_id = m.user_id
           LEFT JOIN sv_data.profile p ON p.tenant_id = ua.tenant_id AND p.id = ua.profile_id
           LEFT JOIN sv_data.role r ON r.tenant_id = ua.tenant_id AND r.id = ua.role_id
           WHERE m.tenant_id = $1 AND m.user_id = $2`,
          [tenantId, targetUserId]
        )
      ).rows[0];

      if (!base) {
        throw new NotFoundException('User membership not found in tenant');
      }

      const permSets = await client.query<{ id: string; code: string; name: string }>(
        `SELECT ps.id, ps.code, ps.name
         FROM sv_data.permission_set_assignment psa
         JOIN sv_data.permission_set ps ON ps.tenant_id = psa.tenant_id AND ps.id = psa.permission_set_id
         WHERE psa.tenant_id = $1 AND psa.user_id = $2
         ORDER BY ps.name`,
        [tenantId, targetUserId]
      );
      const branches = await client.query<{ id: string; code: string; name: string; organization_id: string }>(
        `SELECT b.id, b.code, b.name, b.organization_id
         FROM sv_data.user_branch_assignment uba
         JOIN sv_data.branch b ON b.tenant_id = uba.tenant_id AND b.id = uba.branch_id
         WHERE uba.tenant_id = $1 AND uba.user_id = $2
         ORDER BY b.code`,
        [tenantId, targetUserId]
      );
      const warehouses = await client.query<{ id: string; code: string; name: string; branch_id: string }>(
        `SELECT w.id, w.code, w.name, w.branch_id
         FROM sv_data.user_warehouse_assignment uwa
         JOIN sv_data.warehouse w ON w.tenant_id = uwa.tenant_id AND w.id = uwa.warehouse_id
         WHERE uwa.tenant_id = $1 AND uwa.user_id = $2
         ORDER BY w.code`,
        [tenantId, targetUserId]
      );
      const licenseRows = await client.query<{
        id: string;
        status: string;
        license_type_id: string | null;
        license_type_code: string | null;
        license_type_name: string | null;
        is_read_only: boolean;
        expires_at: string | null;
        assigned_at: string;
      }>(
        `SELECT la.id, la.status, la.license_type_id,
                lt.code AS license_type_code, lt.name AS license_type_name,
                COALESCE(lt.is_read_only, false) AS is_read_only,
                la.expires_at, la.assigned_at
         FROM sv_control.license_assignment la
         LEFT JOIN sv_control.license_type lt ON lt.id = la.license_type_id
         WHERE la.tenant_id = $1 AND la.user_id = $2
         ORDER BY CASE WHEN la.status = 'ACTIVE' THEN 0 ELSE 1 END, la.assigned_at DESC
         LIMIT 1`,
        [tenantId, targetUserId]
      );
      const loginRow = await client.query<{ created_at: string }>(
        `SELECT created_at
         FROM sv_control.list_tenant_auth_events($1)
         WHERE user_id = $2 AND event_type = 'LOGIN_SUCCESS'
         ORDER BY created_at DESC
         LIMIT 1`,
        [tenantId, targetUserId]
      );

      return {
        user_id: base.user_id,
        email: base.email,
        display_name: base.display_name,
        user_status: base.user_status,
        mfa_enabled: base.mfa_enabled,
        last_login_at: loginRow.rows[0]?.created_at ?? null,
        role: base.role,
        active: base.active,
        grants: base.grants ?? [],
        profile: base.profile_id ? { id: base.profile_id, code: base.profile_code!, name: base.profile_name! } : null,
        accessRole: base.role_id ? { id: base.role_id, code: base.role_code!, name: base.role_name! } : null,
        permissionSets: permSets.rows,
        branches: branches.rows,
        warehouses: warehouses.rows,
        licenseAssignment: licenseRows.rows[0] ?? null
      };
    });
  }

  @Get('tenants/:id/users/:userId/effective-access')
  @ApiOperation({ summary: 'Evaluate and inspect centralized server-side effective permissions and denial reasons for a user' })
  async getEffectiveAccess(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string
  ): Promise<EffectiveAccessReportDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetUserId = validateInput(uuidSchema, rawUserId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      const targetRow = (
        await client.query<{
          user_id: string;
          email: string;
          display_name: string;
          user_status: string;
          membership_active: boolean;
          membership_role: TenantRole;
          grants: string[];
          tenant_status: TenantLifecycleStatus;
        }>(
          `SELECT m.user_id,
                  COALESCE(u.email, '') AS email,
                  COALESCE(u.display_name, '') AS display_name,
                  COALESCE(u.status, 'UNKNOWN') AS user_status,
                  m.active AS membership_active,
                  m.role AS membership_role,
                  m.grants,
                  t.status AS tenant_status
           FROM sv_control.membership m
           JOIN sv_control.tenant t ON t.id = m.tenant_id
           LEFT JOIN sv_auth.user u ON u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.user_id = $2`,
          [tenantId, targetUserId]
        )
      ).rows[0];

      if (!targetRow) {
        throw new NotFoundException('User membership not found in this tenant');
      }

      const subRes = await client.query<{ status: string; ends_at: string; grace_ends_at: string | null }>(
        `SELECT status, ends_at, grace_ends_at
         FROM sv_control.subscription
         WHERE tenant_id = $1
         ORDER BY created_at DESC LIMIT 1`,
        [tenantId]
      );
      const licRes = await client.query<{
        tenant_license_status: string;
        tenant_license_expires_at: string;
        assign_status: string | null;
        assign_expires_at: string | null;
        lt_code: string | null;
        lt_name: string | null;
        lt_active: boolean | null;
        is_read_only: boolean | null;
        allowed_modules: string[] | null;
      }>(
        `SELECT l.status AS tenant_license_status,
                l.expires_at AS tenant_license_expires_at,
                la.status AS assign_status,
                la.expires_at AS assign_expires_at,
                lt.code AS lt_code,
                lt.name AS lt_name,
                lt.active AS lt_active,
                lt.is_read_only,
                lt.allowed_modules
         FROM sv_control.license l
         LEFT JOIN LATERAL (
           SELECT status, license_type_id, expires_at
           FROM sv_control.license_assignment
           WHERE tenant_id = $1 AND user_id = $2
           ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, assigned_at DESC
           LIMIT 1
         ) la ON true
         LEFT JOIN sv_control.license_type lt ON lt.id = la.license_type_id
         WHERE l.tenant_id = $1
         LIMIT 1`,
        [tenantId, targetUserId]
      );
      const assignRes = await client.query<{
        profile_id: string | null;
        profile_code: string | null;
        profile_name: string | null;
        profile_is_system: boolean | null;
        role_id: string | null;
        role_code: string | null;
        role_name: string | null;
      }>(
        `SELECT p.id AS profile_id, p.code AS profile_code, p.name AS profile_name, COALESCE(p.is_system, false) AS profile_is_system,
                r.id AS role_id, r.code AS role_code, r.name AS role_name
         FROM sv_data.user_access_assignment ua
         LEFT JOIN sv_data.profile p ON p.tenant_id = ua.tenant_id AND p.id = ua.profile_id
         LEFT JOIN sv_data.role r ON r.tenant_id = ua.tenant_id AND r.id = ua.role_id
         WHERE ua.tenant_id = $1 AND ua.user_id = $2`,
        [tenantId, targetUserId]
      );
      const profilePermRes = await client.query<{ permission_code: string }>(
        `SELECT pp.permission_code
         FROM sv_data.user_access_assignment ua
         JOIN sv_data.profile_permission pp
           ON pp.tenant_id = ua.tenant_id AND pp.profile_id = ua.profile_id AND pp.allowed = true
         WHERE ua.tenant_id = $1 AND ua.user_id = $2`,
        [tenantId, targetUserId]
      );
      const fieldPermRes = await client.query<{ object_name: string; field_name: string; can_read: boolean; can_edit: boolean }>(
        `SELECT fp.object_name, fp.field_name, fp.can_read, fp.can_edit
         FROM sv_data.user_access_assignment ua
         JOIN sv_data.field_permission fp
           ON fp.tenant_id = ua.tenant_id AND fp.profile_id = ua.profile_id
         WHERE ua.tenant_id = $1 AND ua.user_id = $2
         ORDER BY fp.object_name, fp.field_name`,
        [tenantId, targetUserId]
      );
      const permSetAssignRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT ps.id, ps.code, ps.name
         FROM sv_data.permission_set_assignment psa
         JOIN sv_data.permission_set ps ON ps.tenant_id = psa.tenant_id AND ps.id = psa.permission_set_id
         WHERE psa.tenant_id = $1 AND psa.user_id = $2
         ORDER BY ps.name`,
        [tenantId, targetUserId]
      );
      const permSetPermRes = await client.query<{ permission_code: string }>(
        `SELECT DISTINCT psp.permission_code
         FROM sv_data.permission_set_assignment psa
         JOIN sv_data.permission_set_permission psp
           ON psp.tenant_id = psa.tenant_id AND psp.permission_set_id = psa.permission_set_id AND psp.allowed = true
         WHERE psa.tenant_id = $1 AND psa.user_id = $2`,
        [tenantId, targetUserId]
      );
      const catalogRes = await client.query<{ code: string; object_name: string; action: string }>(
        `SELECT code, object_name, action FROM sv_control.permission ORDER BY object_name, code`
      );
      const featRes = await client.query<{ feature_code: string }>(
        `SELECT feature_code FROM sv_control.entitlement WHERE tenant_id = $1 AND enabled = true ORDER BY feature_code`,
        [tenantId]
      );
      const orgRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM sv_data.organization WHERE tenant_id = $1 AND active = true ORDER BY code`,
        [tenantId]
      );
      const branchRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT b.id, b.code, b.name
         FROM sv_data.user_branch_assignment uba
         JOIN sv_data.branch b ON b.tenant_id = uba.tenant_id AND b.id = uba.branch_id
         WHERE uba.tenant_id = $1 AND uba.user_id = $2 AND b.active = true
         ORDER BY b.code`,
        [tenantId, targetUserId]
      );
      const whRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT w.id, w.code, w.name
         FROM sv_data.user_warehouse_assignment uwa
         JOIN sv_data.warehouse w ON w.tenant_id = uwa.tenant_id AND w.id = uwa.warehouse_id
         WHERE uwa.tenant_id = $1 AND uwa.user_id = $2 AND w.active = true
         ORDER BY w.code`,
        [tenantId, targetUserId]
      );

      const sub = subRes.rows[0] ?? null;
      const lic = licRes.rows[0] ?? null;
      const assign = assignRes.rows[0] ?? null;
      const catalogMap = new Map(catalogRes.rows.map((row) => [row.code, row]));

      const sourceMap = new Map<string, Set<'MEMBERSHIP_GRANT' | 'PROFILE' | 'PERMISSION_SET'>>();
      const addSource = (code: string, src: 'MEMBERSHIP_GRANT' | 'PROFILE' | 'PERMISSION_SET') => {
        if (!sourceMap.has(code)) {
          sourceMap.set(code, new Set());
        }
        sourceMap.get(code)!.add(src);
      };

      for (const g of targetRow.grants ?? []) addSource(g, 'MEMBERSHIP_GRANT');
      for (const r of profilePermRes.rows) addSource(r.permission_code, 'PROFILE');
      for (const r of permSetPermRes.rows) addSource(r.permission_code, 'PERMISSION_SET');

      const effectivePermissions = Array.from(sourceMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([code, srcs]) => {
          const meta = catalogMap.get(code);
          return {
            code,
            objectName: meta?.object_name ?? 'custom',
            action: meta?.action ?? 'READ',
            sources: Array.from(srcs)
          };
        });

      const denialReasons: string[] = [];
      const accountActive = targetRow.user_status === 'ACTIVE';
      if (!accountActive) denialReasons.push(`User account status is ${targetRow.user_status}`);
      if (!targetRow.membership_active) denialReasons.push('Tenant membership is suspended/inactive');
      if (!['ACTIVE', 'TRIAL'].includes(targetRow.tenant_status)) {
        denialReasons.push(`Tenant lifecycle status is ${targetRow.tenant_status}`);
      }
      const nowMs = Date.now();
      const subEndsMs = sub ? Date.parse(sub.ends_at) : NaN;
      const graceEndsMs = sub?.grace_ends_at ? Date.parse(sub.grace_ends_at) : NaN;
      const subValid =
        sub &&
        ((['ACTIVE', 'TRIAL'].includes(sub.status) && Number.isFinite(subEndsMs) && subEndsMs > nowMs) ||
          (sub.status === 'GRACE_PERIOD' && Number.isFinite(graceEndsMs) && graceEndsMs > nowMs));
      if (!subValid) {
        denialReasons.push(
          sub ? `Tenant subscription is ${sub.status} (expired/inactive)` : 'No active tenant subscription'
        );
      }
      if (!lic || lic.tenant_license_status === 'SUSPENDED' || Date.parse(lic.tenant_license_expires_at) <= nowMs) {
        denialReasons.push('Tenant commercial license is suspended or expired');
      }
      if (!lic?.assign_status || lic.assign_status !== 'ACTIVE') {
        denialReasons.push('User does not hold an active assigned license seat');
      } else {
        if (lic.assign_expires_at && Date.parse(lic.assign_expires_at) <= nowMs) {
          denialReasons.push('Assigned user license has expired');
        }
        if (lic.lt_active === false) {
          denialReasons.push('Assigned license type is inactive');
        }
      }
      if (effectivePermissions.length === 0) {
        denialReasons.push('User has zero effective permissions across membership, profile, and permission sets');
      }

      const isReadOnly =
        Boolean(lic?.is_read_only) ||
        lic?.tenant_license_status === 'READ_ONLY' ||
        sub?.status === 'GRACE_PERIOD';

      return {
        userId: targetRow.user_id,
        email: targetRow.email,
        displayName: targetRow.display_name,
        evaluatedAt: new Date().toISOString(),
        accountActive,
        membershipActive: targetRow.membership_active,
        membershipRole: targetRow.membership_role,
        tenantStatus: targetRow.tenant_status,
        subscriptionStatus: sub?.status ?? null,
        subscriptionEndsAt: sub?.ends_at ?? null,
        licenseStatus: lic?.assign_status ?? null,
        licenseTypeCode: lic?.lt_code ?? null,
        licenseTypeName: lic?.lt_name ?? null,
        licenseExpiresAt: lic?.assign_expires_at ?? null,
        isReadOnly,
        allowedModules: lic?.allowed_modules ?? [],
        profile: assign?.profile_id
          ? {
              id: assign.profile_id,
              code: assign.profile_code!,
              name: assign.profile_name!,
              is_system: Boolean(assign.profile_is_system)
            }
          : null,
        roleHierarchy: assign?.role_id
          ? { id: assign.role_id, code: assign.role_code!, name: assign.role_name! }
          : null,
        permissionSets: permSetAssignRes.rows,
        enabledTenantFeatures: featRes.rows.map((r) => r.feature_code),
        effectivePermissions,
        fieldPermissions: fieldPermRes.rows.map((fp) => ({
          objectName: fp.object_name,
          fieldName: fp.field_name,
          canRead: fp.can_read,
          canEdit: isReadOnly ? false : fp.can_edit,
          source: assign?.profile_name ?? 'Profile'
        })),
        organizationScope: orgRes.rows,
        branchScope: branchRes.rows,
        warehouseScope: whRes.rows,
        denialReasons
      };
    });
  }

  @Delete('tenants/:id/users/:userId')
  @ApiOperation({ summary: 'Remove a tenant membership and revoke active license seat' })
  async removeUser(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetUserId = validateInput(uuidSchema, rawUserId);

    if (targetUserId === identity.id) {
      throw new BadRequestException('Cannot remove your own membership');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

      const targetMembership = (
        await client.query<{ role: TenantRole; active: boolean }>(
          `SELECT role, active
           FROM sv_control.membership
           WHERE tenant_id = $1 AND user_id = $2
           FOR UPDATE`,
          [tenantId, targetUserId]
        )
      ).rows[0];
      if (!targetMembership) {
        throw new NotFoundException('Tenant membership not found');
      }
      if (targetMembership.role === 'OWNER' && ctx.role !== 'OWNER') {
        throw new ForbiddenException('Only a tenant OWNER can remove another OWNER');
      }
      if (targetMembership.role === 'OWNER' && targetMembership.active) {
        const owners = await client.query<{ user_id: string }>(
          `SELECT user_id
           FROM sv_control.membership
           WHERE tenant_id = $1 AND role = 'OWNER' AND active = true
           FOR UPDATE`,
          [tenantId]
        );
        if ((owners.rowCount ?? 0) <= 1) {
          throw new ConflictException('Cannot remove the last active tenant OWNER');
        }
      }

      await client.query(
        `UPDATE sv_control.membership SET active = false WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, targetUserId]
      );
      const rev = await client.query<{ license_type_id: string | null }>(
        `UPDATE sv_control.license_assignment
         SET status = 'REVOKED', revoked_at = now()
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         RETURNING license_type_id`,
        [tenantId, targetUserId]
      );
      if (rev.rowCount) {
        await assertAndConsumeQuota(client, tenantId, 'active_users', -1);
        await client.query(
          `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
           VALUES ($1, $2, $3, 'REVOKED', $4, 'Membership removed')`,
          [tenantId, targetUserId, rev.rows[0]?.license_type_id ?? null, identity.id]
        );
      }
      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'MEMBERSHIP_REMOVED', 'membership', $3, $4)`,
        [tenantId, identity.id, targetUserId, JSON.stringify({ role: targetMembership.role })]
      );
      return { ok: true };
    });
  }
}
