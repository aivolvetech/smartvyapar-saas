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

export type AuthPortalScope = 'CLIENT' | 'PLATFORM';

export interface AuthenticatedIdentity {
  id: string;
  aal: AuthAssuranceLevel;
  email?: string;
  authMethod?: 'cookie' | 'bearer';
  portalScope?: AuthPortalScope;
  sessionId?: string;
  sessionCreatedAt?: string;
  sessionUpdatedAt?: string;
}

export interface PlatformAuthSessionDto {
  authenticated: boolean;
  operatorAuthorized: boolean;
  mfaVerified: boolean;
  aal: AuthAssuranceLevel;
  portalScope: AuthPortalScope;
  userId: string;
  email?: string;
  role: PlatformRole;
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
  gstin?: string | null;
  phone?: string | null;
  active: boolean;
  created_at: string;
}

export interface FinancialYearDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  code: string;
  starts_on: string;
  ends_on: string;
  status: 'OPEN' | 'CLOSED' | 'LOCKED' | string;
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

export interface EmailDeliveryResultDto {
  status: 'SENT' | 'FAILED' | 'NOT_CONFIGURED';
  provider: 'none' | 'resend' | 'smtp';
  messageId?: string;
  error?: string;
}

export interface InvitationPreviewDto {
  valid: boolean;
  status: string;
  reason?: string | null;
  companyName?: string | null;
  tenantName?: string | null;
  email?: string | null;
  recipientName?: string | null;
  role?: TenantRole | null;
  expiresAt?: string | null;
  accountExists: boolean;
}

export interface InvitationDto {
  id: string;
  tenant_id: string;
  email: string;
  recipient_name?: string | null;
  role: TenantRole;
  status: string;
  expires_at: string;
  created_at: string;
  email_delivery_status?: 'PENDING' | 'SENT' | 'FAILED' | 'NOT_CONFIGURED';
  email_sent_at?: string | null;
  email_error?: string | null;
  resend_count?: number;
  last_resent_at?: string | null;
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

export type TenantMfaPolicy = 'REQUIRED' | 'OPTIONAL' | 'DISABLED';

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
  mfa_policy?: TenantMfaPolicy;
  mfa_required_for_all?: boolean | null;
  mfa_policy_updated_at?: string | null;
  mfa_policy_updated_by?: string | null;
  mfa_policy_reason?: string | null;
}

export interface TenantMfaPolicyDto {
  tenant_id: string;
  mfa_policy: TenantMfaPolicy;
  mfa_required_for_all: boolean;
  updated_at: string | null;
  updated_by: string | null;
  reason: string | null;
  /**
   * When DISABLED, existing enrolled factors in Better Auth are preserved (not deleted)
   * unless a user explicitly disables their personal factor, so re-enabling policy does not lose factors.
   */
  existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT';
}

export interface UpdatePlatformTenantMfaPolicyDto {
  mfaPolicy: TenantMfaPolicy;
  confirm: true;
  reason: string;
}

export interface PersonalMfaStatusDto {
  tenant_id: string;
  user_id: string;
  tenant_policy: TenantMfaPolicy;
  mfa_required_for_all: boolean;
  personal_mfa_enrolled: boolean;
  session_aal: AuthAssuranceLevel;
  effective_mfa_required: boolean;
  can_enroll: boolean;
  can_disable_personal_mfa: boolean;
  existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT';
}

export interface DisablePersonalMfaDto {
  currentPassword: string;
  totpCode?: string;
  confirm: true;
}

export interface DisablePersonalMfaResultDto {
  ok: true;
  tenant_id: string;
  user_id: string;
  personal_mfa_enrolled: false;
  sessions_revoked: number;
  requires_reauthentication: true;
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
  adminName?: string;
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

export interface TenantUserDetailDto {
  user_id: string;
  email: string;
  display_name: string;
  user_status: string;
  mfa_enabled: boolean;
  last_login_at: string | null;
  role: TenantRole;
  active: boolean;
  grants: string[];
  profile: { id: string; code: string; name: string } | null;
  accessRole: { id: string; code: string; name: string } | null;
  permissionSets: Array<{ id: string; code: string; name: string }>;
  branches: Array<{ id: string; code: string; name: string; organization_id: string }>;
  warehouses: Array<{ id: string; code: string; name: string; branch_id: string }>;
  licenseAssignment: {
    id: string;
    status: string;
    license_type_id: string | null;
    license_type_code: string | null;
    license_type_name: string | null;
    is_read_only: boolean;
    expires_at: string | null;
    assigned_at: string;
  } | null;
}

export interface EffectiveAccessReportDto {
  userId: string;
  email: string;
  displayName: string;
  evaluatedAt: string;
  accountActive: boolean;
  membershipActive: boolean;
  membershipRole: TenantRole | null;
  tenantStatus: TenantLifecycleStatus | null;
  subscriptionStatus: string | null;
  subscriptionEndsAt: string | null;
  licenseStatus: string | null;
  licenseTypeCode: string | null;
  licenseTypeName: string | null;
  licenseExpiresAt: string | null;
  isReadOnly: boolean;
  allowedModules: string[];
  profile: { id: string; code: string; name: string; is_system: boolean } | null;
  roleHierarchy: { id: string; code: string; name: string } | null;
  permissionSets: Array<{ id: string; code: string; name: string }>;
  enabledTenantFeatures: string[];
  effectivePermissions: Array<{
    code: string;
    objectName: string;
    action: string;
    sources: Array<'MEMBERSHIP_GRANT' | 'PROFILE' | 'PERMISSION_SET'>;
  }>;
  fieldPermissions: Array<{
    objectName: string;
    fieldName: string;
    canRead: boolean;
    canEdit: boolean;
    source: string;
  }>;
  organizationScope: Array<{ id: string; code: string; name: string }>;
  branchScope: Array<{ id: string; code: string; name: string }>;
  warehouseScope: Array<{ id: string; code: string; name: string }>;
  denialReasons: string[];
}

export interface RoleTreeNodeDto {
  id: string;
  code: string;
  name: string;
  description: string;
  is_system: boolean;
  parent_role_id: string | null;
  assigned_user_count: number;
  created_at: string;
}

export interface ProfileDetailDto {
  id: string;
  code: string;
  name: string;
  description: string;
  is_system: boolean;
  allowed_modules: string[];
  created_at: string;
  permissions: Array<{ permission_code: string; allowed: boolean }>;
  fieldPermissions: Array<{
    object_name: string;
    field_name: string;
    can_read: boolean;
    can_edit: boolean;
  }>;
  assignedUsers: Array<{ user_id: string; email: string; display_name: string }>;
}

export interface PermissionSetDetailDto {
  id: string;
  code: string;
  name: string;
  description: string;
  created_at: string;
  permissions: Array<{ permission_code: string; allowed: boolean }>;
  assignedUsers: Array<{ user_id: string; email: string; display_name: string }>;
}

export interface CompanyProfileDto {
  tenant_id: string;
  legal_name: string;
  display_name: string;
  logo_url: string | null;
  gstin: string | null;
  tax_id: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  billing_address_json: Record<string, unknown>;
  shipping_address_json: Record<string, unknown>;
  timezone: string;
  locale: string;
  currency_code: string;
  app_display_name: string | null;
  primary_color: string;
  default_theme: 'light' | 'dark';
  default_density: 'comfortable' | 'compact';
  default_dashboard_id: string | null;
  updated_at: string;
}

export interface SystemSettingsDto {
  tenant_id: string;
  date_format: string;
  time_format: string;
  number_format: string;
  default_locale: string;
  audit_retention_days: number;
  session_timeout_minutes: number;
  mfa_required_for_all: boolean;
  mfa_policy?: TenantMfaPolicy;
  updated_at: string;
}

export interface OrganizationSettingsDto {
  tenant_id: string;
  organization_id: string;
  base_currency: string;
  price_precision: number;
  qty_precision: number;
  default_owd_access: 'PRIVATE' | 'READ_ONLY' | 'READ_WRITE';
  updated_at: string;
}

export interface NumberSequenceDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  branch_id: string;
  document_type: string;
  prefix: string;
  next_value: string;
  padding: number;
  version: number;
}

export interface TenantSecuritySessionDto {
  session_id: string;
  user_id: string;
  email: string;
  display_name: string;
  aal: AuthAssuranceLevel;
  mfa_verified_at: string | null;
  mfa_enabled: boolean;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  expires_at: string;
}

export interface TenantAuthEventDto {
  id: string;
  user_id: string | null;
  email: string;
  event_type:
    | 'LOGIN_SUCCESS'
    | 'LOGIN_FAILED'
    | 'MFA_VERIFIED'
    | 'MFA_ENROLLED'
    | 'MFA_DISABLED'
    | 'SESSION_REVOKED'
    | 'PASSWORD_CHANGED'
    | 'NEW_DEVICE_LOGIN'
    | 'SUSPICIOUS_LOGIN_DETECTED'
    | 'LOGIN_LOCKED'
    | 'ACCOUNT_SUSPENDED'
    | 'ACCOUNT_RECOVERED';
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface PersonalMfaPreferenceDto {
  tenant_id: string;
  user_id: string;
  tenant_policy: TenantMfaPolicy;
  personal_mfa_preference: boolean;
  personal_mfa_enrolled: boolean;
  effective_mfa_required: boolean;
  shared_factor_preserved: true;
  updated_at: string;
}

export interface PersonalSecuritySessionDto {
  session_id: string;
  aal: AuthAssuranceLevel;
  portal_scope: AuthPortalScope;
  mfa_verified_at: string | null;
  ip_address: string | null;
  device_label: string;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
  is_current: boolean;
}

export type SecurityAlertType =
  | 'NEW_DEVICE_LOGIN'
  | 'SUSPICIOUS_ACTIVITY'
  | 'REPEATED_AUTH_FAILURES'
  | 'PASSWORD_CHANGED'
  | 'MFA_PREFERENCE_CHANGED'
  | 'MFA_DISABLED'
  | 'MFA_POLICY_CHANGED'
  | 'SESSION_REVOKED'
  | 'ACCOUNT_SUSPENDED'
  | 'ACCOUNT_RECOVERED';

export interface SecurityAlertDto {
  id: string;
  tenant_id: string | null;
  user_id: string;
  email: string;
  alert_type: SecurityAlertType;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  title: string;
  summary: string;
  metadata_json: Record<string, unknown>;
  email_notification_sent: boolean;
  acknowledged_at: string | null;
  created_at: string;
}

export interface PlatformSecurityPolicyConfigDto {
  scope_key: string;
  tenant_id: string | null;
  max_failed_attempts: number;
  lockout_duration_minutes: number;
  progressive_delay_ms: number;
  suspicious_failure_threshold: number;
  new_device_alert_enabled: boolean;
  suspicious_alert_enabled: boolean;
  password_min_length: number;
  block_compromised_passwords: boolean;
  updated_at: string;
  updated_by: string | null;
}

export interface UpdatePlatformSecurityPolicyConfigDto {
  maxFailedAttempts?: number;
  lockoutDurationMinutes?: number;
  progressiveDelayMs?: number;
  suspiciousFailureThreshold?: number;
  newDeviceAlertEnabled?: boolean;
  suspiciousAlertEnabled?: boolean;
  passwordMinLength?: number;
  blockCompromisedPasswords?: boolean;
  confirm: true;
  reason: string;
}

export interface ChangePasswordDto {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
}

// ==========================================
// M07 Foundation: Extensible Metadata Interfaces (Draft Contracts Only)
// ==========================================

export interface CustomObjectMetadata {
  apiName: string;
  label: string;
  pluralLabel: string;
  description?: string;
  enableAuditTrail: boolean;
  enableBranchScope: boolean;
}

export interface CustomFieldMetadata {
  objectApiName: string;
  apiName: string;
  label: string;
  dataType: 'TEXT' | 'NUMBER' | 'DECIMAL' | 'BOOLEAN' | 'DATE' | 'DATETIME' | 'PICKLIST' | 'LOOKUP';
  required: boolean;
  unique: boolean;
  defaultValue?: string;
  picklistValues?: string[];
  targetObjectApiName?: string;
}

export interface PageLayoutMetadata {
  objectApiName: string;
  layoutName: string;
  sections: Array<{
    title: string;
    columns: 1 | 2;
    fieldApiNames: string[];
  }>;
}

export interface RecordTypeMetadata {
  objectApiName: string;
  developerName: string;
  label: string;
  active: boolean;
  defaultLayoutName: string;
}

export interface ListViewMetadata {
  objectApiName: string;
  developerName: string;
  label: string;
  columns: string[];
  visibility: 'PRIVATE' | 'SHARED';
}

export interface ValidationRuleMetadata {
  objectApiName: string;
  ruleName: string;
  active: boolean;
  description?: string;
  errorFieldApiName?: string;
  errorMessage: string;
}

// ==========================================
// M07 Dynamic Customization Engine DTOs
// ==========================================

export type CustomFieldType =
  | 'TEXT'
  | 'LONG_TEXT'
  | 'INTEGER'
  | 'DECIMAL'
  | 'CURRENCY'
  | 'PERCENTAGE'
  | 'CHECKBOX'
  | 'DATE'
  | 'DATETIME'
  | 'EMAIL'
  | 'PHONE'
  | 'URL'
  | 'PICKLIST'
  | 'MULTI_PICKLIST'
  | 'LOOKUP'
  | 'AUTO_NUMBER';

export type MetadataLifecycleStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type TabIconKey =
  | 'layers'
  | 'briefcase'
  | 'clipboard'
  | 'box'
  | 'file'
  | 'wrench'
  | 'users'
  | 'shield'
  | 'tag'
  | 'truck';

export type ValidationRuleNode =
  | { op: 'IS_BLANK'; field: string }
  | { op: 'IS_NOT_BLANK'; field: string }
  | {
      op: 'NUMERIC_COMPARE';
      field: string;
      comparator: 'GT' | 'GTE' | 'LT' | 'LTE' | 'EQ' | 'NEQ';
      value: number;
    }
  | {
      op: 'DATE_COMPARE';
      field: string;
      comparator: 'BEFORE' | 'AFTER' | 'ON_OR_BEFORE' | 'ON_OR_AFTER' | 'EQUALS';
      value: string;
    }
  | {
      op: 'FIELD_COMPARE';
      leftField: string;
      comparator: 'EQ' | 'NEQ' | 'GT' | 'GTE' | 'LT' | 'LTE';
      rightField: string;
    }
  | { op: 'EQUALS_VALUE'; field: string; value: string | number | boolean }
  | { op: 'IN_LIST'; field: string; values: Array<string | number | boolean> }
  | { op: 'FIELD_CHANGED'; field: string }
  | { op: 'PREVIOUS_VALUE'; field: string; value: string | number | boolean }
  | { op: 'AND'; children: ValidationRuleNode[] }
  | { op: 'OR'; children: ValidationRuleNode[] }
  | { op: 'NOT'; child: ValidationRuleNode };

export interface CustomObjectDto {
  id: string;
  tenant_id: string;
  api_name: string;
  singular_label: string;
  plural_label: string;
  description: string;
  help_text: string;
  is_standard: boolean;
  record_name_label: string;
  record_name_type: 'TEXT' | 'AUTO_NUMBER';
  auto_number_format: string;
  auto_number_next: string;
  status: MetadataLifecycleStatus;
  active: boolean;
  published_version: number;
  created_at: string;
  updated_at: string;
}

export interface CustomObjectVersionDto {
  id: string;
  object_id: string;
  version_number: number;
  snapshot_json: Record<string, unknown>;
  published_by: string;
  published_at: string;
}

export interface CustomObjectPermissionDto {
  object_id: string;
  profile_id: string;
  can_read: boolean;
  can_create: boolean;
  can_update: boolean;
  can_delete: boolean;
}

export interface CustomFieldDto {
  id: string;
  tenant_id: string;
  object_id: string;
  api_name: string;
  label: string;
  field_type: CustomFieldType;
  required: boolean;
  unique_enforced: boolean;
  read_only: boolean;
  max_length: number | null;
  precision: number | null;
  scale: number | null;
  default_value_json: unknown;
  picklist_values: string[];
  lookup_object_id: string | null;
  auto_number_format: string | null;
  help_text: string;
  sort_order: number;
  status: MetadataLifecycleStatus;
  created_at: string;
  updated_at: string;
}

export interface PageLayoutSectionDto {
  id: string;
  title: string;
  columns: 1 | 2;
  fields: Array<{
    fieldApiName: string;
    requiredUi?: boolean;
    readOnlyUi?: boolean;
  }>;
}

export type PageQuickActionKey = 'EDIT' | 'CLONE' | 'SUBMIT_APPROVAL' | 'RUN_WORKFLOW' | 'ARCHIVE';

export interface PageLayoutDto {
  id: string;
  tenant_id: string;
  object_id: string;
  name: string;
  layout_type: 'ALL' | 'CREATE' | 'EDIT' | 'DETAIL';
  status: MetadataLifecycleStatus;
  is_default: boolean;
  sections_json: PageLayoutSectionDto[];
  related_sections_json: Array<{ title: string; lookupObjectId?: string; objectApiName: string }>;
  profile_assignments_json: Record<string, boolean>;
  highlights_fields_json?: string[];
  quick_actions_json?: PageQuickActionKey[];
  published_version: number;
  created_at: string;
  updated_at: string;
}

export interface PageLayoutVersionDto {
  id: string;
  layout_id: string;
  version_number: number;
  snapshot_json: Record<string, unknown>;
  published_by: string;
  published_at: string;
}

export interface RecordTypeDto {
  id: string;
  tenant_id: string;
  object_id: string;
  developer_name: string;
  label: string;
  description: string;
  active: boolean;
  is_default: boolean;
  layout_id: string | null;
  picklist_restrictions_json: Record<string, string[]>;
  allowed_profile_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface ListViewFilterDto {
  field: string;
  operator: 'EQUALS' | 'NOT_EQUALS' | 'CONTAINS' | 'GT' | 'LT' | 'GTE' | 'LTE';
  value: string | number | boolean;
}

export interface ListViewDto {
  id: string;
  tenant_id: string;
  object_id: string;
  name: string;
  visibility: 'PERSONAL' | 'SHARED';
  owner_user_id: string;
  is_default: boolean;
  columns_json: string[];
  filters_json: ListViewFilterDto[];
  filter_logic: 'AND' | 'OR';
  sort_field: string;
  sort_dir: 'ASC' | 'DESC';
  created_at: string;
  updated_at: string;
}

export interface ValidationRuleDto {
  id: string;
  tenant_id: string;
  object_id: string;
  rule_name: string;
  active: boolean;
  description: string;
  expression_json: ValidationRuleNode;
  error_field_api_name: string | null;
  error_message: string;
  created_at: string;
  updated_at: string;
}

export interface CustomTabDto {
  id: string;
  tenant_id: string;
  object_id: string;
  object_api_name?: string;
  object_plural_label?: string;
  label: string;
  icon_key: TabIconKey;
  sort_order: number;
  allowed_profile_ids: string[];
  active: boolean;
}

export interface DynamicRecordDto {
  id: string;
  tenant_id: string;
  object_id: string;
  record_type_id: string | null;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  owner_user_id: string;
  created_by: string;
  updated_by: string;
  record_number: string | null;
  name: string;
  data_json: Record<string, unknown>;
  archived: boolean;
  approval_locked?: boolean;
  approval_status?: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  version: number;
  created_at: string;
  updated_at: string;
}

export interface DynamicRecordHistoryDto {
  id: string;
  record_id: string;
  action: 'CREATED' | 'UPDATED' | 'ARCHIVED' | 'RESTORED';
  actor_user_id: string;
  changes_json: Record<string, { before?: unknown; after?: unknown }>;
  created_at: string;
}

export interface DynamicObjectRuntimeBundleDto {
  object: CustomObjectDto;
  permissions: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  fields: Array<CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  recordTypes: RecordTypeDto[];
  layouts: PageLayoutDto[];
  listViews: ListViewDto[];
  validationRules?: ValidationRuleDto[];
}

// M08 Workflow, Automation & Approval Contracts
export type WorkflowTriggerType =
  | 'RECORD_CREATED'
  | 'RECORD_UPDATED'
  | 'RECORD_ARCHIVED'
  | 'FIELD_CHANGED'
  | 'MANUAL'
  | 'SCHEDULED'
  | 'DATE_BASED';

export type WorkflowNodeType = 'START' | 'DECISION' | 'ACTION' | 'APPROVAL' | 'WAIT' | 'END';

export type WorkflowActionKind =
  | 'CREATE_RECORD'
  | 'UPDATE_RECORD'
  | 'ASSIGN_OWNER'
  | 'CREATE_TASK'
  | 'CREATE_NOTIFICATION'
  | 'SUBMIT_APPROVAL'
  | 'SET_VARIABLE'
  | 'EMAIL_STUB'
  | 'SMS_STUB'
  | 'WHATSAPP_STUB';

export interface WorkflowNodeConfigDto {
  conditionAst?: ValidationRuleNode;
  outcomes?: Array<{ name: string; label: string; conditionAst?: ValidationRuleNode }>;
  actionKind?: WorkflowActionKind;
  targetObjectApiName?: string;
  fieldValuesJson?: Record<string, unknown>;
  ownerUserId?: string;
  taskTitle?: string;
  taskDescription?: string;
  taskPriority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  taskDueDays?: number;
  taskAssignedToUserId?: string;
  notificationTitle?: string;
  notificationBody?: string;
  notificationUserId?: string;
  approvalProcessId?: string;
  variableName?: string;
  variableValue?: unknown;
  waitMinutes?: number;
}

export interface WorkflowNodeDto {
  id: string;
  type: WorkflowNodeType;
  label: string;
  x: number;
  y: number;
  config: WorkflowNodeConfigDto;
}

export interface WorkflowEdgeDto {
  id: string;
  source: string;
  target: string;
  outcome?: string;
  label?: string;
}

export interface WorkflowGraphDto {
  nodes: WorkflowNodeDto[];
  edges: WorkflowEdgeDto[];
}

export interface WorkflowDefinitionDto {
  id: string;
  tenant_id: string;
  api_name: string;
  name: string;
  description: string;
  trigger_type: WorkflowTriggerType;
  object_id: string | null;
  object_api_name?: string | null;
  trigger_field_api_name: string | null;
  entry_condition_json: ValidationRuleNode | null;
  graph_json: WorkflowGraphDto;
  priority: number;
  active: boolean;
  status: MetadataLifecycleStatus;
  published_version: number;
  schedule_cron: string | null;
  next_run_at: string | null;
  date_field_api_name: string | null;
  date_offset_days: number;
  max_depth: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface WorkflowVersionDto {
  id: string;
  workflow_id: string;
  version_number: number;
  graph_json: WorkflowGraphDto;
  trigger_config_json: Record<string, unknown>;
  published_by: string;
  published_at: string;
}

export interface WorkflowExecutionDto {
  id: string;
  tenant_id: string;
  workflow_id: string;
  workflow_name?: string;
  version_number: number;
  outbox_id: string | null;
  idempotency_key: string;
  trigger_type: string;
  object_id: string | null;
  record_id: string | null;
  execution_user_id: string;
  depth: number;
  correlation_id: string;
  status:
    | 'QUEUED'
    | 'RUNNING'
    | 'WAITING'
    | 'PAUSED_APPROVAL'
    | 'COMPLETED'
    | 'FAILED'
    | 'DEAD_LETTER'
    | 'CANCELLED'
    | 'TIMED_OUT';
  current_node_id: string | null;
  resume_at: string | null;
  variables_json: Record<string, unknown>;
  retry_count: number;
  max_retries: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowExecutionStepDto {
  id: string;
  execution_id: string;
  node_id: string;
  node_type: string;
  node_label: string;
  status: 'STARTED' | 'COMPLETED' | 'WAITING' | 'FAILED' | 'SKIPPED';
  input_json: Record<string, unknown>;
  output_json: Record<string, unknown>;
  error_message: string | null;
  executed_at: string;
}

export interface ApprovalProcessStepConfigDto {
  stepOrder: number;
  stepName: string;
  approverType: 'USER' | 'ROLE' | 'MANAGER';
  targetUserId?: string;
  targetRoleId?: string;
}

export interface ApprovalActionConfigDto {
  actionKind: 'UPDATE_RECORD' | 'CREATE_NOTIFICATION' | 'CREATE_TASK';
  fieldValuesJson?: Record<string, unknown>;
  notificationTitle?: string;
  notificationBody?: string;
  taskTitle?: string;
}

export interface ApprovalProcessDto {
  id: string;
  tenant_id: string;
  api_name: string;
  name: string;
  description: string;
  object_id: string;
  object_api_name?: string;
  entry_condition_json: ValidationRuleNode | null;
  record_lock_on_submit: boolean;
  allow_recall: boolean;
  allow_self_approval: boolean;
  active: boolean;
  steps_json: ApprovalProcessStepConfigDto[];
  on_approve_actions_json: ApprovalActionConfigDto[];
  on_reject_actions_json: ApprovalActionConfigDto[];
  created_at: string;
  updated_at: string;
}

export interface ApprovalStepInstanceDto {
  id: string;
  approval_request_id: string;
  step_order: number;
  step_name: string;
  approver_type: 'USER' | 'ROLE' | 'MANAGER';
  target_user_id: string | null;
  target_role_id: string | null;
  assigned_user_id: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REASSIGNED' | 'SKIPPED' | 'RECALLED';
  decision_by: string | null;
  comment: string;
  decided_at: string | null;
  reassigned_from_user_id: string | null;
  reassigned_by: string | null;
  version: number;
  created_at: string;
}

export interface ApprovalRequestDto {
  id: string;
  tenant_id: string;
  process_id: string;
  process_name?: string;
  execution_id: string | null;
  object_id: string;
  object_api_name?: string;
  record_id: string;
  record_name?: string;
  record_number?: string | null;
  submitted_by: string;
  submitted_by_email?: string;
  current_step_order: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'RECALLED';
  summary: string;
  lock_released_at: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  steps?: ApprovalStepInstanceDto[];
}

export interface WorkflowTaskDto {
  id: string;
  tenant_id: string;
  execution_id: string | null;
  object_id: string | null;
  record_id: string | null;
  assigned_to_user_id: string;
  created_by_user_id: string;
  title: string;
  description: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InAppNotificationDto {
  id: string;
  tenant_id: string;
  user_id: string;
  title: string;
  body: string;
  category: string;
  link_object_api_name: string | null;
  link_record_id: string | null;
  read_at: string | null;
  created_at: string;
}

// ==========================================
// M09 Application & Workspace Customization Contracts
// ==========================================

export type WorkspaceDensity = 'comfortable' | 'compact';
export type WorkspaceTheme = 'light' | 'dark';

export interface AppNavItemDto {
  id: string;
  kind: 'STANDARD' | 'CUSTOM_OBJECT' | 'DASHBOARD' | 'APPROVALS' | 'SETUP';
  route: string;
  label: string;
  objectApiName?: string;
  dashboardId?: string;
}

export interface BusinessApplicationDto {
  id: string;
  tenant_id: string;
  api_name: string;
  name: string;
  description: string;
  icon_key: TabIconKey;
  default_route: string;
  sort_order: number;
  active: boolean;
  status: MetadataLifecycleStatus;
  published_version: number;
  nav_items_json: AppNavItemDto[];
  allowed_profile_ids: string[];
  published_config_json: {
    name: string;
    description: string;
    iconKey: TabIconKey;
    defaultRoute: string;
    navItems: AppNavItemDto[];
    allowedProfileIds: string[];
  } | null;
  created_at: string;
  updated_at: string;
}

export type DashboardWidgetType =
  | 'KPI'
  | 'TABLE'
  | 'BAR'
  | 'LINE'
  | 'PIE'
  | 'RECENT_RECORDS'
  | 'PENDING_APPROVALS'
  | 'ASSIGNED_TASKS'
  | 'WORKFLOW_SUMMARY';

export interface DashboardWidgetDto {
  id: string;
  type: DashboardWidgetType;
  title: string;
  colSpan: 1 | 2 | 3;
  objectApiName?: string;
  metric?: 'COUNT' | 'SUM' | 'AVG';
  valueField?: string;
  groupByField?: string;
  filters?: ListViewFilterDto[];
  limit?: number;
}

export interface DashboardDefinitionDto {
  id: string;
  tenant_id: string;
  api_name: string;
  name: string;
  description: string;
  visibility: 'PERSONAL' | 'SHARED';
  owner_user_id: string;
  allowed_profile_ids: string[];
  status: MetadataLifecycleStatus;
  published_version: number;
  widgets_json: DashboardWidgetDto[];
  published_widgets_json: DashboardWidgetDto[] | null;
  default_filters_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface DashboardWidgetResultDto {
  widgetId: string;
  type: DashboardWidgetType;
  title: string;
  allowed: boolean;
  denialReason?: string;
  kpiValue?: number | string;
  kpiLabel?: string;
  series?: Array<{ label: string; value: number }>;
  rows?: Array<Record<string, unknown>>;
}

export interface DashboardExecutionResultDto {
  dashboardId: string;
  name: string;
  executedAt: string;
  widgets: DashboardWidgetResultDto[];
}

export interface WorkspaceTabDescriptorDto {
  id: string;
  kind: 'MODULE' | 'CUSTOM_OBJECT' | 'RECORD' | 'DASHBOARD' | 'APPROVALS' | 'SETUP';
  route: string;
  title: string;
  objectApiName?: string;
  recordId?: string;
  pinned?: boolean;
}

export interface WorkspacePreferenceDto {
  tenant_id: string;
  user_id: string;
  default_app_id: string | null;
  default_dashboard_id: string | null;
  favourite_app_ids: string[];
  favourite_routes: string[];
  recent_routes: string[];
  recent_records: Array<{
    objectApiName: string;
    recordId: string;
    title: string;
    visitedAt: string;
  }>;
  recent_searches: string[];
  saved_nav_json: { collapsedGroups?: string[]; sidebarCollapsed?: boolean };
  open_tabs_json: WorkspaceTabDescriptorDto[];
  table_columns_json: Record<string, string[]>;
  theme: WorkspaceTheme;
  density: WorkspaceDensity;
  ui_mode: UiMode;
  updated_at: string;
}

export interface TenantBrandingDto {
  tenant_id: string;
  legal_name: string;
  display_name: string;
  app_display_name: string | null;
  logo_url: string | null;
  primary_color: string;
  default_theme: WorkspaceTheme;
  default_density: WorkspaceDensity;
  default_dashboard_id: string | null;
  product_name: string;
  company_attribution: string;
}

export interface UniversalSearchGroupResultDto {
  apps: Array<{ id: string; name: string; description: string; defaultRoute: string }>;
  navItems: Array<{ route: string; label: string; category: string }>;
  objects: Array<{ id: string; apiName: string; label: string }>;
  records: Array<{
    objectApiName: string;
    objectLabel: string;
    recordId: string;
    title: string;
    subtitle: string;
  }>;
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    objectApiName: string | null;
    recordId: string | null;
  }>;
  approvals: Array<{
    id: string;
    summary: string;
    status: string;
    objectApiName: string | null;
    recordId: string;
  }>;
  setupSettings: Array<{ sectionId: string; title: string; summary: string }>;
}

export * from './master-data.js';
export * from './inventory.js';
export * from './purchase.js';

export * from './sales.js';
export * from './vyapar-ai.js';
