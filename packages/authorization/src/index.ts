import type { AuthenticatedIdentity, LicenseStatus } from '@sv/shared-types';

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
 * Platform administration requires an active platform operator record AND MFA (aal2).
 */
export function canPlatformAdmin(
  identity: AuthenticatedIdentity | null,
  operator: OperatorRecord | null
): boolean {
  return (
    Boolean(identity?.id) &&
    identity?.aal === 'aal2' &&
    operator?.active === true &&
    operator.userId === identity?.id
  );
}

/**
 * Tenant administrative actions (OWNER / ADMIN) require active membership AND MFA (aal2).
 */
export function canTenantAdmin(
  identity: AuthenticatedIdentity | null,
  membership: (MembershipRecord & { role: string }) | null,
  targetTenantId: string
): boolean {
  return (
    Boolean(identity?.id) &&
    identity?.aal === 'aal2' &&
    membership?.active === true &&
    membership.userId === identity?.id &&
    membership.tenantId === targetTenantId &&
    (membership.role === 'OWNER' || membership.role === 'ADMIN')
  );
}
