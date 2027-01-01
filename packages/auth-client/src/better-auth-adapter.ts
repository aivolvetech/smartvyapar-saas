import { createAuthClient as createBetterAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import type { AuthClient, AuthSession, MfaEnrollment, MfaFactor } from './index.js';

const AUTH_REQUEST_TIMEOUT_MS = 25000;

function createTimeoutFetch(timeoutMs = AUTH_REQUEST_TIMEOUT_MS): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const outerSignal = init?.signal;
    const onOuterAbort = () => controller.abort();
    if (outerSignal) {
      if (outerSignal.aborted) {
        controller.abort();
      } else {
        outerSignal.addEventListener('abort', onOuterAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, {
        ...init,
        credentials: 'include',
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    }
  };
}

function classifyAuthTransportOrResponseError(
  error: {
    status?: number;
    statusText?: string;
    message?: unknown;
    code?: unknown;
    error?: unknown;
  },
  fallbackMessage: string
): Error {
  const status = typeof error.status === 'number' ? error.status : 0;
  const statusText = typeof error.statusText === 'string' ? error.statusText : '';
  const rawMessage = typeof error.message === 'string' ? error.message.trim() : '';
  const rawCode = typeof error.code === 'string' ? error.code : '';
  const nestedError = error.error;
  const isNetworkFailure =
    status === 0 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    statusText === 'Fetch Error' ||
    nestedError instanceof TypeError ||
    (nestedError instanceof Error &&
      (nestedError.name === 'AbortError' || /failed to fetch|network|fetch error|load failed/i.test(nestedError.message))) ||
    /fetch related error|fetch error/i.test(rawMessage);

  if (isNetworkFailure) {
    return new Error(
      'Authentication service is starting up or temporarily unreachable. Wait a few seconds and try again.'
    );
  }
  if (status === 429) {
    return new Error('Too many sign-in attempts. Wait before trying again.');
  }
  if (status === 403) {
    return new Error(rawMessage || 'Access denied for this portal.');
  }
  if (status === 401 || rawCode === 'INVALID_EMAIL_OR_PASSWORD') {
    return new Error('Sign in failed. Check credentials or email verification.');
  }
  if (status >= 500) {
    return new Error(
      'Authentication service encountered a temporary startup or server error. Please wait a few seconds and try again.'
    );
  }
  return new Error(rawMessage || fallbackMessage);
}

export function createBetterAuthAdapter(baseUrl: string, authBasePath = '/api/auth'): AuthClient {
  const normalizedPath = `/${authBasePath.replace(/^\/+|\/+$/g, '')}`;
  const client = createBetterAuthClient({
    baseURL: baseUrl.replace(/\/+$/, ''),
    basePath: normalizedPath,
    fetchOptions: {
      credentials: 'include',
      customFetchImpl: createTimeoutFetch(AUTH_REQUEST_TIMEOUT_MS)
    },
    plugins: [twoFactorClient()]
  });

  const listeners = new Set<(session: AuthSession | null) => void>();
  let currentSession: AuthSession | null = null;

  async function refreshSession(): Promise<AuthSession | null> {
    let result: Awaited<ReturnType<typeof client.getSession>>;
    try {
      result = await client.getSession();
    } catch {
      currentSession = null;
      for (const listener of listeners) {
        listener(null);
      }
      return null;
    }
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
      let result: Awaited<ReturnType<typeof client.signIn.email>>;
      try {
        result = await client.signIn.email({ email, password });
      } catch (err) {
        throw classifyAuthTransportOrResponseError(
          { status: 0, error: err },
          'Sign in request failed.'
        );
      }
      if (result.error) {
        throw classifyAuthTransportOrResponseError(
          result.error,
          'Sign in failed. Check credentials or email verification.'
        );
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
      let result: Awaited<ReturnType<typeof client.requestPasswordReset>>;
      try {
        result = await client.requestPasswordReset({ email, redirectTo });
      } catch (err) {
        throw classifyAuthTransportOrResponseError(
          { status: 0, error: err },
          'Unable to request password reset.'
        );
      }
      if (result.error) {
        throw classifyAuthTransportOrResponseError(
          result.error,
          'Unable to request password reset.'
        );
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
      let result: Awaited<ReturnType<typeof client.twoFactor.enable>>;
      try {
        result = await client.twoFactor.enable({ password });
      } catch (err) {
        throw classifyAuthTransportOrResponseError(
          { status: 0, error: err },
          'Unable to enable TOTP MFA.'
        );
      }
      if (result.error || !result.data) {
        if (result.error?.status === 429) {
          throw new Error('Too many MFA attempts. Wait one minute before trying again.');
        }
        throw classifyAuthTransportOrResponseError(
          result.error ?? {},
          'Unable to enable TOTP MFA.'
        );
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
      let result: Awaited<ReturnType<typeof client.twoFactor.verifyTotp>>;
      try {
        result = await client.twoFactor.verifyTotp({ code });
      } catch (err) {
        throw classifyAuthTransportOrResponseError(
          { status: 0, error: err },
          'Verification failed.'
        );
      }
      if (result.error) {
        if (result.error.status === 429) {
          throw new Error('Too many MFA attempts. Wait one minute before trying again.');
        }
        throw classifyAuthTransportOrResponseError(result.error, 'Verification failed.');
      }
      await refreshSession();
    }
  };
}
