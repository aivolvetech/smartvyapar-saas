import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { createAuthClient, type AuthSession } from '@sv/auth-client';
import {
  resolveBranding,
  type InvitationPreviewDto,
  type TenantContext,
  type TenantSummary
} from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import { RdmsWorkspace } from './RdmsWorkspace.js';
import { ClientPortalV2Preview } from './ClientPortalV2Preview.js';
import '@sv/ui/styles.css';
import './client-workspace.css';
import '../../../packages/ui/src/styles.css';

const branding = resolveBranding({
  productName: import.meta.env.VITE_APP_NAME,
  companyName: import.meta.env.VITE_COMPANY_NAME,
  description: import.meta.env.VITE_APP_DESCRIPTION,
  tagline: import.meta.env.VITE_APP_TAGLINE
});

const apiBaseUrl = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3100/v1';

const authClient = createAuthClient({
  provider:
    (import.meta.env.VITE_AUTH_PROVIDER as 'better_auth' | 'supabase' | 'oidc' | undefined) ??
    'better_auth',
  betterAuthUrl: import.meta.env.VITE_BETTER_AUTH_URL as string | undefined,
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL as string | undefined,
  supabasePublishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined
});

type AuthView = 'login' | 'forgot' | 'accept_invite';

function ClientApp() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [ctx, setCtx] = useState<TenantContext | null>(null);
  const [authView, setAuthView] = useState<AuthView>('login');
  const [pendingMfaLogin, setPendingMfaLogin] = useState(false);

  const [resetEmail, setResetEmail] = useState('');
  const [inviteMode, setInviteMode] = useState<'new_user' | 'existing_user'>('new_user');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteDisplayName, setInviteDisplayName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [invitePreview, setInvitePreview] = useState<InvitationPreviewDto | null>(null);
  const [pendingAutoSelectTenantId, setPendingAutoSelectTenantId] = useState<string | null>(null);
  const inviteTokenRef = useRef('');
  inviteTokenRef.current = inviteToken;

  const [showMfaPasswordPrompt, setShowMfaPasswordPrompt] = useState(false);
  const [mfaPassword, setMfaPassword] = useState('');
  const [factor, setFactor] = useState('');
  const [qr, setQr] = useState('');
  const [totpUri, setTotpUri] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');

  const [showAcceptInSession, setShowAcceptInSession] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [previewMode, setPreviewMode] = useState(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ui-preview') === 'client-v2'
  );

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: apiBaseUrl,
        getAccessToken: () => authClient.getAccessToken()
      }),
    []
  );

  function showMessage(msg: string, kind: 'success' | 'error' = 'success') {
    if (kind === 'error') {
      setError(msg);
      setNotice('');
    } else {
      setNotice(msg);
      setError('');
    }
  }

  useEffect(() => {
    void api
      .getHealth()
      .then(() => setApiStatus('online'))
      .catch(() => setApiStatus('offline'));
  }, [api]);

  const loadInvitePreview = useCallback(
    async (tokenValue: string) => {
      const trimmed = tokenValue.trim();
      if (trimmed.length < 32) {
        setInvitePreview(null);
        return;
      }
      try {
        const preview = await api.previewInvitation(trimmed);
        setInvitePreview(preview);
        if (preview.valid) {
          setError('');
          setInviteMode(preview.accountExists ? 'existing_user' : 'new_user');
          if (preview.recipientName) {
            setInviteDisplayName((prev) => prev || preview.recipientName || '');
          }
        } else if (preview.reason) {
          setError(preview.reason);
        }
      } catch {
        setInvitePreview(null);
      }
    },
    [api]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const urlInvite = params.get('invite')?.trim();
    if (urlInvite) {
      setInviteToken(urlInvite);
      setAuthView('accept_invite');
      params.delete('invite');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
      void loadInvitePreview(urlInvite);
    }
  }, [loadInvitePreview]);

  useEffect(() => {
    return authClient.onAuthStateChange(async (nextSession) => {
      setSession(nextSession);
      setCtx(null);
      if (!nextSession) {
        setTenants([]);
        setFactor('');
        setQr('');
        setTotpUri('');
        setTotpSecret('');
        setBackupCodes([]);
        setShowMfaPasswordPrompt(false);
        return;
      }
      try {
        const list = await api.listTenants();
        setTenants(list);
        if (inviteTokenRef.current.trim()) {
          setShowAcceptInSession(true);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.');
      }
    });
  }, [api]);

  async function run(fn: () => Promise<void>, successMessage?: string) {
    setBusy(true);
    setError('');
    if (successMessage) setNotice('');
    try {
      await fn();
      if (successMessage) {
        setNotice(successMessage);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  async function login(email: string, password: string) {
    await run(async () => {
      const res = await authClient.signInWithPassword(email, password);
      if (res && res.twoFactorRequired) {
        setPendingMfaLogin(true);
        setCode('');
        setNotice('Password accepted. Enter your 6-digit authenticator code to complete sign-in.');
      }
    });
  }

  async function registerAndAcceptInvitation() {
    const token = inviteToken.trim();
    const displayName = inviteDisplayName.trim();
    if (!token || !displayName) {
      throw new Error('Invitation token and display name are required.');
    }
    if (inviteMode === 'new_user') {
      if (
        invitePassword.length < 12 ||
        !/[A-Z]/.test(invitePassword) ||
        !/[a-z]/.test(invitePassword) ||
        !/[0-9]/.test(invitePassword)
      ) {
        throw new Error(
          'Password must be at least 12 characters and include uppercase, lowercase, and a number.'
        );
      }
      const reg = await api.registerFromInvitation(token, displayName, invitePassword);
      const signInRes = await authClient.signInWithPassword(reg.email, invitePassword);
      if (signInRes && signInRes.twoFactorRequired) {
        setPendingMfaLogin(true);
        return;
      }
      const accepted = await api.acceptInvitation(token, displayName);
      setInviteToken('');
      setInviteDisplayName('');
      setInvitePassword('');
      setInvitePreview(null);
      const refreshed = await api.listTenants();
      setTenants(refreshed);
      if (accepted.role === 'OWNER' || accepted.role === 'ADMIN') {
        setPendingAutoSelectTenantId(accepted.tenantId);
        setMfaPassword('');
        await setupMfa();
        setNotice(
          `Account activated and joined as ${accepted.role}. Enroll TOTP MFA to enter your workspace.`
        );
        return;
      }
      const joined = await api.getTenantContext(accepted.tenantId);
      setCtx(joined);
      setNotice(`Account registered and invitation accepted as ${accepted.role}.`);
    } else {
      setAuthView('login');
      setNotice(
        'Sign in with your existing account password. Your invitation will be ready to accept right after sign-in.'
      );
    }
  }

  async function acceptSignedInInvitation() {
    const token = inviteToken.trim();
    const displayName = inviteDisplayName.trim() || session?.user.email || 'Member';
    const accepted = await api.acceptInvitation(token, displayName);
    setInviteToken('');
    setInviteDisplayName('');
    setInvitePreview(null);
    setShowAcceptInSession(false);
    const refreshed = await api.listTenants();
    setTenants(refreshed);
    const joined = await api.getTenantContext(accepted.tenantId);
    setCtx(joined);
  }

  async function setupMfa() {
    const factors = await authClient.listVerifiedTotpFactors();
    const existing = factors[0];
    if (existing) {
      setFactor(existing.id);
      setQr('');
      setTotpUri('');
      setTotpSecret('');
      setBackupCodes([]);
      setShowMfaPasswordPrompt(false);
      return;
    }
    setShowMfaPasswordPrompt(true);
  }

  async function submitMfaEnrollment() {
    const enrollment = await authClient.enrollTotp(mfaPassword);
    setMfaPassword('');
    setShowMfaPasswordPrompt(false);
    setFactor(enrollment.factorId);
    setQr(enrollment.qrCode ?? '');
    setTotpUri(enrollment.totpUri ?? '');
    setTotpSecret(enrollment.secret ?? '');
    setBackupCodes(enrollment.backupCodes ?? []);
    setNotice(
      'Authenticator secret generated. Add the Manual Setup Key to your app, then enter the 6-digit code.'
    );
  }

  async function verifyMfa() {
    await authClient.verifyTotp(factor || 'totp', code);
    setPendingMfaLogin(false);
    setFactor('');
    setQr('');
    setTotpUri('');
    setTotpSecret('');
    setBackupCodes([]);
    setCode('');
    const list = await api.listTenants();
    setTenants(list);
    const targetTenantId = ctx?.tenantId ?? pendingAutoSelectTenantId;
    if (targetTenantId) {
      setPendingAutoSelectTenantId(null);
      setCtx(await api.getTenantContext(targetTenantId));
    }
    setNotice('MFA verified (aal2) for this session.');
  }

  return (
    <div className="shell">
      {(!previewMode || !ctx) && (
        <BrandHeader
          branding={branding}
          subtitle="CLIENT PORTAL"
          authenticated={Boolean(session)}
          apiStatus={apiStatus}
          onSignOut={() => void authClient.signOut()}
        />
      )}

      {!session ? (
        <div>
          {pendingMfaLogin ? (
            <div className="login">
              <div />
              <MfaPanel
                title="Complete Two-Factor Sign-In"
                subtitle="Enter the 6-digit code from your authenticator app to complete login."
                code={code}
                busy={busy}
                onCodeChange={setCode}
                onVerify={() => run(verifyMfa)}
                onCancel={() => {
                  setPendingMfaLogin(false);
                  setCode('');
                }}
              />
            </div>
          ) : (
            <>
              {authView === 'login' && (
                <LoginPanel
                  eyebrow={`${branding.companyName} · ${branding.description}`}
                  headline="Run your business. On your terms."
                  description={`${branding.productName} — secure multi-tenant workspaces, configurable UI modes (Classic & Modern), and entitlement-controlled modules.`}
                  notice={
                    authClient.isConfigured
                      ? 'Invitation-only registration. Email verification and MFA supported.'
                      : 'Auth unconfigured: copy apps/client-web/.env.example to .env with your auth provider settings.'
                  }
                  busy={busy}
                  onSubmit={login}
                />
              )}

              {authView === 'forgot' && (
                <div className="login">
                  <div className="panel">
                    <h2>Password Recovery</h2>
                    <p>Enter your verified account email to receive a reset link.</p>
                    <label>
                      Email
                      <input
                        type="email"
                        value={resetEmail}
                        onChange={(e) => setResetEmail(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !resetEmail}
                      onClick={() =>
                        void run(async () => {
                          if (!authClient.requestPasswordReset) {
                            throw new Error('Password reset requires Better Auth configuration.');
                          }
                          await authClient.requestPasswordReset(resetEmail, window.location.origin);
                          setNotice('If the account exists, a password reset link has been sent.');
                        })
                      }
                    >
                      Send recovery link
                    </button>
                  </div>
                </div>
              )}

              {authView === 'accept_invite' && (
                <div className="login">
                  <div className="panel">
                    <h2>Accept Organization Invitation</h2>
                    {invitePreview && invitePreview.valid && (
                      <div className="message success" style={{ marginBottom: 12 }}>
                        <strong>{invitePreview.companyName ?? invitePreview.tenantName}</strong> · Invited{' '}
                        <code>{invitePreview.email}</code> as <strong>{invitePreview.role}</strong>
                        {invitePreview.expiresAt ? ` · Expires ${invitePreview.expiresAt}` : ''}
                      </div>
                    )}
                    {invitePreview && !invitePreview.valid && (
                      <div className="message error" style={{ marginBottom: 12 }}>
                        {invitePreview.reason ?? 'Invitation is invalid or expired.'}
                      </div>
                    )}
                    <div className="actions" style={{ marginBottom: 12 }}>
                      <button
                        type="button"
                        className={inviteMode === 'new_user' ? 'primary' : ''}
                        onClick={() => setInviteMode('new_user')}
                      >
                        New User Registration
                      </button>
                      <button
                        type="button"
                        className={inviteMode === 'existing_user' ? 'primary' : ''}
                        onClick={() => setInviteMode('existing_user')}
                      >
                        Existing Account
                      </button>
                    </div>
                    <p>
                      {inviteMode === 'new_user'
                        ? 'Invitation-only registration: set your display name and a strong password to activate your account.'
                        : 'An account already exists for this email. Sign in with your existing password to attach this workspace without overwriting your credentials.'}
                    </p>
                    {inviteMode === 'new_user' && (
                      <>
                        <label>
                          Invitation Token
                          <input
                            value={inviteToken}
                            onChange={(e) => {
                              setInviteToken(e.target.value);
                              void loadInvitePreview(e.target.value);
                            }}
                          />
                        </label>
                        <label>
                          Display Name
                          <input
                            value={inviteDisplayName}
                            onChange={(e) => setInviteDisplayName(e.target.value)}
                          />
                        </label>
                        <label>
                          Set Strong Password (min 12 chars, upper/lower/number)
                          <input
                            type="password"
                            value={invitePassword}
                            onChange={(e) => setInvitePassword(e.target.value)}
                            autoComplete="new-password"
                          />
                        </label>
                      </>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busy ||
                        (invitePreview !== null && !invitePreview.valid) ||
                        (inviteMode === 'new_user' &&
                          (!inviteToken || !inviteDisplayName || invitePassword.length < 12))
                      }
                      onClick={() => void run(registerAndAcceptInvitation)}
                    >
                      {inviteMode === 'new_user' ? 'Activate Account & Accept Invitation' : 'Continue to Sign In'}
                    </button>
                  </div>
                </div>
              )}

              <div className="actions" style={{ justifyContent: 'center', marginBottom: 20 }}>
                <button type="button" onClick={() => setAuthView('login')}>
                  Sign In
                </button>
                <button type="button" onClick={() => setAuthView('forgot')}>
                  Forgot Password
                </button>
                <button type="button" onClick={() => setAuthView('accept_invite')}>
                  Register / Accept Invitation
                </button>
              </div>
            </>
          )}
        </div>
      ) : showMfaPasswordPrompt ? (
        <main className="workspace-picker">
          <div className="panel">
            <h2>Enroll TOTP Authenticator (Mandatory for Tenant Admin)</h2>
            <p>Confirm your current account password to generate an authenticator setup key.</p>
            <label>
              Current Password
              <input
                type="password"
                value={mfaPassword}
                onChange={(e) => setMfaPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={busy || !mfaPassword}
                onClick={() => void run(submitMfaEnrollment)}
              >
                Generate Authenticator Secret
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMfaPasswordPrompt(false);
                  setMfaPassword('');
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </main>
      ) : factor ? (
        <main className="workspace-picker">
          <MfaPanel
            title={totpSecret ? 'Complete Authenticator Enrollment' : 'Step-Up Verification (aal2)'}
            qrCode={qr}
            totpUri={totpUri}
            secret={totpSecret}
            backupCodes={backupCodes}
            code={code}
            busy={busy}
            onCodeChange={setCode}
            onVerify={() => run(verifyMfa)}
            onCancel={() => {
              setFactor('');
              setQr('');
              setTotpUri('');
              setTotpSecret('');
              setCode('');
            }}
          />
        </main>
      ) : ctx ? (
        previewMode ? (
          <ClientPortalV2Preview
            tenantId={ctx.tenantId}
            tenant={tenants.find((item) => item.id === ctx.tenantId) ?? { id: ctx.tenantId, name: 'Current workspace', role: ctx.role }}
            tenants={tenants}
            ctx={ctx}
            api={api}
            branding={branding}
            warehouses={[]}
            branches={[]}
            userEmail={session.user.email ?? 'User'}
            onMessage={showMessage}
            onExit={() => setPreviewMode(false)}
          />
        ) : (
          <RdmsWorkspace
            tenantId={ctx.tenantId}
            tenants={tenants}
            ctx={ctx}
            api={api}
            userEmail={session.user.email ?? 'User'}
            branding={branding}
            onMessage={showMessage}
            onPreference={(mode) =>
              run(async () => {
                await api.updatePreference(ctx.tenantId, mode);
                setCtx({ ...ctx, uiMode: mode });
              }, `UI mode updated to ${mode}.`)
            }
            onSetupMfa={() => void run(setupMfa)}
            onSwitchWorkspace={() => setCtx(null)}
            onSignOutAll={
              authClient.revokeAllSessions
                ? () => void run(() => authClient.revokeAllSessions!())
                : undefined
            }
          />
        )
      ) : (
        <main className="workspace-picker">
          <section className="panel">
            <p className="eyebrow">SIGNED IN · {session.user.email}</p>
            <h1>Select your organization workspace</h1>
            <p>Access is governed by your active membership, license assignment, and tenant entitlement.</p>

            {showAcceptInSession && (
              <div className="panel" style={{ marginTop: 14 }}>
                <h2>Accept Organization Invitation</h2>
                <label>
                  Invitation Token
                  <input value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} />
                </label>
                <label>
                  Display Name
                  <input
                    value={inviteDisplayName}
                    onChange={(e) => setInviteDisplayName(e.target.value)}
                  />
                </label>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !inviteToken}
                    onClick={() =>
                      void run(acceptSignedInInvitation, 'Invitation accepted and workspace activated.')
                    }
                  >
                    Accept Invitation
                  </button>
                  <button type="button" onClick={() => setShowAcceptInSession(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="workspace-picker-list">
              {tenants.map((tenant) => (
                <button
                  key={tenant.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void run(async () => setCtx(await api.getTenantContext(tenant.id)))}
                >
                  <span>{tenant.name}</span>
                  <small>{tenant.role}</small>
                </button>
              ))}
            </div>
            <div className="actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowAcceptInSession(!showAcceptInSession)}
              >
                Accept New Invitation
              </button>
              <button type="button" disabled={busy} onClick={() => void run(setupMfa)}>
                Verify / set up MFA
              </button>
              {authClient.revokeAllSessions && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => authClient.revokeAllSessions!())}
                >
                  Sign out all devices
                </button>
              )}
            </div>
          </section>
        </main>
      )}

      {notice && (
        <div role="status" className="message success">
          {notice}
        </div>
      )}

      {error && (
        <div role="alert" className="message error">
          {error}
        </div>
      )}

      {!ctx && (
        <StatusFooter
          label={`${branding.productName} · ${branding.tagline} · Client Workspace Portal`}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<ClientApp />);
