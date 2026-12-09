import type {
  AuditLogDto,
  BranchDto,
  FeatureCatalogDto,
  HealthResponse,
  InvitationDto,
  LicenseHistoryDto,
  LicenseTypeDto,
  OnboardingRequestDto,
  OrganizationDto,
  PermissionSetDto,
  PlatformDashboardDto,
  PlatformOperatorDto,
  PlatformRole,
  PlatformTenantDetailDto,
  PlatformTenantSummary,
  ProfileDto,
  RoleDto,
  SalesAccessProbeResponse,
  SubscriptionPlanDto,
  TenantContext,
  TenantLifecycleStatus,
  TenantQuotaDto,
  TenantSubscriptionOverviewDto,
  TenantSummary,
  TenantUserDto,
  UiMode,
  UpdateFeatureRequest,
  UpdateLicenseRequest,
  UpgradeRequestDto,
  WarehouseDto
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
      if (token && token !== 'cookie-session') {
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
    ) => request<UpgradeRequestDto>(`/tenants/${encodeURIComponent(tenantId)}/upgrade-requests`, 'POST', payload)
  };
}
