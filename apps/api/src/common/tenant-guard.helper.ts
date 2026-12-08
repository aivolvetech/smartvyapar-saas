import { ForbiddenException } from '@nestjs/common';
import {
  canTenantAdmin,
  evaluateEntitlementAccess,
  type EntitlementAccessDecision,
  type SubscriptionStatus
} from '@sv/authorization';
import type { AuthenticatedIdentity, ClientChannel, TenantRole } from '@sv/shared-types';
import type { Request } from 'express';
import type { PoolClient } from 'pg';

export interface VerifiedTenantContext {
  tenantId: string;
  userId: string;
  role: TenantRole;
  grants: string[];
  licenseStatus: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';
  subscriptionStatus: SubscriptionStatus;
  licenseTypeId: string;
  licenseTypeCode: string;
  isReadOnly: boolean;
  allowedModules: string[];
  allowedBranches: string[];
  allowedWarehouses: string[];
}

export interface VerifyTenantContextOptions {
  write?: boolean;
  admin?: boolean;
  requiredPermission?: string;
  featureCode?: string;
  moduleCode?: string;
  requireModuleImplemented?: boolean;
  channel?: ClientChannel;
  declaredChannel?: string;
  targetBranchId?: string | null;
  targetWarehouseId?: string | null;
  targetField?: { objectName: string; fieldName: string; mode: 'READ' | 'EDIT' } | null;
  recoveryMode?: 'SUBSCRIPTION_RECOVERY';
}

const VALID_CHANNELS = new Set<string>(['WEB', 'API', 'DESKTOP', 'MOBILE']);

/**
 * Extracts informational channel hint from request headers.
 * NEVER trusted to grant or elevate permissions — only used to enforce channel restrictions
 * when a client explicitly identifies as API / DESKTOP / MOBILE.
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
      return 'Insufficient role or profile permission';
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
 * Centralized fail-closed server-side enforcement across every protected tenant operation:
 * active user, active membership, valid tenant lifecycle, valid subscription,
 * active non-expired user license + active license type + channel/module/read-only/maxPermissions caps,
 * feature entitlement, object/field permissions, branch/warehouse scope, and MFA (aal2) for admin actions.
 */
export async function verifyTenantContext(
  client: PoolClient,
  identity: AuthenticatedIdentity,
  tenantId: string,
  options: VerifyTenantContextOptions = {}
): Promise<VerifiedTenantContext> {
  if (options.declaredChannel && !VALID_CHANNELS.has(options.declaredChannel)) {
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

  // Narrowly scoped administrative recovery exception (e.g., submitting an upgrade request
  // when a subscription expired or entered past_due). Never allowed on ARCHIVED/SUSPENDED tenants
  // or CANCELLED subscriptions, and requires active MFA-verified OWNER/ADMIN.
  if (options.recoveryMode === 'SUBSCRIPTION_RECOVERY') {
    if (row.tenant_status === 'ARCHIVED' || row.tenant_status === 'SUSPENDED') {
      throw new ForbiddenException(decisionMessage('DENIED_TENANT_INACTIVE'));
    }
    if (row.sub_status === 'CANCELLED' || row.sub_status === 'SUSPENDED') {
      throw new ForbiddenException(decisionMessage('DENIED_SUBSCRIPTION'));
    }
    const adminAllowed = canTenantAdmin(
      identity,
      { tenantId, userId: identity.id, active: row.active, role: row.role },
      tenantId
    );
    if (!adminAllowed) {
      throw new ForbiddenException('Tenant administrator MFA (aal2) required');
    }
    return {
      tenantId,
      userId: identity.id,
      role: row.role,
      grants: row.grants,
      licenseStatus: row.license_status ?? 'READ_ONLY',
      subscriptionStatus: row.sub_status ?? 'EXPIRED',
      licenseTypeId: row.license_type_id ?? '',
      licenseTypeCode: row.license_type_code ?? 'recovery',
      isReadOnly: true,
      allowedModules: row.allowed_modules ?? [],
      allowedBranches: [],
      allowedWarehouses: []
    };
  }

  // Load user's profile permissions, field policies, and branch/warehouse scope inside sv_tenant_api RLS
  const accessRow = (
    await client.query<{ profile_id: string | null }>(
      `SELECT profile_id FROM sv_data.user_access_assignment
       WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, identity.id]
    )
  ).rows[0];

  let profilePermissions: string[] = [];
  let fieldPolicies: Array<{ objectName: string; fieldName: string; canRead: boolean; canEdit: boolean }> = [];
  if (accessRow?.profile_id) {
    profilePermissions = (
      await client.query<{ permission_code: string }>(
        `SELECT permission_code FROM sv_data.profile_permission
         WHERE tenant_id = $1 AND profile_id = $2 AND allowed = true`,
        [tenantId, accessRow.profile_id]
      )
    ).rows.map((r) => r.permission_code);

    if (options.targetField) {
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
          [tenantId, accessRow.profile_id, options.targetField.objectName]
        )
      ).rows;
    }
  }

  const allowedBranches = (
    await client.query<{ branch_id: string }>(
      `SELECT branch_id FROM sv_data.user_branch_assignment
       WHERE tenant_id = $1 AND user_id = $2 AND active = true`,
      [tenantId, identity.id]
    )
  ).rows.map((r) => r.branch_id);

  const allowedWarehouses = (
    await client.query<{ warehouse_id: string }>(
      `SELECT warehouse_id FROM sv_data.user_warehouse_assignment
       WHERE tenant_id = $1 AND user_id = $2 AND active = true`,
      [tenantId, identity.id]
    )
  ).rows.map((r) => r.warehouse_id);

  let featureEnabled = true;
  let moduleImplemented = true;
  if (options.featureCode) {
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
        [tenantId, options.featureCode]
      )
    ).rows[0];
    featureEnabled =
      Boolean(feat?.enabled) &&
      (!feat?.expires_at || Date.parse(feat.expires_at) > Date.now());
    moduleImplemented = options.requireModuleImplemented ? Boolean(feat?.implementation_available) : true;
  }

  const combinedPermissions = Array.from(new Set([...profilePermissions, ...row.grants]));
  const requiredPermission =
    options.requiredPermission ?? combinedPermissions[0] ?? 'core.tenant.access';
  const effectiveGrants =
    options.requiredPermission || combinedPermissions.length > 0
      ? combinedPermissions
      : ['core.tenant.access'];

  // Effective channel: server route requirement takes precedence; declared channel can only tighten, never loosen.
  let effectiveChannel: ClientChannel | undefined = options.channel;
  if (!effectiveChannel && options.declaredChannel && options.declaredChannel !== 'WEB') {
    effectiveChannel = options.declaredChannel as ClientChannel;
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
            graceEndsAt: row.sub_grace_ends_at ? new Date(row.sub_grace_ends_at).toISOString() : null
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
    moduleCode: options.moduleCode,
    moduleImplemented,
    feature: { tenantId, enabled: featureEnabled },
    targetTenantId: tenantId,
    profilePermissions: effectiveGrants,
    permissionSetGrants: [],
    requiredPermission,
    write: options.write,
    allowedBranches,
    targetBranchId: options.targetBranchId,
    allowedWarehouses,
    targetWarehouseId: options.targetWarehouseId,
    fieldPolicies,
    targetField: options.targetField
  });

  if (decision !== 'ALLOW') {
    throw new ForbiddenException(decisionMessage(decision));
  }

  // Enforce declared non-WEB channel restriction even when server route also required another check
  if (options.declaredChannel === 'API' && !row.api_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }
  if (options.declaredChannel === 'DESKTOP' && !row.desktop_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }
  if (options.declaredChannel === 'MOBILE' && !row.mobile_access) {
    throw new ForbiddenException(decisionMessage('DENIED_CHANNEL_ACCESS'));
  }

  if (options.admin) {
    const adminAllowed = canTenantAdmin(
      identity,
      {
        tenantId,
        userId: identity.id,
        active: row.active,
        role: row.role
      },
      tenantId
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
    licenseStatus: row.license_status!,
    subscriptionStatus: row.sub_status!,
    licenseTypeId: row.license_type_id!,
    licenseTypeCode: row.license_type_code!,
    isReadOnly: row.is_read_only === true || row.license_status === 'READ_ONLY',
    allowedModules: row.allowed_modules ?? [],
    allowedBranches,
    allowedWarehouses
  };
}
