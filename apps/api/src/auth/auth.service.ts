import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import type { Request } from 'express';
import type { AppEnv } from '../config/env.js';
import { BetterAuthIdentityProvider } from './better-auth-identity.provider.js';
import type { IdentityProvider } from './identity-provider.interface.js';
import { OidcJwtIdentityProvider } from './oidc-identity.provider.js';
import { SupabaseIdentityProvider } from './supabase-identity.provider.js';

@Injectable()
export class AuthService {
  private readonly provider: IdentityProvider;

  constructor(env: AppEnv, customProvider?: IdentityProvider) {
    if (customProvider) {
      this.provider = customProvider;
      return;
    }

    if (env.AUTH_PROVIDER === 'better_auth') {
      this.provider = new BetterAuthIdentityProvider(env.BETTER_AUTH_URL);
    } else if (env.AUTH_PROVIDER === 'oidc') {
      this.provider = new OidcJwtIdentityProvider({
        issuer: env.OIDC_ISSUER,
        audience: env.OIDC_AUDIENCE,
        jwksUri: env.OIDC_JWKS_URI
      });
    } else {
      this.provider = new SupabaseIdentityProvider(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
    }
  }

  get providerName(): 'better_auth' | 'supabase' | 'oidc' {
    return this.provider.providerName;
  }

  get isConfigured(): boolean {
    return this.provider.isConfigured;
  }

  async verifyRequest(req: Request): Promise<AuthenticatedIdentity> {
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1];
    if (token) {
      if (token.length > 8192 || token.split('.').length !== 3) {
        throw new UnauthorizedException();
      }
      return this.provider.verifyBearerToken(token);
    }

    // Support HTTP-only Better Auth cookie sessions forwarded via Cookie header
    if (this.provider instanceof BetterAuthIdentityProvider && req.headers.cookie) {
      return this.provider.verifyCookieHeader(req.headers.cookie);
    }

    throw new UnauthorizedException();
  }
}
