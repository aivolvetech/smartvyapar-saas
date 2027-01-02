import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiClientError, createApiClient } from '@sv/api-client';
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
import '@sv/ui/enterprise.css';
import './premium-v3.css';
import './purchase/purchase.css';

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

// Tab-scoped recovery only: never persist passwords, TOTP secrets or session cookies.
const invitationStorageKey = 'sv.pending-invitation';
const activationTenantStorageKey = 'sv.activation-tenant';
const mfaLoginStorageKey = 'sv.pending-mfa-login';
function readPending(key: string) {
  try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
}
function savePending(key: string, value: string) {
  try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch { /* Current-page flow remains usable when storage is blocked. */ }
}
const initialInvitation = (() => {
  const url = new URL(window.location.href);
  const token = url.searchParams.get('invite')?.trim();
  if (token !== undefined) {
    url.searchParams.delete('invite');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    savePending(invitationStorageKey, token);
  }
  return token ?? readPending(invitationStorageKey);
})();

function ClientApp() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [ctx, setCtx] = useState<TenantContext | null>(null);
  const [authView, setAuthView] = useState<AuthView>(initialInvitation ? 'accept_invite' : 'login');
  const [pendingMfaLogin, setPendingMfaLogin] = useState(Boolean(readPending(mfaLoginStorageKey)));

  const [resetEmail, setResetEmail] = useState('');
  const [inviteMode, setInviteMode] = useState<'new_user' | 'existing_user'>('new_user');
  const [inviteToken, setInviteToken] = useState(initialInvitation);
  const [invitePassword, setInvitePassword] = useState('');
  const [invitePreview, setInvitePreview] = useState<InvitationPreviewDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(Boolean(initialInvitation));
  const [pendingAutoSelectTenantId, setPendingAutoSelectTenantId] = useState<string | null>(readPending(activationTenantStorageKey) || null);
  const restoreActivation = useRef(Boolean(readPending(activationTenantStorageKey)));
  const previewRequest = useRef({ id: 0 });
  const activeUserId = useRef<string | null>(null);
  const inviteTokenRef = useRef(initialInvitation);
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
  const requestInFlight = useRef(false);
  const [apiStatus, setApiStatus] = useState<'checking' | 'waking' | 'online' | 'offline'>('checking');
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
    let active = true;
    let timerId: number | undefined;
    const delays = [1500, 3000, 5000, 5000, 8000];
    let attempt = 0;

    async function probeReadiness() {
      try {
        await api.getReadiness();
        if (active) setApiStatus('online');
      } catch {
        if (!active) return;
        if (attempt < delays.length) {
          setApiStatus('waking');
          const waitMs = delays[attempt++]!;
          timerId = window.setTimeout(() => {
            void probeReadiness();
          }, waitMs);
        } else {
          setApiStatus('offline');
        }
      }
    }

    void probeReadiness();
    return () => {
      active = false;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [api]);

  const loadInvitePreview = useCallback(
    async (tokenValue: string) => {
      const requestId = ++previewRequest.current.id;
      const trimmed = tokenValue.trim();
      if (trimmed.length < 32 || trimmed.length > 256) {
        setInvitePreview(trimmed ? { valid: false, status: 'INVALID', reason: 'Invitation link is invalid. Ask your administrator for a new link.', accountExists: false } : null);
        setPreviewLoading(false);
        return;
      }
      setPreviewLoading(true);
      try {
        const preview = await api.previewInvitation(trimmed);
        if (requestId !== previewRequest.current.id) return;
        setInvitePreview(preview);
        if (preview.valid) {
          setError('');
          setInviteMode(preview.accountExists ? 'existing_user' : 'new_user');
        } else if (preview.reason) {
          setError(preview.reason);
        }
      } catch (err: unknown) {
        if (requestId !== previewRequest.current.id) return;
        const reason = err instanceof ApiClientError && err.status === 429
          ? 'Too many invitation checks. Wait one minute, then choose Check invitation.'
          : 'Unable to check this invitation. Check your connection, then choose Check invitation.';
        setInvitePreview({ valid: false, status: 'UNAVAILABLE', reason, accountExists: false });
        setError(reason);
      } finally {
        if (requestId === previewRequest.current.id) setPreviewLoading(false);
      }
    },
    [api]
  );

  useEffect(() => {
    savePending(invitationStorageKey, inviteToken);
    setInvitePreview(null);
    setPreviewLoading(Boolean(inviteToken));
    const timer = window.setTimeout(() => void loadInvitePreview(inviteToken), 250);
    const generation = previewRequest.current;
    return () => { window.clearTimeout(timer); generation.id++; };
  }, [inviteToken, loadInvitePreview]);

  useEffect(() => { savePending(mfaLoginStorageKey, pendingMfaLogin ? '1' : ''); }, [pendingMfaLogin]);

  useEffect(() => {
    return authClient.onAuthStateChange(async (nextSession) => {
      setSession(nextSession);
      if (activeUserId.current !== (nextSession?.user.id ?? null)) setCtx(null);
      activeUserId.current = nextSession?.user.id ?? null;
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
        if (restoreActivation.current) {
          restoreActivation.current = false;
          const targetId = readPending(activationTenantStorageKey);
          if (targetId && nextSession.mfaLevel === 'aal2') {
            setCtx(await api.getTenantContext(targetId));
            savePending(activationTenantStorageKey, '');
            setPendingAutoSelectTenantId(null);
          } else if (targetId) {
            await setupMfa();
          }
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.');
      }
    });
  }, [api]);

  async function run(fn: () => Promise<void>, successMessage?: string) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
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
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  async function ensureBackendReadyForLogin() {
    if (apiStatus === 'online') return;
    setNotice('Connecting to authentication and database services…');
    for (let i = 0; i < 3; i++) {
      try {
        await api.getReadiness();
        setApiStatus('online');
        return;
      } catch {
        if (i < 2) {
          setApiStatus('waking');
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    }
    setApiStatus('offline');
    throw new Error(
      'Backend services are still waking up or unreachable. Please wait a few seconds and try signing in again.'
    );
  }

  async function login(email: string, password: string) {
    await run(async () => {
      await ensureBackendReadyForLogin();
      const res = await authClient.signInWithPassword(email, password);
      if (res && res.twoFactorRequired) {
        setPendingMfaLogin(true);
        setCode('');
        setNotice('Password accepted. Enter your 6-digit authenticator code to complete sign-in.');
      }
    });
  }

  async function registerAndAcceptInvitation() {
    if (!invitePreview?.valid || previewLoading) throw new Error('Check a valid invitation before continuing.');
    const token = inviteToken.trim();
    const displayName = invitePreview.recipientName?.trim() || invitePreview.email?.trim();
    if (!token || !displayName) {
      throw new Error('Invitation recipient details are missing. Ask your administrator for a new link.');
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
      await completeInvitation(await api.acceptInvitation(token, displayName));
    } else {
      setAuthView('login');
      setNotice(
        'Sign in with your existing account password. Your invitation will be ready to accept right after sign-in.'
      );
    }
  }

  async function acceptSignedInInvitation() {
    if (!invitePreview?.valid || previewLoading) throw new Error('Check a valid invitation before accepting.');
    const token = inviteToken.trim();
    const displayName = invitePreview.recipientName?.trim() || invitePreview.email?.trim();
    if (!displayName) throw new Error('Invitation recipient details are missing. Ask your administrator for a new link.');
    await completeInvitation(await api.acceptInvitation(token, displayName));
  }

  async function completeInvitation(accepted: { tenantId: string; role: string }) {
    savePending(invitationStorageKey, '');
    inviteTokenRef.current = '';
    setInviteToken('');
    setInvitePassword('');
    setInvitePreview(null);
    setShowAcceptInSession(false);
    const refreshed = await api.listTenants();
    setTenants(refreshed);
    if ((accepted.role === 'OWNER' || accepted.role === 'ADMIN') && session?.mfaLevel !== 'aal2') {
      savePending(activationTenantStorageKey, accepted.tenantId);
      setPendingAutoSelectTenantId(accepted.tenantId);
      setMfaPassword('');
      await setupMfa();
      setNotice(`Invitation accepted as ${accepted.role}. Complete authenticator verification to enter this workspace.`);
      return;
    }
    const joined = await api.getTenantContext(accepted.tenantId);
    setCtx(joined);
    setNotice(`Invitation accepted as ${accepted.role}. Your workspace is ready.`);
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
      setCtx(await api.getTenantContext(targetTenantId));
      setPendingAutoSelectTenantId(null);
      savePending(activationTenantStorageKey, '');
    }
    setNotice('MFA verified (aal2) for this session.');
  }

  return (
    <div className="shell client-portal-root">
      {(!ctx || factor || showMfaPasswordPrompt) && (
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
                  statusMessage={
                    apiStatus === 'checking'
                      ? 'Checking backend service readiness…'
                      : apiStatus === 'waking'
                        ? 'Starting authentication and database services — first load may take a few seconds…'
                        : undefined
                  }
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
                    {previewLoading && <p role="status">Checking invitation…</p>}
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
                        ? 'Set a strong password to activate your account. Your administrator has already provided your account details.'
                        : 'An account already exists for this email. Sign in with your existing password to attach this workspace without overwriting your credentials.'}
                    </p>
                    {inviteMode === 'new_user' && (
                      <>
                        <label>
                          Invitation Token
                          <input
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            value={inviteToken}
                            onChange={(e) => {
                              setInviteToken(e.target.value);
                            }}
                          />
                        </label>
                        <label>
                          Set Strong Password (min 12 chars, upper/lower/number)
                          <input
                            type="password"
                            value={invitePassword}
                            onChange={(e) => setInvitePassword(e.target.value)}
                            autoComplete="new-password"
                            maxLength={128}
                          />
                        </label>
                      </>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busy ||
                        previewLoading || !invitePreview?.valid ||
                        (inviteMode === 'new_user' &&
                          (!inviteToken || invitePassword.length < 12))
                      }
                      onClick={() => void run(registerAndAcceptInvitation)}
                    >
                      {inviteMode === 'new_user' ? 'Activate Account & Accept Invitation' : 'Continue to Sign In'}
                    </button>
                    <button type="button" disabled={busy || previewLoading || !inviteToken} onClick={() => void loadInvitePreview(inviteToken)}>Check invitation</button>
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
            authClient={authClient}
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
            onSignOut={() => void authClient.signOut()}
            apiStatus={apiStatus}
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
                {invitePreview && <p role={invitePreview.valid ? 'status' : 'alert'}>{invitePreview.valid ? `Join ${invitePreview.companyName ?? invitePreview.tenantName} as ${invitePreview.role} using ${invitePreview.email}.` : invitePreview.reason}</p>}
                <label>
                  Invitation Token
                  <input type="password" autoComplete="off" spellCheck={false} value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} />
                </label>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || previewLoading || !invitePreview?.valid}
                    onClick={() =>
                      void run(acceptSignedInInvitation)
                    }
                  >
                    Accept Invitation
                  </button>
                  <button type="button" disabled={busy || previewLoading || !inviteToken} onClick={() => void loadInvitePreview(inviteToken)}>Check invitation</button>
                  <button type="button" onClick={() => { setShowAcceptInSession(false); setInviteToken(''); savePending(invitationStorageKey, ''); }}>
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

      {(notice || error) && (
        <div className="app-notification-region" aria-live="polite" aria-atomic="true">
          {notice && (
            <div role="status" className="message success app-notification">
              <span>{notice}</span>
              <button type="button" aria-label="Dismiss notification" onClick={() => setNotice('')}>
                ×
              </button>
            </div>
          )}

          {error && (
            <div role="alert" className="message error app-notification">
              <span>{error}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setError('')}>
                ×
              </button>
            </div>
          )}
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
