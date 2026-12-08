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

export type PlatformRole =
  | 'SUPER_ADMIN'
  | 'PLATFORM_ADMIN'
  | 'BILLING_ADMIN'
  | 'SUPPORT_ADMIN'
  | 'SECURITY_AUDITOR'
  | 'READ_ONLY';

export type TenantLifecycleStatus = 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'ARCHIVED';

export type AuthAssuranceLevel = 'aal1' | 'aal2';

export type ClientChannel = 'WEB' | 'API' | 'DESKTOP' | 'MOBILE';

export interface AuthenticatedIdentity {
  id: string;
  aal: AuthAssuranceLevel;
  email?: string;
  authMethod?: 'cookie' | 'bearer';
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

export interface OrganizationDto {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  legal_name: string;
  tax_id: string | null;
  active: boolean;
  created_at: string;
}

export interface BranchDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  code: string;
  name: string;
  active: boolean;
  created_at: string;
}

export interface WarehouseDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  branch_id: string;
  code: string;
  name: string;
  active: boolean;
  created_at: string;
}

export interface TenantUserDto {
  user_id: string;
  email: string;
  display_name: string;
  user_status: string;
  role: TenantRole;
  active: boolean;
  profile_id: string | null;
  role_id: string | null;
}

export interface InvitationDto {
  id: string;
  tenant_id: string;
  email: string;
  role: TenantRole;
  status: string;
  expires_at: string;
  created_at: string;
}

export interface ProfileDto {
  id: string;
  code: string;
  name: string;
  description: string;
}

export interface RoleDto {
  id: string;
  code: string;
  name: string;
  is_system: boolean;
}

export interface PermissionSetDto {
  id: string;
  code: string;
  name: string;
}

export interface PlatformDashboardDto {
  totalTenants: number;
  activeTenants: number;
  trialTenants: number;
  suspendedTenants: number;
  expiredTenants: number;
  totalRegisteredUsers: number;
  activeSubscriptions: number;
  purchasedLicenses: number;
  assignedLicenses: number;
  availableLicenses: number;
  expiringSubscriptions: number;
  apiHealth: 'healthy';
  databaseHealth: 'healthy' | 'unavailable' | 'unconfigured';
  authHealth: 'healthy' | 'unconfigured';
  recentActivities: AuditLogDto[];
}

export interface PlatformTenantDetailDto {
  id: string;
  name: string;
  slug: string | null;
  status: TenantLifecycleStatus;
  company_name: string | null;
  contact_person: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  billing_address: string | null;
  country_code: string;
  trial_ends_at: string | null;
  created_at: string;
  license_status: LicenseStatus | null;
  seats: number | null;
  assigned_seats: number;
  expires_at: string | null;
  timezone?: string;
  currency_code?: string;
  locale?: string;
}

export interface SubscriptionPlanDto {
  id: string;
  code: string;
  name: string;
  description: string;
  billing_interval: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  max_seats: number;
  max_organizations: number;
  max_branches: number;
  max_warehouses: number;
  storage_limit_mb: number;
  api_rate_limit_rpm: number;
  trial_days: number;
  monthly_price_minor: string;
  currency_code: string;
  active: boolean;
}

export interface FeatureCatalogDto {
  code: string;
  label: string;
  category: string;
  implementation_available: boolean;
  depends_on: string[];
}

export interface PlatformOperatorDto {
  user_id: string;
  email: string | null;
  role: PlatformRole;
  active: boolean;
  created_at: string;
}

export interface AuditLogDto {
  id: string;
  tenant_id: string | null;
  actor: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  outcome: string;
  reason: string | null;
  created_at: string;
}

export interface OnboardingRequestDto {
  idempotencyKey: string;
  tenantName: string;
  tenantCode: string;
  companyName: string;
  contactPerson: string;
  contactEmail: string;
  contactPhone?: string;
  billingAddress?: string;
  countryCode?: string;
  timezone?: string;
  currencyCode?: string;
  planId: string;
  seats: number;
  expiresAt: string;
  featureCodes: string[];
  initialOrgCode: string;
  initialOrgName: string;
  initialOrgLegalName: string;
  adminEmail: string;
}

export interface LicenseTypeDto {
  id: string;
  code: string;
  name: string;
  description: string;
  allowed_modules: string[];
  max_permissions: number;
  default_validity_days: number;
  user_capacity: number;
  api_access: boolean;
  desktop_access: boolean;
  mobile_access: boolean;
  is_read_only?: boolean;
  active: boolean;
}

export interface LicenseHistoryDto {
  id: string;
  tenant_id: string;
  user_id: string | null;
  license_type_id: string | null;
  action: string;
  actor: string;
  reason: string;
  created_at: string;
}

export interface TenantQuotaDto {
  tenant_id: string;
  metric_code: string;
  used_count: string;
  limit_value: string;
  updated_at: string;
}

export interface UpgradeRequestDto {
  id: string;
  tenant_id: string;
  requested_by: string;
  target_plan_id: string;
  requested_seats: number;
  notes: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  created_at: string;
}

export interface TenantSubscriptionOverviewDto {
  subscription: {
    id: string;
    plan_id: string;
    plan_name: string;
    status: string;
    billing_cycle: string;
    starts_at: string;
    ends_at: string;
    grace_ends_at: string | null;
  } | null;
  license: {
    status: LicenseStatus;
    seats: number;
    assigned: number;
    available: number;
    expires_at: string;
  } | null;
  licenseTypes: LicenseTypeDto[];
  enabledFeatures: string[];
  quotas: TenantQuotaDto[];
  upgradeRequests: UpgradeRequestDto[];
}
