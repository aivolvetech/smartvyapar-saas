import type {
  AddressType,
  AppNavItemDto,
  ApprovalActionConfigDto,
  ApprovalProcessDto,
  ApprovalProcessStepConfigDto,
  ApprovalRequestDto,
  ApprovalStepInstanceDto,
  AuditLogDto,
  BarcodeType,
  BrandDto,
  BusinessApplicationDto,
  CustomerAddressDto,
  CustomerDto,
  CustomerOutletType,
  CustomerType,
  DisablePersonalMfaDto,
  DisablePersonalMfaResultDto,
  EmailDeliveryResultDto,
  InAppNotificationDto,
  InvitationPreviewDto,
  InventoryBalanceDto,
  InventoryCostLayerDto,
  InventoryDashboardDto,
  InventoryReconciliationRowDto,
  InventorySettingsDto,
  InventoryTransactionDto,
  InventoryTransactionStatus,
  InventoryTransactionType,
  InventoryValuationHistoryDto,
  PersonalMfaStatusDto,
  PhysicalStockCountDto,
  PriceBookDto,
  PriceBookEntryDto,
  PriceBookType,
  PriceRevisionHistoryDto,
  ProductBarcodeDto,
  ProductCategoryDto,
  ProductDto,
  ProductType,
  ProductUomDto,
  TenantMfaPolicy,
  TenantMfaPolicyDto,
  UpdatePlatformTenantMfaPolicyDto,
  PurchaseDocumentKind,
  PurchaseDocumentDetail,
  PurchaseDocumentSummary,
  PurchaseInvoiceRequest,
  PurchaseOrderData,
  PurchasePostingRequest,
  PurchaseReceiptRequest,
  PurchaseReturnRequest,
  PurchaseStockTracking,
  PurchaseTemplateDetail,
  PurchaseTemplateSummary,
  PurchaseOrderImportPreviewRequest,
  PurchaseOrderImportPreviewResponse,
  PurchaseSchemeDto,
  PurchaseSchemeType,
  PurchaseSchemeCommercialMode,
  PurchaseSchemeApprovalStatus,
  PurchaseSchemeLifecycleStatus,
  PurchaseSchemeSlabRule,
  PurchaseSchemePreviewBenefitDto,
  PurchaseAppliedSchemeDto,
  PurchaseAppliedSchemeHistoryDto,
  ResolvedPriceDto,
  SalesOrderImportPreviewRequest,
  SalesOrderImportPreviewResponse,
  SalesOrderTemplateDetail,
  SalesOrderTemplateSummary,
  SalesQuoteResponseDto,
  SalesRetailerFilterOptionsDto,
  SalesTemplateStatus,
  SalesTemplateVisibility,
  StandardMasterObjectApiName,
  StockAlertStatus,
  StockBatchDto,
  StockBucket,
  StockLedgerDto,
  StockReservationDto,
  StockSerialDto,
  StockSerialHistoryDto,
  StockTransferDto,
  StockTransferStatus,
  SupplierDto,
  SupplierProductDto,
  SupplyType,
  TaxCalculationBreakdownDto,
  TaxRateDto,
  TaxRoundingMode,
  TaxType,
  UnitCategory,
  UnitOfMeasureDto,
  ValuationMethod,
  WarehouseLocationDto,
  WarehouseLocationType,
  WorkflowDefinitionDto,
  WorkflowExecutionDto,
  WorkflowExecutionStepDto,
  WorkflowGraphDto,
  WorkflowTaskDto,
  WorkflowTriggerType,
  WorkflowVersionDto,
  BranchDto,
  ChangePasswordDto,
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
  PersonalMfaPreferenceDto,
  PersonalSecuritySessionDto,
  PlatformAuthSessionDto,
  PlatformDashboardDto,
  PlatformOperatorDto,
  PlatformRole,
  PlatformSecurityPolicyConfigDto,
  PlatformTenantDetailDto,
  PlatformTenantSummary,
  ProfileDetailDto,
  ProfileDto,
  ReadinessResponse,
  RecordTypeDto,
  RoleDto,
  RoleTreeNodeDto,
  SalesAccessProbeResponse,
  SecurityAlertDto,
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
  UpdatePlatformSecurityPolicyConfigDto,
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

  async function request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    requireAuth = true,
    timeoutMs = 25000
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (requireAuth) {
      const token = await config.getAccessToken();
      if (token && token !== 'cookie-session' && token.split('.').length === 3) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        credentials: 'include',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
        signal: controller.signal
      });
    } catch {
      throw new ApiClientError(
        'Unable to reach backend services. If the server is starting up, wait a few seconds and try again.',
        503
      );
    } finally {
      clearTimeout(timer);
    }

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
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        throw new ApiClientError(
          detail || 'Service is starting up or temporarily unavailable. Please wait a few seconds and try again.',
          response.status
        );
      }
      throw new ApiClientError(
        response.status < 500 && detail ? detail : `Request failed (${response.status}).`,
        response.status
      );
    }

    return (await response.json()) as T;
  }

  return {
    getHealth: () => request<HealthResponse>('/health', 'GET', undefined, false, 10000),
    getReadiness: () => request<ReadinessResponse>('/health/ready', 'GET', undefined, false, 12000),
    listTenants: () => request<TenantSummary[]>('/tenants'),
    getTenantContext: (tenantId: string) =>
      request<TenantContext>(`/tenants/${encodeURIComponent(tenantId)}/context`),
    getOnboardingReadiness: (tenantId: string, organizationId?: string) => {
      const query = organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : '';
      return request<{
        tenantId: string;
        organizationId: string | null;
        overallReady: boolean;
        completionPercent: number;
        requiredCompleted: number;
        requiredTotal: number;
        checks: Array<{
          key: string;
          label: string;
          category: 'COMPANY' | 'ORGANIZATION' | 'ACCOUNTING' | 'MASTER_DATA' | 'INVENTORY' | 'ACCESS';
          status: 'COMPLETE' | 'MISSING' | 'OPTIONAL';
          count: number;
          requiredForGoLive: boolean;
          setupRoute: string;
          message: string;
        }>;
        nextActions: string[];
      }>(`/tenants/${encodeURIComponent(tenantId)}/onboarding/readiness${query}`);
    },
    bootstrapOnboarding: (
      tenantId: string,
      payload: {
        organizationId: string;
        seedUoms?: boolean;
        seedStandardObjects?: boolean;
        seedDefaultTaxRates?: boolean;
        seedDefaultPriceBook?: boolean;
        initializeAccounting?: boolean;
        idempotencyKey?: string;
      }
    ) =>
      request<{
        organizationId: string;
        replayed?: boolean;
        results: Record<string, unknown>;
        readiness: Record<string, unknown>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/onboarding/bootstrap`, 'POST', payload),
    getOnboardingImportTemplate: (tenantId: string, entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER' | 'OPENING_STOCK') =>
      request<{ filename: string; content: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/onboarding/import-templates/${entity}`
      ),
    importOnboardingMasterData: (
      tenantId: string,
      payload: {
        entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
        mode: 'VALIDATE' | 'COMMIT';
        csvText: string;
        idempotencyKey?: string;
        defaultOrganizationId?: string | null;
        defaultBranchId?: string | null;
      }
    ) =>
      request<{
        entity: 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
        mode: 'VALIDATE' | 'COMMIT';
        replayed?: boolean;
        totalRows: number;
        validCount: number;
        errorCount: number;
        createdIds: string[];
        errors: Array<{ rowNumber: number; code: string | null; field: string; message: string }>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/onboarding/imports/master-data`, 'POST', payload),
    importOnboardingOpeningStock: (
      tenantId: string,
      payload: {
        mode: 'VALIDATE' | 'COMMIT';
        csvText: string;
        warehouseId: string;
        effectiveDate: string;
        organizationId?: string | null;
        branchId?: string | null;
        financialYearId?: string | null;
        reason?: string;
        idempotencyKey?: string;
      }
    ) =>
      request<{
        entity: 'OPENING_STOCK';
        mode: 'VALIDATE' | 'COMMIT';
        replayed?: boolean;
        warehouseId: string;
        totalRows: number;
        validCount: number;
        errorCount: number;
        transactionId: string | null;
        transactionNumber: string | null;
        errors: Array<{ rowNumber: number; code: string | null; field: string; message: string }>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/onboarding/imports/opening-stock`, 'POST', payload),
    updatePreference: (tenantId: string, uiMode: UiMode) =>
      request<{ uiMode: UiMode }>(`/tenants/${encodeURIComponent(tenantId)}/preference`, 'PATCH', {
        uiMode
      }),
    probeSalesAccess: (tenantId: string) =>
      request<SalesAccessProbeResponse>(`/tenants/${encodeURIComponent(tenantId)}/sales/access`),
    listPlatformTenants: () => request<PlatformTenantSummary[]>('/platform/tenants'),
    updateTenantLicense: (tenantId: string, payload: UpdateLicenseRequest) =>
      request<{ ok: boolean }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/license`,
        'PATCH',
        payload
      ),
    updateTenantFeature: (tenantId: string, payload: UpdateFeatureRequest) =>
      request<{ ok: boolean }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/feature`,
        'PATCH',
        payload
      ),
    getPlatformTenantMfaPolicy: (tenantId: string) =>
      request<TenantMfaPolicyDto>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/mfa-policy`
      ),
    updatePlatformTenantMfaPolicy: (
      tenantId: string,
      payload: UpdatePlatformTenantMfaPolicyDto
    ) =>
      request<TenantMfaPolicyDto>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/mfa-policy`,
        'PATCH',
        payload
      ),
    getPlatformSecurityConfig: (tenantId?: string) =>
      request<PlatformSecurityPolicyConfigDto>(
        tenantId
          ? `/platform/security/config?tenantId=${encodeURIComponent(tenantId)}`
          : '/platform/security/config'
      ),
    updatePlatformSecurityConfig: (
      payload: UpdatePlatformSecurityPolicyConfigDto & { tenantId?: string }
    ) => request<PlatformSecurityPolicyConfigDto>('/platform/security/config', 'PATCH', payload),
    listPlatformLoginActivity: (limit = 50, email?: string) =>
      request<TenantAuthEventDto[]>(
        `/platform/security/login-activity?limit=${limit}${email ? `&email=${encodeURIComponent(email)}` : ''}`
      ),
    listPlatformSuspiciousEvents: (limit = 50) =>
      request<SecurityAlertDto[]>(`/platform/security/suspicious-events?limit=${limit}`),
    revokePlatformUserSessions: (userId: string, reason: string) =>
      request<{ ok: true; sessionsRevoked: number }>(
        `/platform/security/users/${encodeURIComponent(userId)}/revoke-sessions`,
        'POST',
        { confirm: true, reason }
      ),
    suspendPlatformUserAccount: (userId: string, reason: string) =>
      request<{ ok: true; sessionsRevoked: number }>(
        `/platform/security/users/${encodeURIComponent(userId)}/suspend`,
        'POST',
        { confirm: true, reason }
      ),
    recoverPlatformUserAccount: (userId: string, reason: string) =>
      request<{ ok: true }>(
        `/platform/security/users/${encodeURIComponent(userId)}/recover`,
        'POST',
        { confirm: true, reason }
      ),
    listTenantUsers: (tenantId: string) =>
      request<TenantUserDto[]>(`/tenants/${encodeURIComponent(tenantId)}/users`),
    updateUserStatus: (tenantId: string, userId: string, active: boolean) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/status`,
        'PATCH',
        { active }
      ),
    removeTenantUser: (tenantId: string, userId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}`,
        'DELETE'
      ),
    updateUserAssignments: (
      tenantId: string,
      userId: string,
      payload: {
        profileId?: string | null;
        roleId?: string | null;
        branchIds?: string[];
        warehouseIds?: string[];
      }
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/assignments`,
        'PUT',
        payload
      ),
    listInvitations: (tenantId: string) =>
      request<InvitationDto[]>(`/tenants/${encodeURIComponent(tenantId)}/invitations`),
    createInvitation: (
      tenantId: string,
      payload: { email: string; role: 'OWNER' | 'ADMIN' | 'OPERATOR'; recipientName?: string }
    ) =>
      request<{
        id: string;
        token: string;
        expiresAt: string;
        emailDelivery: EmailDeliveryResultDto;
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/invitations`,
        'POST',
        payload
      ),
    resendInvitation: (tenantId: string, invitationId: string) =>
      request<{
        id: string;
        expiresAt: string;
        emailDelivery: EmailDeliveryResultDto;
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
        'POST',
        {}
      ),
    revokeInvitation: (tenantId: string, invitationId: string) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}`,
        'DELETE'
      ),
    previewInvitation: (token: string) =>
      request<InvitationPreviewDto>(
        `/invitations/preview?token=${encodeURIComponent(token)}`,
        'GET',
        undefined,
        false
      ),
    registerFromInvitation: (token: string, displayName: string, password: string) =>
      request<{ email: string; registered: boolean }>(
        '/invitations/register',
        'POST',
        { token, displayName, password },
        false
      ),
    acceptInvitation: (token: string, displayName: string) =>
      request<{ tenantId: string; role: string }>('/invitations/accept', 'POST', {
        token,
        displayName
      }),
    listOrganizations: (tenantId: string) =>
      request<OrganizationDto[]>(`/tenants/${encodeURIComponent(tenantId)}/organizations`),
    createOrganization: (
      tenantId: string,
      payload: { code: string; name: string; legalName: string; taxId?: string; gstin?: string | null }
    ) =>
      request<OrganizationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/organizations`,
        'POST',
        payload
      ),
    listBranches: (tenantId: string) =>
      request<BranchDto[]>(`/tenants/${encodeURIComponent(tenantId)}/branches`),
    createBranch: (
      tenantId: string,
      payload: { organizationId: string; code: string; name: string }
    ) => request<BranchDto>(`/tenants/${encodeURIComponent(tenantId)}/branches`, 'POST', payload),
    listWarehouses: (tenantId: string) =>
      request<WarehouseDto[]>(`/tenants/${encodeURIComponent(tenantId)}/warehouses`),
    createWarehouse: (
      tenantId: string,
      payload: { organizationId: string; branchId: string; code: string; name: string }
    ) =>
      request<WarehouseDto>(`/tenants/${encodeURIComponent(tenantId)}/warehouses`, 'POST', payload),
    getPermissionCatalog: (tenantId: string) =>
      request<Array<{ code: string; object_name: string; action: string; description: string }>>(
        `/tenants/${encodeURIComponent(tenantId)}/permissions/catalog`
      ),
    listProfiles: (tenantId: string) =>
      request<ProfileDto[]>(`/tenants/${encodeURIComponent(tenantId)}/profiles`),
    createProfile: (
      tenantId: string,
      payload: { code: string; name: string; description?: string }
    ) => request<ProfileDto>(`/tenants/${encodeURIComponent(tenantId)}/profiles`, 'POST', payload),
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
      request<PermissionSetDto>(
        `/tenants/${encodeURIComponent(tenantId)}/permission-sets`,
        'POST',
        payload
      ),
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
    getPlatformAuthSession: () => request<PlatformAuthSessionDto>('/platform/auth/session'),
    getPlatformDashboard: () => request<PlatformDashboardDto>('/platform/dashboard'),
    getPlatformTenantDetail: (tenantId: string) =>
      request<PlatformTenantDetailDto>(`/platform/tenants/${encodeURIComponent(tenantId)}`),
    onboardTenant: (payload: OnboardingRequestDto) =>
      request<{
        tenantId: string;
        organizationId: string;
        invitationId?: string;
        invitationToken: string;
        replayed: boolean;
        emailDelivery?: EmailDeliveryResultDto;
      }>('/platform/tenants/onboard', 'POST', payload),
    listPlatformTenantInvitations: (tenantId: string) =>
      request<InvitationDto[]>(`/platform/tenants/${encodeURIComponent(tenantId)}/invitations`),
    resendPlatformTenantInvitation: (tenantId: string, invitationId: string) =>
      request<{
        id: string;
        expiresAt: string;
        emailDelivery: EmailDeliveryResultDto;
      }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
        'POST',
        {}
      ),
    revokePlatformTenantInvitation: (tenantId: string, invitationId: string) =>
      request<{ ok: boolean }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}`,
        'DELETE'
      ),
    transitionTenantStatus: (tenantId: string, status: TenantLifecycleStatus, reason: string) =>
      request<{ ok: boolean }>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/status`,
        'PATCH',
        {
          status,
          reason
        }
      ),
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
      request<{ ok: boolean }>(
        `/platform/operators/${encodeURIComponent(userId)}`,
        'PATCH',
        payload
      ),
    listPlatformAuditLogs: (params?: {
      q?: string;
      outcome?: string;
      limit?: number;
      offset?: number;
    }) => {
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
      request<{ ok: boolean }>(
        `/platform/subscriptions/${encodeURIComponent(tenantId)}/renew`,
        'POST',
        {
          endsAt,
          reason
        }
      ),
    changeSubscriptionPlan: (tenantId: string, planId: string, reason: string) =>
      request<{ ok: boolean }>(
        `/platform/subscriptions/${encodeURIComponent(tenantId)}/change-plan`,
        'POST',
        { planId, reason }
      ),
    updateSubscriptionStatus: (
      tenantId: string,
      payload: {
        status:
          'TRIAL' | 'ACTIVE' | 'GRACE_PERIOD' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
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
      request<LicenseHistoryDto[]>(
        `/platform/tenants/${encodeURIComponent(tenantId)}/license-history`
      ),
    listPlatformQuotas: (tenantId: string) =>
      request<TenantQuotaDto[]>(`/platform/tenants/${encodeURIComponent(tenantId)}/quotas`),
    listUpgradeRequests: () => request<UpgradeRequestDto[]>('/platform/upgrade-requests'),
    reviewUpgradeRequest: (reqId: string, status: 'APPROVED' | 'REJECTED') =>
      request<{ ok: boolean }>(`/platform/upgrade-requests/${encodeURIComponent(reqId)}`, 'PATCH', {
        status
      }),
    getTenantSubscriptionOverview: (tenantId: string) =>
      request<TenantSubscriptionOverviewDto>(
        `/tenants/${encodeURIComponent(tenantId)}/subscription`
      ),
    assignUserLicense: (
      tenantId: string,
      payload: { userId: string; licenseTypeId?: string; expiresAt?: string; reason?: string }
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/licenses/assign`,
        'POST',
        payload
      ),
    revokeUserLicense: (tenantId: string, payload: { userId: string; reason?: string }) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/licenses/revoke`,
        'POST',
        payload
      ),
    transferUserLicense: (
      tenantId: string,
      payload: { fromUserId: string; toUserId: string; reason?: string }
    ) =>
      request<{ ok: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/licenses/transfer`,
        'POST',
        payload
      ),
    submitUpgradeRequest: (
      tenantId: string,
      payload: { targetPlanId: string; requestedSeats: number; notes?: string }
    ) =>
      request<UpgradeRequestDto>(
        `/tenants/${encodeURIComponent(tenantId)}/upgrade-requests`,
        'POST',
        payload
      ),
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
    updateRole: (
      tenantId: string,
      roleId: string,
      payload: { name?: string; description?: string }
    ) =>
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
    updatePermissionSet: (
      tenantId: string,
      setId: string,
      payload: { name?: string; description?: string }
    ) =>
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
      payload: {
        name?: string;
        phone?: string | null;
        addressJson?: Record<string, unknown>;
        active?: boolean;
      }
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
    deleteOrganization: (tenantId: string, organizationId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/organizations/${encodeURIComponent(organizationId)}`, 'DELETE'),
    deleteBranch: (tenantId: string, branchId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branchId)}`, 'DELETE'),
    updateDepartment: (tenantId: string, departmentId: string, payload: { name?: string; active?: boolean }) =>
      request<{ id: string; tenant_id: string; organization_id: string; branch_id: string | null; code: string; name: string; active: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/departments/${encodeURIComponent(departmentId)}`, 'PATCH', payload
      ),
    deleteDepartment: (tenantId: string, departmentId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/departments/${encodeURIComponent(departmentId)}`, 'DELETE'),
    deleteWarehouse: (tenantId: string, warehouseId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/warehouses/${encodeURIComponent(warehouseId)}`, 'DELETE'),
    listDepartments: (tenantId: string) =>
      request<
        Array<{
          id: string;
          tenant_id: string;
          organization_id: string;
          branch_id: string | null;
          code: string;
          name: string;
          active: boolean;
        }>
      >(`/tenants/${encodeURIComponent(tenantId)}/departments`),
    createDepartment: (
      tenantId: string,
      payload: { organizationId: string; branchId?: string; code: string; name: string }
    ) =>
      request<{ id: string; code: string; name: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/departments`,
        'POST',
        payload
      ),
    listFinancialYears: (tenantId: string) =>
      request<
        Array<{
          id: string;
          tenant_id: string;
          organization_id: string;
          code: string;
          starts_on: string;
          ends_on: string;
          status: string;
        }>
      >(`/tenants/${encodeURIComponent(tenantId)}/financial-years`),
    createFinancialYear: (
      tenantId: string,
      payload: { organizationId: string; code: string; startsOn: string; endsOn: string }
    ) =>
      request<{ id: string; code: string; starts_on: string; ends_on: string; status: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/financial-years`,
        'POST',
        payload
      ),
    updateFinancialYear: (tenantId: string, financialYearId: string, payload: { organizationId?: string; code?: string; startsOn?: string; endsOn?: string }) =>
      request<{ id: string; tenant_id: string; organization_id: string; code: string; starts_on: string; ends_on: string; status: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/financial-years/${encodeURIComponent(financialYearId)}`, 'PATCH', payload
      ),
    closeFinancialYear: (tenantId: string, financialYearId: string) =>
      request<{ id: string; tenant_id: string; organization_id: string; code: string; starts_on: string; ends_on: string; status: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/financial-years/${encodeURIComponent(financialYearId)}/close`, 'POST'
      ),
    deleteFinancialYear: (tenantId: string, financialYearId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/financial-years/${encodeURIComponent(financialYearId)}`, 'DELETE'),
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
    ) =>
      request<CompanyProfileDto>(
        `/tenants/${encodeURIComponent(tenantId)}/company-profile`,
        'PUT',
        payload
      ),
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
        mfaPolicy?: TenantMfaPolicy;
      }
    ) =>
      request<SystemSettingsDto>(
        `/tenants/${encodeURIComponent(tenantId)}/system-settings`,
        'PATCH',
        payload
      ),
    getPersonalMfaStatus: (tenantId: string) =>
      request<PersonalMfaStatusDto>(`/tenants/${encodeURIComponent(tenantId)}/mfa/status`),
    updatePersonalMfaPreference: (tenantId: string, personalMfaEnabled: boolean) =>
      request<PersonalMfaPreferenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/mfa/preference`,
        'PATCH',
        { personalMfaEnabled }
      ),
    disablePersonalMfa: (tenantId: string, payload: DisablePersonalMfaDto) =>
      request<DisablePersonalMfaResultDto>(
        `/tenants/${encodeURIComponent(tenantId)}/mfa/disable`,
        'POST',
        payload
      ),
    listMySecuritySessions: () =>
      request<PersonalSecuritySessionDto[]>('/account/security/sessions'),
    revokeMySecuritySession: (sessionId: string) =>
      request<{ ok: true; revokedCount: number }>(
        `/account/security/sessions/${encodeURIComponent(sessionId)}`,
        'DELETE'
      ),
    revokeOtherSecuritySessions: () =>
      request<{ ok: true; revokedCount: number }>('/account/security/sessions/revoke-others', 'POST', {}),
    listMyLoginHistory: (limit = 50) =>
      request<TenantAuthEventDto[]>(`/account/security/login-history?limit=${limit}`),
    listMySecurityAlerts: (limit = 50) =>
      request<SecurityAlertDto[]>(`/account/security/alerts?limit=${limit}`),
    acknowledgeMySecurityAlert: (alertId: string) =>
      request<{ ok: true }>(`/account/security/alerts/${encodeURIComponent(alertId)}/ack`, 'POST', {}),
    changeMyPassword: (payload: ChangePasswordDto) =>
      request<{ ok: true; sessionsRevoked: number }>(
        '/account/security/change-password',
        'POST',
        payload
      ),
    listNumberSequences: (tenantId: string) =>
      request<NumberSequenceDto[]>(`/tenants/${encodeURIComponent(tenantId)}/number-sequences`),
    createNumberSequence: (
      tenantId: string,
      payload: {
        organizationId: string;
        branchId: string;
        documentType: string;
        prefix: string;
        padding?: number;
        nextValue?: number;
      }
    ) =>
      request<NumberSequenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/number-sequences`,
        'POST',
        payload
      ),
    updateNumberSequence: (
      tenantId: string,
      seqId: string,
      payload: { prefix?: string; padding?: number }
    ) =>
      request<NumberSequenceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/number-sequences/${encodeURIComponent(seqId)}`,
        'PATCH',
        payload
      ),
    listSecuritySessions: (tenantId: string) =>
      request<TenantSecuritySessionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/security/sessions`
      ),
    revokeSecuritySession: (tenantId: string, payload: { userId: string; sessionId?: string }) =>
      request<{ revokedCount: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/security/sessions/revoke`,
        'POST',
        payload
      ),
    listSecurityAuthEvents: (tenantId: string) =>
      request<TenantAuthEventDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/security/auth-events`
      ),
    listSecurityAuditLogs: (tenantId: string, category?: 'ALL' | 'PERMISSIONS') =>
      request<AuditLogDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/security/audit-logs${category ? `?category=${encodeURIComponent(category)}` : ''}`
      ),
    listTenantLicenseHistory: (tenantId: string) =>
      request<LicenseHistoryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/security/license-history`
      ),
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
    ) =>
      request<CustomObjectDto>(
        `/tenants/${encodeURIComponent(tenantId)}/customization/objects`,
        'POST',
        payload
      ),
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
        trace: Array<{
          nodeId: string;
          nodeType: string;
          label: string;
          outcome?: string;
          note: string;
        }>;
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
      request<
        Array<{ channel: 'EMAIL' | 'SMS' | 'WHATSAPP'; configured: boolean; reason: string }>
      >(`/tenants/${encodeURIComponent(tenantId)}/automation/messaging-providers`),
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
      request<WorkflowTaskDto[]>(`/tenants/${encodeURIComponent(tenantId)}/automation/tasks`),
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
    cloneWorkspaceApp: (
      tenantId: string,
      appId: string,
      payload: { apiName: string; name: string }
    ) =>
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
      request<TenantBrandingDto>(`/tenants/${encodeURIComponent(tenantId)}/workspace/branding`),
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
        recentRecords: Array<{
          objectApiName: string;
          recordId: string;
          title: string;
          visitedAt: string;
        }>;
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
          records: Array<{
            id: string;
            record_number: string | null;
            name: string;
            updated_at: string;
          }>;
        }>;
        approvals: ApprovalRequestDto[];
        tasks: WorkflowTaskDto[];
        executions: WorkflowExecutionDto[];
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/workspace/records/${encodeURIComponent(objectApiName)}/${encodeURIComponent(recordId)}/insights`
      ),

    // M10.1 Master Data & Pricing Engine
    seedStandardMasterObjects: (tenantId: string) =>
      request<CustomObjectDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/standard-objects/seed`,
        'POST',
        {}
      ),
    getStandardObjectMetadata: (tenantId: string, objectApiName: StandardMasterObjectApiName) =>
      request<DynamicObjectRuntimeBundleDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/standard-objects/${encodeURIComponent(objectApiName)}/metadata`
      ),
    listProductCategories: (
      tenantId: string,
      query?: { search?: string; activeOnly?: boolean; includeArchived?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<ProductCategoryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/categories${suffix}`
      );
    },
    createProductCategory: (
      tenantId: string,
      body: {
        parentCategoryId?: string | null;
        code: string;
        name: string;
        description?: string;
        sortOrder?: number;
        active?: boolean;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<ProductCategoryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/categories`,
        'POST',
        body
      ),
    updateProductCategory: (
      tenantId: string,
      catId: string,
      body: {
        version: number;
        parentCategoryId?: string | null;
        code?: string;
        name?: string;
        description?: string;
        sortOrder?: number;
        active?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<ProductCategoryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/categories/${encodeURIComponent(catId)}`,
        'PATCH',
        body
      ),
    archiveProductCategory: (tenantId: string, catId: string) =>
      request<ProductCategoryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/categories/${encodeURIComponent(catId)}/archive`,
        'POST',
        {}
      ),
    restoreProductCategory: (tenantId: string, catId: string) =>
      request<ProductCategoryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/categories/${encodeURIComponent(catId)}/restore`,
        'POST',
        {}
      ),
    deleteProductCategory: (tenantId: string, catId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/master-data/categories/${encodeURIComponent(catId)}`, 'DELETE'),

    listBrands: (
      tenantId: string,
      query?: { search?: string; activeOnly?: boolean; includeArchived?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<BrandDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/brands${suffix}`
      );
    },
    createBrand: (
      tenantId: string,
      body: {
        code: string;
        name: string;
        manufacturer?: string;
        description?: string;
        active?: boolean;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<BrandDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/brands`,
        'POST',
        body
      ),
    updateBrand: (
      tenantId: string,
      brandId: string,
      body: {
        version: number;
        code?: string;
        name?: string;
        manufacturer?: string;
        description?: string;
        active?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<BrandDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/brands/${encodeURIComponent(brandId)}`,
        'PATCH',
        body
      ),
    archiveBrand: (tenantId: string, brandId: string) =>
      request<BrandDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/brands/${encodeURIComponent(brandId)}/archive`,
        'POST',
        {}
      ),
    restoreBrand: (tenantId: string, brandId: string) =>
      request<BrandDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/brands/${encodeURIComponent(brandId)}/restore`,
        'POST',
        {}
      ),
    deleteBrand: (tenantId: string, brandId: string) =>
      request<void>(`/tenants/${encodeURIComponent(tenantId)}/master-data/brands/${encodeURIComponent(brandId)}`, 'DELETE'),

    listUnits: (tenantId: string, activeOnly?: boolean) =>
      request<UnitOfMeasureDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/units${activeOnly ? '?activeOnly=true' : ''}`
      ),
    seedDefaultUnits: (tenantId: string) =>
      request<UnitOfMeasureDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/units/seed-defaults`,
        'POST',
        {}
      ),
    createUnit: (
      tenantId: string,
      body: {
        code: string;
        name: string;
        unitCategory: UnitCategory;
        decimalAllowed?: boolean;
        decimalPlaces?: number;
      }
    ) =>
      request<UnitOfMeasureDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/units`,
        'POST',
        body
      ),
    updateUnit: (
      tenantId: string,
      uomId: string,
      body: {
        version: number;
        name?: string;
        decimalAllowed?: boolean;
        decimalPlaces?: number;
        active?: boolean;
      }
    ) =>
      request<UnitOfMeasureDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/units/${encodeURIComponent(uomId)}`,
        'PATCH',
        body
      ),
    convertProductQuantity: (
      tenantId: string,
      body: { productId: string; fromUomId: string; toUomId: string; quantity: string }
    ) =>
      request<{
        productId: string;
        fromUomId: string;
        toUomId: string;
        convertedQuantity: string;
        baseQuantity: string;
      }>(`/tenants/${encodeURIComponent(tenantId)}/master-data/units/convert`, 'POST', body),

    listTaxRates: (tenantId: string, activeOnly?: boolean) =>
      request<TaxRateDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/tax-rates${activeOnly ? '?activeOnly=true' : ''}`
      ),
    createTaxRate: (
      tenantId: string,
      body: {
        taxCode: string;
        name: string;
        taxType: TaxType;
        ratePercent: string;
        cgstPercent?: string;
        sgstPercent?: string;
        igstPercent?: string;
        cessPercent?: string;
        roundingMode?: TaxRoundingMode;
        roundingScale?: number;
        effectiveFrom: string;
        effectiveTo?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<TaxRateDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/tax-rates`,
        'POST',
        body
      ),
    updateTaxRate: (
      tenantId: string,
      taxId: string,
      body: {
        version: number;
        name?: string;
        effectiveTo?: string | null;
        active?: boolean;
        roundingMode?: TaxRoundingMode;
        roundingScale?: number;
      }
    ) =>
      request<TaxRateDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/tax-rates/${encodeURIComponent(taxId)}`,
        'PATCH',
        body
      ),
    calculateTax: (
      tenantId: string,
      body: {
        taxRateId: string;
        unitPrice: string;
        quantity?: string;
        taxInclusive?: boolean;
        supplyType: SupplyType;
      }
    ) =>
      request<TaxCalculationBreakdownDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/tax-rates/calculate`,
        'POST',
        body
      ),

    listProducts: (
      tenantId: string,
      query?: {
        search?: string;
        categoryId?: string;
        brandId?: string;
        productType?: ProductType;
        activeOnly?: boolean;
        includeArchived?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.categoryId) qs.set('categoryId', query.categoryId);
      if (query?.brandId) qs.set('brandId', query.brandId);
      if (query?.productType) qs.set('productType', query.productType);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      if (query?.offset !== undefined) qs.set('offset', String(query.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ items: ProductDto[]; total: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products${suffix}`
      );
    },
    lookupProductByBarcode: (tenantId: string, barcode: string) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/barcode/${encodeURIComponent(barcode)}`
      ),
    getProduct: (tenantId: string, productId: string) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}`
      ),
    createProduct: (
      tenantId: string,
      body: {
        productCode: string;
        name: string;
        sku?: string | null;
        primaryBarcode?: string | null;
        categoryId?: string | null;
        subcategoryId?: string | null;
        brandId?: string | null;
        manufacturer?: string;
        hsnSacCode?: string | null;
        productType?: ProductType;
        baseUomId: string;
        defaultSalesUomId?: string | null;
        defaultPurchaseUomId?: string | null;
        taxRateId?: string | null;
        taxInclusive?: boolean;
        purchasePrice?: string;
        sellingPrice?: string;
        mrp?: string;
        minSellingPrice?: string | null;
        batchTracking?: boolean;
        expiryTracking?: boolean;
        serialTracking?: boolean;
        minStockLevel?: string;
        maxStockLevel?: string | null;
        reorderLevel?: string;
        imageUrl?: string | null;
        description?: string;
        alternateUoms?: Array<{
          uomId: string;
          conversionFactor: string;
          salesAllowed?: boolean;
          purchaseAllowed?: boolean;
        }>;
        extraBarcodes?: Array<{
          barcode: string;
          uomId?: string | null;
          barcodeType?: BarcodeType;
        }>;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products`,
        'POST',
        body
      ),
    updateProduct: (
      tenantId: string,
      productId: string,
      body: {
        version: number;
        productCode?: string;
        name?: string;
        sku?: string | null;
        primaryBarcode?: string | null;
        categoryId?: string | null;
        subcategoryId?: string | null;
        brandId?: string | null;
        manufacturer?: string;
        hsnSacCode?: string | null;
        productType?: ProductType;
        defaultSalesUomId?: string | null;
        defaultPurchaseUomId?: string | null;
        taxRateId?: string | null;
        taxInclusive?: boolean;
        purchasePrice?: string;
        sellingPrice?: string;
        mrp?: string;
        minSellingPrice?: string | null;
        batchTracking?: boolean;
        expiryTracking?: boolean;
        serialTracking?: boolean;
        minStockLevel?: string;
        maxStockLevel?: string | null;
        reorderLevel?: string;
        imageUrl?: string | null;
        description?: string;
        active?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}`,
        'PATCH',
        body
      ),
    cloneProduct: (
      tenantId: string,
      productId: string,
      body: { newProductCode: string; newName: string; newPrimaryBarcode?: string | null }
    ) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}/clone`,
        'POST',
        body
      ),
    archiveProduct: (tenantId: string, productId: string) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}/archive`,
        'POST',
        {}
      ),
    restoreProduct: (tenantId: string, productId: string) =>
      request<ProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}/restore`,
        'POST',
        {}
      ),
    replaceProductUoms: (
      tenantId: string,
      productId: string,
      uoms: Array<{
        uomId: string;
        conversionFactor: string;
        salesAllowed?: boolean;
        purchaseAllowed?: boolean;
      }>
    ) =>
      request<ProductUomDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}/uoms`,
        'PUT',
        { uoms }
      ),
    replaceProductBarcodes: (
      tenantId: string,
      productId: string,
      barcodes: Array<{
        barcode: string;
        uomId?: string | null;
        barcodeType?: BarcodeType;
        isPrimary?: boolean;
      }>
    ) =>
      request<ProductBarcodeDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/products/${encodeURIComponent(productId)}/barcodes`,
        'PUT',
        { barcodes }
      ),

    listCustomers: (
      tenantId: string,
      query?: {
        search?: string;
        customerType?: CustomerType;
        outletType?: CustomerOutletType;
        territoryId?: string;
        routeId?: string;
        beatPlanId?: string;
        salesRepUserId?: string;
        organizationId?: string;
        branchId?: string;
        activeOnly?: boolean;
        includeArchived?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.customerType) qs.set('customerType', query.customerType);
      if (query?.outletType) qs.set('outletType', query.outletType);
      if (query?.territoryId) qs.set('territoryId', query.territoryId);
      if (query?.routeId) qs.set('routeId', query.routeId);
      if (query?.beatPlanId) qs.set('beatPlanId', query.beatPlanId);
      if (query?.salesRepUserId) qs.set('salesRepUserId', query.salesRepUserId);
      if (query?.organizationId) qs.set('organizationId', query.organizationId);
      if (query?.branchId) qs.set('branchId', query.branchId);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      if (query?.offset !== undefined) qs.set('offset', String(query.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ items: CustomerDto[]; total: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers${suffix}`
      );
    },
    getCustomer: (tenantId: string, customerId: string) =>
      request<CustomerDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}`
      ),
    createCustomer: (
      tenantId: string,
      body: {
        customerCode: string;
        name: string;
        customerType?: CustomerType;
        outletType?: CustomerOutletType | null;
        parentDistributorId?: string | null;
        contactPerson?: string;
        mobile?: string | null;
        email?: string | null;
        gstin?: string | null;
        pan?: string | null;
        creditLimit?: string;
        creditPeriodDays?: number;
        paymentTerms?: string;
        assignedPriceBookId?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
        billingAddress?: {
          label?: string;
          line1: string;
          line2?: string;
          city?: string;
          state?: string;
          stateCode?: string | null;
          postalCode?: string;
          country?: string;
          isDefault?: boolean;
        };
        shippingAddresses?: Array<{
          label?: string;
          line1: string;
          line2?: string;
          city?: string;
          state?: string;
          stateCode?: string | null;
          postalCode?: string;
          country?: string;
          isDefault?: boolean;
        }>;
      }
    ) =>
      request<CustomerDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers`,
        'POST',
        body
      ),
    updateCustomer: (
      tenantId: string,
      customerId: string,
      body: {
        version: number;
        customerCode?: string;
        name?: string;
        customerType?: CustomerType;
        outletType?: CustomerOutletType | null;
        parentDistributorId?: string | null;
        contactPerson?: string;
        mobile?: string | null;
        email?: string | null;
        gstin?: string | null;
        pan?: string | null;
        creditLimit?: string;
        creditPeriodDays?: number;
        paymentTerms?: string;
        assignedPriceBookId?: string | null;
        active?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<CustomerDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}`,
        'PATCH',
        body
      ),
    archiveCustomer: (tenantId: string, customerId: string) =>
      request<CustomerDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}/archive`,
        'POST',
        {}
      ),
    restoreCustomer: (tenantId: string, customerId: string) =>
      request<CustomerDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}/restore`,
        'POST',
        {}
      ),
    addCustomerAddress: (
      tenantId: string,
      customerId: string,
      body: {
        addressType: AddressType;
        label?: string;
        line1: string;
        line2?: string;
        city?: string;
        state?: string;
        stateCode?: string | null;
        postalCode?: string;
        country?: string;
        isDefault?: boolean;
      }
    ) =>
      request<CustomerAddressDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}/addresses`,
        'POST',
        body
      ),
    removeCustomerAddress: (tenantId: string, customerId: string, addrId: string) =>
      request<{ deleted: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/customers/${encodeURIComponent(customerId)}/addresses/${encodeURIComponent(addrId)}`,
        'DELETE'
      ),

    listSuppliers: (
      tenantId: string,
      query?: {
        search?: string;
        activeOnly?: boolean;
        includeArchived?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      if (query?.offset !== undefined) qs.set('offset', String(query.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ items: SupplierDto[]; total: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers${suffix}`
      );
    },
    getSupplier: (tenantId: string, supplierId: string) =>
      request<SupplierDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}`
      ),
    createSupplier: (
      tenantId: string,
      body: {
        supplierCode: string;
        name: string;
        contactPerson?: string;
        gstin?: string | null;
        pan?: string | null;
        phone?: string | null;
        email?: string | null;
        billingAddressJson?: Record<string, unknown>;
        shippingAddressJson?: Record<string, unknown>;
        paymentTerms?: string;
        creditPeriodDays?: number;
        bankAccountHolder?: string | null;
        bankName?: string | null;
        bankAccountNumber?: string | null;
        bankIfsc?: string | null;
        bankBranch?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<SupplierDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers`,
        'POST',
        body
      ),
    updateSupplier: (
      tenantId: string,
      supplierId: string,
      body: {
        version: number;
        supplierCode?: string;
        name?: string;
        contactPerson?: string;
        gstin?: string | null;
        pan?: string | null;
        phone?: string | null;
        email?: string | null;
        billingAddressJson?: Record<string, unknown>;
        shippingAddressJson?: Record<string, unknown>;
        paymentTerms?: string;
        creditPeriodDays?: number;
        bankAccountHolder?: string | null;
        bankName?: string | null;
        bankAccountNumber?: string | null;
        bankIfsc?: string | null;
        bankBranch?: string | null;
        active?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<SupplierDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}`,
        'PATCH',
        body
      ),
    archiveSupplier: (tenantId: string, supplierId: string) =>
      request<SupplierDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}/archive`,
        'POST',
        {}
      ),
    restoreSupplier: (tenantId: string, supplierId: string) =>
      request<SupplierDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}/restore`,
        'POST',
        {}
      ),
    upsertSuppliedProduct: (
      tenantId: string,
      supplierId: string,
      productId: string,
      body: {
        supplierSku?: string | null;
        lastQuotedPrice?: string | null;
        leadTimeDays?: number;
        isPreferred?: boolean;
      }
    ) =>
      request<SupplierProductDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}/products/${encodeURIComponent(productId)}`,
        'PUT',
        body
      ),
    removeSuppliedProduct: (tenantId: string, supplierId: string, productId: string) =>
      request<{ deleted: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/suppliers/${encodeURIComponent(supplierId)}/products/${encodeURIComponent(productId)}`,
        'DELETE'
      ),

    listPriceBooks: (
      tenantId: string,
      query?: { bookType?: PriceBookType; activeOnly?: boolean; includeArchived?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.bookType) qs.set('bookType', query.bookType);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      if (query?.includeArchived) qs.set('includeArchived', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<PriceBookDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books${suffix}`
      );
    },
    createPriceBook: (
      tenantId: string,
      body: {
        code: string;
        name: string;
        bookType?: PriceBookType;
        description?: string;
        currency?: string;
        organizationId?: string | null;
        branchId?: string | null;
        effectiveFrom?: string | null;
        effectiveTo?: string | null;
        priority?: number;
        isDefault?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<PriceBookDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books`,
        'POST',
        body
      ),
    updatePriceBook: (
      tenantId: string,
      pbId: string,
      body: {
        version: number;
        name?: string;
        description?: string;
        effectiveFrom?: string | null;
        effectiveTo?: string | null;
        priority?: number;
        isDefault?: boolean;
        active?: boolean;
      }
    ) =>
      request<PriceBookDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}`,
        'PATCH',
        body
      ),
    clonePriceBook: (tenantId: string, pbId: string, body: { code: string; name: string }) =>
      request<PriceBookDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/clone`,
        'POST',
        body
      ),
    archivePriceBook: (tenantId: string, pbId: string) =>
      request<PriceBookDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/archive`,
        'POST',
        {}
      ),
    listPriceEntries: (
      tenantId: string,
      pbId: string,
      query?: { productId?: string; activeOnly?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<PriceBookEntryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/entries${suffix}`
      );
    },
    createPriceEntry: (
      tenantId: string,
      pbId: string,
      body: {
        productId: string;
        uomId?: string | null;
        purchasePrice?: string;
        sellingPrice: string;
        mrp?: string;
        minSellingPrice?: string | null;
        wholesalePrice?: string | null;
        maxDiscountPercent?: string;
        taxInclusive?: boolean;
        effectiveFrom: string;
        effectiveTo?: string | null;
        reason?: string;
        tiers?: Array<{
          minQty: string;
          maxQty?: string | null;
          unitPrice: string;
          discountPercent?: string | null;
        }>;
      }
    ) =>
      request<PriceBookEntryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/entries`,
        'POST',
        body
      ),
    updatePriceEntry: (
      tenantId: string,
      pbId: string,
      entryId: string,
      body: {
        version: number;
        purchasePrice?: string;
        sellingPrice?: string;
        mrp?: string;
        minSellingPrice?: string | null;
        wholesalePrice?: string | null;
        maxDiscountPercent?: string;
        taxInclusive?: boolean;
        effectiveFrom?: string;
        effectiveTo?: string | null;
        active?: boolean;
        reason?: string;
      }
    ) =>
      request<PriceBookEntryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/entries/${encodeURIComponent(entryId)}`,
        'PATCH',
        body
      ),
    replaceEntryTiers: (
      tenantId: string,
      pbId: string,
      entryId: string,
      tiers: Array<{
        minQty: string;
        maxQty?: string | null;
        unitPrice: string;
        discountPercent?: string | null;
      }>
    ) =>
      request<PriceBookEntryDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/price-books/${encodeURIComponent(pbId)}/entries/${encodeURIComponent(entryId)}/tiers`,
        'PUT',
        { tiers }
      ),
    listPriceRevisions: (
      tenantId: string,
      query?: { productId?: string; priceBookId?: string; limit?: number }
    ) => {
      const qs = new URLSearchParams();
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.priceBookId) qs.set('priceBookId', query.priceBookId);
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<PriceRevisionHistoryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/pricing/revisions${suffix}`
      );
    },
    resolvePrice: (
      tenantId: string,
      body: {
        productId: string;
        customerId?: string | null;
        uomId?: string | null;
        quantity?: string;
        asOfDate?: string;
        organizationId?: string | null;
        branchId?: string | null;
        currency?: string;
        supplyType?: SupplyType;
        includeTaxBreakdown?: boolean;
      }
    ) =>
      request<ResolvedPriceDto>(
        `/tenants/${encodeURIComponent(tenantId)}/master-data/pricing/resolve`,
        'POST',
        body
      ),

    // M10.2 Enterprise Inventory Management
    getInventorySettings: (tenantId: string) =>
      request<InventorySettingsDto>(`/tenants/${encodeURIComponent(tenantId)}/inventory/settings`),
    updateInventorySettings: (
      tenantId: string,
      body: {
        defaultValuationMethod?: ValuationMethod;
        allowNegativeStock?: boolean;
        enforceFinancialYearOpening?: boolean;
        defaultReservationExpiryHours?: number;
        nearExpiryAlertDays?: number;
      }
    ) =>
      request<InventorySettingsDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/settings`,
        'PUT',
        body
      ),
    migrateInventoryValuation: (
      tenantId: string,
      body: { targetMethod: ValuationMethod; reason: string }
    ) =>
      request<{ settings: InventorySettingsDto; migratedBalances: number }>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/settings/migrate-valuation`,
        'POST',
        body
      ),
    getInventoryDashboard: (tenantId: string, warehouseId?: string) => {
      const qs = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
      return request<InventoryDashboardDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/dashboard${qs}`
      );
    },
    getInventoryReconciliation: (tenantId: string, warehouseId?: string) => {
      const qs = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
      return request<InventoryReconciliationRowDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/reconciliation${qs}`
      );
    },
    listWarehouseLocations: (
      tenantId: string,
      query?: { warehouseId?: string; locationType?: WarehouseLocationType; activeOnly?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.locationType) qs.set('locationType', query.locationType);
      if (query?.activeOnly) qs.set('activeOnly', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<WarehouseLocationDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/locations${suffix}`
      );
    },
    createWarehouseLocation: (
      tenantId: string,
      body: {
        warehouseId: string;
        code: string;
        name: string;
        zone?: string;
        rack?: string;
        bin?: string;
        locationType?: WarehouseLocationType;
        isDefault?: boolean;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<WarehouseLocationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/locations`,
        'POST',
        body
      ),
    updateWarehouseLocation: (
      tenantId: string,
      locationId: string,
      body: {
        name?: string;
        zone?: string;
        rack?: string;
        bin?: string;
        locationType?: WarehouseLocationType;
        isDefault?: boolean;
        active?: boolean;
        version?: number;
        customData?: Record<string, unknown>;
      }
    ) =>
      request<WarehouseLocationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/locations/${encodeURIComponent(locationId)}`,
        'PATCH',
        body
      ),
    salesDashboard: (tenantId: string, warehouseId: string) =>
      request<{
        items: Array<{
          kind: import('@sv/shared-types').SalesDocumentKind;
          states: Array<{ status: string; count: number }>;
        }>;
      }>(`/tenants/${tenantId}/sales/dashboard?warehouseId=${warehouseId}`),
    salesExposure: (tenantId: string, customerId: string, warehouseId: string) =>
      request<{ amount: string; basis: string; scope: string }>(
        `/tenants/${tenantId}/sales/customers/${customerId}/exposure?warehouseId=${warehouseId}`
      ),
    listSalesDocuments: (tenantId: string, query: Record<string, string | number | undefined>) =>
      request<{ items: import('@sv/shared-types').SalesDocumentSummary[]; hasMore: boolean }>(
        `/tenants/${tenantId}/sales/documents?${new URLSearchParams(
          Object.entries(query)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, String(v)])
        )}`
      ),
    getSalesDocument: (
      tenantId: string,
      kind: import('@sv/shared-types').SalesDocumentKind,
      id: string
    ) =>
      request<import('@sv/shared-types').SalesDocumentDetail>(
        `/tenants/${tenantId}/sales/documents/${kind}/${id}`
      ),
    salesCommand: (
      tenantId: string,
      path: string,
      input: unknown,
      method: 'POST' | 'PUT' | 'PATCH' = 'POST'
    ) => request<{ id: string }>(`/tenants/${tenantId}/sales/${path}`, method, input),
    quoteSale: (tenantId: string, input: unknown) =>
      request<SalesQuoteResponseDto>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/quote`,
        'POST',
        input
      ),
    getSalesRetailerFilters: (tenantId: string) =>
      request<SalesRetailerFilterOptionsDto>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/retailer-filters`
      ),
    listSalesTemplates: (
      tenantId: string,
      query?: {
        search?: string;
        status?: SalesTemplateStatus;
        customerId?: string;
        warehouseId?: string;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.search) qs.set('search', query.search);
      if (query?.status) qs.set('status', query.status);
      if (query?.customerId) qs.set('customerId', query.customerId);
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      if (query?.offset !== undefined) qs.set('offset', String(query.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ items: SalesOrderTemplateSummary[]; hasMore: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates${suffix}`
      );
    },
    getSalesTemplate: (tenantId: string, templateId: string) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}`
      ),
    createSalesTemplate: (
      tenantId: string,
      input: {
        name: string;
        description?: string;
        customerId?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        visibility?: SalesTemplateVisibility;
        lines: Array<{ productId: string; uomId: string; quantity: string; notes?: string }>;
      }
    ) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates`,
        'POST',
        input
      ),
    editSalesTemplate: (
      tenantId: string,
      templateId: string,
      input: {
        version: number;
        name: string;
        description?: string;
        customerId?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        visibility?: SalesTemplateVisibility;
        lines: Array<{ productId: string; uomId: string; quantity: string; notes?: string }>;
      }
    ) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}`,
        'PATCH',
        input
      ),
    cloneSalesTemplate: (
      tenantId: string,
      templateId: string,
      input: { name: string; visibility?: SalesTemplateVisibility }
    ) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}/clone`,
        'POST',
        input
      ),
    archiveSalesTemplate: (tenantId: string, templateId: string, version: number) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}/archive`,
        'POST',
        { version }
      ),
    restoreSalesTemplate: (tenantId: string, templateId: string, version: number) =>
      request<SalesOrderTemplateDetail>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}/restore`,
        'POST',
        { version }
      ),
    deleteSalesTemplate: (tenantId: string, templateId: string, version: number) =>
      request<{ deleted: boolean; id: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/templates/${encodeURIComponent(templateId)}`,
        'DELETE',
        { version }
      ),
    getSalesOrderImportTemplate: (tenantId: string, format: 'CSV' | 'XLSX' = 'XLSX') =>
      request<{ filename: string; mimeType: string; base64Content: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/orders/import-template?format=${format}`
      ),
    previewSalesOrderImport: (tenantId: string, input: SalesOrderImportPreviewRequest) =>
      request<SalesOrderImportPreviewResponse>(
        `/tenants/${encodeURIComponent(tenantId)}/sales/orders/import-preview`,
        'POST',
        input
      ),
    listPosRegisters: (tenantId: string, warehouseId: string) =>
      request<Array<{ id: string; name: string }>>(
        `/tenants/${tenantId}/sales/pos/registers?warehouseId=${warehouseId}`
      ),
    listPosSessions: (tenantId: string, warehouseId: string) =>
      request<import('@sv/shared-types').PosSession[]>(
        `/tenants/${tenantId}/sales/pos/sessions?warehouseId=${warehouseId}`
      ),
    getPosSession: (tenantId: string, id: string) =>
      request<import('@sv/shared-types').PosSession>(
        `/tenants/${tenantId}/sales/pos/sessions/${id}`
      ),
    listCreditAllocations: (tenantId: string, id: string) =>
      request<
        Array<{ id: string; invoice_id: string; amount: string; reversal_of: string | null }>
      >(`/tenants/${tenantId}/sales/credits/${id}/allocations`),
    listPurchaseDocuments: (
      tenantId: string,
      query: {
        kind: PurchaseDocumentKind;
        warehouseId: string;
        search?: string;
        status?: string;
        orderId?: string;
        needsInvoiceMatching?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const params = new URLSearchParams({ kind: query.kind, warehouseId: query.warehouseId });
      if (query.search) params.set('search', query.search);
      if (query.status) params.set('status', query.status);
      if (query.needsInvoiceMatching) params.set('needsInvoiceMatching', 'true');
      if (query.orderId) params.set('orderId', query.orderId);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.offset !== undefined) params.set('offset', String(query.offset));
      return request<{ items: PurchaseDocumentSummary[]; hasMore: boolean }>(
        `/tenants/${tenantId}/purchase/documents?${params}`
      );
    },
    getPurchaseDocument: (tenantId: string, kind: PurchaseDocumentKind, id: string) =>
      request<PurchaseDocumentDetail>(`/tenants/${tenantId}/purchase/documents/${kind}/${id}`),
    listPurchaseTemplates: (tenantId: string, query?: { search?: string; status?: 'ACTIVE' | 'ARCHIVED'; offset?: number; limit?: number }) => {
      const params = new URLSearchParams();
      if (query?.search) params.set('search', query.search);
      if (query?.status) params.set('status', query.status);
      if (query?.offset !== undefined) params.set('offset', String(query.offset));
      if (query?.limit !== undefined) params.set('limit', String(query.limit));
      const suffix = params.toString() ? `?${params}` : '';
      return request<{ items: PurchaseTemplateSummary[]; hasMore: boolean }>(`/tenants/${tenantId}/purchase/templates${suffix}`);
    },
    getPurchaseTemplate: (tenantId: string, id: string) =>
      request<PurchaseTemplateDetail>(`/tenants/${tenantId}/purchase/templates/${id}`),
    downloadPurchaseTemplateXlsx: (tenantId: string) =>
      request<{ filename: string; mimeType: string; base64Content: string }>(`/tenants/${tenantId}/purchase/templates/download/xlsx`),
    downloadPurchaseOrderImportTemplate: (tenantId: string, format: 'CSV' | 'XLSX' = 'XLSX') =>
      request<{ filename: string; mimeType: string; base64Content: string }>(
        `/tenants/${tenantId}/purchase/orders/import-template?format=${format}`
      ),
    previewPurchaseImport: (tenantId: string, input: { sourceFormat: 'CSV' | 'XLSX'; csvText?: string; xlsxBase64?: string }) =>
      request<{ headers: string[]; rows: Array<Record<string, string>>; sourceFormat: 'CSV' | 'XLSX' }>(`/tenants/${tenantId}/purchase/imports/preview`, 'POST', input),
    previewPurchaseOrderImport: (tenantId: string, input: PurchaseOrderImportPreviewRequest) =>
      request<PurchaseOrderImportPreviewResponse>(`/tenants/${tenantId}/purchase/orders/import-preview`, 'POST', input),
    listPurchaseSchemes: (
      tenantId: string,
      query?: {
        supplierId?: string;
        organizationId?: string;
        branchId?: string;
        productId?: string;
        status?: PurchaseSchemeApprovalStatus;
        lifecycleStatus?: PurchaseSchemeLifecycleStatus;
        search?: string;
        offset?: number;
        limit?: number;
      }
    ) => {
      const params = new URLSearchParams();
      if (query?.supplierId) params.set('supplierId', query.supplierId);
      if (query?.organizationId) params.set('organizationId', query.organizationId);
      if (query?.branchId) params.set('branchId', query.branchId);
      if (query?.productId) params.set('productId', query.productId);
      if (query?.status) params.set('status', query.status);
      if (query?.lifecycleStatus) params.set('lifecycleStatus', query.lifecycleStatus);
      if (query?.search) params.set('search', query.search);
      if (query?.offset !== undefined) params.set('offset', String(query.offset));
      if (query?.limit !== undefined) params.set('limit', String(query.limit));
      const suffix = params.toString() ? `?${params}` : '';
      return request<{ items: PurchaseSchemeDto[]; hasMore: boolean }>(`/tenants/${tenantId}/purchase/schemes${suffix}`);
    },
    getPurchaseScheme: (tenantId: string, schemeId: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}`),
    createPurchaseScheme: (
      tenantId: string,
      input: {
        organizationId: string;
        branchId?: string | null;
        supplierId: string;
        productId?: string | null;
        categoryId?: string | null;
        brandId?: string | null;
        uomId?: string | null;
        code: string;
        name: string;
        description?: string;
        schemeType: PurchaseSchemeType;
        commercialMode?: PurchaseSchemeCommercialMode;
        supplierAgreementRef?: string | null;
        confirmedByName?: string | null;
        startsOn: string;
        endsOn: string;
        minQuantity?: string;
        minValue?: string;
        discountPercent?: string;
        discountAmount?: string;
        perUnitDiscount?: string;
        promotionalUnitPrice?: string | null;
        slabs?: PurchaseSchemeSlabRule[];
        buyQuantity?: string | null;
        freeQuantity?: string | null;
        freeProductId?: string | null;
        freeUomId?: string | null;
        maximumBenefit?: string | null;
        budgetCap?: string | null;
        priority?: number;
        stackable?: boolean;
        exclusive?: boolean;
      }
    ) => request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes`, 'POST', input),
    updatePurchaseScheme: (
      tenantId: string,
      schemeId: string,
      input: {
        organizationId: string;
        branchId?: string | null;
        supplierId: string;
        productId?: string | null;
        categoryId?: string | null;
        brandId?: string | null;
        uomId?: string | null;
        code: string;
        name: string;
        description?: string;
        schemeType: PurchaseSchemeType;
        commercialMode?: PurchaseSchemeCommercialMode;
        supplierAgreementRef?: string | null;
        confirmedByName?: string | null;
        startsOn: string;
        endsOn: string;
        minQuantity?: string;
        minValue?: string;
        discountPercent?: string;
        discountAmount?: string;
        perUnitDiscount?: string;
        promotionalUnitPrice?: string | null;
        slabs?: PurchaseSchemeSlabRule[];
        buyQuantity?: string | null;
        freeQuantity?: string | null;
        freeProductId?: string | null;
        freeUomId?: string | null;
        maximumBenefit?: string | null;
        budgetCap?: string | null;
        priority?: number;
        stackable?: boolean;
        exclusive?: boolean;
        version: number;
        reason?: string;
      }
    ) => request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}`, 'PATCH', input),
    submitPurchaseScheme: (tenantId: string, schemeId: string, version: number, reason: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}/submit`, 'POST', { version, reason }),
    approvePurchaseScheme: (tenantId: string, schemeId: string, version: number, reason: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}/approve`, 'POST', { version, reason }),
    rejectPurchaseScheme: (tenantId: string, schemeId: string, version: number, reason: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}/reject`, 'POST', { version, reason }),
    activatePurchaseScheme: (tenantId: string, schemeId: string, version: number, reason: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}/activate`, 'POST', { version, reason }),
    deactivatePurchaseScheme: (tenantId: string, schemeId: string, version: number, reason: string) =>
      request<PurchaseSchemeDto>(`/tenants/${tenantId}/purchase/schemes/${schemeId}/deactivate`, 'POST', { version, reason }),
    discoverEligiblePurchaseSchemes: (
      tenantId: string,
      query: {
        organizationId: string;
        branchId?: string;
        supplierId: string;
        productId: string;
        uomId: string;
        quantity: string;
        unitPrice: string;
        documentDate: string;
      }
    ) => {
      const params = new URLSearchParams({
        organizationId: query.organizationId,
        supplierId: query.supplierId,
        productId: query.productId,
        uomId: query.uomId,
        quantity: query.quantity,
        unitPrice: query.unitPrice,
        documentDate: query.documentDate
      });
      if (query.branchId) params.set('branchId', query.branchId);
      return request<PurchaseSchemePreviewBenefitDto[]>(`/tenants/${tenantId}/purchase/schemes/eligible?${params}`);
    },
    previewPurchaseSchemeBenefit: (
      tenantId: string,
      input: {
        schemeId: string;
        organizationId: string;
        branchId?: string;
        supplierId: string;
        productId: string;
        uomId: string;
        quantity: string;
        unitPrice: string;
        documentDate: string;
      }
    ) => request<PurchaseSchemePreviewBenefitDto>(`/tenants/${tenantId}/purchase/schemes/preview`, 'POST', input),
    applyPurchaseOrderLineScheme: (
      tenantId: string,
      orderId: string,
      lineId: string,
      input: { schemeId: string; reason?: string }
    ) =>
      request<PurchaseAppliedSchemeDto>(
        `/tenants/${tenantId}/purchase/orders/${orderId}/lines/${lineId}/scheme`,
        'POST',
        input
      ),
    removePurchaseOrderLineScheme: (
      tenantId: string,
      orderId: string,
      lineId: string,
      input?: { schemeId?: string; reason?: string }
    ) =>
      request<{ removedCount: number }>(
        `/tenants/${tenantId}/purchase/orders/${orderId}/lines/${lineId}/scheme`,
        'DELETE',
        input ?? {}
      ),
    recalculatePurchaseOrderSchemes: (tenantId: string, orderId: string) =>
      request<{ recalculated: PurchaseAppliedSchemeDto[]; removedCount: number }>(
        `/tenants/${tenantId}/purchase/orders/${orderId}/recalculate-schemes`,
        'POST'
      ),
    listPurchaseOrderSchemeHistory: (tenantId: string, orderId: string) =>
      request<{ activeSchemes: PurchaseAppliedSchemeDto[]; history: PurchaseAppliedSchemeHistoryDto[] }>(
        `/tenants/${tenantId}/purchase/orders/${orderId}/schemes/history`
      ),
    createPurchaseTemplate: (tenantId: string, input: {
      name: string; description?: string; supplierId?: string | null; organizationId?: string | null;
      branchId?: string | null; warehouseId?: string | null; visibility?: 'PERSONAL' | 'SHARED';
      lines: Array<{ productId: string; uomId: string; quantity: string }>;
    }) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates`, 'POST', input),
    editPurchaseTemplate: (tenantId: string, id: string, input: {
      name: string; description?: string; supplierId?: string | null; organizationId?: string | null;
      branchId?: string | null; warehouseId?: string | null; visibility?: 'PERSONAL' | 'SHARED'; version: number;
      lines: Array<{ productId: string; uomId: string; quantity: string }>;
    }) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates/${id}`, 'PATCH', input),
    archivePurchaseTemplate: (tenantId: string, id: string, version: number) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates/${id}/archive`, 'POST', { version }),
    restorePurchaseTemplate: (tenantId: string, id: string, version: number) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates/${id}/restore`, 'POST', { version }),
    clonePurchaseTemplate: (tenantId: string, id: string, name: string) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates/${id}/clone`, 'POST', { name }),
    deletePurchaseTemplate: (tenantId: string, id: string, version: number) => request<{ id: string }>(`/tenants/${tenantId}/purchase/templates/${id}`, 'DELETE', { version }),
    quotePurchase: (tenantId: string, kind: 'ORDER' | 'INVOICE', input: PurchaseOrderData) =>
      request<{ currency: string; total: string; tax: string }>(
        `/tenants/${tenantId}/purchase/quotes/${kind}`,
        'POST',
        input
      ),
    createPurchaseOrder: (
      tenantId: string,
      input: PurchaseOrderData & { idempotencyKey: string }
    ) => request<{ id: string }>(`/tenants/${tenantId}/purchase/orders`, 'POST', input),
    editPurchaseOrder: (
      tenantId: string,
      id: string,
      input: PurchaseOrderData & { version: number }
    ) => request<{ id: string }>(`/tenants/${tenantId}/purchase/orders/${id}`, 'PATCH', input),
    transitionPurchaseOrder: (
      tenantId: string,
      id: string,
      action: string,
      input: { version: number; reason?: string }
    ) =>
      request<{ id: string }>(
        `/tenants/${tenantId}/purchase/orders/${id}/actions/${action}`,
        'POST',
        input
      ),
    postPurchaseReceipt: (tenantId: string, id: string, input: PurchaseReceiptRequest) =>
      request<{ id: string }>(`/tenants/${tenantId}/purchase/orders/${id}/receipts`, 'POST', input),
    postPurchaseInvoice: (tenantId: string, id: string, input: PurchaseInvoiceRequest) =>
      request<{ id: string }>(`/tenants/${tenantId}/purchase/orders/${id}/invoices`, 'POST', input),
    savePurchaseInvoiceDraft: (tenantId: string, id: string, input: PurchaseInvoiceRequest) =>
      request<{ id: string }>(
        `/tenants/${tenantId}/purchase/orders/${id}/invoice-drafts`,
        'POST',
        input
      ),
    postPurchaseInvoiceDraft: (tenantId: string, id: string, version: number) =>
      request<{ id: string }>(`/tenants/${tenantId}/purchase/invoice-drafts/${id}/post`, 'POST', {
        version
      }),
    cancelPurchaseInvoiceDraft: (tenantId: string, id: string, version: number, reason: string) =>
      request<{ id: string }>(`/tenants/${tenantId}/purchase/invoice-drafts/${id}/cancel`, 'POST', {
        version,
        reason
      }),
    postDirectPurchase: (
      tenantId: string,
      input: Omit<PurchaseOrderData, 'expectedDeliveryDate' | 'lines'> &
        PurchasePostingRequest & {
          lines: Array<PurchaseOrderData['lines'][number] & PurchaseStockTracking>;
        }
    ) => request<{ id: string }>(`/tenants/${tenantId}/purchase/direct`, 'POST', input),
    postPurchaseReturn: (tenantId: string, id: string, input: PurchaseReturnRequest) =>
      request<{ id: string }>(
        `/tenants/${tenantId}/purchase/receipts/${id}/returns`,
        'POST',
        input
      ),
    issueSupplierDebitNote: (tenantId: string, id: string, input: PurchasePostingRequest) =>
      request<{ id: string }>(
        `/tenants/${tenantId}/purchase/returns/${id}/debit-notes`,
        'POST',
        input
      ),
    reversePurchaseDocument: (
      tenantId: string,
      kind: Exclude<PurchaseDocumentKind, 'ORDER'>,
      id: string,
      input: { version: number; reason: string }
    ) =>
      request<{ id: string }>(
        `/tenants/${tenantId}/purchase/documents/${kind}/${id}/reversal`,
        'POST',
        input
      ),
    getPurchaseMatchPolicy: (tenantId: string, organizationId: string) =>
      request<{ matching: 'TWO_WAY' | 'THREE_WAY' }>(
        `/tenants/${tenantId}/purchase/organizations/${organizationId}/matching`
      ),
    setPurchaseMatchPolicy: (
      tenantId: string,
      organizationId: string,
      matching: 'TWO_WAY' | 'THREE_WAY'
    ) =>
      request<{ matching: 'TWO_WAY' | 'THREE_WAY' }>(
        `/tenants/${tenantId}/purchase/organizations/${organizationId}/matching`,
        'PUT',
        { matching }
      ),
    listInventoryBalances: (
      tenantId: string,
      query?: {
        warehouseId?: string;
        locationId?: string;
        productId?: string;
        search?: string;
        lowStockOnly?: boolean;
        limit?: number;
        offset?: number;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.locationId) qs.set('locationId', query.locationId);
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.search) qs.set('search', query.search);
      if (query?.lowStockOnly) qs.set('lowStockOnly', 'true');
      if (query?.limit !== undefined) qs.set('limit', String(query.limit));
      if (query?.offset !== undefined) qs.set('offset', String(query.offset));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ items: InventoryBalanceDto[]; total: number; cost_visible: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/balances${suffix}`
      );
    },
    getProductStockSummary: (tenantId: string, productId: string) =>
      request<{
        product_id: string;
        base_uom_id: string;
        base_uom_code: string;
        total_sellable_qty: string;
        total_reserved_qty: string;
        total_available_qty: string;
        total_damaged_qty: string;
        total_expired_qty: string;
        total_quarantined_qty: string;
        total_on_hand_qty: string;
        total_in_transit_qty: string;
        total_valuation: string | null;
        stock_status: StockAlertStatus;
        alternate_equivalents: Array<{
          uom_id: string;
          uom_code: string;
          converted_available_qty: string;
        }>;
        by_warehouse: InventoryBalanceDto[];
      }>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/balances/product/${encodeURIComponent(productId)}`
      ),
    recommendFefoBatches: (
      tenantId: string,
      warehouseId: string,
      productId: string,
      requiredQty: string
    ) =>
      request<
        Array<{
          batch_id: string | null;
          batch_number: string | null;
          location_id: string;
          location_code: string;
          expiry_date: string | null;
          available_qty: string;
          recommended_pick_qty: string;
        }>
      >(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/fefo-pick?warehouseId=${encodeURIComponent(warehouseId)}&productId=${encodeURIComponent(productId)}&requiredQty=${encodeURIComponent(requiredQty)}`
      ),
    listStockBatches: (
      tenantId: string,
      query?: {
        productId?: string;
        warehouseId?: string;
        nearExpiryDays?: number;
        expiredOnly?: boolean;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.nearExpiryDays !== undefined)
        qs.set('nearExpiryDays', String(query.nearExpiryDays));
      if (query?.expiredOnly) qs.set('expiredOnly', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<StockBatchDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/batches${suffix}`
      );
    },
    listStockSerials: (
      tenantId: string,
      query?: { productId?: string; warehouseId?: string; status?: string; search?: string }
    ) => {
      const qs = new URLSearchParams();
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.status) qs.set('status', query.status);
      if (query?.search) qs.set('search', query.search);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<StockSerialDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/serials${suffix}`
      );
    },
    getSerialHistory: (tenantId: string, serialId: string) =>
      request<StockSerialHistoryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/serials/${encodeURIComponent(serialId)}/history`
      ),
    listInventoryTransactions: (
      tenantId: string,
      query?: {
        warehouseId?: string;
        transactionType?: InventoryTransactionType;
        status?: InventoryTransactionStatus;
      }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.transactionType) qs.set('transactionType', query.transactionType);
      if (query?.status) qs.set('status', query.status);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<InventoryTransactionDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions${suffix}`
      );
    },
    getInventoryTransaction: (tenantId: string, txId: string) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}`
      ),
    createInventoryTransaction: (
      tenantId: string,
      body: {
        idempotencyKey: string;
        transactionType: InventoryTransactionType;
        subType?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId: string;
        financialYearId?: string | null;
        effectiveDate: string;
        referenceType?: string | null;
        referenceId?: string | null;
        referenceNumber?: string | null;
        reason?: string;
        remarks?: string;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
        postImmediately?: boolean;
        lines: Array<{
          productId: string;
          locationId?: string | null;
          batchId?: string | null;
          batchNumber?: string | null;
          manufacturingDate?: string | null;
          expiryDate?: string | null;
          inputUomId: string;
          inputQuantity: string;
          direction?: 1 | -1;
          targetBucket?: StockBucket;
          unitCost?: string;
          serialNumbers?: string[];
          reservationId?: string | null;
          notes?: string;
        }>;
      }
    ) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions`,
        'POST',
        body
      ),
    submitInventoryTransaction: (tenantId: string, txId: string) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}/submit`,
        'POST',
        {}
      ),
    approveInventoryTransaction: (tenantId: string, txId: string) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}/approve`,
        'POST',
        {}
      ),
    postInventoryTransaction: (tenantId: string, txId: string) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}/post`,
        'POST',
        {}
      ),
    reverseInventoryTransaction: (tenantId: string, txId: string, reason: string) =>
      request<{ original: InventoryTransactionDto; reversal: InventoryTransactionDto }>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}/reverse`,
        'POST',
        { reason }
      ),
    cancelInventoryTransaction: (tenantId: string, txId: string) =>
      request<InventoryTransactionDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transactions/${encodeURIComponent(txId)}/cancel`,
        'POST',
        {}
      ),
    listStockLedger: (
      tenantId: string,
      query?: { warehouseId?: string; productId?: string; batchId?: string; transactionId?: string }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.batchId) qs.set('batchId', query.batchId);
      if (query?.transactionId) qs.set('transactionId', query.transactionId);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<StockLedgerDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/ledger${suffix}`
      );
    },
    listInventoryCostLayers: (
      tenantId: string,
      query?: { warehouseId?: string; productId?: string; openOnly?: boolean }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.openOnly) qs.set('openOnly', 'true');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<InventoryCostLayerDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/cost-layers${suffix}`
      );
    },
    listInventoryValuationHistory: (
      tenantId: string,
      query?: { warehouseId?: string; productId?: string }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.productId) qs.set('productId', query.productId);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<InventoryValuationHistoryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/valuation-history${suffix}`
      );
    },
    listStockReservations: (
      tenantId: string,
      query?: { warehouseId?: string; productId?: string; status?: string }
    ) => {
      const qs = new URLSearchParams();
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      if (query?.productId) qs.set('productId', query.productId);
      if (query?.status) qs.set('status', query.status);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<StockReservationDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/reservations${suffix}`
      );
    },
    createStockReservation: (
      tenantId: string,
      body: {
        warehouseId: string;
        locationId?: string | null;
        productId: string;
        batchId?: string | null;
        serialId?: string | null;
        inputUomId?: string | null;
        quantity: string;
        referenceType: string;
        referenceId?: string | null;
        referenceNumber?: string | null;
        expiresInHours?: number;
      }
    ) =>
      request<StockReservationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/reservations`,
        'POST',
        body
      ),
    releaseStockReservation: (tenantId: string, resId: string) =>
      request<StockReservationDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/reservations/${encodeURIComponent(resId)}/release`,
        'POST',
        {}
      ),
    expireStaleReservations: (tenantId: string) =>
      request<{ expiredCount: number; releasedIds: string[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/reservations/expire-stale`,
        'POST',
        {}
      ),
    listStockTransfers: (
      tenantId: string,
      query?: { status?: StockTransferStatus; warehouseId?: string }
    ) => {
      const qs = new URLSearchParams();
      if (query?.status) qs.set('status', query.status);
      if (query?.warehouseId) qs.set('warehouseId', query.warehouseId);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<StockTransferDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers${suffix}`
      );
    },
    getStockTransfer: (tenantId: string, transferId: string) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}`
      ),
    createStockTransfer: (
      tenantId: string,
      body: {
        idempotencyKey: string;
        sourceWarehouseId: string;
        destWarehouseId: string;
        notes?: string;
        recordTypeId?: string | null;
        customData?: Record<string, unknown>;
        lines: Array<{
          productId: string;
          sourceLocationId?: string | null;
          destLocationId?: string | null;
          batchId?: string | null;
          inputUomId: string;
          quantity: string;
          serialNumbers?: string[];
        }>;
      }
    ) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers`,
        'POST',
        body
      ),
    approveStockTransfer: (tenantId: string, transferId: string) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}/approve`,
        'POST',
        {}
      ),
    dispatchStockTransfer: (tenantId: string, transferId: string, effectiveDate?: string) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}/dispatch`,
        'POST',
        effectiveDate ? { effectiveDate } : {}
      ),
    receiveStockTransfer: (
      tenantId: string,
      transferId: string,
      body: {
        receiptKey?: string;
        effectiveDate?: string;
        notes?: string;
        lines: Array<{
          lineId: string;
          receiveQty: string;
          shortageQty?: string;
          damagedQty?: string;
          destLocationId?: string | null;
          serialNumbers?: string[];
          damagedSerialNumbers?: string[];
        }>;
      }
    ) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}/receive`,
        'POST',
        body
      ),
    cancelStockTransfer: (tenantId: string, transferId: string) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}/cancel`,
        'POST',
        {}
      ),
    reverseStockTransfer: (tenantId: string, transferId: string, reason: string) =>
      request<StockTransferDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/transfers/${encodeURIComponent(transferId)}/reverse`,
        'POST',
        { reason }
      ),
    listPhysicalCounts: (tenantId: string, warehouseId?: string) => {
      const qs = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
      return request<PhysicalStockCountDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts${qs}`
      );
    },
    getPhysicalCount: (tenantId: string, countId: string) =>
      request<PhysicalStockCountDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts/${encodeURIComponent(countId)}`
      ),
    createPhysicalCount: (
      tenantId: string,
      body: {
        warehouseId: string;
        locationId?: string | null;
        productIds?: string[];
        notes?: string;
      }
    ) =>
      request<PhysicalStockCountDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts`,
        'POST',
        body
      ),
    recordPhysicalCountLines: (
      tenantId: string,
      countId: string,
      lines: Array<{
        lineId: string;
        countedQty: string;
        recountRequired?: boolean;
        notes?: string;
      }>
    ) =>
      request<PhysicalStockCountDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts/${encodeURIComponent(countId)}/record`,
        'POST',
        { lines }
      ),
    approvePhysicalCount: (tenantId: string, countId: string) =>
      request<PhysicalStockCountDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts/${encodeURIComponent(countId)}/approve`,
        'POST',
        {}
      ),
    postPhysicalCountAdjustment: (tenantId: string, countId: string) =>
      request<PhysicalStockCountDto>(
        `/tenants/${encodeURIComponent(tenantId)}/inventory/counts/${encodeURIComponent(countId)}/post`,
        'POST',
        {}
      ),
    initializeAccounting: (tenantId: string, organizationId: string) =>
      request<{
        book: { id: string; name: string; base_currency: string; organization_id: string };
        accounts: Array<Record<string, unknown>>;
        periods: Array<Record<string, unknown>>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/accounting/initialize`, 'POST', {
        organizationId
      }),
    listAccountingAccounts: (tenantId: string, bookId: string) =>
      request<
        Array<{
          id: string;
          code: string;
          name: string;
          classification: string;
          normal_balance: string;
          control_type: string | null;
        }>
      >(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/accounts?bookId=${encodeURIComponent(bookId)}`
      ),
    listAccountingJournals: (tenantId: string, bookId: string) =>
      request<
        Array<{
          id: string;
          journal_number: string;
          entry_date: string;
          status: string;
          narration: string;
          total_debit: string;
          total_credit: string;
        }>
      >(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/journals?bookId=${encodeURIComponent(bookId)}`
      ),
    accountingTrialBalance: (tenantId: string, bookId: string, periodId?: string) =>
      request<
        Array<{
          id: string;
          code: string;
          name: string;
          classification: string;
          debit: string;
          credit: string;
          balance: string;
        }>
      >(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/trial-balance?bookId=${encodeURIComponent(bookId)}${periodId ? `&periodId=${encodeURIComponent(periodId)}` : ''}`
      ),
    processAccountingEvents: (tenantId: string, limit = 100) =>
      request<{
        processed: number;
        results: Array<{ sourceEventId: string; status: string; journalId?: string }>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/accounting/events/process`, 'POST', { limit }),
    accountingProfitAndLoss: (tenantId: string, bookId: string, periodId?: string) =>
      request<Array<Record<string, string>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/profit-and-loss?bookId=${encodeURIComponent(bookId)}${periodId ? `&periodId=${encodeURIComponent(periodId)}` : ''}`
      ),
    accountingBalanceSheet: (tenantId: string, bookId: string, periodId?: string) =>
      request<Array<Record<string, string>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/balance-sheet?bookId=${encodeURIComponent(bookId)}${periodId ? `&periodId=${encodeURIComponent(periodId)}` : ''}`
      ),
    accountingCustomerLedger: (tenantId: string, bookId: string, partyId: string) =>
      request<Array<Record<string, string>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/ledgers/customer?bookId=${encodeURIComponent(bookId)}&partyId=${encodeURIComponent(partyId)}`
      ),
    accountingSupplierLedger: (tenantId: string, bookId: string, partyId: string) =>
      request<Array<Record<string, string>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/ledgers/supplier?bookId=${encodeURIComponent(bookId)}&partyId=${encodeURIComponent(partyId)}`
      ),
    accountingBankAccounts: (tenantId: string, bookId: string) =>
      request<Array<Record<string, string>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks?bookId=${encodeURIComponent(bookId)}`
      ),
    createAccountingBankAccount: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks`,
        'POST',
        body
      ),
    listAccountingVouchers: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/vouchers?bookId=${encodeURIComponent(bookId)}`
      ),
    getAccountingVoucher: (tenantId: string, voucherId: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/vouchers/${encodeURIComponent(voucherId)}`
      ),
    createAccountingVoucher: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/vouchers`,
        'POST',
        body
      ),
    approveAccountingVoucher: (tenantId: string, voucherId: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/vouchers/${encodeURIComponent(voucherId)}/approve`,
        'POST',
        {}
      ),
    postAccountingVoucher: (tenantId: string, voucherId: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/vouchers/${encodeURIComponent(voucherId)}/post`,
        'POST',
        {}
      ),
    listAccountingOpenItems: (
      tenantId: string,
      bookId: string,
      partyType?: 'CUSTOMER' | 'SUPPLIER'
    ) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/open-items?bookId=${encodeURIComponent(bookId)}${partyType ? `&partyType=${partyType}` : ''}`
      ),
    listAccountingAllocations: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/allocations?bookId=${encodeURIComponent(bookId)}`
      ),
    createAccountingAllocation: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/allocations`,
        'POST',
        body
      ),
    reverseAccountingAllocation: (tenantId: string, allocationId: string, reason: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/allocations/${encodeURIComponent(allocationId)}/reverse`,
        'POST',
        { reason }
      ),
    listAccountingPeriods: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/periods?bookId=${encodeURIComponent(bookId)}`
      ),
    accountingPeriodAction: (tenantId: string, periodId: string, action: string, reason: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/periods/${encodeURIComponent(periodId)}/actions`,
        'POST',
        { action, reason }
      ),
    listAccountingEvents: (tenantId: string, organizationId?: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/events${organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : ''}`
      ),
    listAccountingBankTransactions: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks/transactions?bookId=${encodeURIComponent(bookId)}`
      ),
    importAccountingBankStatement: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks/import`,
        'POST',
        body
      ),
    reconcileAccountingBank: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks/reconcile`,
        'POST',
        body
      ),
    listAccountingBankReconciliations: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks/reconciliations?bookId=${encodeURIComponent(bookId)}`
      ),
    reverseAccountingBankReconciliation: (
      tenantId: string,
      reconciliationId: string,
      reason: string
    ) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/banks/reconciliations/${encodeURIComponent(reconciliationId)}/reverse`,
        'POST',
        { reason }
      ),
    accountingCashBook: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/cash-book?bookId=${encodeURIComponent(bookId)}`
      ),
    accountingBankBook: (tenantId: string, bookId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/bank-book?bookId=${encodeURIComponent(bookId)}`
      ),
    accountingAging: (
      tenantId: string,
      bookId: string,
      partyType: 'CUSTOMER' | 'SUPPLIER',
      asOf?: string
    ) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/accounting/reports/aging?bookId=${encodeURIComponent(bookId)}&partyType=${partyType}${asOf ? `&asOf=${encodeURIComponent(asOf)}` : ''}`
      )
    ,
    distributionDashboard: (tenantId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/dashboard`),
    distributionReport: (tenantId: string, kind: string, from: string, to: string, offset = 0, limit = 50) =>
      request<{ kind: string; rows: Array<Record<string, unknown>>; hasMore: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/reports?kind=${encodeURIComponent(kind)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&offset=${offset}&limit=${limit}`),
    listDistributionTargets: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/targets`),
    distributionTargetDetail: (tenantId: string, targetId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/targets/${encodeURIComponent(targetId)}`),
    createDistributionTarget: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/targets`, 'POST', body),
    transitionDistributionTarget: (tenantId: string, targetId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/targets/${encodeURIComponent(targetId)}/action`, 'POST', body),
    listDistributionStockPolicies: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/stock-policies`),
    createDistributionStockPolicy: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/stock-policies`, 'POST', body),
    distributionStockPolicyDetail: (tenantId: string, policyId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/stock-policies/${encodeURIComponent(policyId)}`),
    suggestDistributionStock: (tenantId: string, policyId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/stock-policies/${encodeURIComponent(policyId)}/suggest`, 'POST'),
    listDistributionReplenishments: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/replenishments`),
    transitionDistributionReplenishment: (tenantId: string, suggestionId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/replenishments/${encodeURIComponent(suggestionId)}/action`, 'POST', body),
    listDistributionHierarchyLevels: (tenantId: string, organizationId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/levels?organizationId=${encodeURIComponent(organizationId)}`),
    createDistributionHierarchyLevel: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/levels`, 'POST', body),
    listDistributionHierarchyNodes: (tenantId: string, organizationId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes?organizationId=${encodeURIComponent(organizationId)}`),
    createDistributionHierarchyNode: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes`, 'POST', body),
    listDistributionHierarchyAssignments: (tenantId: string, nodeId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes/${encodeURIComponent(nodeId)}/assignments`),
    assignDistributionHierarchyNode: (tenantId: string, nodeId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes/${encodeURIComponent(nodeId)}/assignments`, 'POST', body),
    setDistributionHierarchyStatus: (tenantId: string, nodeId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes/${encodeURIComponent(nodeId)}/status`, 'POST', body),
    authorizeDistributionHierarchyProduct: (tenantId: string, nodeId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/hierarchy/nodes/${encodeURIComponent(nodeId)}/products`, 'POST', body),
    listDistributionSalesForceAssignments: (tenantId: string, territoryId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/sales-force/assignments?territoryId=${encodeURIComponent(territoryId)}`),
    assignDistributionSalesForce: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/sales-force/assignments`, 'POST', body),
    listDistributionBeatPlans: (tenantId: string, from: string, to: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/beat-plans?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    createDistributionBeatPlan: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/beat-plans`, 'POST', body),
    listDistributionOutletVisits: (tenantId: string, planId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/beat-plans/${encodeURIComponent(planId)}/visits`),
    transitionDistributionOutletVisit: (tenantId: string, visitId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/outlet-visits/${encodeURIComponent(visitId)}/transition`, 'POST', body),
    reviewDistributionOutletVisit: (tenantId: string, visitId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/outlet-visits/${encodeURIComponent(visitId)}/review`, 'POST', body),
    listDistributionSchemes: (tenantId: string, organizationId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/schemes?organizationId=${encodeURIComponent(organizationId)}`),
    createDistributionScheme: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/schemes`, 'POST', body),
    transitionDistributionScheme: (tenantId: string, schemeId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/schemes/${encodeURIComponent(schemeId)}/transition`, 'POST', body),
    listDistributionClaims: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claims`),
    createDistributionClaim: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claims`, 'POST', body),
    distributionClaimDetail: (tenantId: string, claimId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claims/${encodeURIComponent(claimId)}`),
    transitionDistributionClaim: (tenantId: string, claimId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claims/${encodeURIComponent(claimId)}/transition`, 'POST', body),
    createDistributionClaimSettlement: (tenantId: string, claimId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claims/${encodeURIComponent(claimId)}/settlements`, 'POST', body),
    transitionDistributionClaimSettlement: (tenantId: string, settlementId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/claim-settlements/${encodeURIComponent(settlementId)}/transition`, 'POST', body),
    listDistributionTerritories: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/territories`),
    createDistributionTerritory: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/territories`, 'POST', body),
    listDistributionRoutes: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/routes`),
    createDistributionRoute: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/routes`, 'POST', body),
    listDistributionStops: (tenantId: string, routeId?: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/route-stops${routeId ? `?routeId=${encodeURIComponent(routeId)}` : ''}`),
    addDistributionStop: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/route-stops`, 'POST', body),
    listDistributionOrders: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/orders`),
    createDistributionOrder: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/orders`, 'POST', body),
    previewDistributionOrder: (tenantId: string, body: Record<string, unknown>) =>
      request<{ total: string; subtotal: string; discountTotal: string; taxTotal: string; appliedSchemes: Array<{ code: string; name: string; monetaryBenefit: string; freeQuantity: string }> }>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/orders/preview`, 'POST', body),
    transitionDistributionOrder: (tenantId: string, orderId: string, action: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/orders/${encodeURIComponent(orderId)}/${encodeURIComponent(action)}`, 'POST'),
    returnDistributionOrder: (tenantId: string, orderId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/orders/${encodeURIComponent(orderId)}/return`, 'POST', body),
    completeDistributionReturn: (tenantId: string, orderId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/orders/${encodeURIComponent(orderId)}/return/complete`, 'POST'),
    listDistributionCollections: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/collections`),
    createDistributionCollection: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/distribution/collections`, 'POST', body),
    reverseDistributionCollection: (tenantId: string, collectionId: string, reason: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/collections/${encodeURIComponent(collectionId)}/reverse`,
        'POST',
        { reason }
      ),
    approveDistributionCollection: (tenantId: string, collectionId: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/collections/${encodeURIComponent(collectionId)}/approve`,
        'POST'
      ),
    postDistributionCollection: (tenantId: string, collectionId: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/collections/${encodeURIComponent(collectionId)}/post`,
        'POST'
      ),
    allocateDistributionCollection: (
      tenantId: string,
      collectionId: string,
      body: { invoiceId: string; amount: string }
    ) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/distribution/collections/${encodeURIComponent(collectionId)}/allocate`,
        'POST',
        body
      ),
    getM11Wizard: (tenantId: string, organizationId?: string) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/wizard${organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : ''}`
      ),
    updateM11Wizard: (
      tenantId: string,
      body: { businessType?: string; currentStepKey?: string; skipStepKey?: string }
    ) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/wizard`,
        'PATCH',
        body
      ),
    getM11SmartTemplate: (tenantId: string, entity: string, format: 'CSV' | 'XLSX' = 'CSV', filled = true) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/templates/${encodeURIComponent(entity)}?format=${format}&filled=${filled}`
      ),
    previewM11SmartImport: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/preview`,
        'POST',
        body
      ),
    resolveM11Dependencies: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/resolve-dependencies`,
        'POST',
        body
      ),
    executeM11SmartImport: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/execute`,
        'POST',
        body
      ),
    listM11ImportHistory: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/history`
      ),
    getM11ImportJob: (tenantId: string, jobId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/m11/smart-import/history/${encodeURIComponent(jobId)}`),
    getM11Tours: (tenantId: string) =>
      request<Array<Record<string, unknown>>>(`/tenants/${encodeURIComponent(tenantId)}/m11/tours`),
    getM11Help: (tenantId: string, q?: string) =>
      request<Array<Record<string, unknown>>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/help${q ? `?q=${encodeURIComponent(q)}` : ''}`
      ),
    getM11Practice: (tenantId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/m11/practice`),
    resetM11Practice: (tenantId: string) =>
      request<Record<string, unknown>>(`/tenants/${encodeURIComponent(tenantId)}/m11/practice/reset`, 'POST'),
    recordM11PracticeExercise: (tenantId: string, body: { exerciseKey: string; samplePayload?: Record<string, unknown> }) =>
      request<Record<string, unknown>>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/practice/exercise`,
        'POST',
        body
      ),
    askVyaparAi: (
      tenantId: string,
      body: {
        question: string;
        language?: 'en' | 'hi' | 'hinglish';
        routeContext?: string;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        conversationId?: string | null;
        pageContext?: import('@sv/shared-types').VyaparAiPageContextDto | null;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiStructuredAnswer>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/ask`,
        'POST',
        body
      ),
    searchAiSystemKnowledge: (tenantId: string, q?: string, route?: string) => {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (route) params.set('route', route);
      const qs = params.toString();
      return request<{
        version: string;
        entries: import('@sv/shared-types').VyaparAiSystemKnowledgeEntryDto[];
      }>(`/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/system-knowledge${qs ? `?${qs}` : ''}`);
    },
    diagnoseAiIssue: (
      tenantId: string,
      body: {
        symptom: string;
        errorCode?: string | null;
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        language?: 'en' | 'hi' | 'hinglish';
        pageContext?: import('@sv/shared-types').VyaparAiPageContextDto | null;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiDiagnosisResultDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/diagnose`,
        'POST',
        body
      ),
    getAiRecommendations: (tenantId: string, organizationId?: string | null, warehouseId?: string | null) => {
      const params = new URLSearchParams();
      if (organizationId) params.set('organizationId', organizationId);
      if (warehouseId) params.set('warehouseId', warehouseId);
      const qs = params.toString();
      return request<{ recommendations: import('@sv/shared-types').VyaparAiRecommendationDto[] }>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/recommendations${qs ? `?${qs}` : ''}`
      );
    },
    listAiKnowledgeDocuments: (tenantId: string, includeArchived = false) =>
      request<import('@sv/shared-types').VyaparAiKnowledgeDocumentDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/knowledge${includeArchived ? '?includeArchived=true' : ''}`
      ),
    upsertAiKnowledgeDocument: (
      tenantId: string,
      body: {
        title: string;
        category: import('@sv/shared-types').VyaparAiKnowledgeCategory;
        sourceFormat: import('@sv/shared-types').VyaparAiKnowledgeSourceFormat;
        textContent?: string;
        fileBase64?: string;
        summary?: string;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiKnowledgeDocumentDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/knowledge`,
        'POST',
        body
      ),
    deleteAiKnowledgeDocument: (tenantId: string, docId: string) =>
      request<{ deleted: true; id: string }>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/knowledge/${encodeURIComponent(docId)}`,
        'DELETE'
      ),
    submitAiFeedback: (tenantId: string, body: import('@sv/shared-types').VyaparAiFeedbackInput) =>
      request<{ recorded: true; rating: 'HELPFUL' | 'NOT_HELPFUL' }>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/feedback`,
        'POST',
        body
      ),
    listAiToolRegistry: (tenantId: string) =>
      request<{
        mcpTransportImplemented: false;
        mcpGovernanceNote: string;
        tools: import('@sv/shared-types').VyaparAiToolRegistryEntryDto[];
      }>(`/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/tools`),
    getAiProviderStatus: (tenantId: string) =>
      request<import('@sv/shared-types').VyaparAiProviderStatusDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/provider-status`
      ),
    listAiConversations: (tenantId: string) =>
      request<import('@sv/shared-types').VyaparAiConversationSummaryDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/conversations`
      ),
    getAiConversationMessages: (tenantId: string, conversationId: string) =>
      request<import('@sv/shared-types').VyaparAiConversationMessageDto[]>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/conversations/${encodeURIComponent(conversationId)}`
      ),
    deleteAiConversation: (tenantId: string, conversationId: string) =>
      request<{ deleted: boolean }>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/conversations/${encodeURIComponent(conversationId)}`,
        'DELETE'
      ),
    listAiActionCapabilities: (tenantId: string) =>
      request<{
        actionAgentEnabled: boolean;
        multiStepWorkflowEnabled: boolean;
        capabilities: import('@sv/shared-types').VyaparAiActionCapabilityDto[];
        deferredCapabilities: Array<{ capability: string; category: string; status: string; reason: string }>;
      }>(`/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/actions/capabilities`),
    previewAiAction: (
      tenantId: string,
      body: {
        actionId: string;
        rawInput: Record<string, unknown>;
        language?: 'en' | 'hi' | 'hinglish';
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        conversationId?: string | null;
        idempotencyKey?: string;
      }
    ) =>
      request<{
        plan: import('@sv/shared-types').VyaparAiActionPlanDto;
        clarificationPrompt?: string;
        clarificationOptions?: string[];
        missingFields?: string[];
      }>(`/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/actions/preview`, 'POST', body),
    confirmAiAction: (
      tenantId: string,
      planId: string,
      body: {
        confirmationToken: string;
        payloadHash: string;
        language?: 'en' | 'hi' | 'hinglish';
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiActionPlanDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/actions/${encodeURIComponent(planId)}/confirm`,
        'POST',
        body
      ),
    cancelAiAction: (tenantId: string, planId: string) =>
      request<import('@sv/shared-types').VyaparAiActionPlanDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/actions/${encodeURIComponent(planId)}/cancel`,
        'POST',
        {}
      ),
    previewAiWorkflow: (
      tenantId: string,
      body: {
        title: string;
        goalSummary: string;
        steps: Array<{
          actionId: string;
          title?: string;
          rawInput: Record<string, unknown>;
          dependsOnStepNumbers?: number[];
          inputBindings?: Record<string, { fromStepNumber: number; field: string }>;
        }>;
        language?: 'en' | 'hi' | 'hinglish';
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
        conversationId?: string | null;
        idempotencyKey?: string;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiWorkflowPlanDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/workflows/preview`,
        'POST',
        body
      ),
    confirmAiWorkflow: (
      tenantId: string,
      workflowId: string,
      body: {
        confirmationToken: string;
        payloadHash: string;
        language?: 'en' | 'hi' | 'hinglish';
        organizationId?: string | null;
        branchId?: string | null;
        warehouseId?: string | null;
      }
    ) =>
      request<import('@sv/shared-types').VyaparAiWorkflowPlanDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/workflows/${encodeURIComponent(workflowId)}/confirm`,
        'POST',
        body
      ),
    cancelAiWorkflow: (tenantId: string, workflowId: string) =>
      request<import('@sv/shared-types').VyaparAiWorkflowPlanDto>(
        `/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/workflows/${encodeURIComponent(workflowId)}/cancel`,
        'POST',
        {}
      ),
    listAiActionHistory: (tenantId: string, limit = 50) =>
      request<{
        actions: import('@sv/shared-types').VyaparAiActionPlanDto[];
        workflows: import('@sv/shared-types').VyaparAiWorkflowPlanDto[];
        audits: import('@sv/shared-types').VyaparAiActionAuditDto[];
      }>(`/tenants/${encodeURIComponent(tenantId)}/m11/vyapar-ai/actions/history?limit=${limit}`),
    getPlatformTenantAiConfig: (tenantId: string) =>
      request<Record<string, unknown>>(`/platform/tenants/${encodeURIComponent(tenantId)}/ai-config`),
    updatePlatformTenantAiConfig: (tenantId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/platform/tenants/${encodeURIComponent(tenantId)}/ai-config`, 'PATCH', body)
  };
}
