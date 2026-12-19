import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

function generateTotp(secretBase32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export async function createBaUserWithSession(
  authBundle,
  adminPool,
  apiOrigin,
  origin,
  email,
  password
) {
  const ctx = await authBundle.auth.$context;
  const created = await ctx.internalAdapter.createUser({
    email,
    name: email.split('@')[0],
    emailVerified: true
  });
  await ctx.internalAdapter.linkAccount({
    userId: created.id,
    providerId: 'credential',
    accountId: created.id,
    password: await ctx.password.hash(password)
  });
  const userId = created.id;
  await adminPool.query(
    `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
     VALUES ($1, $2, $3, 'ACTIVE', true)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, status = 'ACTIVE', mfa_enabled = true`,
    [userId, email, email.split('@')[0]]
  );
  const signInRes = await fetch(`${apiOrigin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password })
  });
  assert.equal(signInRes.status, 200);
  const aal1Cookie = signInRes.headers.get('set-cookie')?.split(';')[0] ?? '';

  const enableRes = await fetch(`${apiOrigin}/api/auth/two-factor/enable`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: aal1Cookie, origin },
    body: JSON.stringify({ password })
  });
  assert.equal(enableRes.status, 200);
  const enableData = await enableRes.json();
  const secret = new URL(enableData.totpURI).searchParams.get('secret');
  assert.ok(secret);

  const vRes = await fetch(`${apiOrigin}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: aal1Cookie, origin },
    body: JSON.stringify({ code: generateTotp(secret) })
  });
  assert.equal(vRes.status, 200);
  const cookie = vRes.headers.get('set-cookie')?.split(';')[0] ?? aal1Cookie;
  return { id: userId, email, cookie, totpSecret: secret };
}
