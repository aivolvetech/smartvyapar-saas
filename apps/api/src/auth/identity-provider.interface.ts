import type { AuthenticatedIdentity } from '@sv/shared-types';

export interface IdentityProvider {
  readonly providerName: 'supabase' | 'oidc';
  readonly isConfigured: boolean;
  verifyBearerToken(token: string): Promise<AuthenticatedIdentity>;
}
