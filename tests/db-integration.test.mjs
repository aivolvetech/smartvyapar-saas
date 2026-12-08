import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  allocateDocumentNumber,
  assertRestrictedDatabaseRoles,
  withTenantScope
} from '../packages/database/dist/index.js';

const hasLiveDb = Boolean(
  process.env.TENANT_DATABASE_URL &&
    process.env.PLATFORM_DATABASE_URL &&
    !process.env.TENANT_DATABASE_URL.includes('PASSWORD')
);

const skipReason = hasLiveDb
  ? false
  : 'BLOCKED: Live PostgreSQL (TENANT_DATABASE_URL / PLATFORM_DATABASE_URL) not configured locally';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const USER_ALPHA = '30000000-0000-4000-8000-000000000001';

test('live PostgreSQL: runtime roles have no SUPERUSER, BYPASSRLS, or table ownership', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  const platformPool = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
  try {
    await assertRestrictedDatabaseRoles([
      { pool: tenantPool, expectedRole: 'sv_tenant_api' },
      { pool: platformPool, expectedRole: 'sv_platform_api' }
    ]);
  } finally {
    await Promise.all([tenantPool.end(), platformPool.end()]);
  }
});

test('live PostgreSQL: cross-tenant RLS blocks Tenant A from reading or writing Tenant B', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  try {
    // Tenant A cannot read Tenant B organizations
    const readForeign = await withTenantScope(tenantPool, USER_ALPHA, TENANT_A, async (client) => {
      return (await client.query('SELECT id FROM sv_data.organization WHERE tenant_id = $1', [TENANT_B])).rows;
    });
    assert.equal(readForeign.length, 0);

    // Tenant A cannot insert under Tenant B
    await assert.rejects(() =>
      withTenantScope(tenantPool, USER_ALPHA, TENANT_A, async (client) => {
        await client.query(
          `INSERT INTO sv_data.organization (tenant_id, code, name, legal_name)
           VALUES ($1, 'EVIL', 'Evil Org', 'Evil LLC')`,
          [TENANT_B]
        );
      })
    );

    // Missing tenant context fails closed
    const missingCtx = await withTenantScope(tenantPool, USER_ALPHA, null, async (client) => {
      return (await client.query('SELECT id FROM sv_data.organization')).rows;
    });
    assert.equal(missingCtx.length, 0);
  } finally {
    await tenantPool.end();
  }
});

test('live PostgreSQL: sv_platform_api cannot read sv_data customer tables', { skip: skipReason }, async () => {
  const platformPool = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
  try {
    await assert.rejects(() => platformPool.query('SELECT id FROM sv_data.organization'));
  } finally {
    await platformPool.end();
  }
});

test('live PostgreSQL: concurrent number sequence allocation produces unique numbers', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL, max: 5 });
  try {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTenantScope(tenantPool, USER_ALPHA, TENANT_A, (client) =>
          allocateDocumentNumber(client, {
            tenantId: TENANT_A,
            organizationId: '40000000-0000-4000-8000-000000000001',
            branchId: '50000000-0000-4000-8000-000000000001',
            documentType: 'SALES_INVOICE'
          })
        )
      )
    );
    assert.equal(new Set(results).size, 5);
  } finally {
    await tenantPool.end();
  }
});

test('live PostgreSQL: cross-tenant UPDATE and DELETE are blocked by RLS', { skip: skipReason }, async () => {
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  try {
    const upd = await withTenantScope(tenantPool, USER_ALPHA, TENANT_A, async (client) => {
      return (
        await client.query(
          `UPDATE sv_data.organization SET name = 'Hijacked' WHERE tenant_id = $1`,
          [TENANT_B]
        )
      ).rowCount;
    });
    assert.equal(upd, 0);

    const del = await withTenantScope(tenantPool, USER_ALPHA, TENANT_A, async (client) => {
      return (
        await client.query(`DELETE FROM sv_data.organization WHERE tenant_id = $1`, [TENANT_B])
      ).rowCount;
    });
    assert.equal(del, 0);
  } finally {
    await tenantPool.end();
  }
});

test('live PostgreSQL: runtime roles cannot modify audit logs or alter schema', { skip: skipReason }, async () => {
  const platformPool = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
  const tenantPool = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL });
  try {
    await assert.rejects(() => platformPool.query(`DELETE FROM sv_control.audit`));
    await assert.rejects(() => tenantPool.query(`ALTER TABLE sv_data.organization ADD COLUMN x text`));
  } finally {
    await Promise.all([platformPool.end(), tenantPool.end()]);
  }
});
