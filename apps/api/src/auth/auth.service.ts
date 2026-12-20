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
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9._~+/=%-]+)$/)?.[1];
    if (token) {
      if (token.length < 16 || token.length > 8192) {
        throw new UnauthorizedException();
      }
      if (this.provider.providerName !== 'better_auth' && token.split('.').length !== 3) {
        throw new UnauthorizedException();
      }
      const identity = await this.provider.verifyBearerToken(token);
      return { ...identity, authMethod: 'bearer' };
    }

    // Support HTTP-only Better Auth cookie sessions forwarded via Cookie header
    if (this.provider instanceof BetterAuthIdentityProvider && req.headers.cookie) {
      const identity = await this.provider.verifyCookieHeader(req.headers.cookie);
      return { ...identity, authMethod: 'cookie' };
    }

    throw new UnauthorizedException();
  }
}
