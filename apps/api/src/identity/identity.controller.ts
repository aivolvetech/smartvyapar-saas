import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { InvitationDto, TenantUserDto } from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota, consumeInvitationSeatQuota } from '../common/quota.helper.js';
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
      const invitation = (
        await client.query<{
          id: string;
          tenant_id: string;
          email: string;
          role: 'OWNER' | 'ADMIN' | 'OPERATOR';
          status: string;
          expires_at: string;
        }>(
          `SELECT id, tenant_id, email, role, status, expires_at
           FROM sv_auth.user_invitation
           WHERE token_hash = $1
           FOR UPDATE`,
          [tokenHash]
        )
      ).rows[0];

      if (
        !invitation ||
        invitation.status !== 'PENDING' ||
        Date.parse(invitation.expires_at) <= Date.now()
      ) {
        throw new BadRequestException('Invitation is invalid, expired, or already used');
      }

      if (identity.email && identity.email.toLowerCase() !== invitation.email.toLowerCase()) {
        throw new BadRequestException('Authenticated email does not match invitation');
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        invitation.tenant_id
      ]);

      const seatStats = (
        await client.query<{
          seats: number;
          expires_at: string;
          default_license_type_id: string | null;
          default_validity_days: number | null;
          assigned: number;
          sub_status: string | null;
          sub_ends_at: string | null;
          sub_grace_ends_at: string | null;
          tenant_status: string;
        }>(
          `SELECT l.seats, l.expires_at, l.license_type_id AS default_license_type_id,
                  lt.default_validity_days,
                  (SELECT count(*)::int FROM sv_control.license_assignment la WHERE la.tenant_id = $1 AND la.status = 'ACTIVE') AS assigned,
                  sub.status AS sub_status, sub.ends_at AS sub_ends_at, sub.grace_ends_at AS sub_grace_ends_at,
                  t.status AS tenant_status
           FROM sv_control.tenant t
           JOIN sv_control.license l ON l.tenant_id = t.id
           LEFT JOIN sv_control.license_type lt ON lt.id = l.license_type_id AND lt.active = true
           LEFT JOIN LATERAL (
             SELECT status, ends_at, grace_ends_at FROM sv_control.subscription
             WHERE tenant_id = t.id ORDER BY created_at DESC LIMIT 1
           ) sub ON true
           WHERE t.id = $1 AND l.status = 'ACTIVE' AND l.expires_at > now()`,
          [invitation.tenant_id]
        )
      ).rows[0];

      const nowMs = Date.now();
      const subOk =
        seatStats &&
        (seatStats.tenant_status === 'ACTIVE' || seatStats.tenant_status === 'TRIAL') &&
        (((seatStats.sub_status === 'ACTIVE' || seatStats.sub_status === 'TRIAL') &&
          seatStats.sub_ends_at &&
          Date.parse(seatStats.sub_ends_at) > nowMs) ||
          (seatStats.sub_status === 'GRACE_PERIOD' &&
            seatStats.sub_grace_ends_at &&
            Date.parse(seatStats.sub_grace_ends_at) > nowMs));

      if (!seatStats || !subOk || !seatStats.default_license_type_id || seatStats.assigned >= seatStats.seats) {
        throw new ConflictException('Tenant subscription inactive, or license seats exhausted');
      }

      const resolvedExpiry = new Date(
        Math.min(
          Date.parse(seatStats.expires_at),
          nowMs + (seatStats.default_validity_days ?? 365) * 86_400_000
        )
      ).toISOString();

      await consumeInvitationSeatQuota(client, invitation.tenant_id, invitation.id);

      const defaultGrants =
        invitation.role === 'OWNER' || invitation.role === 'ADMIN'
          ? [
              'core.context.read',
              'core.preference.write',
              'admin.users',
              'admin.organization',
              'admin.access',
              'admin.licensing',
              'admin.subscription'
            ]
          : ['core.context.read', 'core.preference.write'];

      await client.query(
        `INSERT INTO sv_auth.user (id, email, display_name, status)
         VALUES ($1, lower($2), $3, 'ACTIVE')
         ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name`,
        [identity.id, invitation.email, data.displayName]
      );

      await client.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, active, role, grants)
         VALUES ($1, $2, true, $3, $4)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET active = true, role = excluded.role, grants = excluded.grants`,
        [invitation.tenant_id, identity.id, invitation.role, defaultGrants]
      );

      await client.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, status, license_type_id, expires_at, assigned_by)
         VALUES ($1, $2, 'ACTIVE', $3, $4, $2)
         ON CONFLICT DO NOTHING`,
        [invitation.tenant_id, identity.id, seatStats.default_license_type_id, resolvedExpiry]
      );

      await client.query(
        `INSERT INTO sv_control.license_history (tenant_id, user_id, license_type_id, action, actor, reason)
         VALUES ($1, $2, $3, 'ASSIGNED', $2, 'Invitation accepted onboarding')`,
        [invitation.tenant_id, identity.id, seatStats.default_license_type_id]
      );

      await client.query(
        `UPDATE sv_auth.user_invitation SET status = 'ACCEPTED' WHERE id = $1`,
        [invitation.id]
      );

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_ACCEPTED', 'user_invitation', $3, $4)`,
        [invitation.tenant_id, identity.id, invitation.id, JSON.stringify({ role: invitation.role })]
      );

      return { tenantId: invitation.tenant_id, role: invitation.role };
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
