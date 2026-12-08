import type { AuthenticatedIdentity } from '@sv/shared-types';

export interface IdentityProvider {
  readonly providerName: 'better_auth' | 'supabase' | 'oidc';
  readonly isConfigured: boolean;
  verifyBearerToken(token: string): Promise<AuthenticatedIdentity>;
}
