import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { createAuthClient, type AuthSession } from '@sv/auth-client';
import { resolveBranding, type TenantContext, type TenantSummary } from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import { AdminConsole } from './AdminConsole.js';
import '@sv/ui/styles.css';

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
  const [authView, setAuthView] = useState<AuthView>('login');
  const [resetEmail, setResetEmail] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteDisplayName, setInviteDisplayName] = useState('');

  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [ctx, setCtx] = useState<TenantContext | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [factor, setFactor] = useState('');
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking');

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: apiBaseUrl,
        getAccessToken: () => authClient.getAccessToken()
      }),
    []
  );

  useEffect(() => {
    void api
      .getHealth()
      .then(() => setApiStatus('online'))
      .catch(() => setApiStatus('offline'));
  }, [api]);

  useEffect(() => {
    return authClient.onAuthStateChange((nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setTenants([]);
        setCtx(null);
        setFactor('');
        setQr('');
      }
    });
  }, []);

  useEffect(() => {
    if (session?.user.id) {
      void api
        .listTenants()
        .then(setTenants)
        .catch((err: unknown) =>
          setError(err instanceof Error ? err.message : 'Unable to load workspaces')
        );
    }
  }, [session?.user.id, api]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  async function login(email: string, password: string) {
    await run(() => authClient.signInWithPassword(email, password));
  }

  async function setupMfa() {
    const factors = await authClient.listVerifiedTotpFactors();
    const existing = factors[0];
    if (existing) {
      setFactor(existing.id);
      setQr('');
      return;
    }
    const enrollment = await authClient.enrollTotp();
    setFactor(enrollment.factorId);
    setQr(enrollment.qrCode ?? '');
  }

  async function verifyMfa() {
    await authClient.verifyTotp(factor, code);
    setFactor('');
    setQr('');
    setCode('');
  }

  return (
    <div className="shell">
      <BrandHeader
        branding={branding}
        subtitle="CLIENT PORTAL"
        authenticated={Boolean(session)}
        apiStatus={apiStatus}
        onSignOut={() => void authClient.signOut()}
      />

      {!session ? (
        <div>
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
                      setError('If the account exists, a password reset link has been sent.');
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
                <p>Sign in first, then submit your invitation token to join the workspace.</p>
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
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !inviteToken || !inviteDisplayName}
                  onClick={() =>
                    void run(async () => {
                      await api.acceptInvitation(inviteToken, inviteDisplayName);
                      setAuthView('login');
                    })
                  }
                >
                  Accept Invitation
                </button>
              </div>
            </div>
          )}

          <div className="actions" style={{ justifyContent: 'center', marginBottom: 20 }}>
            <button type="button" onClick={() => setAuthView('login')}>Sign In</button>
            <button type="button" onClick={() => setAuthView('forgot')}>Forgot Password</button>
            <button type="button" onClick={() => setAuthView('accept_invite')}>Accept Invitation</button>
          </div>
        </div>
      ) : (
        <main className="workspace">
          <aside>
            <p className="eyebrow">YOUR WORKSPACES</p>
            {tenants.map((tenant) => (
              <button
                key={tenant.id}
                type="button"
                onClick={() =>
                  void run(async () => {
                    setCtx(null);
                    setCtx(await api.getTenantContext(tenant.id));
                  })
                }
              >
                {tenant.name}
                <small>{tenant.role}</small>
              </button>
            ))}
            <hr />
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
          </aside>

          <section className="content">
            <p className="eyebrow">SIGNED IN · {session.user.email}</p>

            {factor && (
              <MfaPanel
                qrCode={qr}
                code={code}
                busy={busy}
                onCodeChange={setCode}
                onVerify={verifyMfa}
              />
            )}

            {ctx ? (
              <>
                <h1>{tenants.find((t) => t.id === ctx.tenantId)?.name ?? 'Workspace'}</h1>
                <div className="cards">
                  <div className="panel">
                    <p>Role</p>
                    <h2>{ctx.role}</h2>
                  </div>
                  <div className="panel">
                    <p>License</p>
                    <h2>{ctx.license?.status ?? 'Unlicensed'}</h2>
                  </div>
                  <div className="panel">
                    <p>Enabled modules</p>
                    <h2>{ctx.features.length}</h2>
                  </div>
                </div>

                <div className="panel">
                  <h2>Workspace UI mode preference</h2>
                  <div className="actions">
                    {(['CLASSIC', 'MODERN'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={ctx.uiMode === mode ? 'primary' : ''}
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await api.updatePreference(ctx.tenantId, mode);
                            setCtx({ ...ctx, uiMode: mode });
                          })
                        }
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                {(ctx.role === 'OWNER' || ctx.role === 'ADMIN') && (
                  <AdminConsole tenantId={ctx.tenantId} api={api} onMessage={setError} />
                )}
              </>
            ) : (
              <h1>Select a workspace</h1>
            )}
          </section>
        </main>
      )}

      {error && (
        <div role="status" className="message">
          {error}
        </div>
      )}

      <StatusFooter
        label={`${branding.productName} · ${branding.tagline} · M03 Access Foundation`}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<ClientApp />);
