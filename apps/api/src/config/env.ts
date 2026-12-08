import { z } from 'zod';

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
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  SUPABASE_URL: optionalNonPlaceholder,
  SUPABASE_PUBLISHABLE_KEY: optionalNonPlaceholder,
  TENANT_DATABASE_URL: optionalNonPlaceholder,
  PLATFORM_DATABASE_URL: optionalNonPlaceholder,
  CLIENT_WEB_ORIGIN: z.string().url().default('http://127.0.0.1:5173'),
  PLATFORM_ADMIN_ORIGIN: z.string().url().default('http://127.0.0.1:5174')
});

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  HOST: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  TENANT_DATABASE_URL?: string;
  PLATFORM_DATABASE_URL?: string;
  CLIENT_WEB_ORIGIN: string;
  PLATFORM_ADMIN_ORIGIN: string;
  authConfigured: boolean;
  databaseConfigured: boolean;
}

export function parseEnv(raw: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.parse(raw);

  if (parsed.SUPABASE_URL) {
    const authBase = new URL(parsed.SUPABASE_URL);
    if (authBase.protocol !== 'https:' || authBase.pathname !== '/' || authBase.search || authBase.hash) {
      throw new Error('SUPABASE_URL must be an HTTPS origin without path, query, or hash');
    }
  }

  if (
    parsed.TENANT_DATABASE_URL &&
    parsed.PLATFORM_DATABASE_URL &&
    parsed.TENANT_DATABASE_URL === parsed.PLATFORM_DATABASE_URL
  ) {
    throw new Error('TENANT_DATABASE_URL and PLATFORM_DATABASE_URL must use separate database roles');
  }

  const authConfigured = Boolean(parsed.SUPABASE_URL && parsed.SUPABASE_PUBLISHABLE_KEY);
  const databaseConfigured = Boolean(parsed.TENANT_DATABASE_URL && parsed.PLATFORM_DATABASE_URL);

  if (parsed.NODE_ENV === 'production' && (!authConfigured || !databaseConfigured)) {
    throw new Error('Production mode requires SUPABASE_* and *_DATABASE_URL configuration');
  }

  return {
    ...parsed,
    authConfigured,
    databaseConfigured
  };
}
