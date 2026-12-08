import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

/**
 * Provisions restricted PostgreSQL roles on Neon/Postgres using ADMIN_DATABASE_URL
 * from apps/api/.env, generates cryptographic passwords & BETTER_AUTH_SECRET,
 * and writes ignored .env files without ever printing secrets to stdout.
 */
async function provisionNeon() {
  const apiEnvPath = path.resolve('apps/api/.env');
  if (!fs.existsSync(apiEnvPath)) {
    throw new Error('apps/api/.env not found. Create it with ADMIN_DATABASE_URL first.');
  }

  const rawEnv = fs.readFileSync(apiEnvPath, 'utf8');
  const adminMatch = rawEnv.match(/^ADMIN_DATABASE_URL=(.+)$/m);
  const adminUrl = adminMatch?.[1]?.trim();
  if (!adminUrl || adminUrl.includes('PASSWORD')) {
    throw new Error('Valid ADMIN_DATABASE_URL is required in apps/api/.env');
  }

  const parsed = new URL(adminUrl);
  const directHost = parsed.hostname;
  const pooledHost = directHost.includes('-pooler.')
    ? directHost
    : directHost.replace(/^([^.]+)\./, '$1-pooler.');
  const dbName = parsed.pathname.slice(1) || 'neondb';

  const roles = ['sv_migrator', 'sv_auth_api', 'sv_tenant_api', 'sv_platform_api', 'sv_worker_api'];
  const passwords = Object.fromEntries(
    roles.map((r) => [r, randomBytes(24).toString('base64url')])
  );
  const betterAuthSecret = randomBytes(32).toString('hex');

  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    const rolesSql = fs.readFileSync(
      path.resolve('packages/database/migrations/000_roles_and_privileges.sql'),
      'utf8'
    );
    await pool.query(rolesSql);

    for (const role of roles) {
      const escaped = passwords[role].replaceAll("'", "''");
      await pool.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD '${escaped}'`);
    }
    await pool.query(`GRANT sv_migrator TO CURRENT_USER`);
    await pool.query(`GRANT CREATE, CONNECT ON DATABASE "${dbName}" TO sv_migrator`);
    await pool.query(
      `GRANT CONNECT ON DATABASE "${dbName}" TO sv_auth_api, sv_tenant_api, sv_platform_api, sv_worker_api`
    );
    console.info('Provisioned restricted Neon roles (credentials not logged).');
  } finally {
    await pool.end();
  }

  const buildUrl = (role, host) =>
    `postgresql://${role}:${encodeURIComponent(passwords[role])}@${host}/${dbName}?sslmode=verify-full`;

  const nextApiEnv = [
    'NODE_ENV=development',
    'PORT=3100',
    'HOST=127.0.0.1',
    'AUTH_PROVIDER=better_auth',
    'BETTER_AUTH_URL=http://127.0.0.1:3100',
    `BETTER_AUTH_SECRET=${betterAuthSecret}`,
    `ADMIN_DATABASE_URL=${adminUrl}`,
    `MIGRATION_DATABASE_URL=${buildUrl('sv_migrator', directHost)}`,
    `AUTH_DATABASE_URL=${buildUrl('sv_auth_api', pooledHost)}`,
    `TENANT_DATABASE_URL=${buildUrl('sv_tenant_api', pooledHost)}`,
    `PLATFORM_DATABASE_URL=${buildUrl('sv_platform_api', pooledHost)}`,
    `WORKER_DATABASE_URL=${buildUrl('sv_worker_api', pooledHost)}`,
    'CLIENT_WEB_ORIGIN=http://127.0.0.1:5173',
    'PLATFORM_ADMIN_ORIGIN=http://127.0.0.1:5174'
  ].join('\n');

  fs.writeFileSync(apiEnvPath, `${nextApiEnv}\n`, 'utf8');

  const frontendEnv = [
    'VITE_AUTH_PROVIDER=better_auth',
    'VITE_BETTER_AUTH_URL=http://127.0.0.1:3100',
    'VITE_API_URL=http://127.0.0.1:3100/v1'
  ].join('\n');

  fs.writeFileSync(path.resolve('apps/client-web/.env'), `${frontendEnv}\n`, 'utf8');
  fs.writeFileSync(path.resolve('apps/platform-admin/.env'), `${frontendEnv}\n`, 'utf8');
  console.info('Updated ignored .env files for api, client-web, and platform-admin.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await provisionNeon();
}
