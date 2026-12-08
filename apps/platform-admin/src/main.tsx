import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { createAuthClient, type AuthSession } from '@sv/auth-client';
import {
  resolveBranding,
  type AuditLogDto,
  type FeatureCatalogDto,
  type LicenseTypeDto,
  type PlatformDashboardDto,
  type PlatformOperatorDto,
  type PlatformTenantDetailDto,
  type PlatformTenantSummary,
  type SubscriptionPlanDto,
  type TenantLifecycleStatus,
  type UpgradeRequestDto
} from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import { OnboardingWizard } from './OnboardingWizard.js';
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

type NavSection =
  | 'overview'
  | 'tenants'
  | 'subscriptions'
  | 'licenses'
  | 'plans'
  | 'features'
  | 'operators'
  | 'audit'
  | 'health'
  | 'usage'
  | 'support'
  | 'settings';

const NAV_ITEMS: ReadonlyArray<{ id: NavSection; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'tenants', label: 'Tenants' },
  { id: 'subscriptions', label: 'Subscriptions' },
  { id: 'licenses', label: 'License Management' },
  { id: 'plans', label: 'Plans' },
  { id: 'features', label: 'Feature Management' },
  { id: 'operators', label: 'Platform Operators' },
  { id: 'audit', label: 'Audit Logs' },
  { id: 'health', label: 'System Health' },
  { id: 'usage', label: 'Usage Monitoring' },
  { id: 'support', label: 'Support Center' },
  { id: 'settings', label: 'Platform Settings' }
];

function PlatformAdminApp() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [section, setSection] = useState<NavSection>('overview');
  const [dashboard, setDashboard] = useState<PlatformDashboardDto | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<PlatformTenantDetailDto | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [plans, setPlans] = useState<SubscriptionPlanDto[]>([]);
  const [licenseTypes, setLicenseTypes] = useState<LicenseTypeDto[]>([]);
  const [subscriptions, setSubscriptions] = useState<
    Array<{
      id: string;
      tenant_id: string;
      tenant_name: string;
      plan_name: string;
      status: string;
      billing_cycle: string;
      ends_at: string;
    }>
  >([]);
  const [upgradeRequests, setUpgradeRequests] = useState<UpgradeRequestDto[]>([]);
  const [features, setFeatures] = useState<FeatureCatalogDto[]>([]);
  const [operators, setOperators] = useState<PlatformOperatorDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [tenantSearch, setTenantSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');

  const [unauthorized, setUnauthorized] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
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
        setDashboard(null);
        setTenants([]);
        setSelectedTenant(null);
        setUnauthorized(false);
        setFactor('');
        setQr('');
      }
    });
  }, []);

  const loadControlPlane = useCallback(async () => {
    setBusy(true);
    setError('');
    setUnauthorized(false);
    try {
      const [dash, tList, pList, fList, oList, aList, ltList, subList, uqList] = await Promise.all([
        api.getPlatformDashboard(),
        api.listPlatformTenants(),
        api.listSubscriptionPlans(),
        api.listFeatureCatalog(),
        api.listPlatformOperators(),
        api.listPlatformAuditLogs({ q: auditSearch }),
        api.listLicenseTypes(),
        api.listPlatformSubscriptions(),
        api.listUpgradeRequests()
      ]);
      setDashboard(dash);
      setTenants(tList);
      setPlans(pList);
      setFeatures(fList);
      setOperators(oList);
      setAuditLogs(aList);
      setLicenseTypes(ltList);
      setSubscriptions(subList);
      setUpgradeRequests(uqList);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (msg.includes('Access denied')) {
        setUnauthorized(true);
      }
      setError(msg);
    } finally {
      setBusy(false);
    }
  }, [api, auditSearch]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setUnauthorized(false);
    try {
      await fn();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (msg.includes('Access denied')) {
        setUnauthorized(true);
      }
      setError(msg);
    } finally {
      setBusy(false);
    }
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

  const filteredTenants = tenants.filter((t) =>
    t.name.toLowerCase().includes(tenantSearch.trim().toLowerCase())
  );

  return (
    <div className="shell">
      <BrandHeader
        branding={branding}
        subtitle="PLATFORM CONTROL CENTER"
        authenticated={Boolean(session)}
        apiStatus={apiStatus}
        onSignOut={() => void authClient.signOut()}
      />

      {!session ? (
        <div>
          {!showRecovery ? (
            <LoginPanel
              eyebrow={`${branding.companyName} · ${branding.productName}`}
              headline="Platform Control Center."
              description="Manage multi-tenant lifecycles, subscription plans, license capacity, commercial entitlements, and zero-trust governance."
              notice={
                authClient.isConfigured
                  ? 'Platform operator identity and MFA (aal2) are strictly enforced server-side.'
                  : 'Auth unconfigured: copy apps/platform-admin/.env.example to .env with your auth provider settings.'
              }
              busy={busy}
              onSubmit={(email, password) =>
                run(() => authClient.signInWithPassword(email, password))
              }
            />
          ) : (
            <div className="login">
              <div className="panel">
                <h2>Operator Password Recovery</h2>
                <label>
                  Operator Email
                  <input
                    type="email"
                    value={recoveryEmail}
                    onChange={(e) => setRecoveryEmail(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !recoveryEmail}
                  onClick={() =>
                    void run(async () => {
                      if (!authClient.requestPasswordReset) {
                        throw new Error('Password reset requires Better Auth configuration.');
                      }
                      await authClient.requestPasswordReset(recoveryEmail, window.location.origin);
                      setError('If the operator account exists, recovery instructions were sent.');
                    })
                  }
                >
                  Request Recovery
                </button>
              </div>
            </div>
          )}
          <div className="actions" style={{ justifyContent: 'center', marginBottom: 20 }}>
            <button type="button" onClick={() => setShowRecovery(!showRecovery)}>
              {showRecovery ? 'Back to Sign In' : 'Forgot Password?'}
            </button>
          </div>
        </div>
      ) : (
        <main className="workspace">
          <aside>
            <p className="eyebrow">CONTROL CENTER</p>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={section === item.id ? 'primary' : ''}
                onClick={() => {
                  setSection(item.id);
                  setShowOnboarding(false);
                }}
              >
                {item.label}
              </button>
            ))}
            <hr />
            <button type="button" disabled={busy} onClick={() => void loadControlPlane()}>
              Refresh Control Data
            </button>
            <button type="button" disabled={busy} onClick={() => void run(setupMfa)}>
              Verify / Set Up MFA
            </button>
            {authClient.revokeAllSessions && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => authClient.revokeAllSessions!())}
              >
                Sign Out All Devices
              </button>
            )}
          </aside>

          <section className="content">
            <p className="eyebrow">
              {branding.companyName} · {branding.productName} · {session.user.email}
            </p>

            {unauthorized && (
              <div className="panel">
                <h2>Unauthorized Access</h2>
                <p>
                  This account either lacks an active <code>sv_control.operator</code> record or
                  has not completed MFA (<code>aal2</code>) verification.
                </p>
              </div>
            )}

            {factor && (
              <MfaPanel
                qrCode={qr}
                code={code}
                busy={busy}
                onCodeChange={setCode}
                onVerify={verifyMfa}
              />
            )}

            {section === 'overview' && (
              <>
                <div className="actions" style={{ justifyContent: 'space-between' }}>
                  <h1>Platform Overview</h1>
                  <button type="button" className="primary" onClick={() => void loadControlPlane()}>
                    Load Live Metrics
                  </button>
                </div>
                {!dashboard ? (
                  <div className="panel">
                    <p>Verify MFA and click <strong>Load Live Metrics</strong> to query control-plane telemetry.</p>
                  </div>
                ) : (
                  <>
                    <div className="cards">
                      <div className="panel"><p>Total Tenants</p><h2>{dashboard.totalTenants}</h2></div>
                      <div className="panel"><p>Active / Trial</p><h2>{dashboard.activeTenants} / {dashboard.trialTenants}</h2></div>
                      <div className="panel"><p>Suspended / Expired</p><h2>{dashboard.suspendedTenants} / {dashboard.expiredTenants}</h2></div>
                      <div className="panel"><p>Registered Users</p><h2>{dashboard.totalRegisteredUsers}</h2></div>
                      <div className="panel"><p>Active Subscriptions</p><h2>{dashboard.activeSubscriptions}</h2></div>
                      <div className="panel"><p>Seats (Assigned / Purchased)</p><h2>{dashboard.assignedLicenses} / {dashboard.purchasedLicenses}</h2></div>
                    </div>
                    <div className="panel">
                      <h2>Recent Platform Activities</h2>
                      {dashboard.recentActivities.length === 0 ? (
                        <p>No audit activity recorded.</p>
                      ) : (
                        <table>
                          <thead>
                            <tr><th>Action</th><th>Entity</th><th>Outcome</th><th>Time</th></tr>
                          </thead>
                          <tbody>
                            {dashboard.recentActivities.map((a) => (
                              <tr key={a.id}>
                                <td>{a.action}</td>
                                <td>{a.entity_type ?? '—'}</td>
                                <td>{a.outcome}</td>
                                <td>{a.created_at}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </>
                )}
              </>
            )}

            {section === 'tenants' && (
              <>
                <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
                  <h1>Tenants ({filteredTenants.length})</h1>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setShowOnboarding(true)}
                  >
                    + Onboard New Tenant
                  </button>
                </div>

                {showOnboarding ? (
                  <OnboardingWizard
                    api={api}
                    plans={plans}
                    features={features}
                    onComplete={(msg) => {
                      setShowOnboarding(false);
                      setError(msg);
                      void loadControlPlane();
                    }}
                    onCancel={() => setShowOnboarding(false)}
                  />
                ) : selectedTenant ? (
                  <div className="panel">
                    <div className="actions" style={{ justifyContent: 'space-between' }}>
                      <h2>{selectedTenant.name} ({selectedTenant.status})</h2>
                      <button type="button" onClick={() => setSelectedTenant(null)}>Back to List</button>
                    </div>
                    <p><strong>Company:</strong> {selectedTenant.company_name ?? '—'} · <strong>Contact:</strong> {selectedTenant.contact_email ?? '—'}</p>
                    <p><strong>License:</strong> {selectedTenant.license_status ?? 'Unlicensed'} · <strong>Seats:</strong> {selectedTenant.assigned_seats} / {selectedTenant.seats ?? 0}</p>
                    <div className="actions">
                      {(['ACTIVE', 'SUSPENDED', 'ARCHIVED'] as TenantLifecycleStatus[]).map((nextStatus) => (
                        <button
                          key={nextStatus}
                          type="button"
                          onClick={() =>
                            void run(async () => {
                              await api.transitionTenantStatus(
                                selectedTenant.id,
                                nextStatus,
                                `Platform admin transition to ${nextStatus}`
                              );
                              setSelectedTenant(await api.getPlatformTenantDetail(selectedTenant.id));
                            })
                          }
                        >
                          Set {nextStatus}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="panel scroll">
                    <input
                      placeholder="Search organizations..."
                      value={tenantSearch}
                      onChange={(e) => setTenantSearch(e.target.value)}
                    />
                    {filteredTenants.length === 0 ? (
                      <p>No tenants loaded.</p>
                    ) : (
                      <table>
                        <thead>
                          <tr><th>Organization</th><th>License</th><th>Assigned</th><th>Seats</th><th>Actions</th></tr>
                        </thead>
                        <tbody>
                          {filteredTenants.map((t) => (
                            <tr key={t.id}>
                              <td>{t.name}</td>
                              <td>{t.status ?? 'Unlicensed'}</td>
                              <td>{t.assigned}</td>
                              <td>{t.seats ?? '—'}</td>
                              <td>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void run(async () => {
                                      setSelectedTenant(await api.getPlatformTenantDetail(t.id));
                                    })
                                  }
                                >
                                  Inspect
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </>
            )}

            {section === 'subscriptions' && (
              <div className="panel scroll">
                <h1>Subscriptions ({subscriptions.length})</h1>
                <table>
                  <thead><tr><th>Tenant</th><th>Plan</th><th>Cycle</th><th>Status</th><th>Ends</th><th>Action</th></tr></thead>
                  <tbody>
                    {subscriptions.map((s) => (
                      <tr key={s.id}>
                        <td>{s.tenant_name}</td>
                        <td>{s.plan_name}</td>
                        <td>{s.billing_cycle}</td>
                        <td>{s.status}</td>
                        <td>{s.ends_at}</td>
                        <td>
                          <button
                            type="button"
                            onClick={() =>
                              void run(async () => {
                                await api.renewSubscription(
                                  s.tenant_id,
                                  new Date(Date.now() + 365 * 86400_000).toISOString(),
                                  'Platform admin annual renewal'
                                );
                                await loadControlPlane();
                              })
                            }
                          >
                            Renew +1y
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h2>Client Upgrade Requests ({upgradeRequests.length})</h2>
                <table>
                  <thead><tr><th>Tenant</th><th>Seats</th><th>Status</th><th>Notes</th></tr></thead>
                  <tbody>
                    {upgradeRequests.map((uq) => (
                      <tr key={uq.id}>
                        <td>{uq.tenant_id}</td>
                        <td>{uq.requested_seats}</td>
                        <td>{uq.status}</td>
                        <td>{uq.notes || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(section === 'licenses' || section === 'usage') && (
              <div className="panel scroll">
                <h1>{NAV_ITEMS.find((i) => i.id === section)?.label}</h1>
                <h2>Configurable License Types ({licenseTypes.length})</h2>
                <table>
                  <thead><tr><th>Code</th><th>Name</th><th>Modules</th><th>API</th><th>Desktop</th><th>Mobile</th></tr></thead>
                  <tbody>
                    {licenseTypes.map((lt) => (
                      <tr key={lt.id}>
                        <td>{lt.code}</td>
                        <td>{lt.name}</td>
                        <td>{lt.allowed_modules.join(', ')}</td>
                        <td>{lt.api_access ? 'Yes' : 'No'}</td>
                        <td>{lt.desktop_access ? 'Yes' : 'No'}</td>
                        <td>{lt.mobile_access ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h2>Tenant Seat Capacity</h2>
                <table>
                  <thead><tr><th>Organization</th><th>Status</th><th>Assigned</th><th>Purchased</th><th>Expires</th></tr></thead>
                  <tbody>
                    {tenants.map((t) => (
                      <tr key={t.id}>
                        <td>{t.name}</td>
                        <td>{t.status ?? 'Unlicensed'}</td>
                        <td>{t.assigned}</td>
                        <td>{t.seats ?? 0}</td>
                        <td>{t.expires_at ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'plans' && (
              <div className="panel scroll">
                <h1>Subscription Plans ({plans.length})</h1>
                <table>
                  <thead><tr><th>Code</th><th>Name</th><th>Interval</th><th>Max Seats</th><th>Price (Minor)</th></tr></thead>
                  <tbody>
                    {plans.map((p) => (
                      <tr key={p.id}>
                        <td>{p.code}</td>
                        <td>{p.name}</td>
                        <td>{p.billing_interval}</td>
                        <td>{p.max_seats}</td>
                        <td>{p.monthly_price_minor} {p.currency_code}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'features' && (
              <div className="panel scroll">
                <h1>Commercial Feature Catalog ({features.length})</h1>
                <p>Implementation availability is tracked independently of tenant commercial entitlements.</p>
                <table>
                  <thead><tr><th>Code</th><th>Label</th><th>Category</th><th>Implemented</th><th>Dependencies</th></tr></thead>
                  <tbody>
                    {features.map((f) => (
                      <tr key={f.code}>
                        <td>{f.code}</td>
                        <td>{f.label}</td>
                        <td>{f.category}</td>
                        <td>{f.implementation_available ? 'Yes' : 'Planned'}</td>
                        <td>{f.depends_on.join(', ') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'operators' && (
              <div className="panel scroll">
                <h1>Platform Operators ({operators.length})</h1>
                <table>
                  <thead><tr><th>User ID</th><th>Email</th><th>Role</th><th>Active</th></tr></thead>
                  <tbody>
                    {operators.map((op) => (
                      <tr key={op.user_id}>
                        <td>{op.user_id}</td>
                        <td>{op.email ?? '—'}</td>
                        <td>{op.role}</td>
                        <td>{op.active ? 'ACTIVE' : 'SUSPENDED'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'audit' && (
              <div className="panel scroll">
                <h1>Platform Audit Logs</h1>
                <input
                  placeholder="Filter by action or reason..."
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                />
                <table>
                  <thead><tr><th>Action</th><th>Actor</th><th>Outcome</th><th>Reason</th><th>Timestamp</th></tr></thead>
                  <tbody>
                    {auditLogs.map((log) => (
                      <tr key={log.id}>
                        <td>{log.action}</td>
                        <td>{log.actor}</td>
                        <td>{log.outcome}</td>
                        <td>{log.reason ?? '—'}</td>
                        <td>{log.created_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'health' && (
              <div className="panel">
                <h1>System Health</h1>
                <p><strong>API Liveness:</strong> {apiStatus}</p>
                <p><strong>Database Readiness:</strong> {dashboard?.databaseHealth ?? 'unverified (load metrics)'}</p>
                <p><strong>Authentication Readiness:</strong> {dashboard?.authHealth ?? 'unverified (load metrics)'}</p>
              </div>
            )}

            {section === 'support' && (
              <div className="panel">
                <h1>Support Center</h1>
                <p>Support sessions are time-limited, explicitly authorized, and metadata-only. Unrestricted tenant business data impersonation is disabled by architecture.</p>
              </div>
            )}

            {section === 'settings' && (
              <div className="panel">
                <h1>Platform Settings</h1>
                <p><strong>Product:</strong> {branding.productName}</p>
                <p><strong>Company:</strong> {branding.companyName}</p>
                <p><strong>Description:</strong> {branding.description}</p>
                <p><strong>Security Target:</strong> OWASP ASVS Level 2 · Mandatory MFA (aal2)</p>
              </div>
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
        label={`${branding.productName} · ${branding.tagline} · Platform Control Center`}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<PlatformAdminApp />);
