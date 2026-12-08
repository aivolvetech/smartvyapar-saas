import { Pool, type PoolClient } from 'pg';

export interface DatabasePoolConfig {
  connectionString: string;
  max?: number;
  connectionTimeoutMillis?: number;
  statementTimeoutMillis?: number;
}

export function createDatabasePool(config: DatabasePoolConfig): Pool {
  return new Pool({
    connectionString: config.connectionString,
    max: config.max ?? 10,
    connectionTimeoutMillis: config.connectionTimeoutMillis ?? 5000,
    statement_timeout: config.statementTimeoutMillis ?? 10000
  });
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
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
  } catch {
    return false;
  }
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
  for (const { pool, expectedRole } of checks) {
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
  }
}
