import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { EmailService } from '../apps/api/dist/notifications/email.service.js';
import { parseEnv } from '../apps/api/dist/config/env.js';

function createBaseEnv(overrides = {}) {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3100',
    HOST: '127.0.0.1',
    AUTH_PROVIDER: 'better_auth',
    BETTER_AUTH_URL: 'http://127.0.0.1:3100',
    CLIENT_WEB_ORIGIN: 'https://staging.aivolvetech.in',
    PLATFORM_ADMIN_ORIGIN: 'https://admin.staging.aivolvetech.in',
    ...overrides
  });
}

test('EmailService fails honestly with NOT_CONFIGURED when EMAIL_PROVIDER=none', async () => {
  const svc = new EmailService(createBaseEnv({ EMAIL_PROVIDER: 'none' }));
  const res = await svc.sendInvitationEmail({
    toEmail: 'admin@acme.in',
    recipientName: 'Aarav Shah',
    companyName: 'Acme Distributors Pvt Ltd',
    role: 'OWNER',
    activationToken: 'tok_test_1234567890_abcdefghijklmnopqrstuvwxyz',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });

  assert.equal(res.status, 'NOT_CONFIGURED');
  assert.equal(res.provider, 'none');
  assert.ok(res.error && res.error.includes('not configured'));
});

test('EmailService fails honestly with NOT_CONFIGURED when RESEND_API_KEY is missing', async () => {
  const svc = new EmailService(
    createBaseEnv({
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'Smart Vyapar RDMS <noreply@aivolvetech.in>'
    })
  );
  const res = await svc.sendInvitationEmail({
    toEmail: 'admin@acme.in',
    recipientName: 'Aarav Shah',
    companyName: 'Acme Distributors Pvt Ltd',
    role: 'OWNER',
    activationToken: 'tok_test_1234567890_abcdefghijklmnopqrstuvwxyz',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });

  assert.equal(res.status, 'NOT_CONFIGURED');
  assert.equal(res.provider, 'resend');
});

test('EmailService builds branded invitation email with activation link and no password', () => {
  const svc = new EmailService(
    createBaseEnv({
      SUPPORT_EMAIL: 'support@aivolvetech.in'
    })
  );
  const token = 'single_use_token_0123456789_abcdef';
  const mail = svc.buildInvitationEmail({
    toEmail: 'owner@example.in',
    recipientName: 'Priya <Owner>',
    companyName: 'Sunrise & Sons',
    role: 'OWNER',
    activationToken: token,
    expiresAt: '2027-01-01T00:00:00.000Z'
  });

  assert.ok(mail.subject.includes('Sunrise & Sons'));
  assert.ok(mail.text.includes(`https://staging.aivolvetech.in/?invite=${encodeURIComponent(token)}`));
  assert.ok(mail.text.includes('owner@example.in'));
  assert.ok(mail.text.includes('support@aivolvetech.in'));
  assert.ok(mail.html.includes('Sunrise &amp; Sons'));
  assert.ok(mail.html.includes('Priya &lt;Owner&gt;'));
  assert.ok(!mail.text.toLowerCase().includes('temporary password'));
});

test('EmailService delivers branded invitation over SMTP and handles unreachable SMTP cleanly', async () => {
  let receivedData = '';
  const server = net.createServer((socket) => {
    socket.write('220 mock-smtp.local ESMTP\r\n');
    let inData = false;
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        if (buf.includes('\r\n.\r\n')) {
          receivedData = buf;
          inData = false;
          buf = '';
          socket.write('250 2.0.0 Ok: queued\r\n');
        }
        return;
      }
      const lines = buf.split('\r\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('EHLO')) socket.write('250-mock-smtp.local\r\n250 OK\r\n');
        else if (line.startsWith('MAIL FROM:')) socket.write('250 2.1.0 Ok\r\n');
        else if (line.startsWith('RCPT TO:')) socket.write('250 2.1.5 Ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (line === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const svc = new EmailService(
      createBaseEnv({
        EMAIL_PROVIDER: 'smtp',
        EMAIL_FROM: 'Smart Vyapar RDMS <noreply@aivolvetech.in>',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(address.port),
        SMTP_SECURE: 'false'
      })
    );
    const token = 'smtp_token_0123456789_abcdefghijklmnop';
    const sent = await svc.sendInvitationEmail({
      toEmail: 'buyer@example.in',
      recipientName: 'Rohan Mehta',
      companyName: 'Mehta Trading Co',
      role: 'OWNER',
      activationToken: token,
      expiresAt: '2027-01-01T00:00:00.000Z'
    });

    assert.equal(sent.status, 'SENT', `SMTP delivery failed: ${sent.error ?? 'unknown error'}`);
    assert.equal(sent.provider, 'smtp');
    assert.ok(sent.messageId);
    assert.ok(receivedData.includes(`https://staging.aivolvetech.in/?invite=${encodeURIComponent(token)}`));
    assert.ok(receivedData.includes('Mehta Trading Co'));
    assert.ok(receivedData.includes('Rohan Mehta'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Closed port must return FAILED without crashing
  const failSvc = new EmailService(
    createBaseEnv({
      EMAIL_PROVIDER: 'smtp',
      EMAIL_FROM: 'Smart Vyapar RDMS <noreply@aivolvetech.in>',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(address.port),
      SMTP_SECURE: 'false'
    })
  );
  const failed = await failSvc.sendInvitationEmail({
    toEmail: 'buyer@example.in',
    recipientName: 'Rohan Mehta',
    companyName: 'Mehta Trading Co',
    role: 'OWNER',
    activationToken: 'smtp_token_0123456789_abcdefghijklmnop',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.provider, 'smtp');
  assert.ok(failed.error);
});
