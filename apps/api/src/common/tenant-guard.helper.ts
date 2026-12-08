import { ForbiddenException } from '@nestjs/common';
import { canTenantAdmin } from '@sv/authorization';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import type { PoolClient } from 'pg';

export interface VerifiedTenantContext {
  tenantId: string;
  userId: string;
  role: 'OWNER' | 'ADMIN' | 'OPERATOR';
  grants: string[];
  licenseStatus: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED';
}

/**
 * Enforces steps 3-8 of tenant context verification inside the transaction:
 * active tenant status, active membership, active license, and (for writes/admin)
 * ACTIVE license + aal2 MFA for administrative actions.
 */
export async function verifyTenantContext(
  client: PoolClient,
  identity: AuthenticatedIdentity,
  tenantId: string,
  options: { write?: boolean; admin?: boolean } = {}
): Promise<VerifiedTenantContext> {
  const row = (
    await client.query<{
      role: 'OWNER' | 'ADMIN' | 'OPERATOR';
      active: boolean;
      grants: string[];
      tenant_status: string;
      license_status: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED' | null;
      expires_at: string | null;
    }>(
      `SELECT m.role, m.active, m.grants,
              t.status AS tenant_status,
              l.status AS license_status,
              l.expires_at
       FROM sv_control.membership m
       JOIN sv_control.tenant t ON t.id = m.tenant_id
       LEFT JOIN sv_control.license l ON l.tenant_id = m.tenant_id
       WHERE m.tenant_id = $1 AND m.user_id = $2`,
      [tenantId, identity.id]
    )
  ).rows[0];

  if (!row || !row.active || row.tenant_status !== 'ACTIVE') {
    throw new ForbiddenException('Active tenant membership required');
  }

  if (
    !row.license_status ||
    (row.license_status !== 'ACTIVE' && row.license_status !== 'READ_ONLY') ||
    !row.expires_at ||
    Date.parse(row.expires_at) <= Date.now()
  ) {
    throw new ForbiddenException('Valid tenant license required');
  }

  if (options.write && row.license_status !== 'ACTIVE') {
    throw new ForbiddenException('Active write license required');
  }

  if (options.admin) {
    const allowed = canTenantAdmin(
      identity,
      {
        tenantId,
        userId: identity.id,
        active: row.active,
        role: row.role
      },
      tenantId
    );
    if (!allowed) {
      throw new ForbiddenException('Tenant administrator MFA (aal2) required');
    }
  }

  return {
    tenantId,
    userId: identity.id,
    role: row.role,
    grants: row.grants,
    licenseStatus: row.license_status
  };
}
