import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { bearer, twoFactor } from 'better-auth/plugins';
import { DEFAULT_BRANDING } from '@sv/shared-types';
import { createDatabasePool } from '@sv/database';
import type { Pool } from 'pg';
import type { AppEnv } from '../config/env.js';

const MFA_VERIFICATION_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp'
]);

/**
 * Creates the official Better Auth server instance backed by the restricted sv_auth_api PostgreSQL pool.
 * Returns null if AUTH_DATABASE_URL or BETTER_AUTH_SECRET is not configured.
 */
export function createBetterAuthInstance(env: AppEnv) {
  if (!env.AUTH_DATABASE_URL || !env.BETTER_AUTH_SECRET) {
    return null;
  }

  const pool: Pool = createDatabasePool({
    connectionString: env.AUTH_DATABASE_URL,
    max: 10
  });

  const isProd = env.NODE_ENV === 'production';

  const auth = betterAuth({
    appName: DEFAULT_BRANDING.productName,
    baseURL: env.BETTER_AUTH_URL ?? `http://${env.HOST}:${env.PORT}`,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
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
        }
      }
    },
    account: { modelName: 'sv_auth.ba_account' },
    verification: { modelName: 'sv_auth.ba_verification' },
    trustedOrigins: [env.CLIENT_WEB_ORIGIN, env.PLATFORM_ADMIN_ORIGIN],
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
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        const ipHeader =
          ctx.headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ??
          ctx.headers?.get('x-real-ip') ??
          null;
        const userAgent = ctx.headers?.get('user-agent')?.slice(0, 256) ?? null;

        const recordAuthEvent = async (
          userId: string | null,
          email: string,
          eventType: 'LOGIN_SUCCESS' | 'LOGIN_FAILED' | 'MFA_VERIFIED' | 'MFA_ENROLLED' | 'SESSION_REVOKED'
        ) => {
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
            await recordAuthEvent(user?.id ?? null, user?.email ?? '', 'MFA_VERIFIED');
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
            await recordAuthEvent(newSessionUser.id, newSessionUser.email ?? bodyEmail, 'LOGIN_SUCCESS');
          } else if (bodyEmail) {
            await recordAuthEvent(null, bodyEmail, 'LOGIN_FAILED');
          }
          return;
        }

        if (ctx.path === '/two-factor/enable' && !(ctx.context.returned instanceof Error)) {
          const sessionUser = ctx.context.session?.user;
          if (sessionUser?.id) {
            await recordAuthEvent(sessionUser.id, sessionUser.email ?? '', 'MFA_ENROLLED');
          }
        }
      })
    },
    plugins: [
      bearer(),
      twoFactor({
        issuer: DEFAULT_BRANDING.productName,
        twoFactorTable: 'sv_auth.ba_two_factor'
      })
    ]
  });

  return { auth, pool };
}
