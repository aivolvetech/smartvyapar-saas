import { createAuthClient as createBetterAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import type { AuthClient, AuthSession, MfaEnrollment, MfaFactor } from './index.js';

export function createBetterAuthAdapter(baseUrl: string, authBasePath = '/api/auth'): AuthClient {
  const normalizedPath = `/${authBasePath.replace(/^\/+|\/+$/g, '')}`;
  const client = createBetterAuthClient({
    baseURL: baseUrl.replace(/\/+$/, ''),
    basePath: normalizedPath,
    fetchOptions: { credentials: 'include' },
    plugins: [twoFactorClient()]
  });

  const listeners = new Set<(session: AuthSession | null) => void>();
  let currentSession: AuthSession | null = null;

  async function refreshSession(): Promise<AuthSession | null> {
    const result = await client.getSession();
    const data = result.data as
      | { user?: { id: string; email?: string }; session?: { token?: string; aal?: string } }
      | null;
    if (!data?.user?.id) {
      currentSession = null;
    } else {
      currentSession = {
        accessToken: 'cookie-session',
        user: { id: data.user.id, email: data.user.email },
        mfaLevel: data.session?.aal === 'aal2' ? 'aal2' : 'aal1'
      };
    }
    for (const listener of listeners) {
      listener(currentSession);
    }
    return currentSession;
  }

  return {
    provider: 'better_auth',
    isConfigured: true,

    async getAccessToken(): Promise<string | null> {
      if (currentSession) return currentSession.accessToken;
      const refreshed = await refreshSession();
      return refreshed?.accessToken ?? null;
    },

    onAuthStateChange(callback: (session: AuthSession | null) => void): () => void {
      listeners.add(callback);
      void refreshSession();
      return () => {
        listeners.delete(callback);
      };
    },

    async signInWithPassword(email: string, password: string): Promise<{ twoFactorRequired: boolean }> {
      const result = await client.signIn.email({ email, password });
      if (result.error) {
        if (result.error.status === 429) throw new Error('Too many sign-in attempts. Wait one minute before trying again.');
        if (result.error.status === 403) {
          throw new Error(
            (typeof result.error.message === 'string' && result.error.message.trim()) ||
              'Access denied for this portal.'
          );
        }
        throw new Error('Sign in failed. Check credentials or email verification.');
      }
      const data = result.data as { twoFactorRedirect?: boolean } | null;
      if (data?.twoFactorRedirect) {
        return { twoFactorRequired: true };
      }
      await refreshSession();
      return { twoFactorRequired: false };
    },

    async signOut(): Promise<void> {
      await client.signOut();
      currentSession = null;
      for (const listener of listeners) {
        listener(null);
      }
    },

    async revokeAllSessions(): Promise<void> {
      await client.revokeSessions();
      currentSession = null;
      for (const listener of listeners) {
        listener(null);
      }
    },

    async requestPasswordReset(email: string, redirectTo: string): Promise<void> {
      const result = await client.requestPasswordReset({ email, redirectTo });
      if (result.error) {
        throw new Error('Unable to request password reset.');
      }
    },

    async listVerifiedTotpFactors(): Promise<MfaFactor[]> {
      const result = await client.getSession();
      const user = (result.data as { user?: { twoFactorEnabled?: boolean } } | null)?.user;
      return user?.twoFactorEnabled ? [{ id: 'totp', status: 'verified' }] : [];
    },

    async enrollTotp(password?: string): Promise<MfaEnrollment> {
      if (!password) {
        throw new Error('Current password is required to enable TOTP MFA.');
      }
      const result = await client.twoFactor.enable({ password });
      if (result.error || !result.data) {
        if (result.error?.status === 429) throw new Error('Too many MFA attempts. Wait one minute before trying again.');
        throw new Error('Unable to enable TOTP MFA.');
      }
      const data = result.data as { totpURI?: string; backupCodes?: string[] };
      let secret: string | undefined;
      if (data.totpURI) {
        try {
          secret = new URL(data.totpURI).searchParams.get('secret') ?? undefined;
        } catch {
          secret = undefined;
        }
      }
      return {
        factorId: 'totp',
        totpUri: data.totpURI,
        secret,
        backupCodes: data.backupCodes
      };
    },

    async verifyTotp(_factorId: string, code: string): Promise<void> {
      const result = await client.twoFactor.verifyTotp({ code });
      if (result.error) {
        if (result.error.status === 429) throw new Error('Too many MFA attempts. Wait one minute before trying again.');
        throw new Error('Verification failed.');
      }
      await refreshSession();
    }
  };
}
