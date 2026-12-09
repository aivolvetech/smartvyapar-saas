import type {
  AppNavItemDto,
  ApprovalActionConfigDto,
  ApprovalProcessDto,
  ApprovalProcessStepConfigDto,
  ApprovalRequestDto,
  ApprovalStepInstanceDto,
  AuditLogDto,
  BusinessApplicationDto,
  InAppNotificationDto,
  WorkflowDefinitionDto,
  WorkflowExecutionDto,
  WorkflowExecutionStepDto,
  WorkflowGraphDto,
  WorkflowTaskDto,
  WorkflowTriggerType,
  WorkflowVersionDto,
  BranchDto,
  CompanyProfileDto,
  CustomFieldDto,
  CustomFieldType,
  CustomObjectDto,
  CustomObjectPermissionDto,
  CustomObjectVersionDto,
  CustomTabDto,
  DashboardDefinitionDto,
  DashboardExecutionResultDto,
  DashboardWidgetDto,
  DynamicObjectRuntimeBundleDto,
  DynamicRecordDto,
  DynamicRecordHistoryDto,
  EffectiveAccessReportDto,
  FeatureCatalogDto,
  HealthResponse,
  InvitationDto,
  LicenseHistoryDto,
  LicenseTypeDto,
  ListViewDto,
  ListViewFilterDto,
  NumberSequenceDto,
  OnboardingRequestDto,
  OrganizationDto,
  OrganizationSettingsDto,
  PageLayoutDto,
  PageLayoutSectionDto,
  PageLayoutVersionDto,
  PageQuickActionKey,
  PermissionSetDetailDto,
  PermissionSetDto,
  PlatformDashboardDto,
  PlatformOperatorDto,
  PlatformRole,
  PlatformTenantDetailDto,
  PlatformTenantSummary,
  ProfileDetailDto,
  ProfileDto,
  RecordTypeDto,
  RoleDto,
  RoleTreeNodeDto,
  SalesAccessProbeResponse,
  SubscriptionPlanDto,
  SystemSettingsDto,
  TabIconKey,
  TenantAuthEventDto,
  TenantBrandingDto,
  TenantContext,
  TenantLifecycleStatus,
  TenantQuotaDto,
  TenantRole,
  TenantSecuritySessionDto,
  TenantSubscriptionOverviewDto,
  TenantSummary,
  TenantUserDetailDto,
  TenantUserDto,
  UiMode,
  UniversalSearchGroupResultDto,
  UpdateFeatureRequest,
  UpdateLicenseRequest,
  UpgradeRequestDto,
  ValidationRuleDto,
  ValidationRuleNode,
  WarehouseDto,
  WorkspaceDensity,
  WorkspacePreferenceDto,
  WorkspaceTabDescriptorDto,
  WorkspaceTheme
} from '@sv/shared-types';

export interface ApiClientConfig {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export function createApiClient(config: ApiClientConfig) {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');

  async function request<T>(path: string, method = 'GET', body?: unknown, requireAuth = true): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (requireAuth) {
      const token = await config.getAccessToken();
      if (token && token !== 'cookie-session' && token.split('.').length === 3) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      credentials: 'include',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store'
    });

    if (!response.ok) {
      let detail = '';
      try {
        const errBody = (await response.json()) as { message?: string | string[] };
        if (Array.isArray(errBody?.message)) {
          detail = errBody.message.join(', ');
        } else if (typeof errBody?.message === 'string') {
          detail = errBody.message;
        }
      } catch {
        detail = '';
      }
      if (response.status === 403) {
        throw new ApiClientError(detail || 'Access denied. Check your permissions or MFA.', 403);
      }
      if (response.status === 401) {
        throw new ApiClientError(detail || 'Authentication required or session expired.', 401);
      }
      throw new ApiClientError(
        response.status < 500 && detail ? detail : `Request failed (${response.status}).`,
        response.status
      );
    }

    return (await response.json()) as T;
  }

  return {
    getHealth: () => request<HealthResponse>('/health', 'GET', undefined, false),
    listTenants: () => request<TenantSummary[]>('/tenants'),
    getTenantContext: (tenantId: string) =>
      request<TenantContext>(`/tenants/${encodeURIComponent(tenantId)}/context`),
    updatePreference: (tenantId: string, uiMode: UiMode) =>
      request<{ uiMode: UiMode }>(`/tenants/${encodeURIComponent(tenantId)}/preference`, 'PATCH', {
        uiMode
      }),
    probeSalesAccess: (tenantId: string) =>
      request<SalesAccessProbeResponse>(`/tenants/${encodeURIComponent(tenantId)}/sales/access`),
    listPlatformTenants: () => request<PlatformTenantSummary[]>('/platform/tenants'),
    updateTenantLicense: (tenantId: string, payload: UpdateLicenseRequest) =>
      request<{ ok: boolean }>(`/platform/tenants/${encodeURIComponent(tenantId)}/license`, 'PATCH', payload),
    updateTenantFeature: (tenantId: string, payload: UpdateFeatureRequest) =>
      request<{ ok: boolean }>(`/platform/tenants/${encodeURIComponent(tenantId)}/feature`, 'PATCH', payload),
    listTenantUsers: (tenantId: string) =>
      request<TenantUserDto[]>(`/tenants/${encodeURIComponent(tenantId)}/users`),
    updateUserStatus: (tenantId: string, userId: string, active: boolean) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/status`, 'PATCH', { active }),
    removeTenantUser: (tenantId: string, userId: string) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}`, 'DELETE'),
    updateUserAssignments: (
      tenantId: string,
      userId: string,
      payload: { profileId?: string | null; roleId?: string | null; branchIds?: string[]; warehouseIds?: string[] }
    ) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/assignments`, 'PUT', payload),
    listInvitations: (tenantId: string) =>
      request<InvitationDto[]>(`/tenants/${encodeURIComponent(tenantId)}/invitations`),
    createInvitation: (tenantId: string, payload: { email: string; role: 'OWNER' | 'ADMIN' | 'OPERATOR' }) =>
      request<{ id: string; token: string; expiresAt: string }>(`/tenants/${encodeURIComponent(tenantId)}/invitations`, 'POST', payload),
    revokeInvitation: (tenantId: string, invitationId: string) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}`, 'DELETE'),
    registerFromInvitation: (token: string, displayName: string, password: string) =>
      request<{ email: string; registered: boolean }>(
        '/invitations/register',
        'POST',
        { token, displayName, password },
        false
      ),
    acceptInvitation: (token: string, displayName: string) =>
      request<{ tenantId: string; role: string }>('/invitations/accept', 'POST', { token, displayName }),
    listOrganizations: (tenantId: string) =>
      request<OrganizationDto[]>(`/tenants/${encodeURIComponent(tenantId)}/organizations`),
    createOrganization: (tenantId: string, payload: { code: string; name: string; legalName: string; taxId?: string }) =>
      request<OrganizationDto>(`/tenants/${encodeURIComponent(tenantId)}/organizations`, 'POST', payload),
    listBranches: (tenantId: string) =>
      request<BranchDto[]>(`/tenants/${encodeURIComponent(tenantId)}/branches`),
    createBranch: (tenantId: string, payload: { organizationId: string; code: string; name: string }) =>
      request<BranchDto>(`/tenants/${encodeURIComponent(tenantId)}/branches`, 'POST', payload),
    listWarehouses: (tenantId: string) =>
      request<WarehouseDto[]>(`/tenants/${encodeURIComponent(tenantId)}/warehouses`),
    createWarehouse: (tenantId: string, payload: { organizationId: string; branchId: string; code: string; name: string }) =>
      request<WarehouseDto>(`/tenants/${encodeURIComponent(tenantId)}/warehouses`, 'POST', payload),
    getPermissionCatalog: (tenantId: string) =>
      request<Array<{ code: string; object_name: string; action: string; description: string }>>(
        `/tenants/${encodeURIComponent(tenantId)}/permissions/catalog`
      ),
    listProfiles: (tenantId: string) =>
      request<ProfileDto[]>(`/tenants/${encodeURIComponent(tenantId)}/profiles`),
    createProfile: (tenantId: string, payload: { code: string; name: string; description?: string }) =>
      request<ProfileDto>(`/tenants/${encodeURIComponent(tenantId)}/profiles`, 'POST', payload),
    setProfilePermissions: (
      tenantId: string,
      profileId: string,
      permissions: Array<{ code: string; allowed: boolean }>
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}/permissions`,
        'PUT',
        { permissions }
      ),
    listRoles: (tenantId: string) =>
      request<RoleDto[]>(`/tenants/${encodeURIComponent(tenantId)}/roles`),
    createRole: (tenantId: string, payload: { code: string; name: string }) =>
      request<RoleDto>(`/tenants/${encodeURIComponent(tenantId)}/roles`, 'POST', payload),
    linkRoleHierarchy: (tenantId: string, parentRoleId: string, childRoleId: string) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/roles/hierarchy`, 'PUT', {
        parentRoleId,
        childRoleId
      }),
    listPermissionSets: (tenantId: string) =>
      request<PermissionSetDto[]>(`/tenants/${encodeURIComponent(tenantId)}/permission-sets`),
    createPermissionSet: (tenantId: string, payload: { code: string; name: string }) =>
      request<PermissionSetDto>(`/tenants/${encodeURIComponent(tenantId)}/permission-sets`, 'POST', payload),
    setPermissionSetPermissions: (
      tenantId: string,
      setId: string,
      permissions: Array<{ code: string; allowed: boolean }>
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}/permissions`,
        'PUT',
        { permissions }
      ),
    assignPermissionSet: (tenantId: string, setId: string, userId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}/assign`,
        'PUT',
        { userId }
      ),
    getPlatformDashboard: () => request<PlatformDashboardDto>('/platform/dashboard'),
    getPlatformTenantDetail: (tenantId: string) =>
      request<PlatformTenantDetailDto>(`/platform/tenants/${encodeURIComponent(tenantId)}`),
    onboardTenant: (payload: OnboardingRequestDto) =>
      request<{ tenantId: string; organizationId: string; invitationToken: string; replayed: boolean }>(
        '/platform/tenants/onboard',
        'POST',
        payload
      ),
    transitionTenantStatus: (tenantId: string, status: TenantLifecycleStatus, reason: string) =>
      request<{ ok: boolean }>(`/platform/tenants/${encodeURIComponent(tenantId)}/status`, 'PATCH', {
        status,
        reason
      }),
    listSubscriptionPlans: () => request<SubscriptionPlanDto[]>('/platform/plans'),
    createSubscriptionPlan: (payload: {
      code: string;
      name: string;
      description?: string;
      billingInterval: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
      maxSeats: number;
      monthlyPriceMinor: number;
      currencyCode?: string;
    }) => request<SubscriptionPlanDto>('/platform/plans', 'POST', payload),
    listFeatureCatalog: () => request<FeatureCatalogDto[]>('/platform/features'),
    listPlatformOperators: () => request<PlatformOperatorDto[]>('/platform/operators'),
    createPlatformOperator: (payload: { userId: string; email: string; role: PlatformRole }) =>
      request<PlatformOperatorDto>('/platform/operators', 'POST', payload),
    updatePlatformOperator: (userId: string, payload: { role?: PlatformRole; active?: boolean }) =>
      request<{ ok: boolean }>(`/platform/operators/${encodeURIComponent(userId)}`, 'PATCH', payload),
    listPlatformAuditLogs: (params?: { q?: string; outcome?: string; limit?: number; offset?: number }) => {
      const qs = new URLSearchParams();
      if (params?.q) qs.set('q', params.q);
      if (params?.outcome) qs.set('outcome', params.outcome);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.offset) qs.set('offset', String(params.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<AuditLogDto[]>(`/platform/audit-logs${suffix}`);
    },
    listLicenseTypes: () => request<LicenseTypeDto[]>('/platform/license-types'),
    createLicenseType: (payload: {
      code: string;
      name: string;
      description?: string;
      allowedModules: string[];
      maxPermissions?: number;
      defaultValidityDays?: number;
      userCapacity?: number;
      apiAccess?: boolean;
      desktopAccess?: boolean;
      mobileAccess?: boolean;
      isReadOnly?: boolean;
    }) => request<LicenseTypeDto>('/platform/license-types', 'POST', payload),
    setTenantLicenseAllocation: (
      tenantId: string,
      payload: { licenseTypeId: string; allocatedSeats: number; active: boolean }
    ) =>
      request<{ ok: boolean }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/license-allocations`,
        'PUT',
        payload
      ),
    listPlatformSubscriptions: () =>
      request<
        Array<{
          id: string;
          tenant_id: string;
          tenant_name: string;
          plan_name: string;
          status: string;
          billing_cycle: string;
          ends_at: string;
        }>
      >('/platform/subscriptions'),
    renewSubscription: (tenantId: string, endsAt: string, reason: string) =>
      request<{ ok: boolean }>(`/platform/subscriptions/${encodeURIComponent(tenantId)}/renew`, 'POST', {
        endsAt,
        reason
      }),
    changeSubscriptionPlan: (tenantId: string, planId: string, reason: string) =>
      request<{ ok: boolean }>(
        `/platform/subscriptions/${encodeURIComponent(tenantId)}/change-plan`,
        'POST',
        { planId, reason }
      ),
    updateSubscriptionStatus: (
      tenantId: string,
      payload: {
        status: 'TRIAL' | 'ACTIVE' | 'GRACE_PERIOD' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
        graceEndsAt?: string;
        reason: string;
      }
    ) =>
      request<{ ok: boolean }>(
        `/platform/subscriptions/${encodeURIComponent(tenantId)}/status`,
        'PATCH',
        payload
      ),
    listLicenseHistory: (tenantId: string) =>
      request<LicenseHistoryDto[]>(`/platform/tenants/${encodeURIComponent(tenantId)}/license-history`),
    listPlatformQuotas: (tenantId: string) =>
      request<TenantQuotaDto[]>(`/platform/tenants/${encodeURIComponent(tenantId)}/quotas`),
    listUpgradeRequests: () => request<UpgradeRequestDto[]>('/platform/upgrade-requests'),
    reviewUpgradeRequest: (reqId: string, status: 'APPROVED' | 'REJECTED') =>
      request<{ ok: boolean }>(`/platform/upgrade-requests/${encodeURIComponent(reqId)}`, 'PATCH', {
        status
      }),
    getTenantSubscriptionOverview: (tenantId: string) =>
      request<TenantSubscriptionOverviewDto>(`/tenants/${encodeURIComponent(tenantId)}/subscription`),
    assignUserLicense: (
      tenantId: string,
      payload: { userId: string; licenseTypeId?: string; expiresAt?: string; reason?: string }
    ) => request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/licenses/assign`, 'POST', payload),
    revokeUserLicense: (tenantId: string, payload: { userId: string; reason?: string }) =>
      request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/licenses/revoke`, 'POST', payload),
    transferUserLicense: (
      tenantId: string,
      payload: { fromUserId: string; toUserId: string; reason?: string }
    ) => request<{ ok: boolean }>(`/tenants/${encodeURIComponent(tenantId)}/licenses/transfer`, 'POST', payload),
    submitUpgradeRequest: (
      tenantId: string,
      payload: { targetPlanId: string; requestedSeats: number; notes?: string }
    ) => request<UpgradeRequestDto>(`/tenants/${encodeURIComponent(tenantId)}/upgrade-requests`, 'POST', payload),
    getUserDetails: (tenantId: string, userId: string) =>
      request<TenantUserDetailDto>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/details`
      ),
    updateUserRole: (tenantId: string, userId: string, role: TenantRole) =>
      request<{ user_id: string; role: TenantRole }>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/role`,
        'PATCH',
        { role }
      ),
    getUserEffectiveAccess: (tenantId: string, userId: string) =>
      request<EffectiveAccessReportDto>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/effective-access`
      ),
    getProfile: (tenantId: string, profileId: string) =>
      request<ProfileDetailDto>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}`
      ),
    updateProfile: (
      tenantId: string,
      profileId: string,
      payload: { name?: string; description?: string; allowedModules?: string[] }
    ) =>
      request<ProfileDto>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}`,
        'PATCH',
        payload
      ),
    cloneProfile: (
      tenantId: string,
      profileId: string,
      payload: { code: string; name: string; description?: string }
    ) =>
      request<ProfileDto>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}/clone`,
        'POST',
        payload
      ),
    deleteProfile: (tenantId: string, profileId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}`,
        'DELETE'
      ),
    setFieldPermissions: (
      tenantId: string,
      profileId: string,
      fields: Array<{ objectName: string; fieldName: string; canRead: boolean; canEdit: boolean }>
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/profiles/${encodeURIComponent(profileId)}/fields`,
        'PUT',
        { fields }
      ),
    getRoleTree: (tenantId: string) =>
      request<RoleTreeNodeDto[]>(`/tenants/${encodeURIComponent(tenantId)}/roles/tree`),
    updateRole: (tenantId: string, roleId: string, payload: { name?: string; description?: string }) =>
      request<RoleDto>(
        `/tenants/${encodeURIComponent(tenantId)}/roles/${encodeURIComponent(roleId)}`,
        'PATCH',
        payload
      ),
    moveRole: (tenantId: string, roleId: string, parentRoleId: string | null) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/roles/${encodeURIComponent(roleId)}/move`,
        'POST',
        { parentRoleId }
      ),
    deleteRole: (tenantId: string, roleId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/roles/${encodeURIComponent(roleId)}`,
        'DELETE'
      ),
    getPermissionSet: (tenantId: string, setId: string) =>
      request<PermissionSetDetailDto>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}`
      ),
    updatePermissionSet: (tenantId: string, setId: string, payload: { name?: string; description?: string }) =>
      request<PermissionSetDto>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}`,
        'PATCH',
        payload
      ),
    clonePermissionSet: (
      tenantId: string,
      setId: string,
      payload: { code: string; name: string; description?: string }
    ) =>
      request<PermissionSetDto>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}/clone`,
        'POST',
        payload
      ),
    unassignPermissionSet: (tenantId: string, setId: string, userId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets/${encodeURIComponent(setId)}/assign/${encodeURIComponent(userId)}`,
        'DELETE'
      ),
    updateOrganization: (
      tenantId: string,
      orgId: string,
      payload: {
        name?: string;
        legalName?: string;
        taxId?: string | null;
        gstin?: string | null;
        phone?: string | null;
        addressJson?: Record<string, unknown>;
        active?: boolean;
      }
    ) =>
      request<OrganizationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/organizations/${encodeURIComponent(orgId)}`,
        'PATCH',
        payload
      ),
    updateBranch: (
      tenantId: string,
      branchId: string,
      payload: { name?: string; phone?: string | null; addressJson?: Record<string, unknown>; active?: boolean }
    ) =>
      request<BranchDto>(
        `/tenants/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branchId)}`,
        'PATCH',
        payload
      ),
    updateWarehouse: (
      tenantId: string,
      warehouseId: string,
      payload: { name?: string; addressJson?: Record<string, unknown>; active?: boolean }
    ) =>
      request<WarehouseDto>(
        `/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}`,
        'PATCH',
        payload
      ),
    listDepartments: (tenantId: string) =>
      request<Array<{ id: string; tenant_id: string; organization_id: string; branch_id: string | null; code: string; name: string; active: boolean }>>(
        `/tenants/${encodeURIComponent(tenantId)}/departments`
      ),
    createDepartment: (tenantId: string, payload: { organizationId: string; branchId?: string; code: string; name: string }) =>
      request<{ id: string; code: string; name: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/departments`,
        'POST',
        payload
      ),
    listFinancialYears: (tenantId: string) =>
      request<Array<{ id: string; tenant_id: string; organization_id: string; code: string; starts_on: string; ends_on: string; status: string }>>(
        `/tenants/${encodeURIComponent(tenantId)}/financial-years`
      ),
    createFinancialYear: (tenantId: string, payload: { organizationId: string; code: string; startsOn: string; endsOn: string }) =>
      request<{ id: string; code: string; starts_on: string; ends_on: string; status: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/financial-years`,
        'POST',
        payload
      ),
    getOrganizationSettings: (tenantId: string, orgId: string) =>
      request<OrganizationSettingsDto>(
        `/tenants/${encodeURIComponent(tenantId)}/organizations/${encodeURIComponent(orgId)}/settings`
      ),
    updateOrganizationSettings: (
      tenantId: string,
      orgId: string,
      payload: {
        baseCurrency?: string;
        pricePrecision?: number;
        qtyPrecision?: number;
        defaultOwdAccess?: 'PRIVATE' | 'READ_ONLY' | 'READ_WRITE';
      }
    ) =>
      request<OrganizationSettingsDto>(
        `/tenants/${encodeURIComponent(tenantId)}/organizations/${encodeURIComponent(orgId)}/settings`,
        'PATCH',
        payload
      ),
    getCompanyProfile: (tenantId: string) =>
      request<CompanyProfileDto>(`/tenants/${encodeURIComponent(tenantId)}/company-profile`),
    updateCompanyProfile: (
      tenantId: string,
      payload: {
        legalName: string;
        displayName: string;
        logoUrl?: string | null;
        gstin?: string | null;
        taxId?: string | null;
        email?: string | null;
        phone?: string | null;
        website?: string | null;
        billingAddressJson?: Record<string, unknown>;
        shippingAddressJson?: Record<string, unknown>;
        timezone?: string;
        locale?: string;
        currencyCode?: string;
      }
    ) => request<CompanyProfileDto>(`/tenants/${encodeURIComponent(tenantId)}/company-profile`, 'PUT', payload),
    getSystemSettings: (tenantId: string) =>
      request<SystemSettingsDto>(`/tenants/${encodeURIComponent(tenantId)}/system-settings`),
    updateSystemSettings: (
      tenantId: string,
      payload: {
        dateFormat?: string;
        timeFormat?: '12h' | '24h';
        numberFormat?: string;
        defaultLocale?: string;
        auditRetentionDays?: number;
        sessionTimeoutMinutes?: number;
        mfaRequiredForAll?: boolean;
      }
    ) => request<SystemSettingsDto>(`/tenants/${encodeURIComponent(tenantId)}/system-settings`, 'PATCH', payload),
    listNumberSequences: (tenantId: string) =>
      request<NumberSequenceDto[]>(`/tenants/${encodeURIComponent(tenantId)}/number-sequences`),
    createNumberSequence: (
      tenantId: string,
      payload: { organizationId: string; branchId: string; documentType: string; prefix: string; padding?: number; nextValue?: number }
    ) => request<NumberSequenceDto>(`/tenants/${encodeURIComponent(tenantId)}/number-sequences`, 'POST', payload),
    updateNumberSequence: (
      tenantId: string,
      seqId: string,
      payload: { prefix?: string; padding?: number }
    ) => request<NumberSequenceDto>(`/tenants/${encodeURIComponent(tenantId)}/number-sequences/${encodeURIComponent(seqId)}`, 'PATCH', payload),
    listSecuritySessions: (tenantId: string) =>
      request<TenantSecuritySessionDto[]>(`/tenants/${encodeURIComponent(tenantId)}/security/sessions`),
    revokeSecuritySession: (tenantId: string, payload: { userId: string; sessionId?: string }) =>
      request<{ revokedCount: number }>(`/tenants/${encodeURIComponent(tenantId)}/security/sessions/revoke`, 'POST', payload),
    listSecurityAuthEvents: (tenantId: string) =>
      request<TenantAuthEventDto[]>(`/tenants/${encodeURIComponent(tenantId)}/security/auth-events`),
    listSecurityAuditLogs: (tenantId: string, category?: 'ALL' | 'PERMISSIONS') =>
      request<AuditLogDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/security/audit-logs${category ? `?category=${encodeURIComponent(category)}` : ''}`
      ),
    listTenantLicenseHistory: (tenantId: string) =>
      request<LicenseHistoryDto[]>(`/tenants/${encodeURIComponent(tenantId)}/security/license-history`),
    listCustomObjects: (tenantId: string) =>
      request<CustomObjectDto[]>(`/tenants/${encodeURIComponent(tenantId)}/customization/objects`),
    syncStandardObjects: (tenantId: string) =>
      request<CustomObjectDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/sync-standard`,
        'POST'
      ),
    createCustomObject: (
      tenantId: string,
      payload: {
        apiName: string;
        singularLabel: string;
        pluralLabel: string;
        description?: string;
        helpText?: string;
        recordNameLabel?: string;
        recordNameType?: 'TEXT' | 'AUTO_NUMBER';
        autoNumberFormat?: string;
      }
    ) => request<CustomObjectDto>(`/tenants/${encodeURIComponent(tenantId)}/customization/objects`, 'POST', payload),
    updateCustomObject: (
      tenantId: string,
      objectId: string,
      payload: {
        apiName?: string;
        singularLabel?: string;
        pluralLabel?: string;
        description?: string;
        helpText?: string;
        recordNameLabel?: string;
        recordNameType?: 'TEXT' | 'AUTO_NUMBER';
        autoNumberFormat?: string;
        active?: boolean;
      }
    ) =>
      request<CustomObjectDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}`,
        'PATCH',
        payload
      ),
    publishCustomObject: (tenantId: string, objectId: string) =>
      request<CustomObjectDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/publish`,
        'POST'
      ),
    archiveCustomObject: (tenantId: string, objectId: string) =>
      request<CustomObjectDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/archive`,
        'POST'
      ),
    listObjectVersions: (tenantId: string, objectId: string) =>
      request<CustomObjectVersionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/versions`
      ),
    listObjectPermissions: (tenantId: string, objectId: string) =>
      request<CustomObjectPermissionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/permissions`
      ),
    setObjectPermissions: (
      tenantId: string,
      objectId: string,
      permissions: Array<{
        profileId: string;
        canRead: boolean;
        canCreate: boolean;
        canUpdate: boolean;
        canDelete: boolean;
      }>
    ) =>
      request<CustomObjectPermissionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/permissions`,
        'PUT',
        { permissions }
      ),
    listCustomFields: (tenantId: string, objectId: string) =>
      request<CustomFieldDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/fields`
      ),
    createCustomField: (
      tenantId: string,
      objectId: string,
      payload: {
        apiName: string;
        label: string;
        fieldType: CustomFieldType;
        required?: boolean;
        uniqueEnforced?: boolean;
        readOnly?: boolean;
        maxLength?: number | null;
        precision?: number | null;
        scale?: number | null;
        defaultValue?: unknown;
        picklistValues?: string[];
        lookupObjectId?: string | null;
        autoNumberFormat?: string | null;
        helpText?: string;
        sortOrder?: number;
      }
    ) =>
      request<CustomFieldDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/fields`,
        'POST',
        payload
      ),
    updateCustomField: (
      tenantId: string,
      fieldId: string,
      payload: {
        apiName?: string;
        label?: string;
        required?: boolean;
        uniqueEnforced?: boolean;
        readOnly?: boolean;
        maxLength?: number | null;
        precision?: number | null;
        scale?: number | null;
        defaultValue?: unknown;
        picklistValues?: string[];
        helpText?: string;
        sortOrder?: number;
      }
    ) =>
      request<CustomFieldDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/fields/${encodeURIComponent(fieldId)}`,
        'PATCH',
        payload
      ),
    archiveCustomField: (tenantId: string, fieldId: string) =>
      request<CustomFieldDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/fields/${encodeURIComponent(fieldId)}/archive`,
        'POST'
      ),
    listPageLayouts: (tenantId: string, objectId: string) =>
      request<PageLayoutDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/layouts`
      ),
    createPageLayout: (
      tenantId: string,
      objectId: string,
      payload: {
        name: string;
        layoutType?: 'ALL' | 'CREATE' | 'EDIT' | 'DETAIL';
        isDefault?: boolean;
        sections: PageLayoutSectionDto[];
        relatedSections?: Array<{ title: string; lookupObjectId?: string; objectApiName: string }>;
        profileAssignments?: Record<string, boolean>;
        highlightsFields?: string[];
        quickActions?: PageQuickActionKey[];
      }
    ) =>
      request<PageLayoutDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/layouts`,
        'POST',
        payload
      ),
    updatePageLayout: (
      tenantId: string,
      layoutId: string,
      payload: {
        name?: string;
        layoutType?: 'ALL' | 'CREATE' | 'EDIT' | 'DETAIL';
        isDefault?: boolean;
        sections?: PageLayoutSectionDto[];
        relatedSections?: Array<{ title: string; lookupObjectId?: string; objectApiName: string }>;
        profileAssignments?: Record<string, boolean>;
        highlightsFields?: string[];
        quickActions?: PageQuickActionKey[];
      }
    ) =>
      request<PageLayoutDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/layouts/${encodeURIComponent(layoutId)}`,
        'PATCH',
        payload
      ),
    publishPageLayout: (tenantId: string, layoutId: string) =>
      request<PageLayoutDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/layouts/${encodeURIComponent(layoutId)}/publish`,
        'POST'
      ),
    listLayoutVersions: (tenantId: string, layoutId: string) =>
      request<PageLayoutVersionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/layouts/${encodeURIComponent(layoutId)}/versions`
      ),
    listRecordTypes: (tenantId: string, objectId: string) =>
      request<RecordTypeDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/record-types`
      ),
    createRecordType: (
      tenantId: string,
      objectId: string,
      payload: {
        developerName: string;
        label: string;
        description?: string;
        active?: boolean;
        isDefault?: boolean;
        layoutId?: string | null;
        picklistRestrictions?: Record<string, string[]>;
        allowedProfileIds?: string[];
      }
    ) =>
      request<RecordTypeDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/record-types`,
        'POST',
        payload
      ),
    updateRecordType: (
      tenantId: string,
      rtId: string,
      payload: {
        label?: string;
        description?: string;
        active?: boolean;
        isDefault?: boolean;
        layoutId?: string | null;
        picklistRestrictions?: Record<string, string[]>;
        allowedProfileIds?: string[];
      }
    ) =>
      request<RecordTypeDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/record-types/${encodeURIComponent(rtId)}`,
        'PATCH',
        payload
      ),
    listValidationRules: (tenantId: string, objectId: string) =>
      request<ValidationRuleDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/validation-rules`
      ),
    createValidationRule: (
      tenantId: string,
      objectId: string,
      payload: {
        ruleName: string;
        active?: boolean;
        description?: string;
        expressionJson: ValidationRuleNode;
        errorFieldApiName?: string | null;
        errorMessage: string;
      }
    ) =>
      request<ValidationRuleDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects/${encodeURIComponent(objectId)}/validation-rules`,
        'POST',
        payload
      ),
    updateValidationRule: (
      tenantId: string,
      ruleId: string,
      payload: {
        active?: boolean;
        description?: string;
        expressionJson?: ValidationRuleNode;
        errorFieldApiName?: string | null;
        errorMessage?: string;
      }
    ) =>
      request<ValidationRuleDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/validation-rules/${encodeURIComponent(ruleId)}`,
        'PATCH',
        payload
      ),
    listCustomTabs: (tenantId: string) =>
      request<CustomTabDto[]>(`/tenants/${encodeURIComponent(tenantId)}/customization/tabs`),
    upsertCustomTab: (
      tenantId: string,
      objectId: string,
      payload: {
        label: string;
        iconKey: TabIconKey;
        sortOrder?: number;
        allowedProfileIds?: string[];
        active?: boolean;
      }
    ) =>
      request<CustomTabDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/tabs/${encodeURIComponent(objectId)}`,
        'PUT',
        payload
      ),
    getDynamicObjectRuntime: (tenantId: string, objectApiName: string) =>
      request<DynamicObjectRuntimeBundleDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/runtime`
      ),
    listDynamicViews: (tenantId: string, objectApiName: string) =>
      request<ListViewDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/views`
      ),
    createDynamicView: (
      tenantId: string,
      objectApiName: string,
      payload: {
        name: string;
        visibility: 'PERSONAL' | 'SHARED';
        isDefault?: boolean;
        columns: string[];
        filters?: ListViewFilterDto[];
        filterLogic?: 'AND' | 'OR';
        sortField?: string;
        sortDir?: 'ASC' | 'DESC';
      }
    ) =>
      request<ListViewDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/views`,
        'POST',
        payload
      ),
    updateDynamicView: (
      tenantId: string,
      objectApiName: string,
      viewId: string,
      payload: {
        name?: string;
        visibility?: 'PERSONAL' | 'SHARED';
        isDefault?: boolean;
        columns?: string[];
        filters?: ListViewFilterDto[];
        filterLogic?: 'AND' | 'OR';
        sortField?: string;
        sortDir?: 'ASC' | 'DESC';
      }
    ) =>
      request<ListViewDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/views/${encodeURIComponent(viewId)}`,
        'PATCH',
        payload
      ),
    deleteDynamicView: (tenantId: string, objectApiName: string, viewId: string) =>
      request<{ deleted: true }>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/views/${encodeURIComponent(viewId)}`,
        'DELETE'
      ),
    listDynamicRecords: (
      tenantId: string,
      objectApiName: string,
      params?: {
        viewId?: string;
        search?: string;
        filterField?: string;
        filterOp?: string;
        filterValue?: string;
        sortField?: string;
        sortDir?: 'ASC' | 'DESC';
        archived?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (params?.viewId) qs.set('viewId', params.viewId);
      if (params?.search) qs.set('search', params.search);
      if (params?.filterField) qs.set('filterField', params.filterField);
      if (params?.filterOp) qs.set('filterOp', params.filterOp);
      if (params?.filterValue !== undefined) qs.set('filterValue', params.filterValue);
      if (params?.sortField) qs.set('sortField', params.sortField);
      if (params?.sortDir) qs.set('sortDir', params.sortDir);
      if (params?.archived !== undefined) qs.set('archived', String(params.archived));
      if (params?.limit !== undefined) qs.set('limit', String(params.limit));
      if (params?.offset !== undefined) qs.set('offset', String(params.offset));
      const query = qs.toString();
      return request<{ items: DynamicRecordDto[]; total: number; limit: number; offset: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records${query ? `?${query}` : ''}`
      );
    },
    getDynamicRecord: (tenantId: string, objectApiName: string, recordId: string) =>
      request<{ record: DynamicRecordDto; history: DynamicRecordHistoryDto[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records/${encodeURIComponent(recordId)}`
      ),
    createDynamicRecord: (
      tenantId: string,
      objectApiName: string,
      payload: {
        name?: string;
        recordTypeId?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        data: Record<string, unknown>;
      }
    ) =>
      request<DynamicRecordDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records`,
        'POST',
        payload
      ),
    updateDynamicRecord: (
      tenantId: string,
      objectApiName: string,
      recordId: string,
      payload: {
        version: number;
        name?: string;
        recordTypeId?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        data?: Record<string, unknown>;
      }
    ) =>
      request<DynamicRecordDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records/${encodeURIComponent(recordId)}`,
        'PATCH',
        payload
      ),
    archiveDynamicRecord: (tenantId: string, objectApiName: string, recordId: string) =>
      request<DynamicRecordDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records/${encodeURIComponent(recordId)}/archive`,
        'POST'
      ),
    restoreDynamicRecord: (tenantId: string, objectApiName: string, recordId: string) =>
      request<DynamicRecordDto>(
        `/tenants/${encodeURIComponent(tenantId)}/objects/${encodeURIComponent(objectApiName)}/records/${encodeURIComponent(recordId)}/restore`,
        'POST'
      ),

    // M08: Workflow, Automation & Approval Engine
    listWorkflows: (tenantId: string, search?: string) =>
      request<WorkflowDefinitionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows${search ? `?search=${encodeURIComponent(search)}` : ''}`
      ),
    createWorkflow: (
      tenantId: string,
      payload: {
        apiName: string;
        name: string;
        description?: string;
        triggerType: WorkflowTriggerType;
        objectId?: string | null;
        triggerFieldApiName?: string | null;
        entryConditionJson?: Record<string, unknown> | null;
        graphJson?: WorkflowGraphDto;
        priority?: number;
        scheduleCron?: '@hourly' | '@daily' | null;
        dateFieldApiName?: string | null;
        dateOffsetDays?: number;
        maxDepth?: number;
      }
    ) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows`,
        'POST',
        payload
      ),
    updateWorkflow: (
      tenantId: string,
      workflowId: string,
      payload: {
        name?: string;
        description?: string;
        triggerType?: WorkflowTriggerType;
        objectId?: string | null;
        triggerFieldApiName?: string | null;
        entryConditionJson?: Record<string, unknown> | null;
        graphJson?: WorkflowGraphDto;
        priority?: number;
        scheduleCron?: '@hourly' | '@daily' | null;
        dateFieldApiName?: string | null;
        dateOffsetDays?: number;
        maxDepth?: number;
      }
    ) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}`,
        'PATCH',
        payload
      ),
    cloneWorkflow: (tenantId: string, workflowId: string, apiName: string, name: string) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/clone`,
        'POST',
        { apiName, name }
      ),
    validateWorkflow: (tenantId: string, workflowId: string) =>
      request<{ valid: boolean; errors: string[]; warnings?: string[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/validate`,
        'POST'
      ),
    publishWorkflow: (tenantId: string, workflowId: string) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/publish`,
        'POST'
      ),
    activateWorkflow: (tenantId: string, workflowId: string) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/activate`,
        'POST'
      ),
    deactivateWorkflow: (tenantId: string, workflowId: string) =>
      request<WorkflowDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/deactivate`,
        'POST'
      ),
    listWorkflowVersions: (tenantId: string, workflowId: string) =>
      request<WorkflowVersionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/versions`
      ),
    dryRunWorkflow: (
      tenantId: string,
      workflowId: string,
      payload: { recordId?: string; sampleData?: Record<string, unknown> }
    ) =>
      request<{
        valid: boolean;
        errors: string[];
        trace: Array<{ nodeId: string; nodeType: string; label: string; outcome?: string; note: string }>;
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/dry-run`,
        'POST',
        payload
      ),
    runWorkflowManually: (
      tenantId: string,
      workflowId: string,
      payload?: { recordId?: string | null; idempotencyKey?: string }
    ) =>
      request<WorkflowExecutionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/workflows/${encodeURIComponent(workflowId)}/run`,
        'POST',
        payload ?? {}
      ),
    listWorkflowExecutions: (tenantId: string, workflowId?: string) =>
      request<WorkflowExecutionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/executions${workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : ''}`
      ),
    getWorkflowExecution: (tenantId: string, executionId: string) =>
      request<{ execution: WorkflowExecutionDto; steps: WorkflowExecutionStepDto[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/executions/${encodeURIComponent(executionId)}`
      ),
    cancelWorkflowExecution: (tenantId: string, executionId: string) =>
      request<WorkflowExecutionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/executions/${encodeURIComponent(executionId)}/cancel`,
        'POST'
      ),
    listMessagingProviders: (tenantId: string) =>
      request<Array<{ channel: 'EMAIL' | 'SMS' | 'WHATSAPP'; configured: boolean; reason: string }>>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/messaging-providers`
      ),
    triggerWorkerSweep: (tenantId: string) =>
      request<{ processed: number; scheduledEnqueued: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/worker/sweep`,
        'POST'
      ),
    listApprovalProcesses: (tenantId: string) =>
      request<ApprovalProcessDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approval-processes`
      ),
    createApprovalProcess: (
      tenantId: string,
      payload: {
        apiName: string;
        name: string;
        description?: string;
        objectId: string;
        entryConditionJson?: Record<string, unknown> | null;
        recordLockOnSubmit?: boolean;
        allowRecall?: boolean;
        allowSelfApproval?: boolean;
        active?: boolean;
        steps: ApprovalProcessStepConfigDto[];
        onApproveActions?: ApprovalActionConfigDto[];
        onRejectActions?: ApprovalActionConfigDto[];
      }
    ) =>
      request<ApprovalProcessDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approval-processes`,
        'POST',
        payload
      ),
    updateApprovalProcess: (
      tenantId: string,
      processId: string,
      payload: {
        name?: string;
        description?: string;
        entryConditionJson?: Record<string, unknown> | null;
        recordLockOnSubmit?: boolean;
        allowRecall?: boolean;
        allowSelfApproval?: boolean;
        active?: boolean;
        steps?: ApprovalProcessStepConfigDto[];
        onApproveActions?: ApprovalActionConfigDto[];
        onRejectActions?: ApprovalActionConfigDto[];
      }
    ) =>
      request<ApprovalProcessDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approval-processes/${encodeURIComponent(processId)}`,
        'PATCH',
        payload
      ),
    listApprovalRequests: (
      tenantId: string,
      scope: 'assigned' | 'submitted' | 'completed' | 'rejected' | 'all' = 'assigned'
    ) =>
      request<ApprovalRequestDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approval-requests?scope=${encodeURIComponent(scope)}`
      ),
    submitForApproval: (
      tenantId: string,
      payload: { processId: string; objectId: string; recordId: string; summary?: string }
    ) =>
      request<ApprovalRequestDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approvals/submit`,
        'POST',
        payload
      ),
    decideApprovalStep: (
      tenantId: string,
      stepId: string,
      payload: { decision: 'APPROVED' | 'REJECTED'; comment?: string; version?: number }
    ) =>
      request<ApprovalRequestDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approvals/steps/${encodeURIComponent(stepId)}/decide`,
        'POST',
        payload
      ),
    recallApprovalRequest: (tenantId: string, requestId: string, comment?: string) =>
      request<ApprovalRequestDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approvals/${encodeURIComponent(requestId)}/recall`,
        'POST',
        { comment }
      ),
    reassignApprovalStep: (
      tenantId: string,
      stepId: string,
      payload: { newAssigneeUserId: string; comment?: string }
    ) =>
      request<ApprovalStepInstanceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/approvals/steps/${encodeURIComponent(stepId)}/reassign`,
        'POST',
        payload
      ),
    listWorkflowTasks: (tenantId: string) =>
      request<WorkflowTaskDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/tasks`
      ),
    updateWorkflowTask: (
      tenantId: string,
      taskId: string,
      payload: { status: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' }
    ) =>
      request<WorkflowTaskDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/tasks/${encodeURIComponent(taskId)}`,
        'PATCH',
        payload
      ),
    listInAppNotifications: (tenantId: string) =>
      request<InAppNotificationDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/notifications`
      ),
    markNotificationRead: (tenantId: string, notificationId: string) =>
      request<InAppNotificationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/notifications/${encodeURIComponent(notificationId)}/read`,
        'POST'
      ),
    setUserManager: (tenantId: string, userId: string, managerUserId: string | null) =>
      request<{ userId: string; managerUserId: string | null }>(
        `/tenants/${encodeURIComponent(tenantId)}/automation/users/${encodeURIComponent(userId)}/manager`,
        'PATCH',
        { managerUserId }
      ),

    // ---------------- M09 Application & Workspace Customization ----------------

    listWorkspaceApps: (tenantId: string, includeDrafts = false) =>
      request<BusinessApplicationDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps${includeDrafts ? '?includeDrafts=true' : ''}`
      ),
    seedStarterApps: (tenantId: string) =>
      request<BusinessApplicationDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps/seed-starter`,
        'POST',
        {}
      ),
    createWorkspaceApp: (
      tenantId: string,
      payload: {
        apiName: string;
        name: string;
        description?: string;
        iconKey?: TabIconKey;
        defaultRoute?: string;
        sortOrder?: number;
        navItems: AppNavItemDto[];
        allowedProfileIds?: string[];
      }
    ) =>
      request<BusinessApplicationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps`,
        'POST',
        payload
      ),
    updateWorkspaceApp: (
      tenantId: string,
      appId: string,
      payload: {
        name?: string;
        description?: string;
        iconKey?: TabIconKey;
        defaultRoute?: string;
        sortOrder?: number;
        navItems?: AppNavItemDto[];
        allowedProfileIds?: string[];
        active?: boolean;
      }
    ) =>
      request<BusinessApplicationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps/${encodeURIComponent(appId)}`,
        'PATCH',
        payload
      ),
    publishWorkspaceApp: (tenantId: string, appId: string, activate = true) =>
      request<BusinessApplicationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps/${encodeURIComponent(appId)}/publish`,
        'POST',
        { activate }
      ),
    cloneWorkspaceApp: (tenantId: string, appId: string, payload: { apiName: string; name: string }) =>
      request<BusinessApplicationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/apps/${encodeURIComponent(appId)}/clone`,
        'POST',
        payload
      ),
    listDashboards: (tenantId: string) =>
      request<DashboardDefinitionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/dashboards`
      ),
    createDashboard: (
      tenantId: string,
      payload: {
        apiName: string;
        name: string;
        description?: string;
        visibility?: 'PERSONAL' | 'SHARED';
        allowedProfileIds?: string[];
        widgets: DashboardWidgetDto[];
        defaultFilters?: Record<string, unknown>;
      }
    ) =>
      request<DashboardDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/dashboards`,
        'POST',
        payload
      ),
    updateDashboard: (
      tenantId: string,
      dashboardId: string,
      payload: {
        name?: string;
        description?: string;
        allowedProfileIds?: string[];
        widgets?: DashboardWidgetDto[];
        defaultFilters?: Record<string, unknown>;
      }
    ) =>
      request<DashboardDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/dashboards/${encodeURIComponent(dashboardId)}`,
        'PATCH',
        payload
      ),
    publishDashboard: (tenantId: string, dashboardId: string) =>
      request<DashboardDefinitionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/dashboards/${encodeURIComponent(dashboardId)}/publish`,
        'POST',
        {}
      ),
    executeDashboard: (
      tenantId: string,
      dashboardId: string,
      payload?: { previewDraft?: boolean; organizationId?: string | null; branchId?: string | null }
    ) =>
      request<DashboardExecutionResultDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/dashboards/${encodeURIComponent(dashboardId)}/execute`,
        'POST',
        payload ?? {}
      ),
    universalSearch: (tenantId: string, q: string, limit = 6) =>
      request<UniversalSearchGroupResultDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(String(limit))}`
      ),
    getTenantBranding: (tenantId: string) =>
      request<TenantBrandingDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/branding`
      ),
    updateTenantBranding: (
      tenantId: string,
      payload: {
        appDisplayName?: string | null;
        logoUrl?: string | null;
        primaryColor?: string;
        defaultTheme?: WorkspaceTheme;
        defaultDensity?: WorkspaceDensity;
        defaultDashboardId?: string | null;
      }
    ) =>
      request<TenantBrandingDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/branding`,
        'PUT',
        payload
      ),
    getWorkspacePreferences: (tenantId: string) =>
      request<WorkspacePreferenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/preferences`
      ),
    updateWorkspacePreferences: (
      tenantId: string,
      payload: Partial<{
        defaultAppId: string | null;
        defaultDashboardId: string | null;
        favouriteAppIds: string[];
        favouriteRoutes: string[];
        recentRoutes: string[];
        recentRecords: Array<{ objectApiName: string; recordId: string; title: string; visitedAt: string }>;
        recentSearches: string[];
        savedNavJson: { collapsedGroups?: string[]; sidebarCollapsed?: boolean };
        openTabsJson: WorkspaceTabDescriptorDto[];
        tableColumnsJson: Record<string, string[]>;
        theme: WorkspaceTheme;
        density: WorkspaceDensity;
        uiMode: UiMode;
      }>
    ) =>
      request<WorkspacePreferenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/preferences`,
        'PATCH',
        payload
      ),
    resetWorkspacePreferences: (tenantId: string) =>
      request<WorkspacePreferenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/preferences/reset`,
        'POST',
        {}
      ),
    getRecordInsights: (tenantId: string, objectApiName: string, recordId: string) =>
      request<{
        relatedLists: Array<{
          objectApiName: string;
          objectLabel: string;
          lookupFieldApiName: string;
          lookupFieldLabel: string;
          records: Array<{ id: string; record_number: string | null; name: string; updated_at: string }>;
        }>;
        approvals: ApprovalRequestDto[];
        tasks: WorkflowTaskDto[];
        executions: WorkflowExecutionDto[];
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/records/${encodeURIComponent(objectApiName)}/${encodeURIComponent(recordId)}/insights`
      )
  };
}
