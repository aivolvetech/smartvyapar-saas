import { ForbiddenException } from '@nestjs/common';
import { canPlatformRole } from '@sv/authorization';
import type { AuthenticatedIdentity, PlatformRole } from '@sv/shared-types';
import type { PoolClient } from 'pg';

export interface VerifiedPlatformOperator {
  userId: string;
  role: PlatformRole;
}

export async function verifyPlatformOperator(
  client: PoolClient,
  identity: AuthenticatedIdentity,
  allowedRoles?: readonly PlatformRole[]
): Promise<VerifiedPlatformOperator> {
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
