import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';

/**
 * Interactive, non-hardcoded SUPER_ADMIN bootstrap using Better Auth's official password hasher
 * and internal adapter. Never logs or hardcodes passwords.
 */
async function bootstrapSuperAdmin() {
  const env = parseEnv(process.env);
  const bundle = createBetterAuthInstance(env);
  if (!bundle || !env.ADMIN_DATABASE_URL) {
    throw new Error('ADMIN_DATABASE_URL, AUTH_DATABASE_URL, and BETTER_AUTH_SECRET are required');
  }

  let email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  let password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'Platform Super Admin';

  if (!email || !password) {
    const rl = readline.createInterface({ input, output });
    try {
      if (!email) email = (await rl.question('Super Admin Email: ')).trim();
      if (!password) password = await rl.question('Super Admin Password (min 12 chars): ');
    } finally {
      rl.close();
    }
  }

  if (!email || !password || password.length < 12) {
    throw new Error('Valid email and password (>= 12 chars) are required.');
  }

  const ctx = await bundle.auth.$context;
  const hashedPassword = await ctx.password.hash(password);
  const existing = await ctx.internalAdapter.findUserByEmail(email.toLowerCase());

  let userId;
  if (existing?.user) {
    userId = existing.user.id;
  } else {
    const created = await ctx.internalAdapter.createUser({
      email: email.toLowerCase(),
      name,
      emailVerified: true
    });
    userId = created.id;
    await ctx.internalAdapter.linkAccount({
      userId,
      providerId: 'credential',
      accountId: userId,
      password: hashedPassword
    });
  }

  const adminPool = new pg.Pool({ connectionString: env.ADMIN_DATABASE_URL, max: 1 });
  try {
    await adminPool.query(
      `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
       VALUES ($1, lower($2), $3, 'ACTIVE', false)
       ON CONFLICT (id) DO NOTHING`,
      [userId, email, name]
    );
    await adminPool.query(
      `INSERT INTO sv_control.operator (user_id, email, role, active)
       VALUES ($1, lower($2), 'SUPER_ADMIN', true)
       ON CONFLICT (user_id) DO UPDATE SET role = 'SUPER_ADMIN', active = true`,
      [userId, email]
    );
    console.info(`SUPER_ADMIN bootstrapped (userId=${userId}). Complete TOTP MFA enrollment on first login.`);
  } finally {
    await adminPool.end();
    await bundle.pool.end();
  }
}

await bootstrapSuperAdmin();
