import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { DEFAULT_BRANDING, type BrandingConfig } from '@sv/shared-types';
export {
  EnterpriseObjectList,
  EnterpriseRecordDetail,
  ObjectListView,
  RecordList,
  RecordDetail,
  type ListRecord,
  type ObjectListColumn,
  type ObjectListViewProps,
  type RecordDetailSection
} from './RecordViews.js';
export {
  ENTERPRISE_OBJECT_METADATA,
  resolveEnterpriseObjectMetadata,
  type EnterpriseObjectMetadata,
  type EnterpriseObjectSource
} from './object-metadata.js';
export { expandedGroupForRoute, toggleSingleExpandedGroup } from './navigation.js';
export type { NavigationGroupLike } from './navigation.js';

export interface BrandHeaderProps {
  branding?: BrandingConfig;
  subtitle: string;
  authenticated: boolean;
  onSignOut?: () => void;
  apiStatus?: 'checking' | 'waking' | 'online' | 'offline';
}

export function BrandHeader({
  branding = DEFAULT_BRANDING,
  subtitle,
  authenticated,
  onSignOut,
  apiStatus
}: BrandHeaderProps) {
  return (
    <header>
      <div className="brand">
        <img className="brand-logo" src="/brand-logo.svg" alt="Smart Vyapar RDMS" />
        <span className="brand-context"><strong>{branding.productName}</strong><small>{subtitle}</small></span>
      </div>
      <div className="actions">
        {apiStatus && (
          <span className="badge" aria-label="API status">
            API: {apiStatus}
          </span>
        )}
        {authenticated && onSignOut && (
          <button type="button" onClick={onSignOut}>
            Sign out
          </button>
        )}
      </div>
    </header>
  );
}

export interface LoginPanelProps {
  eyebrow: string;
  headline: string;
  description: string;
  notice: string;
  busy: boolean;
  statusMessage?: string;
  onSubmit: (email: string, password: string) => Promise<void>;
}

export function LoginPanel({
  eyebrow,
  headline,
  description,
  notice,
  busy,
  statusMessage,
  onSubmit
}: LoginPanelProps) {
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '');
    const password = String(form.get('password') ?? '');
    void onSubmit(email, password);
  }

  return (
    <main className="login">
      <section>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{headline}</h1>
        <p>{description}</p>
        <div className="note">{notice}</div>
      </section>
      <form className="panel" onSubmit={handleSubmit}>
        <h2>Sign in</h2>
        <p>Use your provisioned account.</p>
        {statusMessage && (
          <div className="note" role="status" aria-live="polite" style={{ marginBottom: 12 }}>
            {statusMessage}
          </div>
        )}
        <label>
          Email
          <input name="email" type="email" required autoComplete="username" />
        </label>
        <label>
          Password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in securely'}
        </button>
      </form>
    </main>
  );
}

export interface MfaPanelProps {
  title?: string;
  subtitle?: string;
  qrCode?: string;
  totpUri?: string;
  secret?: string;
  backupCodes?: string[];
  code: string;
  busy: boolean;
  onCodeChange: (value: string) => void;
  onVerify: () => Promise<void>;
  onCancel?: () => void;
}

export function MfaPanel({
  title = 'Authenticator verification',
  subtitle,
  qrCode,
  totpUri,
  secret,
  backupCodes,
  code,
  busy,
  onCodeChange,
  onVerify,
  onCancel
}: MfaPanelProps) {
  const [generatedQr, setGeneratedQr] = useState('');
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState('');

  useEffect(() => {
    let active = true;
    setGeneratedQr('');
    setQrError('');
    if (qrCode || !totpUri) {
      setQrLoading(false);
      return () => {
        active = false;
      };
    }
    setQrLoading(true);
    void QRCode.toDataURL(totpUri, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M'
    })
      .then((dataUrl) => {
        if (active) setGeneratedQr(dataUrl);
      })
      .catch(() => {
        if (active) setQrError('QR generation failed. Use the secure manual setup key below.');
      })
      .finally(() => {
        if (active) setQrLoading(false);
      });
    return () => {
      active = false;
    };
  }, [qrCode, totpUri]);

  const resolvedQr = qrCode || generatedQr;

  return (
    <div className="panel">
      <div className="actions" style={{ justifyContent: 'space-between' }}>
        <h2>{title}</h2>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {subtitle && <p>{subtitle}</p>}
      {(resolvedQr || qrLoading || qrError || totpUri) && (
        <section className="mfa-qr-enrollment" aria-label="Authenticator QR enrollment">
          <h3>Scan with your authenticator app</h3>
          {resolvedQr ? (
            <img
              src={resolvedQr}
              alt="Authenticator enrollment QR code"
              width={220}
              height={220}
            />
          ) : qrLoading ? (
            <p role="status">Preparing your private enrollment QR code…</p>
          ) : (
            <p role="alert">{qrError || 'QR code unavailable. Use the manual setup key below.'}</p>
          )}
          <p className="mfa-qr-hint">
            Scan this code in Google Authenticator, Microsoft Authenticator, Authy, or another
            compatible TOTP app. The code is generated locally in this browser.
          </p>
        </section>
      )}
      {(secret || totpUri) && (
        <div className="note" style={{ marginBottom: 14, wordBreak: 'break-all' }}>
          <p style={{ margin: '0 0 6px' }}>
            <strong>Add to Authenticator App (Google Authenticator / Authy / 1Password):</strong>
          </p>
          {secret && (
            <p style={{ margin: '0 0 6px' }}>
              <strong>Manual Setup Key:</strong> <code>{secret}</code>
            </p>
          )}
          {totpUri && (
            <details>
              <summary>Show otpauth:// provisioning URI</summary>
              <code style={{ fontSize: 12 }}>{totpUri}</code>
            </details>
          )}
        </div>
      )}
      {backupCodes && backupCodes.length > 0 && (
        <details style={{ marginBottom: 14 }}>
          <summary>Save one-time recovery backup codes ({backupCodes.length})</summary>
          <code>{backupCodes.join('  ')}</code>
        </details>
      )}
      <label>
        Six-digit authenticator code
        <input
          inputMode="numeric"
          placeholder="000000"
          value={code}
          onChange={(event) => onCodeChange(event.target.value.replace(/\D/g, '').slice(0, 6))}
          maxLength={6}
        />
      </label>
      <button
        className="primary"
        type="button"
        disabled={busy || !/^\d{6}$/.test(code)}
        onClick={() => void onVerify()}
      >
        Verify Code
      </button>
    </div>
  );
}

export function StatusFooter({ label }: { label: string }) {
  return <footer>{label}</footer>;
}
