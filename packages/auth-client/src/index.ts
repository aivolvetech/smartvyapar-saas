import { createBetterAuthAdapter } from './better-auth-adapter.js';
import { createSupabaseAuthAdapter } from './supabase-adapter.js';

export type AuthProviderKind = 'better_auth' | 'supabase' | 'oidc';

export interface AuthUser {
  id: string;
  email?: string;
}

export interface AuthSession {
  accessToken: string;
  user: AuthUser;
  /** Server-reported session assurance, used only to guide the enrollment UI. */
  mfaLevel?: 'aal1' | 'aal2';
}

export interface MfaFactor {
  id: string;
  status: 'verified' | 'unverified';
}

export interface MfaEnrollment {
  factorId: string;
  qrCode?: string;
  totpUri?: string;
  secret?: string;
  backupCodes?: string[];
}

export interface SignInResult {
  twoFactorRequired?: boolean;
}

export interface AuthClient {
  readonly provider: AuthProviderKind | 'unconfigured';
  readonly isConfigured: boolean;
  getAccessToken(): Promise<string | null>;
  onAuthStateChange(callback: (session: AuthSession | null) => void): () => void;
  signInWithPassword(email: string, password: string): Promise<SignInResult | void>;
  signOut(): Promise<void>;
  revokeAllSessions?(): Promise<void>;
  requestPasswordReset?(email: string, redirectTo: string): Promise<void>;
  listVerifiedTotpFactors(): Promise<MfaFactor[]>;
  enrollTotp(password?: string): Promise<MfaEnrollment>;
  verifyTotp(factorId: string, code: string): Promise<void>;
}

export interface CreateAuthClientOptions {
  provider?: AuthProviderKind;
  betterAuthUrl?: string;
  authBasePath?: string;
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

export function createAuthClient(options: CreateAuthClientOptions): AuthClient {
  const provider = options.provider ?? 'better_auth';
  if (provider === 'better_auth' && isNonPlaceholder(options.betterAuthUrl)) {
    return createBetterAuthAdapter(options.betterAuthUrl, options.authBasePath);
  }
  if (
    provider === 'supabase' &&
    isNonPlaceholder(options.supabaseUrl) &&
    isNonPlaceholder(options.supabasePublishableKey)
  ) {
    return createSupabaseAuthAdapter(options.supabaseUrl, options.supabasePublishableKey);
  }
  return createUnconfiguredAuthClient();
}
