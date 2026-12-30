import type {
  AuthenticatedIdentity,
  LicenseStatus,
  PlatformRole,
  TenantLifecycleStatus
} from '@sv/shared-types';

export type PolicyDecision =
  | 'ALLOW'
  | 'DENIED_MEMBERSHIP'
  | 'DENIED_LICENSE'
  | 'DENIED_READ_ONLY'
  | 'DENIED_FEATURE'
  | 'DENIED_PERMISSION';

export interface MembershipRecord {
  tenantId: string;
  userId: string;
  active: boolean;
  grants?: string[];
}

export interface LicenseRecord {
  tenantId: string;
  status: LicenseStatus;
  expiresAt: string;
}

export interface FeatureRecord {
  tenantId: string;
  enabled: boolean;
}

export interface PolicyEvaluationInput {
  identity: Pick<AuthenticatedIdentity, 'id'> | null;
  membership: MembershipRecord | null;
  license: LicenseRecord | null;
  feature: FeatureRecord | null;
  permission: string;
  grants: readonly string[];
  targetTenantId: string;
  now?: number;
  write?: boolean;
}

export interface DelegationInput {
  actorGrants: readonly string[];
  requestedGrants: readonly string[];
  delegableGrants: readonly string[];
  hasSeat: boolean;
}

export interface OperatorRecord {
  userId: string;
  active: boolean;
  role?: PlatformRole;
}

/**
 * Checks platform operator MFA (aal2), active status, and optional role boundary.
 */
export function canPlatformRole(
  identity: AuthenticatedIdentity | null,
  operator: OperatorRecord | null,
  allowedRoles?: readonly PlatformRole[]
): boolean {
  if (!canPlatformAdmin(identity, operator)) {
    return false;
  }
  if (!allowedRoles || allowedRoles.length === 0) {
    return true;
  }
  const role = operator?.role ?? 'PLATFORM_ADMIN';
  return allowedRoles.includes(role);
}

const VALID_TENANT_TRANSITIONS: Record<TenantLifecycleStatus, readonly TenantLifecycleStatus[]> = {
  TRIAL: ['ACTIVE', 'SUSPENDED', 'EXPIRED', 'ARCHIVED'],
  ACTIVE: ['SUSPENDED', 'EXPIRED', 'ARCHIVED'],
  SUSPENDED: ['ACTIVE', 'ARCHIVED'],
  EXPIRED: ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
  ARCHIVED: []
};

export function isValidTenantTransition(
  fromStatus: TenantLifecycleStatus,
  toStatus: TenantLifecycleStatus
): boolean {
  return VALID_TENANT_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false;
}

/**
 * Deny-by-default authorization decision.
 * A UI preference or tenant customization flag never grants access.
 */
export function decide(input: PolicyEvaluationInput): PolicyDecision {
  const {
    identity,
    membership,
    license,
    feature,
    permission,
    grants,
    targetTenantId,
    now = Date.now(),
    write = false
  } = input;

  if (
    !identity?.id ||
    !membership?.active ||
    membership.userId !== identity.id ||
    membership.tenantId !== targetTenantId
  ) {
    return 'DENIED_MEMBERSHIP';
  }

  const parsedExpiry = license ? Date.parse(license.expiresAt) : NaN;
  if (
    !license ||
    license.tenantId !== targetTenantId ||
    (license.status !== 'ACTIVE' && license.status !== 'READ_ONLY') ||
    !Number.isFinite(parsedExpiry) ||
    parsedExpiry <= now
  ) {
    return 'DENIED_LICENSE';
  }

  if (write && license.status !== 'ACTIVE') {
    return 'DENIED_READ_ONLY';
  }

  if (!feature || feature.tenantId !== targetTenantId || !feature.enabled) {
    return 'DENIED_FEATURE';
  }

  if (!permission || !Array.isArray(grants) || !grants.includes(permission)) {
    return 'DENIED_PERMISSION';
  }

  return 'ALLOW';
}

/**
 * Bounded permission delegation: an actor can never grant permissions they do not
 * hold or permissions outside the tenant's delegable boundary, and must have a seat.
 */
export function canDelegate(input: DelegationInput): boolean {
  const { actorGrants, requestedGrants, delegableGrants, hasSeat } = input;
  return (
    hasSeat === true &&
    Array.isArray(requestedGrants) &&
    requestedGrants.length > 0 &&
    requestedGrants.every(
      (permission) =>
        typeof permission === 'string' &&
        actorGrants.includes(permission) &&
        delegableGrants.includes(permission)
    )
  );
}

/**
 * Platform administration requires a PLATFORM-scoped session (never a client portal session),
 * an active platform operator record, AND MFA (aal2).
 */
export function canPlatformAdmin(
  identity: AuthenticatedIdentity | null,
  operator: OperatorRecord | null
): boolean {
  return (
    Boolean(identity?.id) &&
    identity?.portalScope !== 'CLIENT' &&
    identity?.aal === 'aal2' &&
    operator?.active === true &&
    operator.userId === identity?.id
  );
}

/**
 * Tenant administrative actions (OWNER / ADMIN) require active membership AND MFA (aal2)
 * unless the tenant's effective MFA policy explicitly disables MFA (`requireMfa: false`).
 */
export function canTenantAdmin(
  identity: AuthenticatedIdentity | null,
  membership: (MembershipRecord & { role: string }) | null,
  targetTenantId: string,
  options?: { requireMfa?: boolean }
): boolean {
  const requireMfa = options?.requireMfa ?? true;
  return (
    Boolean(identity?.id) &&
    (!requireMfa || identity?.aal === 'aal2') &&
    membership?.active === true &&
    membership.userId === identity?.id &&
    membership.tenantId === targetTenantId &&
    (membership.role === 'OWNER' || membership.role === 'ADMIN')
  );
}

export interface RoleHierarchyEdge {
  parentRoleId: string;
  childRoleId: string;
}

/**
 * Prevents circular role hierarchy (self-loops or multi-hop cycles).
 */
export function detectRoleHierarchyCycle(
  existingEdges: readonly RoleHierarchyEdge[],
  candidate: RoleHierarchyEdge
): boolean {
  if (candidate.parentRoleId === candidate.childRoleId) {
    return true;
  }
  const adjacency = new Map<string, string[]>();
  for (const edge of [...existingEdges, candidate]) {
    const list = adjacency.get(edge.parentRoleId) ?? [];
    list.push(edge.childRoleId);
    adjacency.set(edge.parentRoleId, list);
  }

  // Check if parentRoleId is reachable from childRoleId
  const visited = new Set<string>();
  const stack = [candidate.childRoleId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === candidate.parentRoleId) {
      return true;
    }
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

export interface FieldAccessPolicy {
  objectName: string;
  fieldName: string;
  canRead: boolean;
  canEdit: boolean;
}

export interface EffectiveAccessInput {
  identity: Pick<AuthenticatedIdentity, 'id'> | null;
  userActive: boolean;
  membership: MembershipRecord | null;
  tenantActive: boolean;
  license: LicenseRecord | null;
  feature: FeatureRecord | null;
  targetTenantId: string;
  profilePermissions: readonly string[];
  permissionSetGrants: readonly string[];
  requiredPermission: string;
  write?: boolean;
  allowedOrganizations?: readonly string[];
  targetOrganizationId?: string | null;
  allowedBranches?: readonly string[];
  targetBranchId?: string | null;
  allowedWarehouses?: readonly string[];
  targetWarehouseId?: string | null;
  fieldPolicies?: readonly FieldAccessPolicy[];
  targetField?: { objectName: string; fieldName: string; mode: 'READ' | 'EDIT' } | null;
  now?: number;
}

export type EffectiveAccessDecision =
  | PolicyDecision
  | 'DENIED_USER_INACTIVE'
  | 'DENIED_TENANT_INACTIVE'
  | 'DENIED_ORGANIZATION_SCOPE'
  | 'DENIED_BRANCH_SCOPE'
  | 'DENIED_WAREHOUSE_SCOPE'
  | 'DENIED_FIELD_ACCESS';

/**
 * Centralized Salesforce-inspired policy evaluation:
 * - Profiles provide baseline permissions; permission sets are additive.
 * - Role hierarchy NEVER bypasses object, license, feature, or branch/warehouse restrictions.
 * - Fails closed on any missing or inactive boundary.
 */
export function evaluateEffectiveAccess(input: EffectiveAccessInput): EffectiveAccessDecision {
  if (!input.userActive) {
    return 'DENIED_USER_INACTIVE';
  }
  if (!input.tenantActive) {
    return 'DENIED_TENANT_INACTIVE';
  }

  const effectiveGrants = Array.from(
    new Set([...input.profilePermissions, ...input.permissionSetGrants])
  );

  const baseDecision = decide({
    identity: input.identity,
    membership: input.membership,
    license: input.license,
    feature: input.feature,
    permission: input.requiredPermission,
    grants: effectiveGrants,
    targetTenantId: input.targetTenantId,
    now: input.now,
    write: input.write
  });

  if (baseDecision !== 'ALLOW') {
    return baseDecision;
  }

  if (
    input.targetOrganizationId &&
    (!input.allowedOrganizations || !input.allowedOrganizations.includes(input.targetOrganizationId))
  ) {
    return 'DENIED_ORGANIZATION_SCOPE';
  }

  if (
    input.targetBranchId &&
    (!input.allowedBranches || !input.allowedBranches.includes(input.targetBranchId))
  ) {
    return 'DENIED_BRANCH_SCOPE';
  }

  if (
    input.targetWarehouseId &&
    (!input.allowedWarehouses || !input.allowedWarehouses.includes(input.targetWarehouseId))
  ) {
    return 'DENIED_WAREHOUSE_SCOPE';
  }

  if (input.targetField) {
    const policy = input.fieldPolicies?.find(
      (fp) =>
        fp.objectName === input.targetField!.objectName &&
        fp.fieldName === input.targetField!.fieldName
    );
    if (!policy) {
      return 'DENIED_FIELD_ACCESS';
    }
    if (input.targetField.mode === 'READ' && !policy.canRead) {
      return 'DENIED_FIELD_ACCESS';
    }
    if (input.targetField.mode === 'EDIT' && !policy.canEdit) {
      return 'DENIED_FIELD_ACCESS';
    }
  }

  return 'ALLOW';
}

export type SubscriptionStatus =
  | 'TRIAL'
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'PAST_DUE'
  | 'SUSPENDED'
  | 'EXPIRED'
  | 'CANCELLED';

const VALID_SUBSCRIPTION_TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  TRIAL: ['ACTIVE', 'GRACE_PERIOD', 'EXPIRED', 'SUSPENDED', 'CANCELLED'],
  ACTIVE: ['ACTIVE', 'GRACE_PERIOD', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'],
  GRACE_PERIOD: ['ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'],
  PAST_DUE: ['ACTIVE', 'GRACE_PERIOD', 'SUSPENDED', 'EXPIRED', 'CANCELLED'],
  SUSPENDED: ['ACTIVE', 'EXPIRED', 'CANCELLED'],
  EXPIRED: ['ACTIVE', 'GRACE_PERIOD', 'CANCELLED'],
  CANCELLED: []
};

export function isValidSubscriptionTransition(
  fromStatus: SubscriptionStatus,
  toStatus: SubscriptionStatus
): boolean {
  return VALID_SUBSCRIPTION_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false;
}

export interface LicenseTypePolicy {
  id: string;
  code?: string;
  active: boolean;
  allowedModules: readonly string[];
  maxPermissions: number;
  userCapacity: number;
  apiAccess: boolean;
  desktopAccess: boolean;
  mobileAccess: boolean;
  isReadOnly: boolean;
}

export interface EntitlementAccessInput extends EffectiveAccessInput {
  subscription: {
    tenantId: string;
    status: SubscriptionStatus;
    endsAt: string;
    graceEndsAt?: string | null;
  } | null;
  userLicense: {
    tenantId: string;
    userId: string;
    active: boolean;
    expiresAt?: string | null;
    allowedModules?: readonly string[];
  } | null;
  licenseType?: LicenseTypePolicy | null;
  channel?: 'WEB' | 'API' | 'DESKTOP' | 'MOBILE';
  moduleCode?: string;
  moduleImplemented: boolean;
}

export type EntitlementAccessDecision =
  | EffectiveAccessDecision
  | 'DENIED_SUBSCRIPTION'
  | 'DENIED_USER_LICENSE'
  | 'DENIED_LICENSE_TYPE_INACTIVE'
  | 'DENIED_LICENSE_MAX_PERMISSIONS'
  | 'DENIED_CHANNEL_ACCESS'
  | 'DENIED_MODULE_NOT_IN_LICENSE'
  | 'DENIED_MODULE_UNIMPLEMENTED';

/**
 * Centralized 8-condition entitlement evaluator:
 * 1. Active user
 * 2. Active tenant membership
 * 3. Valid tenant subscription (TRIAL/ACTIVE/GRACE_PERIOD within validity)
 * 4. Valid user license assignment & configurable license type (active, non-expired, read-only, capacity, max permissions, channel & module restrictions)
 * 5. Enabled tenant feature
 * 6. Available product module (implementation_available = true)
 * 7. Required user permissions (bounded by maxPermissions)
 * 8. Authorized record & organizational scope (branches, warehouses, fields)
 */
export function evaluateEntitlementAccess(input: EntitlementAccessInput): EntitlementAccessDecision {
  const now = input.now ?? Date.now();

  if (!input.userActive) {
    return 'DENIED_USER_INACTIVE';
  }
  if (!input.tenantActive) {
    return 'DENIED_TENANT_INACTIVE';
  }

  if (!input.subscription || input.subscription.tenantId !== input.targetTenantId) {
    return 'DENIED_SUBSCRIPTION';
  }
  const subStatus = input.subscription.status;
  const subEnds = Date.parse(input.subscription.endsAt);
  const graceEnds = input.subscription.graceEndsAt ? Date.parse(input.subscription.graceEndsAt) : NaN;
  const subValid =
    ((subStatus === 'ACTIVE' || subStatus === 'TRIAL') && Number.isFinite(subEnds) && subEnds > now) ||
    (subStatus === 'GRACE_PERIOD' && Number.isFinite(graceEnds) && graceEnds > now);
  if (!subValid) {
    return 'DENIED_SUBSCRIPTION';
  }

  const ul = input.userLicense;
  if (
    !ul ||
    !ul.active ||
    ul.tenantId !== input.targetTenantId ||
    ul.userId !== input.identity?.id ||
    !ul.expiresAt ||
    !Number.isFinite(Date.parse(ul.expiresAt)) ||
    Date.parse(ul.expiresAt) <= now
  ) {
    return 'DENIED_USER_LICENSE';
  }

  const lt = input.licenseType;
  if (lt !== undefined) {
    if (!lt || !lt.active || lt.userCapacity < 1) {
      return 'DENIED_LICENSE_TYPE_INACTIVE';
    }
    if (lt.isReadOnly && input.write) {
      return 'DENIED_READ_ONLY';
    }
    if (input.channel === 'API' && !lt.apiAccess) {
      return 'DENIED_CHANNEL_ACCESS';
    }
    if (input.channel === 'DESKTOP' && !lt.desktopAccess) {
      return 'DENIED_CHANNEL_ACCESS';
    }
    if (input.channel === 'MOBILE' && !lt.mobileAccess) {
      return 'DENIED_CHANNEL_ACCESS';
    }
    const effectiveGrantCount = new Set([
      ...input.profilePermissions,
      ...input.permissionSetGrants
    ]).size;
    if (effectiveGrantCount > lt.maxPermissions) {
      return 'DENIED_LICENSE_MAX_PERMISSIONS';
    }
    if (input.moduleCode && !lt.allowedModules.includes(input.moduleCode)) {
      return 'DENIED_MODULE_NOT_IN_LICENSE';
    }
  } else if (input.moduleCode && ul.allowedModules && !ul.allowedModules.includes(input.moduleCode)) {
    return 'DENIED_MODULE_NOT_IN_LICENSE';
  }

  if (!input.moduleImplemented) {
    return 'DENIED_MODULE_UNIMPLEMENTED';
  }

  return evaluateEffectiveAccess(input);
}

/**
 * Atomic quota enforcement check.
 */
export function canAllocateQuota(usedCount: number, limitValue: number, delta = 1): boolean {
  if (!Number.isInteger(usedCount) || !Number.isInteger(limitValue) || !Number.isInteger(delta)) {
    return false;
  }
  if (usedCount < 0 || limitValue < 0 || delta < 0) {
    return false;
  }
  return usedCount + delta <= limitValue;
}

export {
  validateRuleExpressionAst,
  evaluateRuleExpressionAst,
  validateAndNormalizeFieldValue,
  type AstValidationResult,
  type FieldValidationResult
} from './customization.js';
export {
  validateWorkflowGraph,
  type WorkflowGraphValidationResult
} from './automation.js';
