import dns from 'node:dns';
import net from 'node:net';
import { Pool, type PoolClient } from 'pg';

// Avoid dual-stack IPv6 stalls on networks without IPv6 routing to managed PostgreSQL endpoints.
dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

export interface DatabasePoolConfig {
  connectionString: string;
  max?: number;
  connectionTimeoutMillis?: number;
  statementTimeoutMillis?: number;
  idleTimeoutMillis?: number;
}

export function isTransientDatabaseConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code ?? '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'ECONNREFUSED', '57P01', '57P02', '57P03'].includes(code)) {
    return true;
  }
  const message = String((error as { message?: unknown }).message ?? '');
  return /Connection terminated unexpectedly|timeout expired|ECONNRESET|ETIMEDOUT/i.test(message);
}

export function createDatabasePool(config: DatabasePoolConfig): Pool {
  const pool = new Pool({
    connectionString: config.connectionString,
    max: config.max ?? 10,
    connectionTimeoutMillis: config.connectionTimeoutMillis ?? 30000,
    statement_timeout: config.statementTimeoutMillis ?? 30000,
    idleTimeoutMillis: config.idleTimeoutMillis ?? 20000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000
  });
  pool.on('error', (err: Error) => {
    console.warn(`PostgreSQL pool idle client notice: ${err.message}`);
  });
  return pool;
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  const onClientError = () => {
    broken = true;
  };
  client.on('error', onClientError);
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.off('error', onClientError);
    client.release(broken);
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function withTenantScope<T>(
  pool: Pool,
  userId: string,
  tenantId: string | null,
  work: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!UUID_REGEX.test(userId)) {
    throw new Error('Invalid userId for tenant scope');
  }
  if (tenantId !== null && !UUID_REGEX.test(tenantId)) {
    throw new Error('Invalid tenantId for tenant scope');
  }
  return withTransaction(pool, async (client) => {
    await client.query(
      "SELECT set_config('sv.user_id', $1, true), set_config('sv.tenant_id', $2, true)",
      [userId, tenantId ?? '']
    );
    return work(client);
  });
}

export async function checkDatabaseConnectivity(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch (error) {
    if (isTransientDatabaseConnectionError(error)) {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

const DECIMAL_REGEX = /^-?\d+(?:\.\d{1,6})?$/;

/**
 * Enforces exact decimal string representation for monetary values (never IEEE-754 floats).
 */
export function assertValidMonetaryDecimal(value: unknown, fieldName = 'amount'): string {
  if (typeof value !== 'string' || !DECIMAL_REGEX.test(value.trim())) {
    throw new Error(`Invalid monetary decimal for ${fieldName}: expected exact decimal string`);
  }
  return value.trim();
}

export interface IdempotentExecutionResult<T> {
  replayed: boolean;
  statusCode: number;
  body: T;
}

/**
 * Executes a tenant-scoped operation idempotently inside an active transaction.
 * Rejects key reuse with a different requestHash.
 */
export async function executeIdempotent<T>(
  client: PoolClient,
  params: {
    tenantId: string;
    idempotencyKey: string;
    operation: string;
    requestHash: string;
    ttlSeconds?: number;
  },
  work: () => Promise<{ statusCode: number; body: T }>
): Promise<IdempotentExecutionResult<T>> {
  const { tenantId, idempotencyKey, operation, requestHash, ttlSeconds = 86400 } = params;
  const existing = await client.query<{
    request_hash: string;
    status: string;
    response_status: number | null;
    response_body: T | null;
  }>(
    `SELECT request_hash, status, response_status, response_body
     FROM sv_data.idempotency_record
     WHERE tenant_id = $1 AND idempotency_key = $2
     FOR UPDATE`,
    [tenantId, idempotencyKey]
  );

  const row = existing.rows[0];
  if (row) {
    if (row.request_hash !== requestHash) {
      throw new Error('Idempotency key reused with different request payload');
    }
    if (row.status === 'COMPLETED' && row.response_status !== null && row.response_body !== null) {
      return {
        replayed: true,
        statusCode: row.response_status,
        body: row.response_body
      };
    }
    throw new Error('Concurrent or incomplete idempotent request in progress');
  }

  await client.query(
    `INSERT INTO sv_data.idempotency_record
       (tenant_id, idempotency_key, operation, request_hash, status, expires_at)
     VALUES ($1, $2, $3, $4, 'IN_PROGRESS', now() + make_interval(secs => $5))`,
    [tenantId, idempotencyKey, operation, requestHash, ttlSeconds]
  );

  const result = await work();
  await client.query(
    `UPDATE sv_data.idempotency_record
     SET status = 'COMPLETED', response_status = $3, response_body = $4::jsonb
     WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, idempotencyKey, result.statusCode, JSON.stringify(result.body)]
  );

  return {
    replayed: false,
    statusCode: result.statusCode,
    body: result.body
  };
}

/**
 * Atomically allocates the next sequential document number for a branch & document type.
 */
export async function allocateDocumentNumber(
  client: PoolClient,
  params: {
    tenantId: string;
    organizationId: string;
    branchId: string;
    documentType: string;
  }
): Promise<string> {
  const { tenantId, organizationId, branchId, documentType } = params;
  const updated = await client.query<{
    prefix: string;
    allocated: string;
    padding: number;
  }>(
    `UPDATE sv_data.number_sequence
     SET next_value = next_value + 1,
         version = version + 1
     WHERE tenant_id = $1
       AND organization_id = $2
       AND branch_id = $3
       AND document_type = $4
     RETURNING prefix, (next_value - 1)::text AS allocated, padding`,
    [tenantId, organizationId, branchId, documentType]
  );

  const row = updated.rows[0];
  if (!row) {
    throw new Error(`Number sequence not configured for ${documentType}`);
  }

  return `${row.prefix}${row.allocated.padStart(row.padding, '0')}`;
}

interface RoleCheckRow {
  name: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  owns: boolean;
}

/**
 * Verifies at startup that runtime database roles have no SUPERUSER, BYPASSRLS,
 * CREATEROLE, CREATEDB, or ownership of sv_control / sv_data objects.
 */
export async function assertRestrictedDatabaseRoles(
  checks: ReadonlyArray<{ pool: Pool; expectedRole: string }>
): Promise<void> {
  await Promise.all(
    checks.map(async ({ pool, expectedRole }) => {
      const result = await pool.query<RoleCheckRow>(
        `SELECT
          current_user AS name,
          rolsuper,
          rolbypassrls,
          rolcreaterole,
          rolcreatedb,
          EXISTS(
            SELECT 1
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('sv_control', 'sv_data')
              AND pg_has_role(c.relowner, 'MEMBER')
          ) AS owns
        FROM pg_roles
        WHERE rolname = current_user`
      );
      const row = result.rows[0];
      if (
        !row ||
        row.name !== expectedRole ||
        row.rolsuper ||
        row.rolbypassrls ||
        row.rolcreaterole ||
        row.rolcreatedb ||
        row.owns
      ) {
        throw new Error(`Unsafe runtime database role detected for expected role ${expectedRole}`);
      }
    })
  );
}
