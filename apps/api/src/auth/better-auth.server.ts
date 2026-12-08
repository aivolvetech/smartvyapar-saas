import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';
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
        if (!MFA_VERIFICATION_PATHS.has(ctx.path)) {
          return;
        }
        const sessionId = ctx.context.newSession?.session?.id;
        if (sessionId) {
          await pool.query(
            `UPDATE sv_auth.ba_session
             SET "aal" = 'aal2', "mfaVerifiedAt" = now()
             WHERE id = $1`,
            [sessionId]
          );
        }
      })
    },
    plugins: [
      twoFactor({
        issuer: DEFAULT_BRANDING.productName,
        twoFactorTable: 'sv_auth.ba_two_factor'
      })
    ]
  });

  return { auth, pool };
}
