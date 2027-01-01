import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  AuditLogDto,
  PlatformAuthSessionDto,
  PlatformDashboardDto,
  PlatformSecurityPolicyConfigDto,
  PlatformTenantDetailDto,
  PlatformTenantSummary,
  SecurityAlertDto,
  TenantAuthEventDto,
  TenantMfaPolicy,
  TenantMfaPolicyDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import {
  AccountSecurityService,
  loadEffectiveSecurityPolicyConfig
} from '../auth/account-security.service.js';
import { AuthService } from '../auth/auth.service.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import {
  verifyPlatformOperator,
  verifyPlatformOperatorSession
} from './platform-guard.helper.js';

const licenseUpdateSchema = z
  .object({
    status: z.enum(['ACTIVE', 'READ_ONLY', 'SUSPENDED']),
    seats: z.number().int().min(1).max(100000),
    expiresAt: z.iso.datetime({ offset: true })
  })
  .strict();

const featureUpdateSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
    enabled: z.boolean()
  })
  .strict();

const supportSessionSchema = z
  .object({
    tenantId: z.uuid(),
    reason: z.string().trim().min(10).max(500),
    accessScope: z.enum(['METADATA_ONLY', 'DIAGNOSTICS']),
    durationMinutes: z.number().int().min(5).max(240).default(30)
  })
  .strict();

const mfaPolicyUpdateSchema = z
  .object({
    mfaPolicy: z.enum(['REQUIRED', 'OPTIONAL', 'DISABLED']),
    confirm: z.literal(true),
    reason: z.string().trim().min(5).max(500)
  })
  .strict();

const securityConfigUpdateSchema = z
  .object({
    tenantId: z.uuid().optional(),
    maxFailedAttempts: z.number().int().min(3).max(20).optional(),
    lockoutDurationMinutes: z.number().int().min(1).max(1440).optional(),
    progressiveDelayMs: z.number().int().min(0).max(5000).optional(),
    suspiciousFailureThreshold: z.number().int().min(2).max(20).optional(),
    newDeviceAlertEnabled: z.boolean().optional(),
    suspiciousAlertEnabled: z.boolean().optional(),
    passwordMinLength: z.number().int().min(10).max(64).optional(),
    blockCompromisedPasswords: z.boolean().optional(),
    confirm: z.literal(true),
    reason: z.string().trim().min(5).max(500)
  })
  .strict();

const securityActionReasonSchema = z
  .object({
    confirm: z.literal(true),
    reason: z.string().trim().min(5).max(500)
  })
  .strict();

@ApiTags('Platform Control Center')
@ApiBearerAuth()
@Controller('v1/platform')
export class PlatformController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(AccountSecurityService) private readonly accountSecurityService?: AccountSecurityService
  ) {}

  @Get('auth/session')
  @ApiOperation({ summary: 'Verify active platform operator identity, role, portal scope, and MFA status' })
  async getAuthSession(@Req() req: Request): Promise<PlatformAuthSessionDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      const op = await verifyPlatformOperatorSession(client, identity);
      return {
        authenticated: true,
        operatorAuthorized: true,
        mfaVerified: identity.aal === 'aal2',
        aal: identity.aal,
        portalScope: identity.portalScope ?? 'PLATFORM',
        userId: op.userId,
        email: identity.email,
        role: op.role
      };
    });
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Platform dashboard metrics computed from live control-plane data' })
  async getDashboard(@Req() req: Request): Promise<PlatformDashboardDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);

      const tenantCounts = (
        await client.query<{
          total: number;
          active: number;
          trial: number;
          suspended: number;
          expired: number;
        }>(
          `SELECT
             count(*)::int AS total,
             count(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
             count(*) FILTER (WHERE status = 'TRIAL')::int AS trial,
             count(*) FILTER (WHERE status = 'SUSPENDED')::int AS suspended,
             count(*) FILTER (WHERE status = 'EXPIRED')::int AS expired
           FROM sv_control.tenant`
        )
      ).rows[0]!;

      const licenseStats = (
        await client.query<{
          purchased: number;
          assigned: number;
          active_subs: number;
          expiring_subs: number;
          users_total: number;
        }>(
          `SELECT
             COALESCE((SELECT sum(seats)::int FROM sv_control.license WHERE status = 'ACTIVE'), 0) AS purchased,
             (SELECT count(*)::int FROM sv_control.membership WHERE active) AS assigned,
             (SELECT count(*)::int FROM sv_control.subscription WHERE status = 'ACTIVE') AS active_subs,
             (SELECT count(*)::int FROM sv_control.subscription WHERE status = 'ACTIVE' AND ends_at <= now() + interval '30 days') AS expiring_subs,
             (SELECT count(DISTINCT user_id)::int FROM sv_control.membership WHERE active) AS users_total`
        )
      ).rows[0]!;

      const recentActivities = (
        await client.query<AuditLogDto>(
          `SELECT id::text, tenant_id, actor, action, entity_type, entity_id, outcome, reason, created_at
           FROM sv_control.audit
           ORDER BY created_at DESC
           LIMIT 15`
        )
      ).rows;

      const dbOk = await this.databaseService.ping();

      return {
        totalTenants: tenantCounts.total,
        activeTenants: tenantCounts.active,
        trialTenants: tenantCounts.trial,
        suspendedTenants: tenantCounts.suspended,
        expiredTenants: tenantCounts.expired,
        totalRegisteredUsers: licenseStats.users_total,
        activeSubscriptions: licenseStats.active_subs,
        purchasedLicenses: licenseStats.purchased,
        assignedLicenses: licenseStats.assigned,
        availableLicenses: Math.max(0, licenseStats.purchased - licenseStats.assigned),
        expiringSubscriptions: licenseStats.expiring_subs,
        apiHealth: 'healthy',
        databaseHealth: !this.databaseService.isConfigured
          ? 'unconfigured'
          : dbOk
            ? 'healthy'
            : 'unavailable',
        authHealth: this.authService.isConfigured ? 'healthy' : 'unconfigured',
        recentActivities
      };
    });
  }

  @Get('tenants')
  @ApiOperation({ summary: 'List tenants and license summary' })
  async listTenants(@Req() req: Request): Promise<PlatformTenantSummary[]> {
    const identity = await this.authService.verifyPlatformRequest(req);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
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

  @Get('tenants/:id')
  @ApiOperation({ summary: 'Get detailed tenant profile and settings' })
  async getTenantDetail(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<PlatformTenantDetailDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      const row = (
        await client.query<PlatformTenantDetailDto>(
          `SELECT t.id, t.name, t.slug, t.status, t.company_name, t.contact_person,
                  t.contact_email, t.contact_phone, t.billing_address, t.country_code,
                  t.trial_ends_at, t.created_at,
                  l.status AS license_status, l.seats, l.expires_at,
                  (SELECT count(*)::int FROM sv_control.membership m WHERE m.tenant_id = t.id AND m.active) AS assigned_seats,
                  ts.timezone, ts.currency_code, ts.locale,
                  COALESCE(ts.mfa_policy, CASE WHEN ts.mfa_required_for_all = true THEN 'REQUIRED' ELSE 'OPTIONAL' END) AS mfa_policy,
                  ts.mfa_required_for_all,
                  ts.mfa_policy_updated_at,
                  ts.mfa_policy_updated_by,
                  ts.mfa_policy_reason
           FROM sv_control.tenant t
           LEFT JOIN sv_control.license l ON l.tenant_id = t.id
           LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = t.id
           WHERE t.id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (!row) {
        throw new BadRequestException('Unknown tenant');
      }
      return row;
    });
  }

  @Get('tenants/:id/mfa-policy')
  @ApiOperation({ summary: 'Read authoritative tenant MFA policy from platform control plane' })
  async getTenantMfaPolicy(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<TenantMfaPolicyDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      const row = (
        await client.query<{
          tenant_id: string;
          mfa_policy: TenantMfaPolicy | null;
          mfa_required_for_all: boolean | null;
          mfa_policy_updated_at: string | null;
          mfa_policy_updated_by: string | null;
          mfa_policy_reason: string | null;
        }>(
          `SELECT t.id AS tenant_id,
                  ts.mfa_policy,
                  ts.mfa_required_for_all,
                  ts.mfa_policy_updated_at,
                  ts.mfa_policy_updated_by,
                  ts.mfa_policy_reason
           FROM sv_control.tenant t
           LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = t.id
           WHERE t.id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (!row) {
        throw new BadRequestException('Unknown tenant');
      }
      const effectivePolicy: TenantMfaPolicy =
        row.mfa_policy ?? (row.mfa_required_for_all ? 'REQUIRED' : 'OPTIONAL');
      return {
        tenant_id: row.tenant_id,
        mfa_policy: effectivePolicy,
        mfa_required_for_all: effectivePolicy === 'REQUIRED',
        updated_at: row.mfa_policy_updated_at,
        updated_by: row.mfa_policy_updated_by,
        reason: row.mfa_policy_reason,
        existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'
      };
    });
  }

  @Patch('tenants/:id/mfa-policy')
  @ApiOperation({ summary: 'Update tenant-wide MFA policy (REQUIRED | OPTIONAL | DISABLED) with mandatory platform MFA and audit' })
  async updateTenantMfaPolicy(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<TenantMfaPolicyDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(mfaPolicyUpdateSchema, body);
    const mfaRequiredForAll = data.mfaPolicy === 'REQUIRED';

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      const prev = (
        await client.query<{
          id: string;
          mfa_policy: TenantMfaPolicy | null;
          mfa_required_for_all: boolean | null;
        }>(
          `SELECT t.id, ts.mfa_policy, ts.mfa_required_for_all
           FROM sv_control.tenant t
           LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = t.id
           WHERE t.id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (!prev) {
        throw new BadRequestException('Unknown tenant');
      }
      const previousPolicy: TenantMfaPolicy =
        prev.mfa_policy ?? (prev.mfa_required_for_all ? 'REQUIRED' : 'OPTIONAL');

      const updated = (
        await client.query<{
          tenant_id: string;
          mfa_policy: TenantMfaPolicy;
          mfa_required_for_all: boolean;
          mfa_policy_updated_at: string;
          mfa_policy_updated_by: string;
          mfa_policy_reason: string;
        }>(
          `INSERT INTO sv_control.tenant_settings (
             tenant_id, mfa_policy, mfa_required_for_all,
             mfa_policy_updated_at, mfa_policy_updated_by, mfa_policy_reason
           ) VALUES ($1, $2, $3, now(), $4, $5)
           ON CONFLICT (tenant_id)
           DO UPDATE SET mfa_policy = excluded.mfa_policy,
                         mfa_required_for_all = excluded.mfa_required_for_all,
                         mfa_policy_updated_at = now(),
                         mfa_policy_updated_by = excluded.mfa_policy_updated_by,
                         mfa_policy_reason = excluded.mfa_policy_reason
           RETURNING tenant_id, mfa_policy, mfa_required_for_all,
                     mfa_policy_updated_at, mfa_policy_updated_by, mfa_policy_reason`,
          [tenantId, data.mfaPolicy, mfaRequiredForAll, identity.id, data.reason]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (
           tenant_id, actor, action, entity_type, entity_id, outcome, reason,
           before_state, after_state, details
         ) VALUES ($1, $2, 'TENANT_MFA_POLICY_UPDATED', 'tenant_settings', $7, 'SUCCESS', $3, $4, $5, $6)`,
        [
          tenantId,
          identity.id,
          data.reason,
          JSON.stringify({ mfa_policy: previousPolicy, mfa_required_for_all: previousPolicy === 'REQUIRED' }),
          JSON.stringify({ mfa_policy: data.mfaPolicy, mfa_required_for_all: mfaRequiredForAll }),
          JSON.stringify({
            previous_policy: previousPolicy,
            new_policy: data.mfaPolicy,
            reason: data.reason
          }),
          tenantId
        ]
      );

      return {
        tenant_id: updated.tenant_id,
        mfa_policy: updated.mfa_policy,
        mfa_required_for_all: updated.mfa_required_for_all,
        updated_at: updated.mfa_policy_updated_at,
        updated_by: updated.mfa_policy_updated_by,
        reason: updated.mfa_policy_reason,
        existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'
      };
    });
  }

  @Patch('tenants/:id/license')
  @ApiOperation({ summary: 'Update tenant license status, seat limit, and expiry' })
  async updateLicense(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(licenseUpdateSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN', 'BILLING_ADMIN']);
      const tenant = await client.query('SELECT id FROM sv_control.tenant WHERE id = $1', [tenantId]);
      if (!tenant.rowCount) {
        throw new BadRequestException('Unknown tenant');
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);
      const used =
        (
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
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, outcome, after_state)
         VALUES ($1, $2, 'LICENSE_UPDATED', 'license', $4, 'SUCCESS', $3)`,
        [tenantId, identity.id, JSON.stringify(data), tenantId]
      );

      return { ok: true };
    });
  }

  @Patch('tenants/:id/feature')
  @ApiOperation({ summary: 'Toggle tenant feature entitlement with dependency check' })
  async updateFeature(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(featureUpdateSchema, body);

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      const feature = (
        await client.query<{ depends_on: string[] }>(
          `SELECT depends_on FROM sv_control.feature_catalog WHERE code = $1`,
          [data.code]
        )
      ).rows[0];
      if (!feature) {
        throw new BadRequestException('Unknown feature');
      }

      if (data.enabled && feature.depends_on.length > 0) {
        const enabledDeps = (
          await client.query<{ feature_code: string }>(
            `SELECT feature_code FROM sv_control.entitlement
             WHERE tenant_id = $1 AND enabled = true AND feature_code = ANY($2)`,
            [tenantId, feature.depends_on]
          )
        ).rows.map((r) => r.feature_code);
        const missing = feature.depends_on.filter((dep) => !enabledDeps.includes(dep));
        if (missing.length > 0) {
          throw new BadRequestException(`Missing dependent features: ${missing.join(', ')}`);
        }
      }

      await client.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT(tenant_id, feature_code)
         DO UPDATE SET enabled = excluded.enabled, updated_at = now()`,
        [tenantId, data.code, data.enabled]
      );

      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, outcome, after_state)
         VALUES ($1, $2, 'FEATURE_UPDATED', 'entitlement', $3, 'SUCCESS', $4)`,
        [tenantId, identity.id, data.code, JSON.stringify(data)]
      );

      return { ok: true };
    });
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Searchable and paginated platform audit logs' })
  async listAuditLogs(
    @Req() req: Request,
    @Query() query: Record<string, unknown>
  ): Promise<AuditLogDto[]> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const limit = Math.min(Math.max(Number(query['limit'] ?? 50) || 50, 1), 200);
    const offset = Math.max(Number(query['offset'] ?? 0) || 0, 0);
    const search = typeof query['q'] === 'string' ? query['q'].trim() : '';
    const outcome = typeof query['outcome'] === 'string' ? query['outcome'].trim() : '';

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return (
        await client.query<AuditLogDto>(
          `SELECT id::text, tenant_id, actor, action, entity_type, entity_id, outcome, reason, created_at
           FROM sv_control.audit
           WHERE ($1 = '' OR action ILIKE '%' || $1 || '%' OR COALESCE(reason, '') ILIKE '%' || $1 || '%')
             AND ($2 = '' OR outcome = $2)
           ORDER BY created_at DESC
           LIMIT $3 OFFSET $4`,
          [search, outcome, limit, offset]
        )
      ).rows;
    });
  }

  @Post('support-sessions')
  @ApiOperation({ summary: 'Create time-limited, audited support metadata session (no business data access)' })
  async createSupportSession(@Req() req: Request, @Body() body: unknown) {
    const identity = await this.authService.verifyPlatformRequest(req);
    const data = validateInput(supportSessionSchema, body);
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN', 'SUPPORT_ADMIN']);
      const row = (
        await client.query(
          `INSERT INTO sv_control.support_session (tenant_id, operator_user_id, reason, access_scope, expires_at)
           VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
           RETURNING *`,
          [data.tenantId, identity.id, data.reason, data.accessScope, data.durationMinutes]
        )
      ).rows[0];
      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, reason, outcome)
         VALUES ($1, $2, 'SUPPORT_SESSION_OPENED', 'support_session', $3, $4, 'SUCCESS')`,
        [data.tenantId, identity.id, row.id, data.reason]
      );
      return row;
    });
  }

  @Get('security/config')
  @ApiOperation({ summary: 'Read global or tenant account takeover protection configuration (requires platform operator aal2)' })
  async getSecurityConfig(
    @Req() req: Request,
    @Query('tenantId') rawTenantId?: string
  ): Promise<PlatformSecurityPolicyConfigDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const tenantId = rawTenantId ? validateInput(uuidSchema, rawTenantId) : null;
    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity);
      return loadEffectiveSecurityPolicyConfig(client, tenantId);
    });
  }

  @Patch('security/config')
  @ApiOperation({ summary: 'Update global or tenant account takeover protection configuration (requires platform MFA and reason)' })
  async updateSecurityConfig(
    @Req() req: Request,
    @Body() body: unknown
  ): Promise<PlatformSecurityPolicyConfigDto> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const data = validateInput(securityConfigUpdateSchema, body);
    const scopeKey = data.tenantId ?? 'global';

    return this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
      if (data.tenantId) {
        const exists = await client.query(`SELECT 1 FROM sv_control.tenant WHERE id = $1`, [
          data.tenantId
        ]);
        if (!exists.rowCount) {
          throw new BadRequestException('Unknown tenant');
        }
      }

      const prev = await loadEffectiveSecurityPolicyConfig(client, data.tenantId ?? null);
      const next = (
        await client.query<PlatformSecurityPolicyConfigDto>(
          `INSERT INTO sv_control.security_policy_config (
             scope_key, tenant_id, max_failed_attempts, lockout_duration_minutes,
             progressive_delay_ms, suspicious_failure_threshold, new_device_alert_enabled,
             suspicious_alert_enabled, password_min_length, block_compromised_passwords,
             updated_at, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),$11)
           ON CONFLICT (scope_key) DO UPDATE SET
             max_failed_attempts = excluded.max_failed_attempts,
             lockout_duration_minutes = excluded.lockout_duration_minutes,
             progressive_delay_ms = excluded.progressive_delay_ms,
             suspicious_failure_threshold = excluded.suspicious_failure_threshold,
             new_device_alert_enabled = excluded.new_device_alert_enabled,
             suspicious_alert_enabled = excluded.suspicious_alert_enabled,
             password_min_length = excluded.password_min_length,
             block_compromised_passwords = excluded.block_compromised_passwords,
             updated_at = now(),
             updated_by = excluded.updated_by
           RETURNING scope_key, tenant_id, max_failed_attempts, lockout_duration_minutes,
                     progressive_delay_ms, suspicious_failure_threshold, new_device_alert_enabled,
                     suspicious_alert_enabled, password_min_length, block_compromised_passwords,
                     updated_at::text, updated_by`,
          [
            scopeKey,
            data.tenantId ?? null,
            data.maxFailedAttempts ?? prev.max_failed_attempts,
            data.lockoutDurationMinutes ?? prev.lockout_duration_minutes,
            data.progressiveDelayMs ?? prev.progressive_delay_ms,
            data.suspiciousFailureThreshold ?? prev.suspicious_failure_threshold,
            data.newDeviceAlertEnabled ?? prev.new_device_alert_enabled,
            data.suspiciousAlertEnabled ?? prev.suspicious_alert_enabled,
            data.passwordMinLength ?? prev.password_min_length,
            data.blockCompromisedPasswords ?? prev.block_compromised_passwords,
            identity.id
          ]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (
           tenant_id, actor, action, entity_type, entity_id, outcome, reason, before_state, after_state
         ) VALUES ($1, $2, 'PLATFORM_SECURITY_CONFIG_UPDATED', 'security_policy_config', $3, 'SUCCESS', $4, $5, $6)`,
        [
          data.tenantId ?? null,
          identity.id,
          scopeKey,
          data.reason,
          JSON.stringify(prev),
          JSON.stringify(next)
        ]
      );
      return next;
    });
  }

  @Get('security/login-activity')
  @ApiOperation({ summary: 'Monitor platform-wide authentication and login events (requires platform operator aal2)' })
  async listPlatformLoginActivity(
    @Req() req: Request,
    @Query('limit') rawLimit?: string,
    @Query('email') rawEmail?: string
  ): Promise<TenantAuthEventDto[]> {
    const identity = await this.authService.verifyPlatformRequest(req);
    await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, [
        'SUPER_ADMIN',
        'PLATFORM_ADMIN',
        'SECURITY_AUDITOR',
        'SUPPORT_ADMIN'
      ]);
    });
    const limit = Math.min(Math.max(Number(rawLimit ?? 50) || 50, 1), 200);
    const emailFilter = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    return this.databaseService.withAuth(async (authClient) => {
      return (
        await authClient.query<TenantAuthEventDto>(
          `SELECT id::text, user_id::text, email, event_type, ip_address, user_agent, created_at::text
           FROM sv_auth.auth_event
           WHERE ($1 = '' OR lower(email) LIKE '%' || $1 || '%')
           ORDER BY created_at DESC
           LIMIT $2`,
          [emailFilter, limit]
        )
      ).rows;
    });
  }

  @Get('security/suspicious-events')
  @ApiOperation({ summary: 'Monitor suspicious activity alerts across accounts (requires platform operator aal2)' })
  async listPlatformSuspiciousEvents(
    @Req() req: Request,
    @Query('limit') rawLimit?: string
  ): Promise<SecurityAlertDto[]> {
    const identity = await this.authService.verifyPlatformRequest(req);
    await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, [
        'SUPER_ADMIN',
        'PLATFORM_ADMIN',
        'SECURITY_AUDITOR'
      ]);
    });
    const limit = Math.min(Math.max(Number(rawLimit ?? 50) || 50, 1), 200);
    return this.databaseService.withAuth(async (authClient) => {
      return (
        await authClient.query<SecurityAlertDto>(
          `SELECT id::text, tenant_id::text, user_id::text, email, alert_type, severity, title,
                  summary, metadata_json, email_notification_sent, acknowledged_at::text, created_at::text
           FROM sv_auth.security_alert
           ORDER BY created_at DESC
           LIMIT $1`,
          [limit]
        )
      ).rows;
    });
  }

  @Post('security/users/:userId/revoke-sessions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Platform operator forced revocation of all active sessions for a user' })
  async revokePlatformUserSessions(
    @Req() req: Request,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: true; sessionsRevoked: number }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const userId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(securityActionReasonSchema, body);
    await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
    });

    const sessionsRevoked = await this.databaseService.withAuth(async (authClient) => {
      const userRow = (
        await authClient.query<{ email: string }>(
          `SELECT email FROM sv_auth.ba_user WHERE id = $1::uuid`,
          [userId]
        )
      ).rows[0];
      const rev = await authClient.query(
        `DELETE FROM sv_auth.ba_session WHERE "userId" = $1::uuid`,
        [userId]
      );
      const count = rev.rowCount ?? 0;
      await authClient.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1::uuid, $2, 'SESSION_REVOKED', $3, $4)`,
        [userId, (userRow?.email ?? '').toLowerCase(), req.ip ?? null, null]
      );
      if (this.accountSecurityService && userRow?.email) {
        await this.accountSecurityService.emitSecurityAlert(authClient, {
          userId,
          email: userRow.email,
          alertType: 'SESSION_REVOKED',
          severity: 'HIGH',
          title: 'Active sessions revoked by Platform Security',
          summary: `${count} active session(s) revoked: ${data.reason}`,
          metadata: { sessionsRevoked: count, actorId: identity.id }
        });
      }
      return count;
    });

    await this.databaseService.withPlatform(async (client) => {
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, reason, details)
         VALUES (NULL, $1, 'PLATFORM_USER_SESSIONS_REVOKED', 'user', $2, 'SUCCESS', $3, $4)`,
        [identity.id, userId, data.reason, JSON.stringify({ sessionsRevoked })]
      );
    });

    return { ok: true, sessionsRevoked };
  }

  @Post('security/users/:userId/suspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend compromised account, revoke sessions and clear login throttle only after investigation' })
  async suspendPlatformUser(
    @Req() req: Request,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: true; sessionsRevoked: number }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const userId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(securityActionReasonSchema, body);
    await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
    });

    const sessionsRevoked = await this.databaseService.withAuth(async (authClient) => {
      const userRow = (
        await authClient.query<{ email: string }>(
          `UPDATE sv_auth.ba_user
           SET banned = true, "banReason" = $2, "updatedAt" = now()
           WHERE id = $1::uuid
           RETURNING email`,
          [userId, data.reason]
        )
      ).rows[0];
      if (!userRow) {
        throw new BadRequestException('Unknown user');
      }
      await authClient.query(
        `UPDATE sv_auth.user SET status = 'DISABLED' WHERE id = $1::uuid`,
        [userId]
      );
      const rev = await authClient.query(
        `DELETE FROM sv_auth.ba_session WHERE "userId" = $1::uuid`,
        [userId]
      );
      await authClient.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1::uuid, $2, 'ACCOUNT_SUSPENDED', $3, NULL),
                ($1::uuid, $2, 'SESSION_REVOKED', $3, NULL)`,
        [userId, userRow.email.toLowerCase(), req.ip ?? null]
      );
      if (this.accountSecurityService) {
        await this.accountSecurityService.emitSecurityAlert(authClient, {
          userId,
          email: userRow.email,
          alertType: 'ACCOUNT_SUSPENDED',
          severity: 'CRITICAL',
          title: 'Account suspended for security protection',
          summary: `Account suspended and sessions revoked: ${data.reason}`,
          metadata: { actorId: identity.id }
        });
      }
      return rev.rowCount ?? 0;
    });

    await this.databaseService.withPlatform(async (client) => {
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, reason, details)
         VALUES (NULL, $1, 'PLATFORM_USER_SUSPENDED', 'user', $2, 'SUCCESS', $3, $4)`,
        [identity.id, userId, data.reason, JSON.stringify({ sessionsRevoked })]
      );
    });

    return { ok: true, sessionsRevoked };
  }

  @Post('security/users/:userId/recover')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recover suspended account and clear temporary lockouts with immutable audit' })
  async recoverPlatformUser(
    @Req() req: Request,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: true }> {
    const identity = await this.authService.verifyPlatformRequest(req);
    const userId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(securityActionReasonSchema, body);
    await this.databaseService.withPlatform(async (client) => {
      await verifyPlatformOperator(client, identity, ['SUPER_ADMIN', 'PLATFORM_ADMIN']);
    });

    await this.databaseService.withAuth(async (authClient) => {
      const userRow = (
        await authClient.query<{ email: string }>(
          `UPDATE sv_auth.ba_user
           SET banned = false, "banReason" = NULL, "updatedAt" = now()
           WHERE id = $1::uuid
           RETURNING email`,
          [userId]
        )
      ).rows[0];
      if (!userRow) {
        throw new BadRequestException('Unknown user');
      }
      await authClient.query(
        `UPDATE sv_auth.user SET status = 'ACTIVE' WHERE id = $1::uuid`,
        [userId]
      );
      await authClient.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1::uuid, $2, 'ACCOUNT_RECOVERED', $3, NULL)`,
        [userId, userRow.email.toLowerCase(), req.ip ?? null]
      );
      if (this.accountSecurityService) {
        await this.accountSecurityService.emitSecurityAlert(authClient, {
          userId,
          email: userRow.email,
          alertType: 'ACCOUNT_RECOVERED',
          severity: 'MEDIUM',
          title: 'Account access restored',
          summary: `Account recovered by Platform Security: ${data.reason}`,
          metadata: { actorId: identity.id }
        });
      }
    });

    await this.databaseService.withPlatform(async (client) => {
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, reason)
         VALUES (NULL, $1, 'PLATFORM_USER_RECOVERED', 'user', $2, 'SUCCESS', $3)`,
        [identity.id, userId, data.reason]
      );
    });

    return { ok: true };
  }
}
