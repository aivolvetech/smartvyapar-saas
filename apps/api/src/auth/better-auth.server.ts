import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { bearer, twoFactor } from 'better-auth/plugins';
import { DEFAULT_BRANDING, type AuthPortalScope } from '@sv/shared-types';
import { createDatabasePool } from '@sv/database';
import type { Pool } from 'pg';
import type { AppEnv } from '../config/env.js';
import { EmailService } from '../notifications/email.service.js';
import {
  checkLoginThrottleBeforeAuth,
  handleSuccessfulLoginSecurity,
  recordAuthFailureAndAlert
} from './account-security.service.js';

const MFA_VERIFICATION_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp'
]);

function normalizeOrigin(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    return new URL(raw).origin;
  } catch {
    return raw.trim();
  }
}

function extractIp(headers?: Headers): string | null {
  return (
    headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    headers?.get('x-real-ip') ??
    null
  );
}

function buildPortalBetterAuth(
  env: AppEnv,
  pool: Pool,
  mode: AuthPortalScope,
  emailService?: EmailService
) {
  const isProd = env.NODE_ENV === 'production';
  const isPlatform = mode === 'PLATFORM';
  const platformOrigin = normalizeOrigin(env.PLATFORM_ADMIN_ORIGIN);

  const recordAuthEvent = async (
    userId: string | null,
    email: string,
    eventType: 'LOGIN_SUCCESS' | 'LOGIN_FAILED' | 'MFA_VERIFIED' | 'MFA_ENROLLED' | 'SESSION_REVOKED',
    headers?: Headers
  ) => {
    const ipHeader = extractIp(headers);
    const userAgent = headers?.get('user-agent')?.slice(0, 256) ?? null;
    try {
      await pool.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, email.toLowerCase().slice(0, 320), eventType, ipHeader?.slice(0, 64) ?? null, userAgent]
      );
    } catch {
      // Audit logging must remain non-blocking for authentication endpoints.
    }
  };

  const assertActivePlatformOperator = async (userId: string, headers?: Headers): Promise<void> => {
    const res = await pool.query<{ user_id: string; role: string }>(
      `SELECT user_id, role FROM sv_control.get_active_platform_operator($1)`,
      [userId]
    );
    if (!res.rows[0]) {
      const userRow = (
        await pool.query<{ email: string }>(`SELECT email FROM sv_auth.ba_user WHERE id = $1`, [userId])
      ).rows[0];
      await recordAuthEvent(userId, userRow?.email ?? '', 'LOGIN_FAILED', headers);
      throw new APIError('FORBIDDEN', {
        message: 'Platform operator authorization required.'
      });
    }
  };

  return betterAuth({
    appName: DEFAULT_BRANDING.productName,
    baseURL: env.BETTER_AUTH_URL ?? `http://${env.HOST}:${env.PORT}`,
    basePath: isPlatform ? '/api/platform-auth' : '/api/auth',
    secret: env.BETTER_AUTH_SECRET!,
    database: pool,
    user: { modelName: 'sv_auth.ba_user' },
    session: {
      modelName: 'sv_auth.ba_session',
      expiresIn: 60 * 60 * 12,
      updateAge: 60 * 30,
      cookieCache: {
        enabled: false
      },
      additionalFields: {
        aal: {
          type: 'string',
          required: false,
          defaultValue: 'aal1',
          input: false
        },
        mfaVerifiedAt: {
          type: 'date',
          required: false,
          input: false
        },
        portalScope: {
          type: 'string',
          required: false,
          defaultValue: mode,
          input: false
        }
      }
    },
    account: { modelName: 'sv_auth.ba_account' },
    verification: { modelName: 'sv_auth.ba_verification' },
    trustedOrigins: isPlatform
      ? [env.PLATFORM_ADMIN_ORIGIN]
      : [env.CLIENT_WEB_ORIGIN, env.PLATFORM_ADMIN_ORIGIN],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      disableSignUp: true
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/*': { window: 60, max: 20 },
        '/two-factor/*': { window: 60, max: 15 },
        '/get-session': false
      }
    },
    advanced: {
      cookiePrefix: isPlatform ? 'sv-platform-auth' : 'better-auth',
      database: {
        generateId: 'uuid'
      },
      useSecureCookies: isProd,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd
      }
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            const reqOrigin = normalizeOrigin(ctx?.headers?.get('origin'));
            const portalHeader = ctx?.headers?.get('x-sv-portal')?.trim().toUpperCase();
            const wantsPlatform =
              isPlatform ||
              portalHeader === 'PLATFORM' ||
              (platformOrigin !== '' && reqOrigin === platformOrigin);

            if (wantsPlatform) {
              await assertActivePlatformOperator(session.userId, ctx?.headers);
              return {
                data: {
                  ...session,
                  portalScope: 'PLATFORM'
                }
              };
            }

            return {
              data: {
                ...session,
                portalScope: 'CLIENT'
              }
            };
          }
        }
      }
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-in/email') {
          const bodyEmail =
            typeof (ctx.body as { email?: unknown } | undefined)?.email === 'string'
              ? String((ctx.body as { email: string }).email)
              : '';
          if (bodyEmail) {
            const throttle = await checkLoginThrottleBeforeAuth(
              pool,
              bodyEmail,
              extractIp(ctx.headers)
            ).catch(() => ({ allowed: true, progressiveDelayMs: 0 }));
            if (!throttle.allowed) {
              throw new APIError('TOO_MANY_REQUESTS', {
                message: 'Too many sign-in attempts. Please try again later.'
              });
            }
            if (throttle.progressiveDelayMs > 0) {
              await new Promise((resolve) =>
                setTimeout(resolve, Math.min(throttle.progressiveDelayMs, 1500))
              );
            }
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/get-session') {
          const returned = ctx.context.returned as
            | { user?: { id?: string }; session?: { id?: string; portalScope?: string } }
            | null
            | undefined;
          if (!returned?.session?.id || !returned.user?.id) {
            return;
          }
          const sessionScope = returned.session.portalScope === 'PLATFORM' ? 'PLATFORM' : 'CLIENT';
          if (isPlatform) {
            if (sessionScope !== 'PLATFORM') {
              return ctx.json(null);
            }
            const opRes = await pool.query<{ user_id: string }>(
              `SELECT user_id FROM sv_control.get_active_platform_operator($1)`,
              [returned.user.id]
            );
            if (!opRes.rows[0]) {
              await pool.query(
                `DELETE FROM sv_auth.ba_session WHERE id = $1 AND "portalScope" = 'PLATFORM'`,
                [returned.session.id]
              );
              const cookieAttrs = ctx.context.authCookies.sessionToken;
              ctx.setCookie(cookieAttrs.name, '', {
                ...cookieAttrs.attributes,
                maxAge: 0
              });
              return ctx.json(null);
            }
          }
          return;
        }

        if (MFA_VERIFICATION_PATHS.has(ctx.path)) {
          const sessionId = ctx.context.newSession?.session?.id;
          const user = ctx.context.newSession?.user;
          if (sessionId) {
            await pool.query(
              `UPDATE sv_auth.ba_session
               SET "aal" = 'aal2', "mfaVerifiedAt" = now()
               WHERE id = $1`,
              [sessionId]
            );
            await recordAuthEvent(user?.id ?? null, user?.email ?? '', 'MFA_VERIFIED', ctx.headers);
            if (user?.id) {
              await handleSuccessfulLoginSecurity(pool, emailService, {
                userId: user.id,
                email: user.email ?? '',
                name: user.name,
                ipAddress: extractIp(ctx.headers),
                userAgent: ctx.headers?.get('user-agent')
              }).catch(() => undefined);
            }
          }
          return;
        }

        if (ctx.path === '/sign-in/email') {
          const bodyEmail =
            typeof (ctx.body as { email?: unknown } | undefined)?.email === 'string'
              ? String((ctx.body as { email: string }).email)
              : '';
          const newSessionUser = ctx.context.newSession?.user;
          if (newSessionUser?.id) {
            await recordAuthEvent(
              newSessionUser.id,
              newSessionUser.email ?? bodyEmail,
              'LOGIN_SUCCESS',
              ctx.headers
            );
            await handleSuccessfulLoginSecurity(pool, emailService, {
              userId: newSessionUser.id,
              email: newSessionUser.email ?? bodyEmail,
              name: newSessionUser.name,
              ipAddress: extractIp(ctx.headers),
              userAgent: ctx.headers?.get('user-agent')
            }).catch(() => undefined);
          } else if (bodyEmail && !(ctx.context.returned instanceof APIError && ctx.context.returned.status === 429)) {
            await recordAuthEvent(null, bodyEmail, 'LOGIN_FAILED', ctx.headers);
            await recordAuthFailureAndAlert(pool, emailService, {
              email: bodyEmail,
              ipAddress: extractIp(ctx.headers),
              userAgent: ctx.headers?.get('user-agent')
            }).catch(() => undefined);
          }
          return;
        }

        if (ctx.path === '/two-factor/enable' && !(ctx.context.returned instanceof Error)) {
          const sessionUser = ctx.context.session?.user;
          if (sessionUser?.id) {
            await recordAuthEvent(sessionUser.id, sessionUser.email ?? '', 'MFA_ENROLLED', ctx.headers);
          }
        }
      })
    },
    plugins: [
      twoFactor({
        issuer: DEFAULT_BRANDING.productName,
        twoFactorTable: 'sv_auth.ba_two_factor'
      }),
      bearer()
    ]
  });
}

export function createBetterAuthInstances(env: AppEnv) {
  if (!env.AUTH_DATABASE_URL || !env.BETTER_AUTH_SECRET) {
    return null;
  }

  const pool: Pool = createDatabasePool({
    connectionString: env.AUTH_DATABASE_URL,
    max: 10
  });
  const emailService = new EmailService(env);

  const clientAuth = buildPortalBetterAuth(env, pool, 'CLIENT', emailService);
  const platformAuth = buildPortalBetterAuth(env, pool, 'PLATFORM', emailService);

  return {
    auth: clientAuth,
    clientAuth,
    platformAuth,
    pool
  };
}

/**
 * Creates portal-isolated Better Auth instances backed by the restricted sv_auth_api PostgreSQL pool.
 * Returns null if AUTH_DATABASE_URL or BETTER_AUTH_SECRET is not configured.
 */
export function createBetterAuthInstance(env: AppEnv) {
  return createBetterAuthInstances(env);
}
