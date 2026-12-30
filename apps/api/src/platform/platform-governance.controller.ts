import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { isValidTenantTransition } from '@sv/authorization';
import type {
  FeatureCatalogDto,
  InvitationDto,
  PlatformOperatorDto,
  SubscriptionPlanDto,
  TenantLifecycleStatus
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { EmailService, type EmailDeliveryResult } from '../notifications/email.service.js';
import { verifyPlatformOperator } from './platform-guard.helper.js';

const onboardSchema = z
  .object({
    idempotencyKey: z.string().min(8).max(128),
    tenantName: z.string().trim().min(1).max(160),
    tenantCode: z.string().regex(/^[a-z0-9-]{2,64}$/),
    companyName: z.string().trim().min(1).max(200),
    contactPerson: z.string().trim().min(1).max(120),
    contactEmail: z.email().max(320),
    contactPhone: z.string().trim().max(40).optional(),
    billingAddress: z.string().trim().max(500).optional(),
    countryCode: z.string().length(2).default('IN'),
    timezone: z.string().trim().default('Asia/Kolkata'),
    currencyCode: z.string().length(3).default('INR'),
    planId: z.uuid(),
    seats: z.number().int().min(1).max(100000),
    expiresAt: z.iso.datetime({ offset: true }),
    featureCodes: z.array(z.string().min(1)).max(50),
    initialOrgCode: z.string().regex(/^[A-Z0-9_-]{2,32}$/),
    initialOrgName: z.string().trim().min(1).max(160),
    initialOrgLegalName: z.string().trim().min(1).max(200),
    adminName: z.string().trim().min(1).max(120).optional(),
    adminEmail: z.email().max(320),
    mfaRequiredForAll: z.boolean().default(true)
  })
  .strict();

const transitionStatusSchema = z
  .object({
    status: z.enum(['TRIAL', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'ARCHIVED']),
    reason: z.string().trim().min(5).max(500)
  })
  .strict();

const createPlanSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    billingInterval: z.enum(['MONTHLY', 'ANNUAL', 'CUSTOM']),
    maxSeats: z.number().int().min(1).max(100000),
    monthlyPriceMinor: z.number().int().min(0),
    currencyCode: z.string().length(3).default('INR')
  })
  .strict();

const createOperatorSchema = z
  .object({
    userId: z.uuid(),
    email: z.email().max(320),
    role: z.enum([
      'SUPER_ADMIN',
      'PLATFORM_ADMIN',
      'BILLING_ADMIN',
      'SUPPORT_ADMIN',
      'SECURITY_AUDITOR',
      'READ_ONLY'
    ])
  })
  .strict();

const updateOperatorSchema = z
  .object({
    role: z
      .enum([
        'SUPER_ADMIN',
        'PLATFORM_ADMIN',
        'BILLING_ADMIN',
        'SUPPORT_ADMIN',
        'SECURITY_AUDITOR',
        'READ_ONLY'
      ])
      .optional(),
    active: z.boolean().optional()
  })
  .strict();

@ApiTags('Platform Governance')
@ApiBearerAuth()
@Controller('v1/platform')
export class PlatformGovernanceController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(EmailService) private readonly emailService?: EmailService
  ) {}

  @Post('tenants/onboard')
  @ApiOperation({ summary: 'Atomic idempotent 7-step tenant onboarding' })
  async onboardTenant(@Req() req: Request, @Body() body: unknown) {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(onboardSchema, body);
    const resolvedAdminName = (data.adminName ?? data.contactPerson).trim();

    const provisioned = await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);

      const existingJob = (
        await client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM sv_control.onboarding_job WHERE idempotency_key = $1 FOR UPDATE`,
          [data.idempotencyKey]
        )
      ).rows[0];

      if (existingJob) {
        return {
          tenantId: existingJob.tenant_id,
          organizationId: existingJob.tenant_id,
          invitationId: undefined as string | undefined,
          invitationToken: '[REDACTED_REPLAY]',
          expiresAt: undefined as string | undefined,
          replayed: true
        };
      }

      const plan = (
        await client.query<{
          id: string;
          max_seats: number;
          max_organizations: number;
          max_branches: number;
          max_warehouses: number;
          max_custom_objects: number;
          max_custom_fields: number;
          max_automation_executions: number;
          storage_limit_mb: number;
          code: string;
        }>(
          `SELECT id, max_seats, max_organizations, max_branches, max_warehouses,
                  max_custom_objects, max_custom_fields, max_automation_executions, storage_limit_mb, code
           FROM sv_control.subscription_plan WHERE id = $1 AND active = true`,
          [data.planId]
        )
      ).rows[0];
      if (!plan) {
        throw new BadRequestException('Unknown or inactive subscription plan');
      }
      if (plan.code !== 'custom' && data.seats > plan.max_seats) {
        throw new BadRequestException('Requested seats exceed plan maximum');
      }

      const slugExists = await client.query('SELECT 1 FROM sv_control.tenant WHERE slug = $1', [
        data.tenantCode
      ]);
      if (slugExists.rowCount) {
        throw new ConflictException('Tenant code already exists');
      }

      const tenant = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_control.tenant
             (name, slug, status, company_name, contact_person, contact_email, contact_phone, billing_address, country_code)
           VALUES ($1, $2, 'ACTIVE', $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [
            data.tenantName,
            data.tenantCode,
            data.companyName,
            data.contactPerson,
            data.contactEmail,
            data.contactPhone ?? null,
            data.billingAddress ?? null,
            data.countryCode
          ]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.tenant_settings
           (tenant_id, timezone, currency_code, mfa_required_for_all, mfa_policy_updated_at)
         VALUES ($1, $2, $3, $4, now())`,
        [tenant.id, data.timezone, data.currencyCode, data.mfaRequiredForAll]
      );

      const subRow = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_control.subscription (tenant_id, plan_id, status, billing_cycle, starts_at, ends_at)
           VALUES ($1, $2, 'ACTIVE', 'MONTHLY', now(), $3)
           RETURNING id`,
          [tenant.id, data.planId, data.expiresAt]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.subscription_history
           (tenant_id, subscription_id, action, new_plan_id, new_status, actor, reason)
         VALUES ($1, $2, 'CREATED', $3, 'ACTIVE', $4, 'Initial tenant onboarding')`,
        [tenant.id, subRow.id, data.planId, identity.id]
      );

      const defaultLt = (
        await client.query<{ id: string }>(
          `SELECT id FROM sv_control.license_type WHERE code = 'full_business_user' LIMIT 1`
        )
      ).rows[0];

      await client.query(
        `INSERT INTO sv_control.license (tenant_id, status, seats, license_type_id, expires_at)
         VALUES ($1, 'ACTIVE', $2, $3, $4)`,
        [tenant.id, data.seats, defaultLt?.id ?? null, data.expiresAt]
      );

      if (defaultLt) {
        await client.query(
          `INSERT INTO sv_control.tenant_license_allocation (tenant_id, license_type_id, allocated_seats, active)
           VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`,
          [tenant.id, defaultLt.id, data.seats]
        );
      }

      for (const [metric, used, limit] of [
        ['active_users', 0, data.seats],
        ['organizations', 1, plan.max_organizations],
        ['branches', 0, plan.max_branches],
        ['warehouses', 0, plan.max_warehouses],
        ['custom_objects', 0, plan.max_custom_objects],
        ['custom_fields', 0, plan.max_custom_fields],
        ['automation_executions', 0, plan.max_automation_executions],
        ['file_storage_mb', 0, plan.storage_limit_mb]
      ] as Array<[string, number, number]>) {
        await client.query(
          `INSERT INTO sv_control.tenant_quota_usage (tenant_id, metric_code, used_count, limit_value)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, metric_code)
           DO UPDATE SET used_count = excluded.used_count, limit_value = excluded.limit_value`,
          [tenant.id, metric, used, limit]
        );
      }

      for (const code of data.featureCodes) {
        await client.query(
          `INSERT INTO sv_control.entitlement (tenant_id, feature_code, enabled)
           VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
          [tenant.id, code]
        );
      }

      const orgRes = (
        await client.query<{ org_id: string }>(
          `SELECT sv_control.provision_initial_organization($1, $2, $3, $4) AS org_id`,
          [tenant.id, data.initialOrgCode, data.initialOrgName, data.initialOrgLegalName]
        )
      ).rows[0]!;

      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
      const inv = (
        await client.query<{ id: string; expires_at: string }>(
          `INSERT INTO sv_auth.user_invitation
             (tenant_id, email, recipient_name, role, token_hash, status, invited_by, expires_at)
           VALUES ($1, lower($2), $3, 'OWNER', $4, 'PENDING', $5, now() + interval '72 hours')
           RETURNING id, expires_at`,
          [tenant.id, data.adminEmail, resolvedAdminName, tokenHash, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.onboarding_job (idempotency_key, tenant_id, admin_email, invitation_id)
         VALUES ($1, $2, lower($3), $4)`,
        [data.idempotencyKey, tenant.id, data.adminEmail, inv.id]
      );

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, after_state)
         VALUES ($1, $2, 'TENANT_ONBOARDED', 'tenant', $4, 'SUCCESS', $3)`,
        [tenant.id, identity.id, JSON.stringify({ code: data.tenantCode, planId: data.planId }), tenant.id]
      );

      return {
        tenantId: tenant.id,
        organizationId: orgRes.org_id,
        invitationId: inv.id,
        invitationToken: rawToken,
        expiresAt: inv.expires_at,
        replayed: false
      };
    });

    if (provisioned.replayed || !provisioned.invitationId || !provisioned.expiresAt) {
      return {
        tenantId: provisioned.tenantId,
        organizationId: provisioned.organizationId,
        invitationToken: provisioned.invitationToken,
        replayed: provisioned.replayed
      };
    }

    const emailDelivery: EmailDeliveryResult = this.emailService
      ? await this.emailService.sendInvitationEmail({
          toEmail: data.adminEmail.toLowerCase(),
          recipientName: resolvedAdminName,
          companyName: data.companyName,
          role: 'OWNER',
          activationToken: provisioned.invitationToken,
          expiresAt: provisioned.expiresAt
        })
      : {
          status: 'NOT_CONFIGURED',
          provider: 'none',
          error: 'Email service unavailable.'
        };

    await this.databaseService.withPlatform(async (client) => {
      await client.query(
        `UPDATE sv_auth.user_invitation
         SET email_delivery_status = $2,
             email_sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE email_sent_at END,
             email_error = $3
         WHERE id = $1`,
        [provisioned.invitationId, emailDelivery.status, emailDelivery.error ?? null]
      );
    });

    return {
      tenantId: provisioned.tenantId,
      organizationId: provisioned.organizationId,
      invitationId: provisioned.invitationId,
      invitationToken: provisioned.invitationToken,
      replayed: false,
      emailDelivery
    };
  }

  @Get('tenants/:id/invitations')
  @ApiOperation({ summary: 'List tenant invitations for Platform Admin visibility and delivery tracking' })
  async listTenantInvitations(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<InvitationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, [
        'SUPER_ADMIN',
        'PLATFORM_ADMIN',
        'SUPPORT_ADMIN',
        'SECURITY_AUDITOR'
      ]);
      const res = await client.query<InvitationDto>(
        `SELECT id, tenant_id, email, recipient_name, role, status, expires_at, created_at,
                email_delivery_status, email_sent_at, email_error, resend_count, last_resent_at
         FROM sv_auth.user_invitation
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [tenantId]
      );
      return res.rows;
    });
  }

  @Post('tenants/:id/invitations/:invitationId/resend')
  @ApiOperation({ summary: 'Rotate token and resend a pending tenant invitation email' })
  async resendTenantInvitation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('invitationId') rawInvId: string
  ): Promise<{ id: string; expiresAt: string; emailDelivery: EmailDeliveryResult }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const invitationId = validateInput(uuidSchema, rawInvId);

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');

    const updated = await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);

      const tenant = (
        await client.query<{ company_name: string; status: string }>(
          `SELECT company_name, status FROM sv_control.tenant WHERE id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (!tenant || !['ACTIVE', 'TRIAL'].includes(tenant.status)) {
        throw new BadRequestException('Tenant must be ACTIVE or TRIAL to resend an invitation');
      }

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
        throw new NotFoundException('Pending or expired invitation not found for this tenant');
      }

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_RESENT', 'user_invitation', $3, $4)`,
        [tenantId, identity.id, row.id, JSON.stringify({ email: row.email, role: row.role })]
      );

      return { ...row, companyName: tenant.company_name };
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

    await this.databaseService.withPlatform(async (client) => {
      await client.query(
        `UPDATE sv_auth.user_invitation
         SET email_delivery_status = $2,
             email_sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE email_sent_at END,
             email_error = $3
         WHERE id = $1`,
        [updated.id, emailDelivery.status, emailDelivery.error ?? null]
      );
    });

    return {
      id: updated.id,
      expiresAt: updated.expires_at,
      emailDelivery
    };
  }

  @Delete('tenants/:id/invitations/:invitationId')
  @ApiOperation({ summary: 'Revoke a pending tenant invitation from Platform Admin' })
  async revokeTenantInvitation(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('invitationId') rawInvId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const invitationId = validateInput(uuidSchema, rawInvId);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      const res = await client.query(
        `UPDATE sv_auth.user_invitation
         SET status = 'REVOKED'
         WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
        [tenantId, invitationId]
      );
      if (!res.rowCount) {
        throw new NotFoundException('Pending invitation not found');
      }
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'INVITATION_REVOKED', 'user_invitation', $3, $4)`,
        [tenantId, identity.id, invitationId, JSON.stringify({ scope: 'platform' })]
      );
      return { ok: true };
    });
  }

  @Patch('tenants/:id/status')
  @ApiOperation({ summary: 'Explicit validated tenant lifecycle status transition' })
  async transitionTenantStatus(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(transitionStatusSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      const current = (
        await client.query<{ status: TenantLifecycleStatus }>(
          `SELECT status FROM sv_control.tenant WHERE id = $1 FOR UPDATE`,
          [tenantId]
        )
      ).rows[0];
      if (!current) {
        throw new BadRequestException('Unknown tenant');
      }
      if (!isValidTenantTransition(current.status, data.status)) {
        throw new BadRequestException(`Invalid transition from ${current.status} to ${data.status}`);
      }

      await client.query(
        `UPDATE sv_control.tenant
         SET status = $2,
             archived_at = CASE WHEN $2 = 'ARCHIVED' THEN now() ELSE archived_at END,
             updated_at = now()
         WHERE id = $1`,
        [tenantId, data.status]
      );
      await client.query(
        `INSERT INTO sv_control.tenant_status_history (tenant_id, previous_status, new_status, reason, changed_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, current.status, data.status, data.reason, identity.id]
      );
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, reason, outcome, before_state, after_state)
         VALUES ($1, $2, 'TENANT_STATUS_TRANSITION', 'tenant', $6, $3, 'SUCCESS', $4, $5)`,
        [
          tenantId,
          identity.id,
          data.reason,
          JSON.stringify({ status: current.status }),
          JSON.stringify({ status: data.status }),
          tenantId
        ]
      );
      return { ok: true };
    });
  }

  @Get('plans')
  @ApiOperation({ summary: 'List subscription plans' })
  async listPlans(@Req() req: Request): Promise<SubscriptionPlanDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<SubscriptionPlanDto>(
          `SELECT id, code, name, description, billing_interval, max_seats,
                  max_organizations, max_branches, max_warehouses,
                  storage_limit_mb, api_rate_limit_rpm, trial_days,
                  monthly_price_minor::text, currency_code, active
           FROM sv_control.subscription_plan
           ORDER BY monthly_price_minor ASC`
        )
      ).rows;
    });
  }

  @Post('plans')
  @ApiOperation({ summary: 'Create subscription plan' })
  async createPlan(@Req() req: Request, @Body() body: unknown): Promise<SubscriptionPlanDto> {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(createPlanSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'BILLING_ADMIN']);
      return (
        await client.query<SubscriptionPlanDto>(
          `INSERT INTO sv_control.subscription_plan
             (code, name, description, billing_interval, max_seats, monthly_price_minor, currency_code)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, code, name, description, billing_interval, max_seats,
                     max_organizations, max_branches, max_warehouses,
                     storage_limit_mb, api_rate_limit_rpm, trial_days,
                     monthly_price_minor::text, currency_code, active`,
          [
            data.code,
            data.name,
            data.description ?? '',
            data.billingInterval,
            data.maxSeats,
            data.monthlyPriceMinor,
            data.currencyCode
          ]
        )
      ).rows[0]!;
    });
  }

  @Get('features')
  @ApiOperation({ summary: 'List central commercial feature catalog' })
  async listFeatures(@Req() req: Request): Promise<FeatureCatalogDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<FeatureCatalogDto>(
          `SELECT code, label, category, implementation_available, depends_on
           FROM sv_control.feature_catalog
           ORDER BY category, label`
        )
      ).rows;
    });
  }

  @Get('operators')
  @ApiOperation({ summary: 'List platform operators' })
  async listOperators(@Req() req: Request): Promise<PlatformOperatorDto[]> {
    const identity = await this.authService.verifyRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<PlatformOperatorDto>(
          `SELECT user_id, email, role, active, created_at
           FROM sv_control.operator
           ORDER BY created_at ASC`
        )
      ).rows;
    });
  }

  @Post('operators')
  @ApiOperation({ summary: 'Register platform operator (SUPER_ADMIN only)' })
  async createOperator(@Req() req: Request, @Body() body: unknown): Promise<PlatformOperatorDto> {
    const identity = await this.authService.verifyRequest(req);
    const data = validateInput(createOperatorSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN']);
      const created = (
        await client.query<PlatformOperatorDto>(
          `INSERT INTO sv_control.operator (user_id, email, role, active)
           VALUES ($1, lower($2), $3, true)
           RETURNING user_id, email, role, active, created_at`,
          [data.userId, data.email, data.role]
        )
      ).rows[0]!;
      await client.query(
        `INSERT INTO sv_control.audit (actor, action, entity_type, entity_id, outcome, after_state)
         VALUES ($1, 'OPERATOR_CREATED', 'operator', $2, 'SUCCESS', $3)`,
        [identity.id, data.userId, JSON.stringify({ role: data.role })]
      );
      return created;
    });
  }

  @Patch('operators/:userId')
  @ApiOperation({ summary: 'Update operator role/status (prevents removing last active SUPER_ADMIN)' })
  async updateOperator(
    @Req() req: Request,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const targetUserId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(updateOperatorSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN']);
      const current = (
        await client.query<{ role: string; active: boolean }>(
          `SELECT role, active FROM sv_control.operator WHERE user_id = $1 FOR UPDATE`,
          [targetUserId]
        )
      ).rows[0];
      if (!current) {
        throw new BadRequestException('Unknown operator');
      }

      const removingSuperAdmin =
        current.role === 'SUPER_ADMIN' &&
        current.active &&
        (data.active === false || (data.role && data.role !== 'SUPER_ADMIN'));

      if (removingSuperAdmin) {
        const superCount =
          (
            await client.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM sv_control.operator WHERE role = 'SUPER_ADMIN' AND active = true`
            )
          ).rows[0]?.n ?? 0;
        if (superCount <= 1) {
          throw new ConflictException('Cannot suspend or demote the last active SUPER_ADMIN');
        }
      }

      await client.query(
        `UPDATE sv_control.operator
         SET role = COALESCE($2, role), active = COALESCE($3, active)
         WHERE user_id = $1`,
        [targetUserId, data.role ?? null, data.active ?? null]
      );
      return { ok: true };
    });
  }
}
