import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { createAuthClient, type AuthSession } from '@sv/auth-client';
import { resolveBranding, type PlatformTenantSummary } from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import '@sv/ui/styles.css';

const branding = resolveBranding({
  productName: import.meta.env.VITE_APP_NAME,
  companyName: import.meta.env.VITE_COMPANY_NAME,
  description: import.meta.env.VITE_APP_DESCRIPTION,
  tagline: import.meta.env.VITE_APP_TAGLINE
});

const apiBaseUrl = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3100/v1';

const authClient = createAuthClient({
  provider: (import.meta.env.VITE_AUTH_PROVIDER as 'supabase' | 'oidc' | undefined) ?? 'supabase',
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL as string | undefined,
  supabasePublishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined
});

function PlatformAdminApp() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantSummary[] | null>(null);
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
        setTenants(null);
        setFactor('');
        setQr('');
      }
    });
  }, []);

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
        subtitle="PLATFORM SUPER ADMIN"
        authenticated={Boolean(session)}
        apiStatus={apiStatus}
        onSignOut={() => void authClient.signOut()}
      />

      {!session ? (
        <LoginPanel
          eyebrow={`${branding.companyName} · CONTROL PLANE`}
          headline="Platform Governance. Zero Trust."
          description={`${branding.productName} (${branding.description}) — manage client organizations, seat allocations, license lifecycles, and feature entitlements with mandatory MFA.`}
          notice={
            authClient.isConfigured
              ? 'Platform operator identity and MFA (aal2) are strictly enforced server-side.'
              : 'Auth unconfigured: copy apps/platform-admin/.env.example to .env with your auth provider settings.'
          }
          busy={busy}
          onSubmit={login}
        />
      ) : (
        <main className="workspace">
          <aside>
            <p className="eyebrow">CONTROL PLANE</p>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setTenants(await api.listPlatformTenants());
                })
              }
            >
              Load tenant directory
              <small>Requires MFA (aal2)</small>
            </button>
            <hr />
            <button type="button" disabled={busy} onClick={() => void run(setupMfa)}>
              Verify / set up MFA
            </button>
          </aside>

          <section className="content">
            <p className="eyebrow">OPERATOR · {session.user.email}</p>

            {factor && (
              <MfaPanel
                qrCode={qr}
                code={code}
                busy={busy}
                onCodeChange={setCode}
                onVerify={verifyMfa}
              />
            )}

            {tenants ? (
              <>
                <h1>Platform control center</h1>
                <p>
                  Organization license overview. License and feature mutations are audited in
                  <code> sv_control.audit</code>.
                </p>
                <div className="panel scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Organization</th>
                        <th>License</th>
                        <th>Assigned</th>
                        <th>Seats</th>
                        <th>Expires</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tenants.map((tenant) => (
                        <tr key={tenant.id}>
                          <td>{tenant.name}</td>
                          <td>{tenant.status ?? 'Unlicensed'}</td>
                          <td>{tenant.assigned}</td>
                          <td>{tenant.seats ?? '—'}</td>
                          <td>{tenant.expires_at ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <h1>Verify MFA and load tenant directory</h1>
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
        label={`${branding.productName} Platform Admin · ${branding.tagline} · MFA Required`}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<PlatformAdminApp />);
