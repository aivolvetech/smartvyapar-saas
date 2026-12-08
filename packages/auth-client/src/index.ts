import { createSupabaseAuthAdapter } from './supabase-adapter.js';

export type AuthProviderKind = 'better_auth' | 'supabase' | 'oidc';

export interface AuthUser {
  id: string;
  email?: string;
}

export interface AuthSession {
  accessToken: string;
  user: AuthUser;
}

export interface MfaFactor {
  id: string;
  status: 'verified' | 'unverified';
}

export interface MfaEnrollment {
  factorId: string;
  qrCode?: string;
}

export interface AuthClient {
  readonly provider: AuthProviderKind | 'unconfigured';
  readonly isConfigured: boolean;
  getAccessToken(): Promise<string | null>;
  onAuthStateChange(callback: (session: AuthSession | null) => void): () => void;
  signInWithPassword(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  listVerifiedTotpFactors(): Promise<MfaFactor[]>;
  enrollTotp(): Promise<MfaEnrollment>;
  verifyTotp(factorId: string, code: string): Promise<void>;
}

export interface CreateAuthClientOptions {
  provider?: AuthProviderKind;
  supabaseUrl?: string;
  supabasePublishableKey?: string;
}

function isNonPlaceholder(value: string | undefined): value is string {
  return Boolean(
    value &&
      value.trim().length > 0 &&
      !value.includes('YOUR-PROJECT') &&
      !value.includes('YOUR_PUBLIC_KEY') &&
      !value.includes('CHANGE_ME')
  );
}

function createUnconfiguredAuthClient(): AuthClient {
  return {
    provider: 'unconfigured',
    isConfigured: false,
    async getAccessToken() {
      return null;
    },
    onAuthStateChange() {
      return () => {};
    },
    async signInWithPassword() {
      throw new Error('Authentication provider is not configured. Copy .env.example to .env.');
    },
    async signOut() {},
    async listVerifiedTotpFactors() {
      throw new Error('Authentication provider is not configured.');
    },
    async enrollTotp() {
      throw new Error('Authentication provider is not configured.');
    },
    async verifyTotp() {
      throw new Error('Authentication provider is not configured.');
    }
  };
}

/**
 * Creates a vendor-neutral AuthClient for browser applications.
 * Defaults to Supabase adapter when configured, or fails closed when unconfigured.
 */
export function createAuthClient(options: CreateAuthClientOptions): AuthClient {
  const provider = options.provider ?? 'supabase';
  if (
    provider === 'supabase' &&
    isNonPlaceholder(options.supabaseUrl) &&
    isNonPlaceholder(options.supabasePublishableKey)
  ) {
    return createSupabaseAuthAdapter(options.supabaseUrl, options.supabasePublishableKey);
  }
  return createUnconfiguredAuthClient();
}
