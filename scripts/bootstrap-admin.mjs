import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createDatabasePool } from '../packages/database/dist/index.js';

/**
 * Reads a secret interactively with masked '*' feedback when stdin is a TTY,
 * falling back cleanly to line reading for non-TTY stdin. Never echoes plaintext characters.
 */
async function promptSecret(promptText) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    const rl = readline.createInterface({ input, output });
    try {
      return await rl.question(promptText);
    } finally {
      rl.close();
    }
  }

  return await new Promise((resolve, reject) => {
    output.write(promptText);
    let value = '';
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');

    const cleanup = () => {
      input.removeListener('data', onData);
      input.setRawMode(wasRaw);
      input.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          output.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          // Ctrl+C
          cleanup();
          output.write('\n');
          reject(new Error('Bootstrap cancelled by operator.'));
          return;
        }
        if (ch === '\u0008' || ch === '\u007f') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            output.write('\b \b');
          }
          continue;
        }
        if (ch >= ' ') {
          value += ch;
          output.write('*');
        }
      }
    };

    input.on('data', onData);
  });
}

/**
 * Interactive, non-hardcoded SUPER_ADMIN bootstrap using Better Auth's official password hasher
 * and internal adapter with masked password input. Never logs or hardcodes passwords.
 */
async function bootstrapSuperAdmin() {
  const env = parseEnv(process.env);
  const adminDbUrl = process.env.ADMIN_DATABASE_URL?.trim();
  const bundle = createBetterAuthInstance(env);
  if (!bundle || !adminDbUrl) {
    throw new Error('ADMIN_DATABASE_URL, AUTH_DATABASE_URL, and BETTER_AUTH_SECRET are required');
  }

  let email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  let password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'Platform Super Admin';

  if (!email) {
    const rl = readline.createInterface({ input, output });
    try {
      email = (await rl.question('Super Admin Email: ')).trim();
    } finally {
      rl.close();
    }
  }

  if (!password) {
    const first = await promptSecret('Super Admin Password (min 12 chars, input masked): ');
    const confirm = await promptSecret('Confirm Super Admin Password: ');
    if (first !== confirm) {
      throw new Error('Passwords do not match. Re-run bootstrap safely.');
    }
    password = first;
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

  const adminPool = createDatabasePool({ connectionString: adminDbUrl, max: 1 });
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
