import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException
} from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWK
} from 'jose';
import { uuidSchema } from '../common/validation.js';
import type { IdentityProvider } from './identity-provider.interface.js';

export interface OidcProviderConfig {
  issuer?: string;
  audience?: string;
  jwksUri?: string;
  staticJwks?: JWK[];
}

/**
 * Standard OIDC / JWKS verifier powered by `jose`.
 * Validates cryptographic signature, issuer, audience, expiry, nbf, and MFA claims.
 */
export class OidcJwtIdentityProvider implements IdentityProvider {
  readonly providerName = 'oidc' as const;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet> | ReturnType<typeof createLocalJWKSet> | null;

  constructor(private readonly config: OidcProviderConfig) {
    if (config.staticJwks && config.staticJwks.length > 0) {
      const keySet: JSONWebKeySet = { keys: config.staticJwks };
      this.jwks = createLocalJWKSet(keySet);
    } else if (config.jwksUri) {
      this.jwks = createRemoteJWKSet(new URL(config.jwksUri), {
        timeoutDuration: 5000,
        cacheMaxAge: 300_000
      });
    } else {
      this.jwks = null;
    }
  }

  get isConfigured(): boolean {
    return Boolean(this.config.issuer && this.config.audience && this.jwks);
  }

  async verifyBearerToken(token: string): Promise<AuthenticatedIdentity> {
    if (!this.isConfigured || !this.jwks) {
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }

    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        algorithms: ['RS256', 'ES256'],
        clockTolerance: 30
      });

      if (typeof payload.sub !== 'string' || !uuidSchema.safeParse(payload.sub).success) {
        throw new Error('Invalid subject');
      }

      const amr = payload['amr'];
      const amrHasMfa =
        Array.isArray(amr) &&
        amr.some((method) => method === 'mfa' || method === 'totp' || method === 'hwk');
      const aal = payload['aal'] === 'aal2' || amrHasMfa ? 'aal2' : 'aal1';

      return {
        id: payload.sub,
        aal,
        email: typeof payload['email'] === 'string' ? payload['email'] : undefined
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'JWKSTimeout') {
        throw new HttpException('JWKS endpoint unavailable', HttpStatus.SERVICE_UNAVAILABLE);
      }
      throw new UnauthorizedException();
    }
  }
}
