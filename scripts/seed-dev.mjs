import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export function assertDevelopmentSeedingAllowed(env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run demo seed script in NODE_ENV=production');
  }
  if (env.ALLOW_DEV_SEED !== 'true') {
    throw new Error('Set ALLOW_DEV_SEED=true explicitly to run development seed data');
  }
  if (!env.MIGRATION_DATABASE_URL) {
    throw new Error('MIGRATION_DATABASE_URL is required to apply development seed');
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  assertDevelopmentSeedingAllowed();
  const seedSql = fs.readFileSync(
    path.resolve('packages/database/seeds/dev_seed.sql'),
    'utf8'
  );
  const pool = new pg.Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    await pool.query(seedSql);
    console.info('Development seed applied successfully.');
  } finally {
    await pool.end();
  }
}
