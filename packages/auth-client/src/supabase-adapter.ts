import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthClient, AuthSession, MfaEnrollment, MfaFactor } from './index.js';

export function createSupabaseAuthAdapter(url: string, publishableKey: string): AuthClient {
  const client: SupabaseClient = createClient(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });

  return {
    provider: 'supabase',
    isConfigured: true,

    async getAccessToken(): Promise<string | null> {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    },

    onAuthStateChange(callback: (session: AuthSession | null) => void): () => void {
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        if (!session) {
          callback(null);
          return;
        }
        callback({
          accessToken: session.access_token,
          user: {
            id: session.user.id,
            email: session.user.email
          }
        });
      });
      return () => data.subscription.unsubscribe();
    },

    async signInWithPassword(email: string, password: string): Promise<void> {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        throw new Error('Sign in failed. Check credentials.');
      }
    },

    async signOut(): Promise<void> {
      await client.auth.signOut();
    },

    async listVerifiedTotpFactors(): Promise<MfaFactor[]> {
      const { data, error } = await client.auth.mfa.listFactors();
      if (error) {
        throw new Error('Unable to list MFA factors.');
      }
      return data.totp
        .filter((item) => item.status === 'verified')
        .map((item) => ({ id: item.id, status: 'verified' as const }));
    },

    async enrollTotp(): Promise<MfaEnrollment> {
      const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp' });
      if (error || !data) {
        throw new Error('Unable to enroll authenticator.');
      }
      return {
        factorId: data.id,
        qrCode: data.totp.qr_code
      };
    },

    async verifyTotp(factorId: string, code: string): Promise<void> {
      const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) {
        throw new Error('Verification failed.');
      }
    }
  };
}
