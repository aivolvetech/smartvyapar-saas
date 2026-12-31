import { ForbiddenException } from '@nestjs/common';
import { canPlatformRole } from '@sv/authorization';
import type { AuthenticatedIdentity, PlatformRole } from '@sv/shared-types';
import type { PoolClient } from 'pg';

export interface VerifiedPlatformOperator {
  userId: string;
  role: PlatformRole;
}

/**
 * Verifies an active, authorized platform operator account and portal scope
 * without requiring MFA (aal2). Used ONLY by /v1/platform/auth/session so the
 * Platform Admin UI can gate MFA enrollment / step-up solely to real operators.
 */
export async function verifyPlatformOperatorSession(
  client: PoolClient,
  identity: AuthenticatedIdentity
): Promise<VerifiedPlatformOperator> {
  if (!identity.id || identity.portalScope !== 'PLATFORM') {
    throw new ForbiddenException('Platform operator portal session required');
  }

  const row = (
    await client.query<{ userId: string; role: PlatformRole }>(
      `SELECT user_id AS "userId", role::text AS role
       FROM sv_control.get_active_platform_operator($1)`,
      [identity.id]
    )
  ).rows[0];

  if (!row) {
    throw new ForbiddenException('Platform operator authorization required');
  }

  return row;
}

export async function verifyPlatformOperator(
  client: PoolClient,
  identity: AuthenticatedIdentity,
  allowedRoles?: readonly PlatformRole[]
): Promise<VerifiedPlatformOperator> {
  if (identity.portalScope === 'CLIENT') {
    throw new ForbiddenException('Platform operator portal session required');
  }

  const activeUser =
    (
      await client.query<{ ok: boolean }>(`SELECT sv_auth.is_user_active($1) AS ok`, [identity.id])
    ).rows[0]?.ok === true;
  if (!activeUser) {
    throw new ForbiddenException('Platform operator MFA and authorized role required');
  }

  const row = (
    await client.query<{ userId: string; active: boolean; role: PlatformRole }>(
      `SELECT user_id AS "userId", active, role
       FROM sv_control.operator
       WHERE user_id = $1`,
      [identity.id]
    )
  ).rows[0];

  if (!canPlatformRole(identity, row ?? null, allowedRoles)) {
    throw new ForbiddenException('Platform operator MFA and authorized role required');
  }

  return {
    userId: row!.userId,
    role: row!.role
  };
}
