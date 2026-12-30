import { z } from 'zod';

export const APP_ENV = 'APP_ENV';

const optionalNonPlaceholder = z
  .string()
  .trim()
  .optional()
  .transform((val) => {
    if (!val || val.includes('YOUR-PROJECT') || val.includes('YOUR_PUBLIC_KEY') || val.includes('CHANGE_ME')) {
      return undefined;
    }
    return val;
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  HOST: z.string().min(1).default('127.0.0.1'),
  AUTH_PROVIDER: z.enum(['better_auth', 'supabase', 'oidc']).default('better_auth'),
  BETTER_AUTH_URL: optionalNonPlaceholder,
  BETTER_AUTH_SECRET: optionalNonPlaceholder,
  SUPABASE_URL: optionalNonPlaceholder,
  SUPABASE_PUBLISHABLE_KEY: optionalNonPlaceholder,
  OIDC_ISSUER: optionalNonPlaceholder,
  OIDC_AUDIENCE: optionalNonPlaceholder,
  OIDC_JWKS_URI: optionalNonPlaceholder,
  TENANT_DATABASE_URL: optionalNonPlaceholder,
  PLATFORM_DATABASE_URL: optionalNonPlaceholder,
  AUTH_DATABASE_URL: optionalNonPlaceholder,
  WORKER_DATABASE_URL: optionalNonPlaceholder,
  CLIENT_WEB_ORIGIN: z.url().default('http://127.0.0.1:5173'),
  PLATFORM_ADMIN_ORIGIN: z.url().default('http://127.0.0.1:5174'),
  EMAIL_PROVIDER: z.enum(['none', 'resend', 'smtp']).default('none'),
  EMAIL_FROM: optionalNonPlaceholder,
  EMAIL_REPLY_TO: optionalNonPlaceholder,
  SUPPORT_EMAIL: optionalNonPlaceholder,
  RESEND_API_KEY: optionalNonPlaceholder,
  SMTP_HOST: optionalNonPlaceholder,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(['true', 'false']).optional(),
  SMTP_USER: optionalNonPlaceholder,
  SMTP_PASS: optionalNonPlaceholder,
  GEMINI_API_KEY: optionalNonPlaceholder,
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-2.5-flash'),
  GEMINI_API_BASE_URL: z.url().default('https://generativelanguage.googleapis.com/v1beta'),
  OPENAI_COMPATIBLE_API_KEY: optionalNonPlaceholder,
  OPENAI_COMPATIBLE_BASE_URL: optionalNonPlaceholder,
  OPENAI_COMPATIBLE_MODEL: z.string().trim().min(1).default('gpt-4o-mini'),
  AI_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000)
});

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  HOST: string;
  AUTH_PROVIDER: 'better_auth' | 'supabase' | 'oidc';
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_SECRET?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  OIDC_ISSUER?: string;
  OIDC_AUDIENCE?: string;
  OIDC_JWKS_URI?: string;
  TENANT_DATABASE_URL?: string;
  PLATFORM_DATABASE_URL?: string;
  AUTH_DATABASE_URL?: string;
  WORKER_DATABASE_URL?: string;
  CLIENT_WEB_ORIGIN: string;
  PLATFORM_ADMIN_ORIGIN: string;
  EMAIL_PROVIDER: 'none' | 'resend' | 'smtp';
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  SUPPORT_EMAIL?: string;
  RESEND_API_KEY?: string;
  SMTP_HOST?: string;
  SMTP_PORT: number;
  SMTP_SECURE?: 'true' | 'false';
  SMTP_USER?: string;
  SMTP_PASS?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
  GEMINI_API_BASE_URL: string;
  OPENAI_COMPATIBLE_API_KEY?: string;
  OPENAI_COMPATIBLE_BASE_URL?: string;
  OPENAI_COMPATIBLE_MODEL: string;
  AI_PROVIDER_TIMEOUT_MS: number;
  authConfigured: boolean;
  databaseConfigured: boolean;
}

export function parseEnv(raw: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.parse(raw);

  if (parsed.BETTER_AUTH_SECRET && parsed.BETTER_AUTH_SECRET.length < 32) {
    throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
  }

  if (parsed.BETTER_AUTH_URL) {
    const baUrl = new URL(parsed.BETTER_AUTH_URL);
    if (baUrl.protocol !== 'https:' && parsed.NODE_ENV === 'production') {
      throw new Error('BETTER_AUTH_URL must use HTTPS in production');
    }
  }

  if (parsed.SUPABASE_URL) {
    const authBase = new URL(parsed.SUPABASE_URL);
    if (authBase.protocol !== 'https:' || authBase.pathname !== '/' || authBase.search || authBase.hash) {
      throw new Error('SUPABASE_URL must be an HTTPS origin without path, query, or hash');
    }
  }

  if (parsed.OIDC_JWKS_URI) {
    const jwksUrl = new URL(parsed.OIDC_JWKS_URI);
    if (jwksUrl.protocol !== 'https:') {
      throw new Error('OIDC_JWKS_URI must use HTTPS');
    }
  }

  if (parsed.NODE_ENV === 'production') {
    const geminiUrl = new URL(parsed.GEMINI_API_BASE_URL);
    if (geminiUrl.protocol !== 'https:') {
      throw new Error('GEMINI_API_BASE_URL must use HTTPS in production');
    }
    if (parsed.OPENAI_COMPATIBLE_BASE_URL) {
      const openaiUrl = new URL(parsed.OPENAI_COMPATIBLE_BASE_URL);
      if (openaiUrl.protocol !== 'https:') {
        throw new Error('OPENAI_COMPATIBLE_BASE_URL must use HTTPS in production');
      }
    }
  }

  if (
    parsed.TENANT_DATABASE_URL &&
    parsed.PLATFORM_DATABASE_URL &&
    parsed.TENANT_DATABASE_URL === parsed.PLATFORM_DATABASE_URL
  ) {
    throw new Error('TENANT_DATABASE_URL and PLATFORM_DATABASE_URL must use separate database roles');
  }

  const authConfigured =
    parsed.AUTH_PROVIDER === 'better_auth'
      ? Boolean(parsed.BETTER_AUTH_URL)
      : parsed.AUTH_PROVIDER === 'oidc'
        ? Boolean(parsed.OIDC_ISSUER && parsed.OIDC_AUDIENCE && parsed.OIDC_JWKS_URI)
        : Boolean(parsed.SUPABASE_URL && parsed.SUPABASE_PUBLISHABLE_KEY);
  const databaseConfigured = Boolean(parsed.TENANT_DATABASE_URL && parsed.PLATFORM_DATABASE_URL);

  if (parsed.NODE_ENV === 'production' && (!authConfigured || !databaseConfigured)) {
    throw new Error('Production mode requires auth provider and *_DATABASE_URL configuration');
  }

  return {
    ...parsed,
    authConfigured,
    databaseConfigured
  };
}
