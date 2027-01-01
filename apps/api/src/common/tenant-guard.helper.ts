import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import {
  canTenantAdmin,
  evaluateEntitlementAccess,
  type EntitlementAccessDecision,
  type SubscriptionStatus
} from '@sv/authorization';
import type {
  AuthenticatedIdentity,
  ClientChannel,
  TenantMfaPolicy,
  TenantRole
} from '@sv/shared-types';
import type { Request } from 'express';
import type { PoolClient } from 'pg';

export interface VerifiedTenantContext {
  tenantId: string;
  userId: string;
  role: TenantRole;
  grants: string[];
  effectivePermissions: string[];
  licenseStatus: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';
  subscriptionStatus: SubscriptionStatus;
  licenseTypeId: string;
  licenseTypeCode: string;
  isReadOnly: boolean;
  allowedModules: string[];
  allowedOrganizations: string[];
  allowedBranches: string[];
  allowedWarehouses: string[];
  executionPrincipal?: 'HUMAN_SESSION' | 'WORKER_DELEGATED';
  tenantMfaPolicy?: TenantMfaPolicy;
  effectiveMfaRequired?: boolean;
  personalMfaEnrolled?: boolean;
  personalMfaPreference?: boolean;
}

export interface ScopeEnforcementOptions {
  channel?: ClientChannel;
  declaredChannel?: string;
  targetOrganizationId?: string | null;
  targetBranchId?: string | null;
  targetWarehouseId?: string | null;
  targetField?: { objectName: string; fieldName: string; mode: 'READ' | 'EDIT' } | null;
}

/**
 * Explicit server-defined access policy union.
 * Omits ALL fallback/default values: every protected tenant endpoint MUST declare
 * its explicit policy category, requiredPermission, write flag, and (for commercial routes)
 * featureCode and moduleCode.
 */
export type TenantEndpointPolicy =
  | ({
      category: 'CORE_TENANT';
      requiredPermission: string;
      write: boolean;
      admin: false;
      nonInteractiveWorker?: boolean;
      eventCreatedAt?: string | null;
      allowAal1ForMfaStatus?: boolean;
    } & ScopeEnforcementOptions)
  | ({
      category: 'CORE_ADMIN';
      requiredPermission: string;
      write: boolean;
      admin: true;
    } & ScopeEnforcementOptions)
  | ({
      category: 'COMMERCIAL_MODULE';
      requiredPermission: string;
      featureCode: string;
      moduleCode: string;
      requireModuleImplemented: boolean;
      write: boolean;
      admin: boolean;
    } & ScopeEnforcementOptions)
  | {
      category: 'SUBSCRIPTION_RECOVERY';
      requiredPermission: 'admin.subscription';
      write: true;
      admin: true;
      declaredChannel?: string;
    };

const VALID_CHANNELS = new Set<string>(['WEB', 'API', 'DESKTOP', 'MOBILE']);

export function resolveEffectiveTenantMfaPolicy(input: {
  systemMfaPolicy?: TenantMfaPolicy | null;
  systemMfaRequiredForAll?: boolean | null;
  systemUpdatedAt?: string | null;
  platformMfaPolicy?: TenantMfaPolicy | null;
  platformMfaRequiredForAll?: boolean | null;
  platformUpdatedAt?: string | null;
}): TenantMfaPolicy {
  const sysMs = input.systemUpdatedAt ? Date.parse(input.systemUpdatedAt) : NaN;
  const platMs = input.platformUpdatedAt ? Date.parse(input.platformUpdatedAt) : NaN;
  const platformIsAuthoritative =
    Boolean(input.platformMfaPolicy) &&
    Number.isFinite(platMs) &&
    (!Number.isFinite(sysMs) || platMs >= sysMs);

  if (platformIsAuthoritative && input.platformMfaPolicy) {
    return input.platformMfaPolicy;
  }
  if (input.systemMfaPolicy) {
    return input.systemMfaPolicy;
  }
  if (input.systemMfaRequiredForAll === true) {
    return 'REQUIRED';
  }
  if (input.platformMfaPolicy) {
    return input.platformMfaPolicy;
  }
  if (input.platformMfaRequiredForAll === true) {
    return 'REQUIRED';
  }
  return 'OPTIONAL';
}

/**
 * Extracts optional self-declared channel hint from request headers.
 * NEVER trusted as authentication or authorization evidence — can only enforce
 * stricter channel restrictions (API/DESKTOP/MOBILE), never grant or elevate access.
 */
export function extractDeclaredChannel(req: Request): string | undefined {
  const raw = req.headers['x-sv-client-channel'];
  if (typeof raw !== 'string') return undefined;
  return raw.trim().toUpperCase() || undefined;
}

function decisionMessage(decision: EntitlementAccessDecision): string {
  switch (decision) {
    case 'DENIED_USER_INACTIVE':
      return 'Active user account required';
    case 'DENIED_TENANT_INACTIVE':
      return 'Active or trial tenant status required';
    case 'DENIED_MEMBERSHIP':
      return 'Active tenant membership required';
    case 'DENIED_SUBSCRIPTION':
      return 'Valid active, trial, or grace-period subscription required';
    case 'DENIED_USER_LICENSE':
      return 'Active non-expired user license assignment required';
    case 'DENIED_LICENSE_TYPE_INACTIVE':
      return 'Assigned license type is inactive';
    case 'DENIED_LICENSE_MAX_PERMISSIONS':
      return 'Assigned permissions exceed license type maximum';
    case 'DENIED_CHANNEL_ACCESS':
      return 'License type does not permit access from this client channel';
    case 'DENIED_MODULE_NOT_IN_LICENSE':
      return 'Requested module is not included in assigned license type';
    case 'DENIED_MODULE_UNIMPLEMENTED':
      return 'Requested product module is not yet enabled for runtime execution';
    case 'DENIED_LICENSE':
      return 'Valid tenant license required';
    case 'DENIED_READ_ONLY':
      return 'Read-only license prohibits write operations';
    case 'DENIED_FEATURE':
      return 'Required commercial feature entitlement is not enabled for tenant';
    case 'DENIED_PERMISSION':
      return 'Insufficient role, profile, or permission-set permission';
    case 'DENIED_ORGANIZATION_SCOPE':
      return 'User is not authorized for the target organization';
    case 'DENIED_BRANCH_SCOPE':
      return 'User is not authorized for the target branch';
    case 'DENIED_WAREHOUSE_SCOPE':
      return 'User is not authorized for the target warehouse';
    case 'DENIED_FIELD_ACCESS':
      return 'User profile lacks required field-level permission';
    default:
      return 'Access denied';
  }
}

/**
 * Centralized fail-closed server-side enforcement across every protected tenant operation.
 * Zero permission fabrication: requires explicit endpoint policy and evaluates real DB grants
 * from membership, profile_permission, and permission_set_permission.
 */
export async function verifyTenantContext(
  client: PoolClient,
  identity: AuthenticatedIdentity,
  tenantId: string,
  policy: TenantEndpointPolicy
): Promise<VerifiedTenantContext> {
  if (!policy.requiredPermission) {
    throw new ForbiddenException('Explicit endpoint permission policy required');
  }
  if (policy.declaredChannel && !VALID_CHANNELS.has(policy.declaredChannel)) {
    throw new ForbiddenException('Unsupported client channel');
  }

  const userActiveRow = (
    await client.query<{ user_active: boolean }>(
      'SELECT sv_auth.is_user_active($1) AS user_active',
      [identity.id]
    )
  ).rows[0];
  const userActive = userActiveRow?.user_active === true;
  if (!userActive) {
    throw new ForbiddenException(decisionMessage('DENIED_USER_INACTIVE'));
  }

  // Enforce tenant-scoped session revocation (isolates revocation for multi-tenant users & preserves other workspaces)
  const isWorkerDelegated =
    policy.category === 'CORE_TENANT' && policy.nonInteractiveWorker === true;
  if (isWorkerDelegated && (policy.admin || identity.aal !== 'aal1')) {
    throw new ForbiddenException(
      'Worker execution identity cannot elevate privileges or claim MFA'
    );
  }

  const revRows = (
    await client.query<{ revoked_session_id: string | null; revoked_before: string }>(
      `SELECT revoked_session_id, revoked_before::text
       FROM sv_control.tenant_session_revocation
       WHERE tenant_id = $1 AND user_id = $2
       ORDER BY revoked_before DESC
       LIMIT 25`,
      [tenantId, identity.id]
    )
  ).rows;
  if (revRows.length > 0) {
    if (isWorkerDelegated) {
      const eventTs = policy.eventCreatedAt ? Date.parse(policy.eventCreatedAt) : Date.now();
      const revokedTenantWide = revRows.some((r) => {
        if (!r.revoked_session_id && Number.isFinite(eventTs)) {
          return eventTs <= Date.parse(r.revoked_before);
        }
        return false;
      });
      if (revokedTenantWide) {
        throw new UnauthorizedException('Execution authority revoked for this tenant workspace');
      }
    } else {
      const sessTs = identity.sessionCreatedAt ? Date.parse(identity.sessionCreatedAt) : NaN;
      const isRevokedForTenant = revRows.some((r) => {
        if (r.revoked_session_id && identity.sessionId) {
          return r.revoked_session_id === identity.sessionId;
        }
        if (!r.revoked_session_id && Number.isFinite(sessTs)) {
          return sessTs <= Date.parse(r.revoked_before);
        }
        return false;
      });
      if (isRevokedForTenant) {
        throw new UnauthorizedException('Session has been revoked for this tenant workspace');
      }
    }
  }

  // Enforce stored tenant system security policies (session timeout & effective MFA policy apply to human interactive sessions;
  // authorized non-interactive worker execution is bound explicitly without fabricating synthetic aal2 MFA)
  let tenantMfaPolicy: TenantMfaPolicy = 'OPTIONAL';
  let effectiveMfaRequired = false;
  let personalMfaEnrolled = false;
  let personalMfaPreference = true;
  if (!isWorkerDelegated) {
    const sysSec = (
      await client.query<{
        session_timeout_minutes: number | null;
        mfa_required_for_all: boolean | null;
        mfa_policy: TenantMfaPolicy | null;
        updated_at: string | null;
        platform_mfa_policy: TenantMfaPolicy | null;
        platform_mfa_required_for_all: boolean | null;
        platform_mfa_policy_updated_at: string | null;
        personal_mfa_enrolled: boolean;
        personal_mfa_preference: boolean | null;
      }>(
        `SELECT ss.session_timeout_minutes,
                ss.mfa_required_for_all,
                ss.mfa_policy,
                ss.updated_at,
                ts.mfa_policy AS platform_mfa_policy,
                ts.mfa_required_for_all AS platform_mfa_required_for_all,
                ts.mfa_policy_updated_at AS platform_mfa_policy_updated_at,
                sv_auth.is_user_mfa_enrolled($2::uuid) AS personal_mfa_enrolled,
                ump.mfa_enabled AS personal_mfa_preference
         FROM sv_control.tenant t
         LEFT JOIN sv_data.system_settings ss ON ss.tenant_id = t.id
         LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = t.id
         LEFT JOIN sv_data.user_mfa_preference ump ON ump.tenant_id = t.id AND ump.user_id = $2::uuid
         WHERE t.id = $1`,
        [tenantId, identity.id]
      )
    ).rows[0];
    if (sysSec) {
      const activityIso = identity.sessionUpdatedAt ?? identity.sessionCreatedAt;
      if (activityIso && sysSec.session_timeout_minutes !== null && Number.isFinite(sysSec.session_timeout_minutes)) {
        const activityMs = Date.parse(activityIso);
        if (
          Number.isFinite(activityMs) &&
          Date.now() - activityMs > sysSec.session_timeout_minutes * 60_000
        ) {
          throw new UnauthorizedException('Session exceeded configured tenant idle timeout policy');
        }
      }
      tenantMfaPolicy = resolveEffectiveTenantMfaPolicy({
        systemMfaPolicy: sysSec.mfa_policy,
        systemMfaRequiredForAll: sysSec.mfa_required_for_all,
        systemUpdatedAt: sysSec.updated_at,
        platformMfaPolicy: sysSec.platform_mfa_policy,
        platformMfaRequiredForAll: sysSec.platform_mfa_required_for_all,
        platformUpdatedAt: sysSec.platform_mfa_policy_updated_at
      });
      personalMfaEnrolled = Boolean(sysSec.personal_mfa_enrolled);
      personalMfaPreference = sysSec.personal_mfa_preference ?? true;
      effectiveMfaRequired =
        tenantMfaPolicy === 'REQUIRED' ||
        (tenantMfaPolicy === 'OPTIONAL' && personalMfaEnrolled && personalMfaPreference);
      const allowMfaStatusOnly =
        policy.category === 'CORE_TENANT' && policy.allowAal1ForMfaStatus === true;
      if (!allowMfaStatusOnly && effectiveMfaRequired && identity.aal !== 'aal2') {
        throw new ForbiddenException('Tenant security policy requires verified MFA (aal2)');
      }
    }
  }

  const row = (
    await client.query<{
      role: TenantRole;
      active: boolean;
      grants: string[];
      tenant_status: string;
      license_status: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED' | null;
      tenant_license_expires_at: string | null;
      sub_status: SubscriptionStatus | null;
      sub_ends_at: string | null;
      sub_grace_ends_at: string | null;
      assignment_id: string | null;
      assignment_status: string | null;
      assignment_expires_at: string | null;
      license_type_id: string | null;
      license_type_code: string | null;
      license_type_active: boolean | null;
      allowed_modules: string[] | null;
      max_permissions: number | null;
      user_capacity: number | null;
      api_access: boolean | null;
      desktop_access: boolean | null;
      mobile_access: boolean | null;
      is_read_only: boolean | null;
    }>(
      `SELECT m.role, m.active, m.grants,
              t.status AS tenant_status,
              l.status AS license_status,
              l.expires_at AS tenant_license_expires_at,
              sub.status AS sub_status,
              sub.ends_at AS sub_ends_at,
              sub.grace_ends_at AS sub_grace_ends_at,
              la.id AS assignment_id,
              la.status AS assignment_status,
              la.expires_at AS assignment_expires_at,
              lt.id AS license_type_id,
              lt.code AS license_type_code,
              lt.active AS license_type_active,
              lt.allowed_modules,
              lt.max_permissions,
              lt.user_capacity,
              lt.api_access,
              lt.desktop_access,
              lt.mobile_access,
              lt.is_read_only
       FROM sv_control.membership m
       JOIN sv_control.tenant t ON t.id = m.tenant_id
       LEFT JOIN sv_control.license l ON l.tenant_id = m.tenant_id
       LEFT JOIN LATERAL (
         SELECT s.status, s.ends_at, s.grace_ends_at
         FROM sv_control.subscription s
         WHERE s.tenant_id = m.tenant_id
         ORDER BY s.created_at DESC
         LIMIT 1
       ) sub ON true
       LEFT JOIN sv_control.license_assignment la
         ON la.tenant_id = m.tenant_id AND la.user_id = m.user_id AND la.status = 'ACTIVE'
       LEFT JOIN sv_control.license_type lt ON lt.id = la.license_type_id
       WHERE m.tenant_id = $1 AND m.user_id = $2`,
      [tenantId, identity.id]
    )
  ).rows[0];

  if (!row || !row.active) {
    throw new ForbiddenException(decisionMessage('DENIED_MEMBERSHIP'));
  }

  // Load real profile, permission-set, and field permissions (NEVER fabricate grants)
  const accessRow = (
    await client.query<{ profile_id: string | null }>(
      `SELECT profile_id FROM sv_data.user_access_assignment
       WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, identity.id]
    )
  ).rows[0];

  let profilePermissions: string[] = [];
  let fieldPolicies: Array<{
    objectName: string;
    fieldName: string;
    canRead: boolean;
    canEdit: boolean;
  }> = [];
  if (accessRow?.profile_id) {
    profilePermissions = (
      await client.query<{ permission_code: string }>(
        `SELECT permission_code FROM sv_data.profile_permission
         WHERE tenant_id = $1 AND profile_id = $2 AND allowed = true`,
        [tenantId, accessRow.profile_id]
      )
    ).rows.map((r) => r.permission_code);

    if (policy.category !== 'SUBSCRIPTION_RECOVERY' && policy.targetField) {
      fieldPolicies = (
        await client.query<{
          objectName: string;
          fieldName: string;
          canRead: boolean;
          canEdit: boolean;
        }>(
          `SELECT object_name AS "objectName", field_name AS "fieldName",
                  can_read AS "canRead", can_edit AS "canEdit"
           FROM sv_data.field_permission
           WHERE tenant_id = $1 AND profile_id = $2 AND object_name = $3`,
          [tenantId, accessRow.profile_id, policy.targetField.objectName]
        )
      ).rows;
    }
  }

  const permissionSetGrants = (
    await client.query<{ permission_code: string }>(
      `SELECT DISTINCT psp.permission_code
       FROM sv_data.permission_set_assignment psa
       JOIN sv_data.permission_set_permission psp
         ON psp.tenant_id = psa.tenant_id AND psp.permission_set_id = psa.permission_set_id
       WHERE psa.tenant_id = $1 AND psa.user_id = $2 AND psp.allowed = true`,
      [tenantId, identity.id]
    )
  ).rows.map((r) => r.permission_code);

  const effectiveProfileAndRoleGrants = Array.from(new Set([...profilePermissions, ...row.grants]));
  const effectivePermissions = Array.from(
    new Set([...effectiveProfileAndRoleGrants, ...permissionSetGrants])
  );

  // Narrowly scoped administrative recovery exception: ONLY POST /upgrade-requests
  if (policy.category === 'SUBSCRIPTION_RECOVERY') {
    if (row.tenant_status === 'ARCHIVED' || row.tenant_status === 'SUSPENDED') {
      throw new ForbiddenException(decisionMessage('DENIED_TENANT_INACTIVE'));
    }
    if (row.sub_status === 'CANCELLED' || row.sub_status === 'SUSPENDED') {
      throw new ForbiddenException(decisionMessage('DENIED_SUBSCRIPTION'));
    }
    const adminAllowed = canTenantAdmin(
      identity,
      { tenantId, userId: identity.id, active: row.active, role: row.role },
      tenantId,
      { requireMfa: tenantMfaPolicy !== 'DISABLED' }
    );
    if (!adminAllowed) {
      throw new ForbiddenException('Tenant administrator MFA (aal2) required');
    }
    if (!effectivePermissions.includes(policy.requiredPermission)) {
      throw new ForbiddenException(decisionMessage('DENIED_PERMISSION'));
    }
    return {
      tenantId,
      userId: identity.id,
      role: row.role,
      grants: row.grants,
      effectivePermissions,
      licenseStatus: row.license_status ?? 'READ_ONLY',
      subscriptionStatus: row.sub_status ?? 'EXPIRED',
      licenseTypeId: row.license_type_id ?? '',
      licenseTypeCode: row.license_type_code ?? 'recovery',
      isReadOnly: true,
      allowedModules: row.allowed_modules ?? [],
      allowedOrganizations: [],
      allowedBranches: [],
      allowedWarehouses: [],
      tenantMfaPolicy,
      effectiveMfaRequired,
      personalMfaEnrolled,
      personalMfaPreference
    };
  }

  // Organizational, branch, and warehouse scope resolution
  const activeOrgIds = (
    await client.query<{ id: string }>(
      `SELECT id FROM sv_data.organization WHERE tenant_id = $1 AND active = true`,
      [tenantId]
    )
  ).rows.map((r) => r.id);

  const isTenantAdmin = row.role === 'OWNER' || row.role === 'ADMIN';

  const assignedBranches = isTenantAdmin
    ? []
    : (
        await client.query<{ branch_id: string; organization_id: string }>(
          `SELECT uba.branch_id, b.organization_id
           FROM sv_data.user_branch_assignment uba
           JOIN sv_data.branch b ON b.tenant_id = uba.tenant_id AND b.id = uba.branch_id
           WHERE uba.tenant_id = $1 AND uba.user_id = $2 AND uba.active = true AND b.active = true`,
          [tenantId, identity.id]
        )
      ).rows;

  const assignedWarehouses = isTenantAdmin
    ? []
    : (
        await client.query<{ warehouse_id: string; organization_id: string }>(
          `SELECT uwa.warehouse_id, w.organization_id
           FROM sv_data.user_warehouse_assignment uwa
           JOIN sv_data.warehouse w ON w.tenant_id = uwa.tenant_id AND w.id = uwa.warehouse_id
           WHERE uwa.tenant_id = $1 AND uwa.user_id = $2 AND uwa.active = true AND w.active = true`,
          [tenantId, identity.id]
        )
      ).rows;

  const allowedBranches = isTenantAdmin
    ? (
        await client.query<{ id: string }>(
          `SELECT id FROM sv_data.branch WHERE tenant_id = $1 AND active = true`,
          [tenantId]
        )
      ).rows.map((r) => r.id)
    : assignedBranches.map((b) => b.branch_id);

  const allowedWarehouses = isTenantAdmin
    ? (
        await client.query<{ id: string }>(
          `SELECT id FROM sv_data.warehouse WHERE tenant_id = $1 AND active = true`,
          [tenantId]
        )
      ).rows.map((r) => r.id)
    : assignedWarehouses.map((w) => w.warehouse_id);

  // Admins access all active tenant organizations; operators are scoped by assigned branches/warehouses if any are defined,
  // or active tenant orgs only when organization-unrestricted reads apply (explicit targetOrganizationId still checked against active orgs).
  let allowedOrganizations: string[];
  if (isTenantAdmin) {
    allowedOrganizations = activeOrgIds;
  } else {
    const scopedOrgIds = new Set([
      ...assignedBranches.map((b) => b.organization_id),
      ...assignedWarehouses.map((w) => w.organization_id)
    ]);
    allowedOrganizations = scopedOrgIds.size > 0 ? Array.from(scopedOrgIds) : activeOrgIds;
  }

  // Feature & module evaluation: COMMERCIAL_MODULE evaluates real catalog & entitlement rows;
  // CORE_ADMIN and CORE_TENANT evaluate core administration/workspace permissions independently from commercial modules.
  let featureEnabled = true;
  let moduleImplemented = true;
  let moduleCode: string | undefined;

  if (policy.category === 'COMMERCIAL_MODULE') {
    moduleCode = policy.moduleCode;
    const feat = (
      await client.query<{
        enabled: boolean | null;
        expires_at: string | null;
        implementation_available: boolean;
      }>(
        `SELECT e.enabled, e.expires_at, fc.implementation_available
         FROM sv_control.feature_catalog fc
         LEFT JOIN sv_control.entitlement e
           ON e.tenant_id = $1 AND e.feature_code = fc.code
         WHERE fc.code = $2`,
        [tenantId, policy.featureCode]
      )
    ).rows[0];
    featureEnabled =
      Boolean(feat?.enabled) && (!feat?.expires_at || Date.parse(feat.expires_at) > Date.now());
    moduleImplemented = policy.requireModuleImplemented
      ? Boolean(feat?.implementation_available)
      : true;
  }

  let effectiveChannel: ClientChannel | undefined = policy.channel;
  if (!effectiveChannel && policy.declaredChannel && policy.declaredChannel !== 'WEB') {
    effectiveChannel = policy.declaredChannel as ClientChannel;
  }

  const tenantActive = row.tenant_status === 'ACTIVE' || row.tenant_status === 'TRIAL';
  const decision = evaluateEntitlementAccess({
    identity,
    userActive,
    tenantActive,
    membership: {
      tenantId,
      userId: identity.id,
      active: row.active,
      grants: row.grants
    },
    license:
      row.license_status && row.tenant_license_expires_at
        ? {
            tenantId,
            status: row.license_status,
            expiresAt: new Date(row.tenant_license_expires_at).toISOString()
          }
        : null,
    subscription:
      row.sub_status && row.sub_ends_at
        ? {
            tenantId,
            status: row.sub_status,
            endsAt: new Date(row.sub_ends_at).toISOString(),
            graceEndsAt: row.sub_grace_ends_at
              ? new Date(row.sub_grace_ends_at).toISOString()
              : null
          }
        : null,
    userLicense:
      row.assignment_id && row.assignment_status === 'ACTIVE'
        ? {
            tenantId,
            userId: identity.id,
            active: true,
            expiresAt: row.assignment_expires_at
              ? new Date(row.assignment_expires_at).toISOString()
              : null,
            allowedModules: row.allowed_modules ?? []
          }
        : null,
    licenseType: row.license_type_id
      ? {
          id: row.license_type_id,
          code: row.license_type_code ?? undefined,
          active: row.license_type_active === true,
          allowedModules: row.allowed_modules ?? [],
          maxPermissions: row.max_permissions ?? 0,
          userCapacity: row.user_capacity ?? 0,
          apiAccess: row.api_access === true,
          desktopAccess: row.desktop_access === true,
          mobileAccess: row.mobile_access === true,
          isReadOnly: row.is_read_only === true
        }
      : null,
    channel: effectiveChannel,
    moduleCode,
    moduleImplemented,
    feature: { tenantId, enabled: featureEnabled },
    targetTenantId: tenantId,
    profilePermissions: effectiveProfileAndRoleGrants,
    permissionSetGrants,
    requiredPermission: policy.requiredPermission,
    write: policy.write,
    allowedOrganizations,
    targetOrganizationId: policy.targetOrganizationId,
    allowedBranches,
    targetBranchId: policy.targetBranchId,
    allowedWarehouses,
    targetWarehouseId: policy.targetWarehouseId,
    fieldPolicies,
    targetField: policy.targetField
  });

  if (decision !== 'ALLOW') {
    throw new ForbiddenException(decisionMessage(decision));
  }

  if (policy.declaredChannel === 'API' && !row.api_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }
  if (policy.declaredChannel === 'DESKTOP' && !row.desktop_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }
  if (policy.declaredChannel === 'MOBILE' && !row.mobile_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }

  if (policy.admin) {
    const adminAllowed = canTenantAdmin(
      identity,
      {
        tenantId,
        userId: identity.id,
        active: row.active,
        role: row.role
      },
      tenantId,
      { requireMfa: tenantMfaPolicy !== 'DISABLED' }
    );
    if (!adminAllowed) {
      throw new ForbiddenException('Tenant administrator MFA (aal2) required');
    }
  }

  return {
    tenantId,
    userId: identity.id,
    role: row.role,
    grants: row.grants,
    effectivePermissions,
    licenseStatus: row.license_status!,
    subscriptionStatus: row.sub_status!,
    licenseTypeId: row.license_type_id!,
    licenseTypeCode: row.license_type_code!,
    isReadOnly: row.is_read_only === true || row.license_status === 'READ_ONLY',
    allowedModules: row.allowed_modules ?? [],
    allowedOrganizations,
    allowedBranches,
    allowedWarehouses,
    executionPrincipal: isWorkerDelegated ? 'WORKER_DELEGATED' : 'HUMAN_SESSION',
    tenantMfaPolicy,
    effectiveMfaRequired,
    personalMfaEnrolled,
    personalMfaPreference
  };
}

/**
 * Authorizes a non-interactive background worker execution strictly as `WORKER_DELEGATED` (never synthetic aal2).
 * Re-evaluates active user, tenant status, membership, subscription lifecycle, license, permissions & scopes live.
 */
export async function verifyWorkerExecutionContext(
  client: PoolClient,
  params: {
    actorUserId: string;
    email?: string;
    tenantId: string;
    write?: boolean;
    eventCreatedAt?: string | null;
  }
): Promise<VerifiedTenantContext> {
  return verifyTenantContext(
    client,
    {
      id: params.actorUserId,
      email: params.email ?? 'worker-delegated',
      aal: 'aal1'
    },
    params.tenantId,
    {
      category: 'CORE_TENANT',
      requiredPermission: 'core.context.read',
      write: params.write ?? true,
      admin: false,
      nonInteractiveWorker: true,
      eventCreatedAt: params.eventCreatedAt ?? null
    }
  );
}
