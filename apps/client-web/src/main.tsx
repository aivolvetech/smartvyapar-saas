import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { createApiClient } from '@sv/api-client';
import { resolveBranding, type TenantContext, type TenantSummary } from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import '@sv/ui/styles.css';

const branding = resolveBranding({
  productName: import.meta.env.VITE_APP_NAME,
  companyName: import.meta.env.VITE_COMPANY_NAME,
  description: import.meta.env.VITE_APP_DESCRIPTION,
  tagline: import.meta.env.VITE_APP_TAGLINE
});

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const apiBaseUrl = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3100/v1';

const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseKey &&
    !supabaseUrl.includes('YOUR-PROJECT') &&
    !supabaseKey.includes('YOUR_PUBLIC_KEY')
);

const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseKey!, {
      auth: {
        persistSession: false,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    })
  : null;

function ClientApp() {
  const [session, setSession] = useState<Session | null>(null);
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
        getAccessToken: async () => {
          if (!supabase) return null;
          const { data } = await supabase.auth.getSession();
          return data.session?.access_token ?? null;
        }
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
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setTenants([]);
        setCtx(null);
        setFactor('');
        setQr('');
      }
    });
    return () => data.subscription.unsubscribe();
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
    if (!supabase) {
      setError('Supabase authentication is not configured. Copy .env.example to .env.');
      return;
    }
    await run(async () => {
      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) {
        throw new Error('Sign in failed. Check credentials.');
      }
    });
  }

  async function setupMfa() {
    if (!supabase) return;
    const { data, error: listError } = await supabase.auth.mfa.listFactors();
    if (listError) throw listError;
    const existing = data.totp.find((item) => item.status === 'verified');
    if (existing) {
      setFactor(existing.id);
      setQr('');
      return;
    }
    const enrollment = await supabase.auth.mfa.enroll({ factorType: 'totp' });
    if (enrollment.error) throw enrollment.error;
    setFactor(enrollment.data.id);
    setQr(enrollment.data.totp.qr_code);
  }

  async function verifyMfa() {
    if (!supabase) return;
    const result = await supabase.auth.mfa.challengeAndVerify({ factorId: factor, code });
    if (result.error) throw new Error('Verification failed.');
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
        onSignOut={() => void supabase?.auth.signOut()}
      />

      {!session ? (
        <LoginPanel
          eyebrow={`${branding.companyName} · ${branding.description}`}
          headline="Run your business. On your terms."
          description={`${branding.productName} — secure multi-tenant workspaces, configurable UI modes (Classic & Modern), and entitlement-controlled modules.`}
          notice={
            isSupabaseConfigured
              ? 'Development foundation — business transactions are not yet migrated.'
              : 'Auth unconfigured: copy apps/client-web/.env.example to .env with your dev Supabase project.'
          }
          busy={busy}
          onSubmit={login}
        />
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
                  <p>Saved preference only — full Classic/Modern business views are a later milestone.</p>
                </div>

                <div className="panel">
                  <h2>Enabled entitlements</h2>
                  <p>{ctx.features.join(' · ') || 'No features enabled'}</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api.probeSalesAccess(ctx.tenantId);
                        setError('Sales access probe allowed. No sales module is implemented yet.');
                      })
                    }
                  >
                    Test sales authorization
                  </button>
                </div>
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
        label={`${branding.productName} · ${branding.tagline} · Development foundation`}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<ClientApp />);
