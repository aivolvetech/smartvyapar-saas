import React from 'react';
import { DEFAULT_BRANDING, type BrandingConfig } from '@sv/shared-types';

export interface BrandHeaderProps {
  branding?: BrandingConfig;
  subtitle: string;
  authenticated: boolean;
  onSignOut?: () => void;
  apiStatus?: 'checking' | 'online' | 'offline';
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
        <span>{branding.shortCode}</span> {branding.productName} <small>{subtitle}</small>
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
  onSubmit: (email: string, password: string) => Promise<void>;
}

export function LoginPanel({
  eyebrow,
  headline,
  description,
  notice,
  busy,
  onSubmit
}: LoginPanelProps) {
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
        <label>
          Email
          <input name="email" type="email" required autoComplete="username" />
        </label>
        <label>
          Password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          Sign in securely
        </button>
      </form>
    </main>
  );
}

export interface MfaPanelProps {
  qrCode?: string;
  code: string;
  busy: boolean;
  onCodeChange: (value: string) => void;
  onVerify: () => Promise<void>;
}

export function MfaPanel({ qrCode, code, busy, onCodeChange, onVerify }: MfaPanelProps) {
  return (
    <div className="panel">
      <h2>Authenticator verification</h2>
      {qrCode && <img src={qrCode} alt="Authenticator enrollment QR" width={180} />}
      <label>
        Six-digit code
        <input
          inputMode="numeric"
          value={code}
          onChange={(event) => onCodeChange(event.target.value)}
          maxLength={6}
        />
      </label>
      <button
        className="primary"
        type="button"
        disabled={busy || !/^\d{6}$/.test(code)}
        onClick={() => void onVerify()}
      >
        Verify
      </button>
    </div>
  );
}

export function StatusFooter({ label }: { label: string }) {
  return <footer>{label}</footer>;
}
