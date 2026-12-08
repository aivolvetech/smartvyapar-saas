import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException
} from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import type { Request } from 'express';
import { uuidSchema } from '../common/validation.js';
import type { AppEnv } from '../config/env.js';

interface SupabaseClaims {
  sub?: unknown;
  iss?: unknown;
  aud?: unknown;
  role?: unknown;
  exp?: unknown;
  nbf?: unknown;
  aal?: unknown;
}

@Injectable()
export class AuthService {
  private readonly authBase: URL | null;

  constructor(private readonly env: AppEnv) {
    this.authBase = env.SUPABASE_URL ? new URL(env.SUPABASE_URL) : null;
  }

  get isConfigured(): boolean {
    return Boolean(this.authBase && this.env.SUPABASE_PUBLISHABLE_KEY);
  }

  async verifyRequest(req: Request): Promise<AuthenticatedIdentity> {
    if (!this.authBase || !this.env.SUPABASE_PUBLISHABLE_KEY) {
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }

    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1];
    if (!token || token.length > 8192 || token.split('.').length !== 3) {
      throw new UnauthorizedException();
    }

    let response: Response;
    try {
      response = await fetch(new URL('/auth/v1/user', this.authBase), {
        headers: {
          apikey: this.env.SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${token}`
        },
        signal: AbortSignal.timeout(5000)
      });
    } catch {
      throw new HttpException('Identity service unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    }

    if (!response.ok) {
      throw new UnauthorizedException();
    }

    try {
      const user = (await response.json()) as { id?: string; email?: string };
      const payloadPart = token.split('.')[1];
      if (!payloadPart) {
        throw new Error('Malformed token');
      }
      const claims = JSON.parse(
        Buffer.from(payloadPart, 'base64url').toString('utf8')
      ) as SupabaseClaims;

      const nowSeconds = Date.now() / 1000;
      if (
        !user.id ||
        !uuidSchema.safeParse(user.id).success ||
        claims.sub !== user.id ||
        claims.iss !== `${this.authBase.origin}/auth/v1` ||
        claims.aud !== 'authenticated' ||
        claims.role !== 'authenticated' ||
        typeof claims.exp !== 'number' ||
        !Number.isFinite(claims.exp) ||
        claims.exp <= nowSeconds ||
        (typeof claims.nbf === 'number' && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + 30))
      ) {
        throw new Error('Invalid token claims');
      }

      return {
        id: user.id,
        aal: claims.aal === 'aal2' ? 'aal2' : 'aal1',
        email: user.email
      };
    } catch {
      throw new UnauthorizedException();
    }
  }
}
