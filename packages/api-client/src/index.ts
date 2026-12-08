import type {
  BranchDto,
  HealthResponse,
  InvitationDto,
  OrganizationDto,
  PermissionSetDto,
  PlatformTenantSummary,
  ProfileDto,
  RoleDto,
  SalesAccessProbeResponse,
  TenantContext,
  TenantSummary,
  TenantUserDto,
  UiMode,
  UpdateFeatureRequest,
  UpdateLicenseRequest,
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
      if (response.status === 403) {
        throw new ApiClientError('Access denied. Check your permissions or MFA.', 403);
      }
      if (response.status === 401) {
        throw new ApiClientError('Authentication required or session expired.', 401);
      }
      throw new ApiClientError(`Request failed (${response.status}).`, response.status);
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
    listProfiles: (tenantId: string) =>
      request<ProfileDto[]>(`/tenants/${encodeURIComponent(tenantId)}/profiles`),
    createProfile: (tenantId: string, payload: { code: string; name: string; description?: string }) =>
      request<ProfileDto>(`/tenants/${encodeURIComponent(tenantId)}/profiles`, 'POST', payload),
    listRoles: (tenantId: string) =>
      request<RoleDto[]>(`/tenants/${encodeURIComponent(tenantId)}/roles`),
    createRole: (tenantId: string, payload: { code: string; name: string }) =>
      request<RoleDto>(`/tenants/${encodeURIComponent(tenantId)}/roles`, 'POST', payload),
    listPermissionSets: (tenantId: string) =>
      request<PermissionSetDto[]>(`/tenants/${encodeURIComponent(tenantId)}/permission-sets`),
    createPermissionSet: (tenantId: string, payload: { code: string; name: string }) =>
      request<PermissionSetDto>(`/tenants/${encodeURIComponent(tenantId)}/permission-sets`, 'POST', payload)
  };
}
