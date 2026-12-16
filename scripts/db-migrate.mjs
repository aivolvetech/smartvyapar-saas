import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = path.resolve('packages/database/migrations');

export function listOrderedMigrations(dir = MIGRATIONS_DIR) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const seenPrefixes = new Set();
  const parsed = [];

  for (const file of files) {
    const match = file.match(/^(\d{3})_([a-z0-9_]+)\.sql$/i);
    if (!match) {
      throw new Error(`Invalid migration filename format: ${file}`);
    }
    const prefix = match[1];
    if (seenPrefixes.has(prefix)) {
      throw new Error(`Duplicate migration prefix detected: ${prefix} (${file})`);
    }
    seenPrefixes.add(prefix);
    const fullPath = path.join(dir, file);
    const rawSql = fs.readFileSync(fullPath, 'utf8');
    const sql = rawSql.replace(/\r\n/g, '\n');
    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
    const legacyCrlfChecksum = createHash('sha256').update(sql.replace(/\n/g, '\r\n'), 'utf8').digest('hex');
    parsed.push({ prefix, file, fullPath, sql, checksum, legacyCrlfChecksum });
  }

  return parsed;
}

export async function runMigrations(connectionString) {
  if (!connectionString) {
    throw new Error('MIGRATION_DATABASE_URL is required');
  }
  const migrations = listOrderedMigrations().filter((m) => m.prefix !== '000');
  const pool = new pg.Pool({ connectionString, max: 2 });

  try {
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS sv_control;
      CREATE TABLE IF NOT EXISTS sv_control.schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    for (const migration of migrations) {
      const existing = await pool.query(
        'SELECT checksum FROM sv_control.schema_migrations WHERE version = $1',
        [migration.file]
      );
      if (existing.rowCount && existing.rows[0]) {
        const stored = existing.rows[0].checksum;
        if (stored !== migration.checksum && stored !== migration.legacyCrlfChecksum) {
          throw new Error(`Migration checksum mismatch for ${migration.file}`);
        }
        console.info(`[skip] ${migration.file} already applied`);
        continue;
      }

      console.info(`[apply] ${migration.file}`);
      await pool.query(migration.sql);
      await pool.query(
        'INSERT INTO sv_control.schema_migrations (version, checksum) VALUES ($1, $2)',
        [migration.file, migration.checksum]
      );
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMigrations(process.env.MIGRATION_DATABASE_URL);
}
