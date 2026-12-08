export interface BrandingConfig {
  productName: string;
  shortCode: string;
  companyName: string;
  description: string;
  tagline: string;
}

export const DEFAULT_BRANDING: BrandingConfig = {
  productName: 'Smart Vyapar RDMS',
  shortCode: 'SV',
  companyName: 'AIVOLVE Tech',
  description: 'Retail & Distribution Management System',
  tagline: 'A Product of AIVOLVE Tech'
};

export function resolveBranding(overrides?: Partial<BrandingConfig>): BrandingConfig {
  return {
    productName: overrides?.productName?.trim() || DEFAULT_BRANDING.productName,
    shortCode: overrides?.shortCode?.trim() || DEFAULT_BRANDING.shortCode,
    companyName: overrides?.companyName?.trim() || DEFAULT_BRANDING.companyName,
    description: overrides?.description?.trim() || DEFAULT_BRANDING.description,
    tagline: overrides?.tagline?.trim() || DEFAULT_BRANDING.tagline
  };
}

export type UiMode = 'CLASSIC' | 'MODERN';

export type LicenseStatus = 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';

export type TenantRole = 'OWNER' | 'ADMIN' | 'OPERATOR';

export type AuthAssuranceLevel = 'aal1' | 'aal2';

export interface AuthenticatedIdentity {
  id: string;
  aal: AuthAssuranceLevel;
  email?: string;
}

export interface TenantSummary {
  id: string;
  name: string;
  role: TenantRole;
}

export interface LicenseSummary {
  status: LicenseStatus;
  seats: number;
  expires_at: string;
}

export interface TenantContext {
  tenantId: string;
  role: TenantRole;
  grants: string[];
  license: LicenseSummary | null;
  features: string[];
  uiMode: UiMode;
}

export interface PlatformTenantSummary {
  id: string;
  name: string;
  status: LicenseStatus | null;
  seats: number | null;
  expires_at: string | null;
  assigned: number;
}

export interface HealthResponse {
  status: 'ok';
  scope: 'process-liveness';
  service: string;
  version: string;
  timestamp: string;
}

export interface ReadinessResponse {
  status: 'ready' | 'unconfigured';
  databaseConfigured: boolean;
  authConfigured: boolean;
  timestamp: string;
}

export interface UpdatePreferenceRequest {
  uiMode: UiMode;
}

export interface UpdateLicenseRequest {
  status: LicenseStatus;
  seats: number;
  expiresAt: string;
}

export interface UpdateFeatureRequest {
  code: string;
  enabled: boolean;
}

export interface SalesAccessProbeResponse {
  allowed: boolean;
  feature: 'sales';
  implementation: 'access-probe-only';
}
