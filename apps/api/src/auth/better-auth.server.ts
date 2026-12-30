import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { bearer, twoFactor } from 'better-auth/plugins';
import { DEFAULT_BRANDING, type AuthPortalScope } from '@sv/shared-types';
import { createDatabasePool } from '@sv/database';
import type { Pool } from 'pg';
import type { AppEnv } from '../config/env.js';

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

function buildPortalBetterAuth(env: AppEnv, pool: Pool, mode: AuthPortalScope) {
  const isProd = env.NODE_ENV === 'production';
  const isPlatform = mode === 'PLATFORM';
  const platformOrigin = normalizeOrigin(env.PLATFORM_ADMIN_ORIGIN);

  const recordAuthEvent = async (
    userId: string | null,
    email: string,
    eventType: 'LOGIN_SUCCESS' | 'LOGIN_FAILED' | 'MFA_VERIFIED' | 'MFA_ENROLLED' | 'SESSION_REVOKED',
    headers?: Headers
  ) => {
    const ipHeader =
      headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      headers?.get('x-real-ip') ??
      null;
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
        '/sign-in/*': { window: 60, max: 15 },
        '/two-factor/*': { window: 60, max: 10 },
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
          } else if (bodyEmail) {
            await recordAuthEvent(null, bodyEmail, 'LOGIN_FAILED', ctx.headers);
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

  const clientAuth = buildPortalBetterAuth(env, pool, 'CLIENT');
  const platformAuth = buildPortalBetterAuth(env, pool, 'PLATFORM');

  return {
    auth: clientAuth,
    clientAuth,
    platformAuth,
    pool
  };
}

/**
 * Creates the official Better Auth server instance backed by the restricted sv_auth_api PostgreSQL pool.
 * Returns null if AUTH_DATABASE_URL or BETTER_AUTH_SECRET is not configured.
 */
export function createBetterAuthInstance(env: AppEnv) {
  return createBetterAuthInstances(env);
}
