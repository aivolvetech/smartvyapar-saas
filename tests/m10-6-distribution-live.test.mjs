import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import pg from 'pg';

const hasAdminDb = Boolean(process.env.ADMIN_DATABASE_URL && !process.env.ADMIN_DATABASE_URL.includes('PASSWORD'));
const skipReason = hasAdminDb ? false : 'BLOCKED: disposable PostgreSQL ADMIN_DATABASE_URL is not configured';

test('live PostgreSQL: M10.6 migrations are applied with matching checksums', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    for (const file of ['041_m10_6_distribution_management.sql', '042_m10_6_distribution_domain_integrations.sql']) {
      const row = (await pool.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', [file])).rows[0];
      assert.ok(row, `${file} was not recorded`);
      const expected = crypto.createHash('sha256').update(fs.readFileSync(`packages/database/migrations/${file}`)).digest('hex');
      assert.equal(row.checksum, expected);
    }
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

test('live PostgreSQL: distribution records expose authoritative domain links', { skip: skipReason }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  try {
    const order = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='sv_data' AND table_name='distribution_order' AND column_name IN ('sales_document_id','delivery_document_id','invoice_document_id','return_document_id','credit_note_id')`)).rows;
    const collection = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='sv_data' AND table_name='distribution_collection' AND column_name IN ('sales_invoice_id','accounting_voucher_id','accounting_allocation_id','reversal_journal_id')`)).rows;
    assert.equal(order.length, 5);
    assert.equal(collection.length, 4);
  } finally {
    await pool.end();
  }
});
