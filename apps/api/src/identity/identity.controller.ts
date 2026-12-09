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
  Param,
  Patch,
  Post,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { InvitationDto, TenantUserDto } from '@sv/shared-types';
import { hashPassword } from 'better-auth/crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const createInvitationSchema = z
  .object({
    email: z.email().max(320),
    role: z.enum(['OWNER', 'ADMIN', 'OPERATOR'])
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

function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

@ApiTags('Identity & Invitations')
@ApiBearerAuth()
@Controller('v1')
export class IdentityController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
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
        `SELECT id, tenant_id, email, role, status, expires_at, created_at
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
  ): Promise<{ id: string; token: string; expiresAt: string }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createInvitationSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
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

      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = hashInvitationToken(rawToken);
      const inserted = (
        await client.query<{ id: string; expires_at: string }>(
          `INSERT INTO sv_auth.user_invitation
             (tenant_id, email, role, token_hash, status, invited_by, expires_at)
           VALUES ($1, lower($2), $3, $4, 'PENDING', $5, now() + interval '72 hours')
           RETURNING id, expires_at`,
          [tenantId, data.email, data.role, tokenHash, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_CREATED', 'user_invitation', $3, $4)`,
        [tenantId, identity.id, inserted.id, JSON.stringify({ email: data.email, role: data.role })]
      );

      return { id: inserted.id, token: rawToken, expiresAt: inserted.expires_at };
    });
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
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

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
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });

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
      return { ok: true };
    });
  }
}
