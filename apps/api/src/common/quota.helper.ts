import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';

export type QuotaMetricCode =
  | 'active_users'
  | 'organizations'
  | 'branches'
  | 'warehouses'
  | 'custom_objects'
  | 'custom_fields'
  | 'api_requests'
  | 'file_storage_mb'
  | 'automation_executions';

export const OPERATIONAL_QUOTA_METRICS: readonly QuotaMetricCode[] = [
  'active_users',
  'organizations',
  'branches',
  'warehouses',
  'custom_objects',
  'custom_fields',
  'automation_executions'
];

export const RESERVED_QUOTA_METRICS: readonly QuotaMetricCode[] = [
  'api_requests',
  'file_storage_mb'
];

function mapQuotaError(error: unknown, metricCode: QuotaMetricCode): never {
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('QUOTA_EXCEEDED:')) {
    const [, metric, used, limit] = message.split(':');
    throw new ConflictException(
      `Tenant quota exceeded for ${metric ?? metricCode} (${used ?? '?'} / ${limit ?? '?'})`
    );
  }
  if (message.startsWith('RESERVED_QUOTA_METRIC:')) {
    throw new BadRequestException(`Quota metric is reserved for future modules: ${metricCode}`);
  }
  if (message.startsWith('INVALID_QUOTA_METRIC:') || message.startsWith('INVALID_QUOTA_DELTA:')) {
    throw new BadRequestException(`Invalid quota adjustment for ${metricCode}`);
  }
  if (
    message.startsWith('TENANT_CONTEXT_REQUIRED') ||
    message.startsWith('ACTIVE_USER_REQUIRED') ||
    message.startsWith('TENANT_ADMIN_MEMBERSHIP_REQUIRED') ||
    message.startsWith('ACTIVE_TENANT_SUBSCRIPTION_REQUIRED') ||
    message.startsWith('UNAUTHORIZED_NEGATIVE_QUOTA_ADJUSTMENT') ||
    message.startsWith('INVITATION_QUOTA_CONTEXT_REQUIRED') ||
    message.startsWith('VALID_PENDING_INVITATION_REQUIRED') ||
    message.startsWith('INVITATION_QUOTA_ALREADY_CONSUMED') ||
    message.startsWith('INVITATION_RECIPIENT_MISMATCH') ||
    message.startsWith('USER_ALREADY_HAS_ACTIVE_LICENSE') ||
    message.startsWith('INVITATION_ACCEPT_CONTEXT_REQUIRED') ||
    message.startsWith('ACTIVE_LICENSE_TYPE_REQUIRED')
  ) {
    throw new ForbiddenException(`Unauthorized tenant quota or invitation operation: ${message.split(':')[0]}`);
  }
  throw error;
}

/**
 * Atomically checks and consumes (or releases when delta = -1 after resource revocation/deactivation)
 * tenant quota inside an open transaction via sv_control.consume_tenant_quota.
 */
export async function assertAndConsumeQuota(
  client: PoolClient,
  tenantId: string,
  metricCode: QuotaMetricCode,
  delta: 1 | -1 = 1
): Promise<{ usedCount: number; limitValue: number }> {
  try {
    const res = await client.query<{ used_count: string; limit_value: string }>(
      `SELECT used_count::text, limit_value::text
       FROM sv_control.consume_tenant_quota($1, $2, $3)`,
      [tenantId, metricCode, delta]
    );
    const row = res.rows[0];
    return {
      usedCount: Number(row?.used_count ?? 0),
      limitValue: Number(row?.limit_value ?? 0)
    };
  } catch (error) {
    mapQuotaError(error, metricCode);
  }
}

/**
 * Narrow onboarding helper to atomically consume one active_users seat when accepting a valid invitation.
 */
export async function consumeInvitationSeatQuota(
  client: PoolClient,
  tenantId: string,
  invitationId: string
): Promise<{ usedCount: number; limitValue: number }> {
  try {
    const res = await client.query<{ used_count: string; limit_value: string }>(
      `SELECT used_count::text, limit_value::text
       FROM sv_control.consume_invitation_seat_quota($1, $2)`,
      [tenantId, invitationId]
    );
    const row = res.rows[0];
    return {
      usedCount: Number(row?.used_count ?? 0),
      limitValue: Number(row?.limit_value ?? 0)
    };
  } catch (error) {
    mapQuotaError(error, 'active_users');
  }
}
