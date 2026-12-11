import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const database = 'smartvyapar_m103_qa';
const container = process.env.SMARTVYAPAR_QA_CONTAINER ?? 'sv-rdms-local-qa';
if (!/^sv-rdms-[a-z0-9-]{1,40}$/.test(container))
  throw new Error('Invalid local QA container name');
const ownerLabel = 'com.aivolvetech.smartvyapar.local-qa';
const port = process.env.SMARTVYAPAR_QA_PORT ?? '55433';
if (!/^55[0-9]{3}$/.test(port)) throw new Error('Local QA port must be in 55000–55999');
const directory = resolve(process.env.SMARTVYAPAR_QA_DIR ?? resolve(tmpdir(), container));
const postgresFile = resolve(directory, 'postgres.env');
const appFile = resolve(directory, 'app.env');
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
const secret = () => randomBytes(32).toString('hex');
const roleNames = {
  MIGRATION: 'sv_migrator',
  AUTH: 'sv_auth_api',
  TENANT: 'sv_tenant_api',
  PLATFORM: 'sv_platform_api',
  WORKER: 'sv_worker_api'
};

function requireSuccess(result, message) {
  if (result.status !== 0) throw new Error(message, { cause: result.error });
  return result.stdout?.trim() ?? '';
}

const daemon = requireSuccess(
  docker('info', '--format', '{{.ServerVersion}}'),
  'Docker is unavailable'
);
console.info(`Using Docker ${daemon}`);
const existing = docker(
  'container',
  'inspect',
  '--format',
  `{{ index .Config.Labels "${ownerLabel}" }}`,
  container
);
if (existing.status === 0 && existing.stdout.trim() !== 'true') {
  throw new Error(`Container ${container} is reserved for this QA script`);
}

mkdirSync(directory, { recursive: true, mode: 0o700 });
if (existing.status === 0 && (!existsSync(postgresFile) || !existsSync(appFile))) {
  throw new Error('Existing QA container requires its original local configuration directory');
}
if (!existsSync(postgresFile)) {
  writeFileSync(postgresFile, `POSTGRES_PASSWORD=${secret()}\nPOSTGRES_DB=${database}\n`, {
    mode: 0o600,
    flag: 'wx'
  });
}
const postgresConfig = parseEnv(readFileSync(postgresFile, 'utf8'));
function connectionUrl(user, password) {
  return `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`;
}
if (!existsSync(appFile)) {
  const app = [
    'NODE_ENV=development',
    'AUTH_PROVIDER=better_auth',
    'BETTER_AUTH_URL=http://127.0.0.1:3100',
    `BETTER_AUTH_SECRET=${secret()}`,
    `ADMIN_DATABASE_URL=${connectionUrl('postgres', postgresConfig.POSTGRES_PASSWORD)}`
  ];
  for (const [key, role] of Object.entries(roleNames))
    app.push(`${key}_DATABASE_URL=${connectionUrl(role, secret())}`);
  writeFileSync(appFile, app.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
}
const app = parseEnv(readFileSync(appFile, 'utf8'));
for (const [key, role] of Object.entries({ ADMIN: 'postgres', ...roleNames })) {
  const url = new URL(app[`${key}_DATABASE_URL`]);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.port !== port ||
    url.pathname !== `/${database}` ||
    url.username !== role ||
    !/^[a-f0-9]{64}$/.test(url.password)
  ) {
    throw new Error(`Expected this script's local QA configuration for ${key}`);
  }
}
if (existing.status === 0) {
  requireSuccess(
    docker('start', container),
    'Unable to start the existing PostgreSQL QA container'
  );
} else {
  requireSuccess(
    docker(
      'run',
      '--detach',
      '--name',
      container,
      '--label',
      `${ownerLabel}=true`,
      '--env-file',
      postgresFile,
      '--publish',
      `127.0.0.1:${port}:5432`,
      'postgres:18-alpine'
    ),
    'Unable to create the PostgreSQL 18 QA container; check image access and whether port 55433 is in use'
  );
}

const admin = new pg.Client({
  connectionString: app.ADMIN_DATABASE_URL,
  connectionTimeoutMillis: 1000
});
for (let attempt = 0; attempt < 50; attempt++) {
  const result = docker(
    'exec',
    container,
    'pg_isready',
    '-h',
    '127.0.0.1',
    '-U',
    'postgres',
    '-d',
    database
  );
  if (result.status === 0) break;
  if (attempt === 49) throw new Error('Local PostgreSQL did not start');
  await delay(200);
}
await admin.connect();
try {
  await admin.query(
    readFileSync('packages/database/migrations/000_roles_and_privileges.sql', 'utf8')
  );
  for (const [key, role] of Object.entries(roleNames)) {
    const password = new URL(app[`${key}_DATABASE_URL`]).password;
    // PostgreSQL role passwords require a literal here. The alphabet and length were validated above.
    await admin.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}'`);
  }
  await admin.query(`GRANT CREATE, CONNECT ON DATABASE ${database} TO sv_migrator`);
} finally {
  await admin.end();
}

function run(script, additional = {}) {
  const child = spawnSync(process.execPath, [script], {
    env: { ...process.env, ...app, ...additional },
    stdio: 'inherit'
  });
  if (child.status !== 0)
    throw new Error(`QA setup step failed: ${script}`, { cause: child.error });
}
run('scripts/db-bootstrap.mjs');
run('scripts/db-migrate.mjs');
run('scripts/seed-dev.mjs', { ALLOW_DEV_SEED: 'true' });
console.info(`Local QA application configuration: ${appFile}`);
