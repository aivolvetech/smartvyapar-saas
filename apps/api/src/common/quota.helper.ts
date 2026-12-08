import { BadRequestException, ConflictException } from '@nestjs/common';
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
  'warehouses'
];

export const RESERVED_QUOTA_METRICS: readonly QuotaMetricCode[] = [
  'custom_objects',
  'custom_fields',
  'api_requests',
  'file_storage_mb',
  'automation_executions'
];

/**
 * Atomically checks and consumes (or releases when delta < 0) tenant quota inside an open transaction
 * via sv_control.consume_tenant_quota (row-level FOR UPDATE lock + fail-closed limit enforcement).
 */
export async function assertAndConsumeQuota(
  client: PoolClient,
  tenantId: string,
  metricCode: QuotaMetricCode,
  delta = 1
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
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('QUOTA_EXCEEDED:')) {
      const [, metric, used, limit] = message.split(':');
      throw new ConflictException(
        `Tenant quota exceeded for ${metric ?? metricCode} (${used ?? '?'} / ${limit ?? '?'})`
      );
    }
    if (message.startsWith('INVALID_QUOTA_METRIC:')) {
      throw new BadRequestException(`Unsupported quota metric: ${metricCode}`);
    }
    throw error;
  }
}
