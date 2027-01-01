import { Inject, Injectable, Optional } from '@nestjs/common';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { DEFAULT_BRANDING } from '@sv/shared-types';
import { APP_ENV, type AppEnv } from '../config/env.js';

export type EmailDeliveryStatus = 'SENT' | 'FAILED' | 'NOT_CONFIGURED';

export interface EmailDeliveryResult {
  status: EmailDeliveryStatus;
  provider: 'none' | 'resend' | 'smtp';
  messageId?: string;
  error?: string;
}

export interface InvitationEmailParams {
  toEmail: string;
  recipientName?: string | null;
  companyName: string;
  role: string;
  activationToken: string;
  expiresAt: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeHeader(value: string): string {
  return value.replaceAll(/[\r\n]+/g, ' ').trim();
}

function formatExpiry(expiresAt: string): string {
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) {
    return expiresAt;
  }
  return `${parsed.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

function readSmtpResponse(socket: net.Socket | tls.TLSSocket): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      // Complete response ends with "XYZ ..." (space after 3-digit code)
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i] ?? '';
        const match = /^(\d{3}) /.exec(line);
        if (match) {
          cleanup();
          resolve({ code: Number(match[1]), text: buffer.trim() });
          return;
        }
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('SMTP connection closed unexpectedly'));
    };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

async function smtpCommand(
  socket: net.Socket | tls.TLSSocket,
  command: string,
  expectedCodes: number[]
): Promise<{ code: number; text: string }> {
  socket.write(`${command}\r\n`, 'utf8');
  const res = await readSmtpResponse(socket);
  if (!expectedCodes.includes(res.code)) {
    throw new Error(`SMTP error ${res.code}: ${res.text.slice(0, 200)}`);
  }
  return res;
}

@Injectable()
export class EmailService {
  constructor(@Optional() @Inject(APP_ENV) private readonly env?: AppEnv) {}

  buildActivationUrl(token: string): string {
    const baseOrigin = (this.env?.CLIENT_WEB_ORIGIN ?? 'http://127.0.0.1:5173').replace(/\/+$/, '');
    return `${baseOrigin}/?invite=${encodeURIComponent(token)}`;
  }

  buildInvitationEmail(params: InvitationEmailParams): {
    subject: string;
    html: string;
    text: string;
  } {
    const productName = DEFAULT_BRANDING.productName;
    const companyOwner = DEFAULT_BRANDING.companyName;
    const supportEmail = this.env?.SUPPORT_EMAIL ?? 'support@aivolvetech.in';
    const recipientName = params.recipientName?.trim() || params.toEmail.split('@')[0] || 'Administrator';
    const activationUrl = this.buildActivationUrl(params.activationToken);
    const expiryLabel = formatExpiry(params.expiresAt);
    const subject = `Activate your ${productName} account for ${sanitizeHeader(params.companyName)}`;

    const text = [
      `Hello ${recipientName},`,
      '',
      `You have been invited as ${params.role} for ${params.companyName} on ${productName} (${companyOwner}).`,
      '',
      `Login ID (Email): ${params.toEmail}`,
      `One-Time Activation URL: ${activationUrl}`,
      `Invitation Expires: ${expiryLabel}`,
      '',
      'Open the activation link above to set your strong password (or sign in if you already have an account) and complete mandatory TOTP MFA setup.',
      'For security, this link is single-use and no password is ever sent by email.',
      '',
      `Need help? Contact ${supportEmail}`,
      `© ${companyOwner} · ${productName}`
    ].join('\n');

    const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#f4f6f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
    <tr>
      <td style="background:#0f172a;color:#ffffff;padding:20px 24px;">
        <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#93c5fd;">${escapeHtml(companyOwner)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(productName)}</div>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <h1 style="margin:0 0 12px;font-size:18px;color:#0f172a;">Activate your workspace access</h1>
        <p style="margin:0 0 14px;line-height:1.5;">Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p style="margin:0 0 16px;line-height:1.5;">
          You have been invited to join <strong>${escapeHtml(params.companyName)}</strong> as <strong>${escapeHtml(params.role)}</strong>.
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="8" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;font-size:14px;">
          <tr><td style="color:#475569;width:140px;">Company</td><td style="font-weight:600;">${escapeHtml(params.companyName)}</td></tr>
          <tr><td style="color:#475569;">Login ID</td><td style="font-weight:600;">${escapeHtml(params.toEmail)}</td></tr>
          <tr><td style="color:#475569;">Role</td><td style="font-weight:600;">${escapeHtml(params.role)}</td></tr>
          <tr><td style="color:#475569;">Expires</td><td>${escapeHtml(expiryLabel)}</td></tr>
        </table>
        <p style="margin:0 0 20px;">
          <a href="${escapeHtml(activationUrl)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;">
            Activate Account &amp; Sign In
          </a>
        </p>
        <p style="margin:0 0 10px;font-size:13px;color:#475569;line-height:1.5;">
          If the button does not work, copy and open this one-time link:<br />
          <a href="${escapeHtml(activationUrl)}" style="color:#1d4ed8;word-break:break-all;">${escapeHtml(activationUrl)}</a>
        </p>
        <p style="margin:14px 0 0;font-size:12px;color:#64748b;line-height:1.5;">
          This invitation link is single-use and expires at ${escapeHtml(expiryLabel)}. We never send plaintext passwords by email.
        </p>
      </td>
    </tr>
    <tr>
      <td style="background:#f8fafc;border-top:1px solid #e5e7eb;padding:14px 24px;font-size:12px;color:#64748b;">
        Support: <a href="mailto:${escapeHtml(supportEmail)}" style="color:#1d4ed8;">${escapeHtml(supportEmail)}</a> · ${escapeHtml(companyOwner)}
      </td>
    </tr>
  </table>
</body>
</html>`;

    return { subject, html, text };
  }

  async sendSecurityNotificationEmail(params: {
    toEmail: string;
    recipientName?: string | null;
    title: string;
    summary: string;
    eventType: string;
    occurredAtIso?: string;
  }): Promise<EmailDeliveryResult> {
    const productName = DEFAULT_BRANDING.productName;
    const companyOwner = DEFAULT_BRANDING.companyName;
    const supportEmail = this.env?.SUPPORT_EMAIL ?? 'support@aivolvetech.in';
    const recipientName = params.recipientName?.trim() || params.toEmail.split('@')[0] || 'User';
    const whenLabel = formatExpiry(params.occurredAtIso ?? new Date().toISOString());
    const subject = `[${productName} Security] ${sanitizeHeader(params.title)}`;
    const text = [
      `Hello ${recipientName},`,
      '',
      params.title,
      params.summary,
      '',
      `Event Type: ${params.eventType}`,
      `Time: ${whenLabel}`,
      '',
      'If you did not initiate this change, revoke active sessions immediately and contact your administrator.',
      `Support: ${supportEmail}`,
      `© ${companyOwner} · ${productName}`
    ].join('\n');
    const html = `<!doctype html><html lang="en"><body style="font-family:sans-serif;padding:20px;color:#111827;">
      <div style="max-width:560px;margin:0 auto;border:1px solid #e5e7eb;border-radius:8px;padding:20px;">
        <h2 style="margin:0 0 8px 0;">${escapeHtml(params.title)}</h2>
        <p>${escapeHtml(params.summary)}</p>
        <p style="font-size:13px;color:#4b5563;">Event: ${escapeHtml(params.eventType)} · ${escapeHtml(whenLabel)}</p>
        <p style="font-size:12px;color:#6b7280;">If this was not you, revoke all other sessions immediately or contact ${escapeHtml(supportEmail)}.</p>
      </div></body></html>`;
    return this.deliverEmail(params.toEmail, { subject, html, text });
  }

  async sendInvitationEmail(params: InvitationEmailParams): Promise<EmailDeliveryResult> {
    const emailContent = this.buildInvitationEmail(params);
    return this.deliverEmail(params.toEmail, emailContent);
  }

  private async deliverEmail(
    toEmail: string,
    emailContent: { subject: string; html: string; text: string }
  ): Promise<EmailDeliveryResult> {
    const provider = this.env?.EMAIL_PROVIDER ?? 'none';
    const from = this.env?.EMAIL_FROM;

    if (provider === 'none' || !from) {
      return {
        status: 'NOT_CONFIGURED',
        provider: 'none',
        error:
          provider === 'none'
            ? 'Email provider not configured (EMAIL_PROVIDER=none).'
            : 'EMAIL_FROM is required to send notification emails.'
      };
    }

    if (provider === 'resend') {
      const apiKey = this.env?.RESEND_API_KEY;
      if (!apiKey) {
        return {
          status: 'NOT_CONFIGURED',
          provider: 'resend',
          error: 'RESEND_API_KEY is missing.'
        };
      }
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from,
            to: [toEmail],
            reply_to: this.env?.EMAIL_REPLY_TO ?? this.env?.SUPPORT_EMAIL,
            subject: emailContent.subject,
            html: emailContent.html,
            text: emailContent.text
          }),
          signal: AbortSignal.timeout(10000)
        });
        const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
        if (!res.ok) {
          return {
            status: 'FAILED',
            provider: 'resend',
            error: body.message ?? `Resend API returned HTTP ${res.status}`
          };
        }
        return {
          status: 'SENT',
          provider: 'resend',
          messageId: body.id
        };
      } catch (err: unknown) {
        return {
          status: 'FAILED',
          provider: 'resend',
          error: err instanceof Error ? err.message : 'Resend delivery failed'
        };
      }
    }

    // SMTP delivery via Node net/tls
    const host = this.env?.SMTP_HOST;
    const port = this.env?.SMTP_PORT ?? 587;
    if (!host) {
      return {
        status: 'NOT_CONFIGURED',
        provider: 'smtp',
        error: 'SMTP_HOST is missing.'
      };
    }

    try {
      const messageId = await this.sendViaSmtp({
        host,
        port,
        secure: this.env?.SMTP_SECURE === 'true' || port === 465,
        user: this.env?.SMTP_USER,
        pass: this.env?.SMTP_PASS,
        from,
        to: toEmail,
        replyTo: this.env?.EMAIL_REPLY_TO ?? this.env?.SUPPORT_EMAIL,
        subject: emailContent.subject,
        html: emailContent.html,
        text: emailContent.text
      });
      return {
        status: 'SENT',
        provider: 'smtp',
        messageId
      };
    } catch (err: unknown) {
      return {
        status: 'FAILED',
        provider: 'smtp',
        error: err instanceof Error ? err.message : 'SMTP delivery failed'
      };
    }
  }

  private async sendViaSmtp(opts: {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
    from: string;
    to: string;
    replyTo?: string;
    subject: string;
    html: string;
    text: string;
  }): Promise<string> {
    let socket: net.Socket | tls.TLSSocket = opts.secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
      : net.connect({ host: opts.host, port: opts.port });

    socket.setTimeout(10000);
    socket.on('timeout', () => {
      socket.destroy(new Error('SMTP connection timed out'));
    });

    try {
      const greeting = await readSmtpResponse(socket);
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting ${greeting.code}`);
      }

      const ehloDomain = 'smartvyapar.local';
      let ehlo = await smtpCommand(socket, `EHLO ${ehloDomain}`, [250]);

      if (!opts.secure && ehlo.text.toUpperCase().includes('STARTTLS')) {
        await smtpCommand(socket, 'STARTTLS', [220]);
        socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const upgraded = tls.connect(
            { socket, host: opts.host, servername: opts.host },
            () => resolve(upgraded)
          );
          upgraded.once('error', reject);
        });
        socket.setTimeout(10000);
        ehlo = await smtpCommand(socket, `EHLO ${ehloDomain}`, [250]);
      }

      if (opts.user && opts.pass) {
        const authPayload = Buffer.from(`\0${opts.user}\0${opts.pass}`, 'utf8').toString('base64');
        await smtpCommand(socket, `AUTH PLAIN ${authPayload}`, [235]);
      }

      const extractAddr = (v: string) => {
        const match = /<([^>]+)>/.exec(v);
        return sanitizeHeader(match ? match[1]! : v);
      };

      await smtpCommand(socket, `MAIL FROM:<${extractAddr(opts.from)}>`, [250]);
      await smtpCommand(socket, `RCPT TO:<${extractAddr(opts.to)}>`, [250, 251]);
      await smtpCommand(socket, 'DATA', [354]);

      const boundary = `sv-boundary-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2, 10)}@smartvyapar>`;
      const headers = [
        `From: ${sanitizeHeader(opts.from)}`,
        `To: ${sanitizeHeader(opts.to)}`,
        ...(opts.replyTo ? [`Reply-To: ${sanitizeHeader(opts.replyTo)}`] : []),
        `Subject: ${sanitizeHeader(opts.subject)}`,
        `Message-ID: ${msgId}`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`
      ];

      const rawBody = [
        ...headers,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        opts.text,
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        opts.html,
        '',
        `--${boundary}--`,
        '.'
      ]
        .join('\r\n')
        // Dot-stuff lines starting with '.' except the final terminator
        .replaceAll(/\r\n\.(?!\r\n$|$)/g, '\r\n..');

      socket.write(`${rawBody}\r\n`, 'utf8');
      const dataRes = await readSmtpResponse(socket);
      if (dataRes.code !== 250) {
        throw new Error(`SMTP DATA rejected (${dataRes.code}): ${dataRes.text.slice(0, 200)}`);
      }
      await smtpCommand(socket, 'QUIT', [221]).catch(() => undefined);
      return msgId;
    } finally {
      socket.destroy();
    }
  }
}
