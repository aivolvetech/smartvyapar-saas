import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  ChangePasswordDto,
  PersonalSecuritySessionDto,
  PlatformSecurityPolicyConfigDto,
  SecurityAlertDto,
  SecurityAlertType,
  TenantAuthEventDto
} from '@sv/shared-types';
import { DatabaseService } from '../database/database.service.js';
import { EmailService } from '../notifications/email.service.js';

/**
 * Curated SHA-256 blocklist of common breached / credential-stuffing passwords (lowercased).
 * Avoids storing plaintext passwords in source code while rejecting known weak credentials.
 */
const COMPROMISED_PASSWORD_SHA256 = new Set([
  '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8', // password
  '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92', // 123456
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f', // password123
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', // empty
  '8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918', // admin
  'daaad6e5604e8e17bd9f108d91e26afe6281dac8fda0091040a7a6d7bd9b43b5', // qwerty123
  '7676aaafb027c825bd9abab78b234070e702752f625b752e55e55b48e607e358', // admin@123
  'a075d17f3d453073853f813838c15b8023b8c487038436354fe599c3942e1f95', // p@ssw0rd
  'dd69d1335e0cafd0630850cbc5da3d7261167b370ff95b0a77989bd056f6e686', // welcome@123
  'b64db0650f1597cc524a7e44e9e21c17489cbdf59c9c15eb23d3310b8bb6ec3c'  // changeme@123
]);

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function summarizeDeviceFromUserAgent(userAgent?: string | null): {
  fingerprintHash: string;
  label: string;
  normalizedAgent: string;
} {
  const ua = (userAgent ?? 'Unknown Client').slice(0, 256);
  let browser = 'Browser/API Client';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Node|undici|fetch/i.test(ua)) browser = 'Automated API Client';

  let os = 'Unknown OS';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iOS/i.test(ua)) os = 'iOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  const label = `${browser} on ${os}`;
  // Privacy-conscious stable family hash (does NOT rely on IP address or canvas fingerprinting)
  const fingerprintHash = sha256(`${browser}|${os}|${ua.slice(0, 80)}`);
  return { fingerprintHash, label, normalizedAgent: ua };
}

export function validateEnterprisePassword(
  password: string,
  options: { minLength?: number; blockCompromised?: boolean; email?: string | null } = {}
): { valid: boolean; reason?: string } {
  const minLength = Math.max(options.minLength ?? 12, 10);
  if (password.length < minLength || password.length > 128) {
    return {
      valid: false,
      reason: `Password must be between ${minLength} and 128 characters.`
    };
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(password);
  if (!hasLower || !hasUpper || !hasDigit || !hasSymbol) {
    return {
      valid: false,
      reason: 'Password must include uppercase, lowercase, numeric, and symbol characters.'
    };
  }
  if (options.email) {
    const localPart = options.email.split('@')[0]?.toLowerCase() ?? '';
    if (localPart.length >= 4 && password.toLowerCase().includes(localPart)) {
      return {
        valid: false,
        reason: 'Password must not contain your email identifier.'
      };
    }
  }
  if (options.blockCompromised !== false) {
    const lowerHash = sha256(password.trim().toLowerCase());
    const exactHash = sha256(password.trim());
    if (COMPROMISED_PASSWORD_SHA256.has(lowerHash) || COMPROMISED_PASSWORD_SHA256.has(exactHash)) {
      return {
        valid: false,
        reason: 'Password appears in known breached credential lists; choose a unique password.'
      };
    }
  }
  return { valid: true };
}

export async function loadEffectiveSecurityPolicyConfig(
  queryable: { query: Pool['query'] },
  tenantId?: string | null
): Promise<PlatformSecurityPolicyConfigDto> {
  const row = (
    await queryable.query<PlatformSecurityPolicyConfigDto>(
      `SELECT scope_key, tenant_id, max_failed_attempts, lockout_duration_minutes,
              progressive_delay_ms, suspicious_failure_threshold, new_device_alert_enabled,
              suspicious_alert_enabled, password_min_length, block_compromised_passwords,
              updated_at, updated_by
       FROM sv_control.security_policy_config
       WHERE scope_key = COALESCE($1::text, 'global') OR scope_key = 'global'
       ORDER BY CASE WHEN tenant_id IS NOT NULL THEN 0 ELSE 1 END
       LIMIT 1`,
      [tenantId ?? null]
    )
  ).rows[0];

  if (row) {
    return row;
  }
  return {
    scope_key: 'global',
    tenant_id: null,
    max_failed_attempts: 5,
    lockout_duration_minutes: 15,
    progressive_delay_ms: 400,
    suspicious_failure_threshold: 3,
    new_device_alert_enabled: true,
    suspicious_alert_enabled: true,
    password_min_length: 12,
    block_compromised_passwords: true,
    updated_at: new Date().toISOString(),
    updated_by: null
  };
}

export async function checkLoginThrottleBeforeAuth(
  pool: Pool,
  email: string,
  ipAddress?: string | null
): Promise<{ allowed: boolean; progressiveDelayMs: number; lockedUntil?: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return { allowed: true, progressiveDelayMs: 0 };

  const cfg = await loadEffectiveSecurityPolicyConfig(pool, null);
  const emailHash = sha256(normalizedEmail);
  const ipKey = `ip:${(ipAddress ?? 'unknown').slice(0, 64)}`;
  const acctKey = `acct:${emailHash}`;

  const rows = (
    await pool.query<{
      throttle_key: string;
      failed_count: number;
      locked_until: string | null;
      last_failed_at: string;
    }>(
      `SELECT throttle_key, failed_count, locked_until, last_failed_at
       FROM sv_auth.login_attempt_throttle
       WHERE throttle_key = ANY($1::text[])`,
      [[acctKey, ipKey]]
    )
  ).rows;

  const now = Date.now();
  let maxFailures = 0;
  for (const r of rows) {
    if (r.locked_until && Date.parse(r.locked_until) > now) {
      return {
        allowed: false,
        progressiveDelayMs: 0,
        lockedUntil: r.locked_until
      };
    }
    const ageMs = now - Date.parse(r.last_failed_at);
    if (ageMs <= cfg.lockout_duration_minutes * 60_000) {
      maxFailures = Math.max(maxFailures, Number(r.failed_count ?? 0));
    }
  }

  const progressiveDelayMs =
    maxFailures > 0
      ? Math.min(cfg.progressive_delay_ms * Math.pow(2, Math.min(maxFailures - 1, 4)), 5000)
      : 0;
  return { allowed: true, progressiveDelayMs };
}

export async function recordAuthFailureAndAlert(
  pool: Pool,
  emailService: EmailService | undefined,
  params: {
    email: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): Promise<{ locked: boolean; failedCount: number }> {
  const normalizedEmail = params.email.trim().toLowerCase().slice(0, 320);
  if (!normalizedEmail) return { locked: false, failedCount: 0 };

  const cfg = await loadEffectiveSecurityPolicyConfig(pool, null);
  const emailHash = sha256(normalizedEmail);
  const ipStr = (params.ipAddress ?? 'unknown').slice(0, 64);
  const keys = [`acct:${emailHash}`, `ip:${ipStr}`];
  const windowMinutes = cfg.lockout_duration_minutes;

  let highestCount = 0;
  let becameLocked = false;
  for (const key of keys) {
    const threshold = key.startsWith('ip:') ? cfg.max_failed_attempts * 3 : cfg.max_failed_attempts;
    const res = (
      await pool.query<{ failed_count: number; locked_until: string | null }>(
        `INSERT INTO sv_auth.login_attempt_throttle (
           throttle_key, email_hash, failed_count, first_failed_at, last_failed_at, locked_until, updated_at
         ) VALUES ($1, $2, 1, now(), now(), NULL, now())
         ON CONFLICT (throttle_key) DO UPDATE SET
           failed_count = CASE
             WHEN sv_auth.login_attempt_throttle.last_failed_at < now() - make_interval(mins => $3) THEN 1
             ELSE sv_auth.login_attempt_throttle.failed_count + 1
           END,
           first_failed_at = CASE
             WHEN sv_auth.login_attempt_throttle.last_failed_at < now() - make_interval(mins => $3) THEN now()
             ELSE sv_auth.login_attempt_throttle.first_failed_at
           END,
           last_failed_at = now(),
           locked_until = CASE
             WHEN (
               CASE
                 WHEN sv_auth.login_attempt_throttle.last_failed_at < now() - make_interval(mins => $3) THEN 1
                 ELSE sv_auth.login_attempt_throttle.failed_count + 1
               END
             ) >= $4 THEN now() + make_interval(mins => $3)
             ELSE NULL
           END,
           updated_at = now()
         RETURNING failed_count, locked_until`,
        [key, emailHash, windowMinutes, threshold]
      )
    ).rows[0];
    if (res) {
      highestCount = Math.max(highestCount, res.failed_count);
      if (res.locked_until && Date.parse(res.locked_until) > Date.now()) {
        becameLocked = true;
      }
    }
  }

  // Record suspicious repeated-failure alert if account exists (without changing client error response!)
  const userRow = (
    await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM sv_auth.ba_user WHERE lower(email) = $1 LIMIT 1`,
      [normalizedEmail]
    )
  ).rows[0];

  if (userRow && cfg.suspicious_alert_enabled && highestCount >= cfg.suspicious_failure_threshold) {
    const alertType: SecurityAlertType = becameLocked
      ? 'REPEATED_AUTH_FAILURES'
      : 'SUSPICIOUS_ACTIVITY';
    const title = becameLocked
      ? 'Account sign-in temporarily restricted after repeated failures'
      : 'Repeated failed sign-in attempts detected';
    const summary = `${highestCount} failed sign-in attempts recorded (${summarizeDeviceFromUserAgent(params.userAgent).label}).`;
    const mailResult = emailService
      ? await emailService
          .sendSecurityNotificationEmail({
            toEmail: normalizedEmail,
            recipientName: userRow.name,
            title,
            summary,
            eventType: alertType
          })
          .catch(() => ({ status: 'FAILED' as const }))
      : { status: 'NOT_CONFIGURED' as const };

    await pool.query(
      `INSERT INTO sv_auth.security_alert (
         user_id, email, alert_type, severity, title, summary, metadata_json, email_notification_sent
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        userRow.id,
        normalizedEmail,
        alertType,
        becameLocked ? 'HIGH' : 'MEDIUM',
        title,
        summary,
        JSON.stringify({ failedCount: highestCount, locked: becameLocked }),
        mailResult.status === 'SENT'
      ]
    );
    if (becameLocked) {
      await pool.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1, $2, 'LOGIN_LOCKED', $3, $4)`,
        [userRow.id, normalizedEmail, ipStr, params.userAgent?.slice(0, 256) ?? null]
      );
    }
  }

  return { locked: becameLocked, failedCount: highestCount };
}

export async function handleSuccessfulLoginSecurity(
  pool: Pool,
  emailService: EmailService | undefined,
  params: {
    userId: string;
    email: string;
    name?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase().slice(0, 320);
  const emailHash = sha256(normalizedEmail);
  await pool.query(
    `DELETE FROM sv_auth.login_attempt_throttle WHERE throttle_key = $1`,
    [`acct:${emailHash}`]
  );

  const cfg = await loadEffectiveSecurityPolicyConfig(pool, null);
  const device = summarizeDeviceFromUserAgent(params.userAgent);
  const existingCountRow = (
    await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM sv_auth.known_user_device WHERE user_id = $1`,
      [params.userId]
    )
  ).rows[0];
  const hadPreviousDevices = (existingCountRow?.cnt ?? 0) > 0;

  const existingDevice = (
    await pool.query<{ id: string }>(
      `SELECT id FROM sv_auth.known_user_device
       WHERE user_id = $1 AND device_fingerprint_hash = $2`,
      [params.userId, device.fingerprintHash]
    )
  ).rows[0];

  if (existingDevice) {
    await pool.query(
      `UPDATE sv_auth.known_user_device SET last_seen_at = now() WHERE id = $1`,
      [existingDevice.id]
    );
    return;
  }

  await pool.query(
    `INSERT INTO sv_auth.known_user_device (
       user_id, device_fingerprint_hash, device_label, user_agent, first_seen_at, last_seen_at
     ) VALUES ($1, $2, $3, $4, now(), now())
     ON CONFLICT (user_id, device_fingerprint_hash) DO UPDATE SET last_seen_at = now()`,
    [params.userId, device.fingerprintHash, device.label, device.normalizedAgent]
  );

  if (hadPreviousDevices && cfg.new_device_alert_enabled) {
    const title = 'Sign-in from a new device';
    const summary = `A new sign-in was detected using ${device.label}.`;
    const mailResult = emailService
      ? await emailService
          .sendSecurityNotificationEmail({
            toEmail: normalizedEmail,
            recipientName: params.name,
            title,
            summary,
            eventType: 'NEW_DEVICE_LOGIN'
          })
          .catch(() => ({ status: 'FAILED' as const }))
      : { status: 'NOT_CONFIGURED' as const };

    await pool.query(
      `INSERT INTO sv_auth.security_alert (
         user_id, email, alert_type, severity, title, summary, metadata_json, email_notification_sent
       ) VALUES ($1, $2, 'NEW_DEVICE_LOGIN', 'MEDIUM', $3, $4, $5::jsonb, $6)`,
      [
        params.userId,
        normalizedEmail,
        title,
        summary,
        JSON.stringify({ deviceLabel: device.label }),
        mailResult.status === 'SENT'
      ]
    );
    await pool.query(
      `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
       VALUES ($1, $2, 'NEW_DEVICE_LOGIN', $3, $4)`,
      [params.userId, normalizedEmail, params.ipAddress?.slice(0, 64) ?? null, device.normalizedAgent]
    );
  }
}

@Injectable()
export class AccountSecurityService {
  constructor(
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(EmailService) private readonly emailService?: EmailService
  ) {}

  async emitSecurityAlert(
    client: PoolClient,
    params: {
      tenantId?: string | null;
      userId: string;
      email: string;
      recipientName?: string | null;
      alertType: SecurityAlertType;
      severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      title: string;
      summary: string;
      metadata?: Record<string, unknown>;
    }
  ): Promise<void> {
    const mailResult = this.emailService
      ? await this.emailService
          .sendSecurityNotificationEmail({
            toEmail: params.email,
            recipientName: params.recipientName,
            title: params.title,
            summary: params.summary,
            eventType: params.alertType
          })
          .catch(() => ({ status: 'FAILED' as const }))
      : { status: 'NOT_CONFIGURED' as const };

    await client.query(
      `INSERT INTO sv_auth.security_alert (
         tenant_id, user_id, email, alert_type, severity, title, summary, metadata_json, email_notification_sent
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        params.tenantId ?? null,
        params.userId,
        params.email.toLowerCase().slice(0, 320),
        params.alertType,
        params.severity,
        params.title,
        params.summary,
        JSON.stringify(params.metadata ?? {}),
        mailResult.status === 'SENT'
      ]
    );
  }

  async listPersonalSessions(
    userId: string,
    currentSessionId?: string
  ): Promise<PersonalSecuritySessionDto[]> {
    return this.databaseService.withAuth(async (client) => {
      const rows = (
        await client.query<{
          id: string;
          aal: string | null;
          portal_scope: string | null;
          mfa_verified_at: string | null;
          ip_address: string | null;
          user_agent: string | null;
          created_at: string;
          updated_at: string;
          expires_at: string;
        }>(
          `SELECT id::text,
                  COALESCE("aal", 'aal1') AS aal,
                  COALESCE("portalScope", 'CLIENT') AS portal_scope,
                  "mfaVerifiedAt"::text AS mfa_verified_at,
                  "ipAddress" AS ip_address,
                  "userAgent" AS user_agent,
                  "createdAt"::text AS created_at,
                  "updatedAt"::text AS updated_at,
                  "expiresAt"::text AS expires_at
           FROM sv_auth.ba_session
           WHERE "userId"::text = $1
             AND "expiresAt" > now()
           ORDER BY "updatedAt" DESC`,
          [userId]
        )
      ).rows;

      return rows.map((row) => ({
        session_id: row.id,
        aal: row.aal === 'aal2' ? 'aal2' : 'aal1',
        portal_scope: row.portal_scope === 'PLATFORM' ? 'PLATFORM' : 'CLIENT',
        mfa_verified_at: row.mfa_verified_at,
        ip_address: row.ip_address,
        device_label: summarizeDeviceFromUserAgent(row.user_agent).label,
        user_agent: row.user_agent,
        created_at: row.created_at,
        updated_at: row.updated_at,
        expires_at: row.expires_at,
        is_current: Boolean(currentSessionId && row.id === currentSessionId)
      }));
    });
  }

  async revokePersonalSession(
    userId: string,
    targetSessionId: string,
    actorEmail: string,
    ipAddress?: string | null,
    userAgent?: string | null
  ): Promise<{ ok: true; revokedCount: number }> {
    return this.databaseService.withAuth(async (client) => {
      const res = await client.query(
        `DELETE FROM sv_auth.ba_session WHERE id::text = $1 AND "userId"::text = $2`,
        [targetSessionId, userId]
      );
      const count = res.rowCount ?? 0;
      if (count > 0) {
        await client.query(
          `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
           VALUES ($1::uuid, $2, 'SESSION_REVOKED', $3, $4)`,
          [userId, actorEmail.toLowerCase().slice(0, 320), ipAddress ?? null, userAgent ?? null]
        );
      }
      return { ok: true, revokedCount: count };
    });
  }

  async revokeOtherPersonalSessions(
    userId: string,
    currentSessionId: string | undefined,
    actorEmail: string,
    ipAddress?: string | null,
    userAgent?: string | null
  ): Promise<{ ok: true; revokedCount: number }> {
    if (!currentSessionId) {
      throw new BadRequestException('Current session context is required to preserve active session');
    }
    return this.databaseService.withAuth(async (client) => {
      const res = await client.query(
        `DELETE FROM sv_auth.ba_session WHERE "userId"::text = $1 AND id::text <> $2`,
        [userId, currentSessionId]
      );
      const count = res.rowCount ?? 0;
      if (count > 0) {
        await client.query(
          `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
           VALUES ($1::uuid, $2, 'SESSION_REVOKED', $3, $4)`,
          [userId, actorEmail.toLowerCase().slice(0, 320), ipAddress ?? null, userAgent ?? null]
        );
        await this.emitSecurityAlert(client, {
          userId,
          email: actorEmail,
          alertType: 'SESSION_REVOKED',
          severity: 'MEDIUM',
          title: 'Other active sessions revoked',
          summary: `${count} other active session(s) were signed out.`,
          metadata: { revokedCount: count }
        });
      }
      return { ok: true, revokedCount: count };
    });
  }

  async listPersonalLoginHistory(userId: string, limit = 50): Promise<TenantAuthEventDto[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return this.databaseService.withAuth(async (client) => {
      return (
        await client.query<TenantAuthEventDto>(
          `SELECT id::text, user_id::text, email, event_type, ip_address, user_agent, created_at::text
           FROM sv_auth.auth_event
           WHERE user_id = $1::uuid
           ORDER BY created_at DESC
           LIMIT $2`,
          [userId, safeLimit]
        )
      ).rows;
    });
  }

  async listPersonalSecurityAlerts(userId: string, limit = 50): Promise<SecurityAlertDto[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return this.databaseService.withAuth(async (client) => {
      return (
        await client.query<SecurityAlertDto>(
          `SELECT id::text, tenant_id::text, user_id::text, email, alert_type, severity, title,
                  summary, metadata_json, email_notification_sent, acknowledged_at::text, created_at::text
           FROM sv_auth.security_alert
           WHERE user_id = $1::uuid
           ORDER BY created_at DESC
           LIMIT $2`,
          [userId, safeLimit]
        )
      ).rows;
    });
  }

  async acknowledgeSecurityAlert(userId: string, alertId: string): Promise<{ ok: true }> {
    return this.databaseService.withAuth(async (client) => {
      await client.query(
        `UPDATE sv_auth.security_alert
         SET acknowledged_at = COALESCE(acknowledged_at, now())
         WHERE id = $1::uuid AND user_id = $2::uuid`,
        [alertId, userId]
      );
      return { ok: true };
    });
  }

  async changePersonalPassword(
    userId: string,
    currentSessionId: string | undefined,
    dto: ChangePasswordDto,
    ipAddress?: string | null,
    userAgent?: string | null
  ): Promise<{ ok: true; sessionsRevoked: number }> {
    return this.databaseService.withAuth(async (client) => {
      const cfg = await loadEffectiveSecurityPolicyConfig(client, null);
      const acct = (
        await client.query<{ id: string; password: string | null; email: string; name: string }>(
          `SELECT a.id::text, a.password, u.email, u.name
           FROM sv_auth.ba_user u
           LEFT JOIN sv_auth.ba_account a ON a."userId" = u.id AND a."providerId" = 'credential'
           WHERE u.id = $1::uuid`,
          [userId]
        )
      ).rows[0];
      if (!acct?.password) {
        throw new UnauthorizedException('Credential password account required');
      }
      const matches = await verifyPassword({
        hash: acct.password,
        password: dto.currentPassword
      });
      if (!matches) {
        throw new UnauthorizedException('Invalid current password');
      }

      const strength = validateEnterprisePassword(dto.newPassword, {
        minLength: cfg.password_min_length,
        blockCompromised: cfg.block_compromised_passwords,
        email: acct.email
      });
      if (!strength.valid) {
        throw new BadRequestException(strength.reason);
      }

      const nextHash = await hashPassword(dto.newPassword);
      await client.query(
        `UPDATE sv_auth.ba_account SET password = $2, "updatedAt" = now() WHERE id::text = $1`,
        [acct.id, nextHash]
      );

      let revokedCount = 0;
      if (dto.revokeOtherSessions !== false) {
        const rev = currentSessionId
          ? await client.query(
              `DELETE FROM sv_auth.ba_session WHERE "userId"::text = $1 AND id::text <> $2`,
              [userId, currentSessionId]
            )
          : await client.query(
              `DELETE FROM sv_auth.ba_session WHERE "userId"::text = $1`,
              [userId]
            );
        revokedCount = rev.rowCount ?? 0;
      }

      await client.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1::uuid, $2, 'PASSWORD_CHANGED', $3, $4)`,
        [userId, acct.email.toLowerCase(), ipAddress ?? null, userAgent?.slice(0, 256) ?? null]
      );

      await this.emitSecurityAlert(client, {
        userId,
        email: acct.email,
        recipientName: acct.name,
        alertType: 'PASSWORD_CHANGED',
        severity: 'HIGH',
        title: 'Your Smart Vyapar password was changed',
        summary: `Password updated cleanly (${revokedCount} other session(s) revoked).`,
        metadata: { sessionsRevoked: revokedCount }
      });

      return { ok: true, sessionsRevoked: revokedCount };
    });
  }
}
