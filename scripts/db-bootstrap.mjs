import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { runMigrations } from './db-migrate.mjs';

async function bootstrapDatabase() {
  const adminUrl = process.env.ADMIN_DATABASE_URL;
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;

  if (!adminUrl || !migrationUrl) {
    throw new Error(
      'ADMIN_DATABASE_URL (for 000_roles_and_privileges.sql) and MIGRATION_DATABASE_URL (for 001..004) are required.'
    );
  }

  const rolesSql = fs.readFileSync(
    path.resolve('packages/database/migrations/000_roles_and_privileges.sql'),
    'utf8'
  );

  const adminPool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    console.info('[bootstrap] Applying 000_roles_and_privileges.sql...');
    await adminPool.query(rolesSql);
  } finally {
    await adminPool.end();
  }

  await runMigrations(migrationUrl);
  console.info('[bootstrap] Database bootstrap and migrations complete.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bootstrapDatabase();
}
