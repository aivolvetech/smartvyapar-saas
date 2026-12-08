import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException
} from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import { uuidSchema } from '../common/validation.js';
import type { IdentityProvider } from './identity-provider.interface.js';

export interface JwkWithKid extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface OidcProviderConfig {
  issuer?: string;
  audience?: string;
  jwksUri?: string;
  staticJwks?: JwkWithKid[];
}

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

interface OidcClaims {
  sub?: unknown;
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  aal?: unknown;
  amr?: unknown;
  email?: unknown;
}

export class OidcJwtIdentityProvider implements IdentityProvider {
  readonly providerName = 'oidc' as const;
  private readonly keyCache = new Map<string, KeyObject>();
  private cacheExpiresAt = 0;

  constructor(private readonly config: OidcProviderConfig) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.issuer &&
        this.config.audience &&
        (this.config.jwksUri || (this.config.staticJwks && this.config.staticJwks.length > 0))
    );
  }

  private async resolveKey(kid: string | undefined): Promise<KeyObject> {
    const cacheKey = kid ?? '__default__';
    if (Date.now() < this.cacheExpiresAt && this.keyCache.has(cacheKey)) {
      return this.keyCache.get(cacheKey)!;
    }

    let keys: JwkWithKid[] = [];
    if (this.config.staticJwks && this.config.staticJwks.length > 0) {
      keys = this.config.staticJwks;
    } else if (this.config.jwksUri) {
      let response: Response;
      try {
        response = await fetch(this.config.jwksUri, {
          signal: AbortSignal.timeout(5000)
        });
      } catch {
        throw new HttpException('JWKS endpoint unavailable', HttpStatus.SERVICE_UNAVAILABLE);
      }
      if (!response.ok) {
        throw new HttpException('JWKS fetch failed', HttpStatus.SERVICE_UNAVAILABLE);
      }
      const body = (await response.json()) as { keys?: JwkWithKid[] };
      keys = Array.isArray(body.keys) ? body.keys : [];
    }

    this.keyCache.clear();
    for (const jwk of keys) {
      const id = jwk.kid ?? '__default__';
      this.keyCache.set(id, createPublicKey({ key: jwk, format: 'jwk' }));
    }
    this.cacheExpiresAt = Date.now() + 5 * 60_000;

    const matched = this.keyCache.get(cacheKey);
    if (!matched) {
      throw new UnauthorizedException();
    }
    return matched;
  }

  async verifyBearerToken(token: string): Promise<AuthenticatedIdentity> {
    if (!this.isConfigured) {
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }

    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException();
    }

    const [headerPart, payloadPart, signaturePart] = parts;
    if (!headerPart || !payloadPart || !signaturePart) {
      throw new UnauthorizedException();
    }

    let header: JwtHeader;
    let claims: OidcClaims;
    try {
      header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as JwtHeader;
      claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as OidcClaims;
    } catch {
      throw new UnauthorizedException();
    }

    const alg = header.alg;
    if (alg !== 'RS256' && alg !== 'ES256') {
      throw new UnauthorizedException();
    }

    const key = await this.resolveKey(typeof header.kid === 'string' ? header.kid : undefined);
    const signingInput = Buffer.from(`${headerPart}.${payloadPart}`, 'utf8');
    const signature = Buffer.from(signaturePart, 'base64url');
    const verified = verify('sha256', signingInput, key, signature);
    if (!verified) {
      throw new UnauthorizedException();
    }

    const nowSeconds = Date.now() / 1000;
    const audMatches = Array.isArray(claims.aud)
      ? claims.aud.includes(this.config.audience)
      : claims.aud === this.config.audience;

    if (
      typeof claims.sub !== 'string' ||
      !uuidSchema.safeParse(claims.sub).success ||
      claims.iss !== this.config.issuer ||
      !audMatches ||
      typeof claims.exp !== 'number' ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= nowSeconds ||
      (typeof claims.nbf === 'number' &&
        (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + 30))
    ) {
      throw new UnauthorizedException();
    }

    const amrHasMfa =
      Array.isArray(claims.amr) &&
      claims.amr.some((method) => method === 'mfa' || method === 'totp' || method === 'hwk');
    const aal = claims.aal === 'aal2' || amrHasMfa ? 'aal2' : 'aal1';

    return {
      id: claims.sub,
      aal,
      email: typeof claims.email === 'string' ? claims.email : undefined
    };
  }
}
