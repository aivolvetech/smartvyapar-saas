import { betterAuth } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';
import { DEFAULT_BRANDING } from '@sv/shared-types';
import { createDatabasePool } from '@sv/database';
import type { Pool } from 'pg';
import type { AppEnv } from '../config/env.js';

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
      max: 20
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
    plugins: [
      twoFactor({
        issuer: DEFAULT_BRANDING.productName,
        twoFactorTable: 'sv_auth.ba_two_factor'
      })
    ]
  });

  return { auth, pool };
}
