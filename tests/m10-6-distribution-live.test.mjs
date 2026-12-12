import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import pg from 'pg';

const hasAdminDb = Boolean(process.env.ADMIN_DATABASE_URL && !process.env.ADMIN_DATABASE_URL.includes('PASSWORD'));
const skipReason = hasAdminDb ? false : 'BLOCKED: disposable PostgreSQL ADMIN_DATABASE_URL is not configured';

test('live PostgreSQL: M10.6 migration is applied with matching checksum', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    const row = (await pool.query("SELECT checksum FROM sv_control.schema_migrations WHERE version='041_m10_6_distribution_management.sql'")).rows[0];
    assert.ok(row, 'migration 041 was not recorded');
    const expected = crypto.createHash('sha256').update(fs.readFileSync('packages/database/migrations/041_m10_6_distribution_management.sql')).digest('hex');
    assert.equal(row.checksum, expected);
  } finally {
    await pool.end();
  }
});

test('live PostgreSQL: distribution tables are forced-RLS and collection/order guards exist', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    const rows = (await pool.query(`
      SELECT c.relname, c.relforcerowsecurity,
             EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND t.tgname IN ('distribution_collection_guard','distribution_order_guard','distribution_order_line_guard')) AS has_guard
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='sv_data' AND c.relname IN ('distribution_territory','distribution_route','distribution_route_stop','distribution_order','distribution_order_line','distribution_collection')
      ORDER BY c.relname`)).rows;
    assert.equal(rows.length, 6);
    assert.ok(rows.every((row) => row.relforcerowsecurity));
    assert.ok(rows.some((row) => row.relname === 'distribution_collection' && row.has_guard));
    assert.ok(rows.some((row) => row.relname === 'distribution_order' && row.has_guard));
    assert.ok(rows.some((row) => row.relname === 'distribution_order_line' && row.has_guard));
  } finally {
    await pool.end();
  }
});
