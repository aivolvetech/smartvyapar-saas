import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException
} from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import { uuidSchema } from '../common/validation.js';
import type { IdentityProvider } from './identity-provider.interface.js';

interface BetterAuthSessionResponse {
  user?: {
    id?: unknown;
    email?: unknown;
    emailVerified?: unknown;
    twoFactorEnabled?: unknown;
    banned?: unknown;
  };
  session?: {
    id?: unknown;
    expiresAt?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
    aal?: unknown;
    twoFactorVerified?: unknown;
    mfaVerifiedAt?: unknown;
    portalScope?: unknown;
  };
}

/**
 * Verifies Better Auth sessions server-side.
 *
 * SECURITY INVARIANT:
 * Enrollment status (`user.twoFactorEnabled`) MUST NEVER be treated as proof that
 * the current session completed MFA. Only explicit session-level assurance
 * (`session.aal === 'aal2'`, `session.twoFactorVerified === true`, or a valid
 * `session.mfaVerifiedAt` timestamp) elevates the session to `aal2`.
 */
export class BetterAuthIdentityProvider implements IdentityProvider {
  readonly providerName = 'better_auth' as const;
  private readonly baseUrl: URL | null;

  constructor(betterAuthUrl?: string) {
    this.baseUrl = betterAuthUrl ? new URL(betterAuthUrl) : null;
  }

  get isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  async verifyCookieHeader(
    cookieHeader: string,
    authBasePath = '/api/auth'
  ): Promise<AuthenticatedIdentity> {
    return this.verifyWithHeaders({ Cookie: cookieHeader }, authBasePath);
  }

  async verifyBearerToken(
    token: string,
    authBasePath = '/api/auth'
  ): Promise<AuthenticatedIdentity> {
    return this.verifyWithHeaders({ Authorization: `Bearer ${token}` }, authBasePath);
  }

  private async verifyWithHeaders(
    headers: Record<string, string>,
    authBasePath = '/api/auth'
  ): Promise<AuthenticatedIdentity> {
    if (!this.baseUrl) {
      throw new ServiceUnavailableException('Better Auth provider is not configured');
    }

    const normalizedBase = authBasePath.replace(/\/+$/, '');
    let response: Response;
    try {
      response = await fetch(new URL(`${normalizedBase}/get-session`, this.baseUrl), {
        headers,
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new HttpException('Identity service unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    }

    if (response.status === HttpStatus.TOO_MANY_REQUESTS) {
      throw new HttpException('Identity rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }

    if (!response.ok) {
      throw new UnauthorizedException();
    }

    try {
      const payload = (await response.json()) as BetterAuthSessionResponse | null;
      const userId = payload?.user?.id;
      const banned = payload?.user?.banned === true;
      const emailVerified = payload?.user?.emailVerified !== false;
      const expiresAt = payload?.session?.expiresAt;

      if (
        banned ||
        !emailVerified ||
        typeof userId !== 'string' ||
        !uuidSchema.safeParse(userId).success ||
        (typeof expiresAt === 'string' && Date.parse(expiresAt) <= Date.now())
      ) {
        throw new Error('Invalid Better Auth session');
      }

      const session = payload?.session;
      const hasSessionMfa =
        session?.aal === 'aal2' ||
        session?.twoFactorVerified === true ||
        (typeof session?.mfaVerifiedAt === 'string' &&
          Number.isFinite(Date.parse(session.mfaVerifiedAt)));

      return {
        id: userId,
        aal: hasSessionMfa ? 'aal2' : 'aal1',
        portalScope:
          session?.portalScope === 'PLATFORM'
            ? 'PLATFORM'
            : session?.portalScope === 'CLIENT'
              ? 'CLIENT'
              : undefined,
        email: typeof payload?.user?.email === 'string' ? payload.user.email : undefined,
        sessionId:
          typeof session?.id === 'string' && uuidSchema.safeParse(session.id).success
            ? session.id
            : undefined,
        sessionCreatedAt: typeof session?.createdAt === 'string' ? session.createdAt : undefined,
        sessionUpdatedAt: typeof session?.updatedAt === 'string' ? session.updatedAt : undefined
      };
    } catch {
      throw new UnauthorizedException();
    }
  }
}
