import { TenantAiSettings } from './TenantAiSettings.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { createAuthClient, type AuthSession } from '@sv/auth-client';
import {
  resolveBranding,
  type AuditLogDto,
  type FeatureCatalogDto,
  type InvitationDto,
  type LicenseHistoryDto,
  type LicenseStatus,
  type LicenseTypeDto,
  type PlatformAuthSessionDto,
  type PlatformDashboardDto,
  type PlatformOperatorDto,
  type PlatformRole,
  type PlatformTenantDetailDto,
  type PlatformTenantSummary,
  type SubscriptionPlanDto,
  type TenantLifecycleStatus,
  type TenantQuotaDto,
  type UpgradeRequestDto
} from '@sv/shared-types';
import { BrandHeader, LoginPanel, MfaPanel, StatusFooter } from '@sv/ui';
import { OnboardingWizard, type OnboardingSuccessDetails } from './OnboardingWizard.js';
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
  authBasePath: '/api/platform-auth',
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

const NAV_GROUPS: ReadonlyArray<{ label: string; items: ReadonlyArray<NavSection> }> = [
  { label: 'Workspace', items: ['overview', 'tenants', 'subscriptions'] },
  { label: 'Commercial', items: ['licenses', 'plans', 'features'] },
  { label: 'Governance', items: ['operators', 'audit', 'health', 'usage'] },
  { label: 'Administration', items: ['support', 'settings'] }
];

const NAV_SHORTCUTS: Partial<Record<NavSection, string>> = {
  overview: '⌂',
  tenants: 'T',
  subscriptions: 'S',
  licenses: 'L',
  plans: 'P',
  features: 'F',
  operators: 'O',
  audit: 'A',
  health: 'H',
  usage: 'U',
  support: '?',
  settings: '⚙'
};

function formatDateTime(value: string | null | undefined) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
}

function formatDate(value: string | null | undefined) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(parsed);
}

function statusClass(status: string | null | undefined) {
  return `status-pill status-${(status ?? 'unknown').toLowerCase().replaceAll('_', '-')}`;
}

function PlatformAdminApp() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [section, setSection] = useState<NavSection>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [dashboard, setDashboard] = useState<PlatformDashboardDto | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<PlatformTenantDetailDto | null>(null);
  const [tenantInvitations, setTenantInvitations] = useState<InvitationDto[]>([]);
  const [tenantQuotas, setTenantQuotas] = useState<TenantQuotaDto[]>([]);
  const [tenantLicHistory, setTenantLicHistory] = useState<LicenseHistoryDto[]>([]);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [onboardingResult, setOnboardingResult] = useState<OnboardingSuccessDetails | null>(null);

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
  const [tenantStatusFilter, setTenantStatusFilter] = useState<'ALL' | TenantLifecycleStatus>('ALL');
  const [tenantPage, setTenantPage] = useState(1);
  const [subscriptionSearch, setSubscriptionSearch] = useState('');
  const [subscriptionStatusFilter, setSubscriptionStatusFilter] = useState('ALL');
  const [subscriptionPage, setSubscriptionPage] = useState(1);
  const [planSearch, setPlanSearch] = useState('');
  const [licenseSearch, setLicenseSearch] = useState('');
  const [featureSearch, setFeatureSearch] = useState('');
  const [operatorSearch, setOperatorSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditPage, setAuditPage] = useState(1);

  // Tenant Inspect form states
  const [licStatus, setLicStatus] = useState<LicenseStatus>('ACTIVE');
  const [licSeats, setLicSeats] = useState(5);
  const [licExpiry, setLicExpiry] = useState('2027-12-31T23:59:59Z');
  const [allocTypeId, setAllocTypeId] = useState('');
  const [allocSeats, setAllocSeats] = useState(5);
  const [allocActive, setAllocActive] = useState(true);

  // Plan creation form state
  const [newPlanCode, setNewPlanCode] = useState('');
  const [newPlanName, setNewPlanName] = useState('');
  const [newPlanInterval, setNewPlanInterval] = useState<'MONTHLY' | 'ANNUAL' | 'CUSTOM'>('MONTHLY');
  const [newPlanSeats, setNewPlanSeats] = useState(10);
  const [newPlanPrice, setNewPlanPrice] = useState(199900);

  // License Type creation form state
  const [newLtCode, setNewLtCode] = useState('');
  const [newLtName, setNewLtName] = useState('');
  const [newLtModules, setNewLtModules] = useState('sales_orders,sales_invoices,reports');
  const [newLtMaxPerms, setNewLtMaxPerms] = useState(150);
  const [newLtApi, setNewLtApi] = useState(false);
  const [newLtDesktop, setNewLtDesktop] = useState(true);
  const [newLtMobile, setNewLtMobile] = useState(true);
  const [newLtReadOnly, setNewLtReadOnly] = useState(false);

  // Operator creation state
  const [newOpUserId, setNewOpUserId] = useState('');
  const [newOpEmail, setNewOpEmail] = useState('');
  const [newOpRole, setNewOpRole] = useState<PlatformRole>('PLATFORM_ADMIN');

  // Auth & MFA states
  const [platformSession, setPlatformSession] = useState<PlatformAuthSessionDto | null>(null);
  const [verifyingSession, setVerifyingSession] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [pendingMfaLogin, setPendingMfaLogin] = useState(false);
  const [showMfaPasswordPrompt, setShowMfaPasswordPrompt] = useState(false);
  const [mfaPassword, setMfaPassword] = useState('');
  const [factor, setFactor] = useState('');
  const [qr, setQr] = useState('');
  const [totpUri, setTotpUri] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [apiStatus, setApiStatus] = useState<'checking' | 'waking' | 'online' | 'offline'>('checking');
  const requestInFlight = useRef(false);

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: apiBaseUrl,
        getAccessToken: () => authClient.getAccessToken()
      }),
    []
  );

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

  const loadControlPlane = useCallback(async () => {
    setBusy(true);
    setVerifyingSession(true);
    setError('');
    setUnauthorized(false);
    try {
      const verifiedSession = await api.getPlatformAuthSession();
      if (!verifiedSession.operatorAuthorized) {
        throw new Error('Platform operator authorization required.');
      }
      setPlatformSession(verifiedSession);

      if (!verifiedSession.mfaVerified) {
        setDashboard(null);
        setUnauthorized(true);
        return;
      }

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
      if (ltList[0] && !allocTypeId) {
        setAllocTypeId(ltList[0].id);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      const lower = msg.toLowerCase();
      if (
        lower.includes('operator') ||
        lower.includes('access denied') ||
        lower.includes('portal session') ||
        lower.includes('authentication required')
      ) {
        setPlatformSession(null);
        setDashboard(null);
        setTenants([]);
        setSelectedTenant(null);
        setUnauthorized(true);
        await authClient.signOut().catch(() => {});
      } else if (lower.includes('mfa') || lower.includes('aal2')) {
        setUnauthorized(true);
      }
      setError(msg);
    } finally {
      setVerifyingSession(false);
      setBusy(false);
    }
  }, [api, auditSearch, allocTypeId]);

  useEffect(() => {
    return authClient.onAuthStateChange((nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setPlatformSession(null);
        setVerifyingSession(false);
        setDashboard(null);
        setTenants([]);
        setSelectedTenant(null);
        setUnauthorized(false);
        setFactor('');
        setQr('');
        setTotpUri('');
        setTotpSecret('');
        setBackupCodes([]);
        setShowMfaPasswordPrompt(false);
      }
    });
  }, []);

  useEffect(() => {
    if (session) {
      void loadControlPlane();
    }
  }, [session, loadControlPlane]);

  async function inspectTenant(tenantId: string) {
    const [detail, quotas, history, invs] = await Promise.all([
      api.getPlatformTenantDetail(tenantId),
      api.listPlatformQuotas(tenantId),
      api.listLicenseHistory(tenantId),
      api.listPlatformTenantInvitations(tenantId).catch(() => [])
    ]);
    setSelectedTenant(detail);
    setTenantQuotas(quotas);
    setTenantLicHistory(history);
    setTenantInvitations(invs);
    if (detail.license_status) setLicStatus(detail.license_status);
    if (detail.seats) setLicSeats(detail.seats);
    if (detail.expires_at) setLicExpiry(detail.expires_at);
  }

  async function run(fn: () => Promise<void>, successMessage?: string) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    setError('');
    if (successMessage) setNotice('');
    setUnauthorized(false);
    try {
      await fn();
      if (successMessage) {
        setNotice(successMessage);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (msg.toLowerCase().includes('access denied')) {
        setUnauthorized(true);
      }
      setError(msg);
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

  async function handleSignIn(email: string, password: string) {
    await run(async () => {
      await ensureBackendReadyForLogin();
      const res = await authClient.signInWithPassword(email, password);
      if (res && res.twoFactorRequired) {
        setPendingMfaLogin(true);
        setCode('');
        setNotice('Password accepted. Enter your 6-digit TOTP code to complete aal2 login.');
      }
    });
  }

  async function setupMfa() {
    setError('');
    setNotice('');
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
    setNotice('Authenticator secret generated. Scan or enter the Manual Setup Key, then verify your 6-digit code.');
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
    setNotice('MFA verified (aal2). Control plane access unlocked.');
    await loadControlPlane();
    document.querySelector<HTMLElement>('.workspace > aside')?.scrollTo({ top: 0, behavior: 'auto' });
  }

  const filteredTenants = tenants.filter((t) => {
    const matchesSearch = t.name.toLowerCase().includes(tenantSearch.trim().toLowerCase());
    const matchesStatus = tenantStatusFilter === 'ALL' || t.status === tenantStatusFilter;
    return matchesSearch && matchesStatus;
  });
  const tenantPageSize = 8;
  const tenantPageCount = Math.max(1, Math.ceil(filteredTenants.length / tenantPageSize));
  const pagedTenants = filteredTenants.slice((tenantPage - 1) * tenantPageSize, tenantPage * tenantPageSize);

  const filteredSubscriptions = subscriptions.filter((subscription) => {
    const query = subscriptionSearch.trim().toLowerCase();
    const matchesSearch = !query || [subscription.tenant_name, subscription.plan_name, subscription.billing_cycle].some((value) => value.toLowerCase().includes(query));
    return matchesSearch && (subscriptionStatusFilter === 'ALL' || subscription.status === subscriptionStatusFilter);
  });
  const subscriptionPageSize = 8;
  const subscriptionPageCount = Math.max(1, Math.ceil(filteredSubscriptions.length / subscriptionPageSize));
  const pagedSubscriptions = filteredSubscriptions.slice((subscriptionPage - 1) * subscriptionPageSize, subscriptionPage * subscriptionPageSize);
  const filteredPlans = plans.filter((plan) => {
    const query = planSearch.trim().toLowerCase();
    return !query || `${plan.code} ${plan.name} ${plan.billing_interval}`.toLowerCase().includes(query);
  });
  const filteredLicenseTypes = licenseTypes.filter((licenseType) => {
    const query = licenseSearch.trim().toLowerCase();
    return !query || `${licenseType.code} ${licenseType.name} ${licenseType.allowed_modules.join(' ')}`.toLowerCase().includes(query);
  });
  const filteredFeatures = features.filter((feature) => {
    const query = featureSearch.trim().toLowerCase();
    return !query || `${feature.code} ${feature.label} ${feature.category}`.toLowerCase().includes(query);
  });
  const filteredOperators = operators.filter((operator) => {
    const query = operatorSearch.trim().toLowerCase();
    return !query || `${operator.email ?? ''} ${operator.role} ${operator.user_id}`.toLowerCase().includes(query);
  });
  const filteredAuditLogs = auditLogs.filter((log) => {
    const query = auditSearch.trim().toLowerCase();
    return !query || `${log.action} ${log.actor} ${log.reason ?? ''} ${log.outcome}`.toLowerCase().includes(query);
  });
  const auditPageSize = 12;
  const auditPageCount = Math.max(1, Math.ceil(filteredAuditLogs.length / auditPageSize));
  const pagedAuditLogs = filteredAuditLogs.slice((auditPage - 1) * auditPageSize, auditPage * auditPageSize);

  useEffect(() => {
    setTenantPage(1);
  }, [tenantSearch, tenantStatusFilter]);

  useEffect(() => {
    setSubscriptionPage(1);
  }, [subscriptionSearch, subscriptionStatusFilter]);

  useEffect(() => {
    setAuditPage(1);
  }, [auditSearch]);

  function selectSection(nextSection: NavSection) {
    setSection(nextSection);
    setShowOnboarding(false);
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  const expiringSubs = subscriptions.filter(
    (s) => Date.parse(s.ends_at) - Date.now() < 30 * 86_400_000
  );

  return (
    <div className="shell">
      <BrandHeader
        branding={branding}
        subtitle="PLATFORM CONTROL CENTER"
        authenticated={Boolean(session && platformSession?.operatorAuthorized)}
        apiStatus={apiStatus}
        onSignOut={() => void authClient.signOut()}
      />

      {!session ? (
        <div>
          {pendingMfaLogin ? (
            <div className="login">
              <div />
              <MfaPanel
                title="Two-Factor Operator Sign-In"
                subtitle="Enter the 6-digit authenticator code from your enrolled device to complete aal2 login."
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
          ) : !showRecovery ? (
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
              statusMessage={
                apiStatus === 'checking'
                  ? 'Checking backend service readiness…'
                  : apiStatus === 'waking'
                    ? 'Starting authentication and database services — first load may take a few seconds…'
                    : undefined
              }
              onSubmit={handleSignIn}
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
                      setNotice('If the operator account exists, recovery instructions were sent.');
                    })
                  }
                >
                  Request Recovery
                </button>
              </div>
            </div>
          )}
          {!pendingMfaLogin && (
            <div className="actions" style={{ justifyContent: 'center', marginBottom: 20 }}>
              <button type="button" onClick={() => setShowRecovery(!showRecovery)}>
                {showRecovery ? 'Back to Sign In' : 'Forgot Password?'}
              </button>
            </div>
          )}
        </div>
      ) : !platformSession?.operatorAuthorized ? (
        <main className="workspace-picker">
          <div className="panel">
            <h2>{verifyingSession ? 'Verifying Platform Operator Authorization…' : 'Platform Operator Authorization Required'}</h2>
            <p>
              {verifyingSession
                ? 'Validating your active platform operator role and portal scope server-side.'
                : 'This portal is restricted to active AIVOLVE Tech platform operators. Client workspace accounts must sign in through the Client Portal.'}
            </p>
            <div className="actions">
              <button type="button" onClick={() => void authClient.signOut()}>
                Return to Sign In
              </button>
            </div>
          </div>
        </main>
      ) : !platformSession.mfaVerified ? (
        <main className="workspace-picker">
          <div className="panel">
            <p className="eyebrow">
              AUTHORIZED OPERATOR · {platformSession.role} · MFA STEP-UP REQUIRED
            </p>
            <h2>Complete MFA (aal2) Before Accessing Control Center</h2>
            <p>
              Signed in as <strong>{platformSession.email ?? session.user.email}</strong>. Platform
              governance metrics, tenants, and administrative controls stay locked until 6-digit
              TOTP verification (<code>aal2</code>) succeeds.
            </p>
            <div className="actions" style={{ marginBottom: 14 }}>
              <button type="button" className="primary" disabled={busy} onClick={() => void run(setupMfa)}>
                Security & MFA
              </button>
              <button type="button" disabled={busy} onClick={() => void authClient.signOut()}>
                Sign out
              </button>
            </div>

            {showMfaPasswordPrompt && (
              <div className="panel" style={{ marginTop: 12 }}>
                <h3>Enroll TOTP Authenticator (Mandatory for Platform Control)</h3>
                <p>Confirm your current operator password to generate a TOTP Authenticator secret.</p>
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
            )}

            {factor && (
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
            )}
          </div>
        </main>
      ) : (
        <main className={`workspace ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
          <button
            type="button"
            className="mobile-nav-backdrop"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className={mobileNavOpen ? 'mobile-open' : ''} aria-label="Platform navigation">
            <div className="sidebar-heading">
              <div>
                <p className="eyebrow">CONTROL CENTER</p>
                <strong>Admin workspace</strong>
              </div>
              <button
                type="button"
                className="sidebar-collapse"
                aria-label={sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'}
                title={sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'}
                onClick={() => setSidebarCollapsed((value) => !value)}
              >
                {sidebarCollapsed ? '»' : '«'}
              </button>
            </div>
            <nav>
              {NAV_GROUPS.map((group) => (
                <div className="nav-group" key={group.label}>
                  <p className="nav-group-label">{group.label}</p>
                  {group.items.map((id) => {
                    const item = NAV_ITEMS.find((candidate) => candidate.id === id)!;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={section === item.id ? 'nav-item active' : 'nav-item'}
                        aria-current={section === item.id ? 'page' : undefined}
                        title={sidebarCollapsed ? item.label : undefined}
                        onClick={() => selectSection(item.id)}
                      >
                        <span className="nav-icon" aria-hidden="true">{NAV_SHORTCUTS[item.id]}</span>
                        <span className="nav-label">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
            <div className="sidebar-actions">
              <button type="button" disabled={busy} onClick={() => void loadControlPlane()}>
                <span className="nav-icon" aria-hidden="true">↻</span><span className="nav-label">Refresh data</span>
              </button>
              <button type="button" disabled={busy} onClick={() => void run(setupMfa)}>
                <span className="nav-icon" aria-hidden="true">✓</span><span className="nav-label">Security & MFA</span>
              </button>
              {authClient.revokeAllSessions && (
                <button type="button" disabled={busy} onClick={() => void run(() => authClient.revokeAllSessions!())}>
                  <span className="nav-icon" aria-hidden="true">↪</span><span className="nav-label">Sign out devices</span>
                </button>
              )}
            </div>
          </aside>

          <section className="content">
            <div className="content-toolbar">
              <div className="content-heading">
                <button
                  type="button"
                  className="mobile-menu-button"
                  aria-label="Open navigation"
                  onClick={() => setMobileNavOpen(true)}
                >
                  ☰
                </button>
                <div>
                  <p className="eyebrow">{branding.companyName} / Platform admin</p>
                  <h1 className="page-title">{NAV_ITEMS.find((item) => item.id === section)?.label}</h1>
                </div>
              </div>
              <div className="operator-chip">
                <span className="operator-avatar">{(session.user.email ?? 'O').slice(0, 1).toUpperCase()}</span>
                <span>
                  <strong>{session.user.email ?? 'Operator'}</strong>
                  <small>
                    {platformSession.operatorAuthorized && platformSession.mfaVerified
                      ? `Verified operator · ${platformSession.role}`
                      : 'Verification required'}
                  </small>
                </span>
              </div>
            </div>

            {unauthorized && (
              <div className="panel">
                <h2>MFA / Operator Verification Required</h2>
                <p>
                  This account either lacks an active <code>sv_control.operator</code> record or
                  your current session is <code>aal1</code>. Click <strong>Verify / Set Up MFA</strong> on the left to enroll or verify your 6-digit TOTP authenticator.
                </p>
              </div>
            )}

            {showMfaPasswordPrompt && (
              <div className="panel">
                <h2>Enroll TOTP Authenticator (Mandatory for Platform Control)</h2>
                <p>Confirm your current operator password to generate a TOTP Authenticator secret.</p>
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
            )}

            {factor && (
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
            )}

            {onboardingResult && (
              <div className="message success" style={{ margin: '0 0 16px' }}>
                <div className="actions" style={{ justifyContent: 'space-between' }}>
                  <strong>{onboardingResult.message}</strong>
                  <button type="button" onClick={() => setOnboardingResult(null)}>
                    Dismiss
                  </button>
                </div>
                <p style={{ margin: '8px 0 4px', color: 'inherit' }}>
                  <strong>Initial Admin Email:</strong> {onboardingResult.adminEmail}
                </p>
                <p style={{ margin: '4px 0', color: 'inherit' }}>
                  <strong>Invitation Email Delivery:</strong>{' '}
                  {onboardingResult.emailDelivery?.status === 'SENT'
                    ? `Sent via ${onboardingResult.emailDelivery.provider}`
                    : onboardingResult.emailDelivery?.status === 'FAILED'
                      ? `Failed (${onboardingResult.emailDelivery.error ?? 'delivery error'})`
                      : `Not configured (${onboardingResult.emailDelivery?.error ?? 'configure EMAIL_PROVIDER'})`}
                </p>
                {onboardingResult.invitationId && (
                  <div className="actions" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`Resend the invitation to ${onboardingResult.adminEmail}? The previous activation link will stop working.`)) return;
                        void run(async () => {
                          const resent = await api.resendPlatformTenantInvitation(
                            onboardingResult.tenantId,
                            onboardingResult.invitationId!
                          );
                          setOnboardingResult({
                            ...onboardingResult,
                            emailDelivery: resent.emailDelivery
                          });
                          setNotice(`Invitation link rotated. Email delivery: ${resent.emailDelivery.status}.`);
                        });
                      }}
                    >
                      Resend Invitation Email
                    </button>
                  </div>
                )}
              </div>
            )}

            {section === 'overview' && (
              <>
                <div className="section-intro">
                  <div>
                    <p className="eyebrow">Live control-plane telemetry</p>
                    <h2>Control plane snapshot</h2>
                    <p>Review tenant health, commercial capacity and governance from one place.</p>
                  </div>
                  <button type="button" className="primary" onClick={() => void loadControlPlane()} disabled={busy}>
                    {busy ? 'Refreshing…' : 'Refresh metrics'}
                  </button>
                </div>
                {!dashboard ? (
                  <div className="panel state-panel">
                    <span className="state-icon">◌</span>
                    <div>
                      <h2>Live metrics are protected</h2>
                    <p>Complete MFA (<code>aal2</code>) verification to load live control-plane telemetry.</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="metric-grid">
                      <div className="metric-card"><span className="metric-label">Total tenants</span><strong>{dashboard.totalTenants}</strong><small>{dashboard.activeTenants} active · {dashboard.trialTenants} trial</small></div>
                      <div className="metric-card"><span className="metric-label">Subscriptions</span><strong>{dashboard.activeSubscriptions}</strong><small>{expiringSubs.length} ending within 30 days</small></div>
                      <div className="metric-card"><span className="metric-label">Seat capacity</span><strong>{dashboard.assignedLicenses} <em>/ {dashboard.purchasedLicenses}</em></strong><small>Assigned versus purchased</small></div>
                      <div className="metric-card"><span className="metric-label">Registered users</span><strong>{dashboard.totalRegisteredUsers}</strong><small>Across all active tenants</small></div>
                    </div>
                    <div className="dashboard-columns">
                    <div className="panel data-panel">
                      <div className="panel-heading"><div><p className="eyebrow">Commercial attention</p><h2>Expiring subscriptions</h2></div><span className="count-badge">{expiringSubs.length}</span></div>
                      {expiringSubs.length === 0 ? (
                        <div className="empty-state"><span>✓</span><p>No subscriptions expiring within the next 30 days.</p></div>
                      ) : (
                        <table className="data-table">
                          <thead><tr><th>Tenant</th><th>Plan</th><th>Status</th><th>Ends</th></tr></thead>
                          <tbody>
                            {expiringSubs.map((s) => (
                              <tr key={s.id}>
                                <td>{s.tenant_name}</td>
                                <td>{s.plan_name}</td>
                                <td><span className={statusClass(s.status)}>{s.status}</span></td>
                                <td title={formatDateTime(s.ends_at)}>{formatDateTime(s.ends_at)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                    <div className="panel data-panel">
                      <div className="panel-heading"><div><p className="eyebrow">Governance</p><h2>Recent activity</h2></div><span className="status-dot online">Live</span></div>
                      {dashboard.recentActivities.length === 0 ? (
                        <div className="empty-state"><span>—</span><p>No audit activity recorded.</p></div>
                      ) : (
                        <table className="data-table">
                          <thead>
                            <tr><th>Action</th><th>Entity</th><th>Outcome</th><th>Time</th></tr>
                          </thead>
                          <tbody>
                            {dashboard.recentActivities.map((a) => (
                              <tr key={a.id}>
                                <td>{a.action}</td>
                                <td>{a.entity_type ?? '—'}</td>
                                <td>{a.outcome}</td>
                                <td title={formatDateTime(a.created_at)}>{formatDateTime(a.created_at)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                    </div>
                  </>
                )}
              </>
            )}

            {section === 'tenants' && (
              <>
                <div className="section-intro">
                  <div><p className="eyebrow">Customer portfolio</p><h2>Tenants</h2><p>Manage lifecycle, access capacity and commercial entitlements.</p></div>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setShowOnboarding(true)}
                  >
                    + Onboard tenant
                  </button>
                </div>

                {showOnboarding ? (
                  <OnboardingWizard
                    api={api}
                    plans={plans}
                    features={features}
                    onComplete={(details) => {
                      setShowOnboarding(false);
                      setOnboardingResult(details);
                      setNotice(details.message);
                      void loadControlPlane();
                    }}
                    onCancel={() => setShowOnboarding(false)}
                  />
                ) : selectedTenant ? (
                  <div className="tenant-detail">
                    <div className="detail-hero panel">
                      <div><button type="button" className="back-link" onClick={() => setSelectedTenant(null)}>← Back to tenants</button><h2>{selectedTenant.name}</h2><p>{selectedTenant.company_name ?? 'Company details unavailable'} · {selectedTenant.contact_email ?? 'No contact email'}</p></div>
                      <span className={`status-pill status-${selectedTenant.status.toLowerCase()}`}>{selectedTenant.status}</span>
                    </div>
                    <TenantAiSettings key={selectedTenant.id} api={api} tenantId={selectedTenant.id} />
                    <div className="detail-grid">
                    <div className="panel">
                      <div className="panel-heading"><div><p className="eyebrow">Lifecycle</p><h3>Tenant status</h3></div></div>
                    <div className="detail-facts"><div><span>License</span><strong>{selectedTenant.license_status ?? 'Unlicensed'}</strong></div><div><span>Seats</span><strong>{selectedTenant.assigned_seats} / {selectedTenant.seats ?? 0}</strong></div><div><span>Expires</span><strong>{formatDate(selectedTenant.expires_at)}</strong></div></div>
                      <div className="actions">
                        {(['ACTIVE', 'SUSPENDED', 'EXPIRED', 'ARCHIVED'] as TenantLifecycleStatus[]).map((nextStatus) => (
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
                                await inspectTenant(selectedTenant.id);
                                await loadControlPlane();
                              }, `Tenant status updated to ${nextStatus}.`)
                            }
                          >
                            Set {nextStatus}
                          </button>
                        ))}
                      </div>
                    </div>
                    </div>
                    <div className="panel">
                      <div className="actions" style={{ justifyContent: 'space-between' }}>
                        <div><p className="eyebrow">Tenant administration</p><h3>License and entitlements</h3></div>
                        <button type="button" onClick={() => setSelectedTenant(null)}>Close details</button>
                      </div>

                    <h3>Tenant Master License Settings</h3>
                    <div className="actions">
                      <select value={licStatus} onChange={(e) => setLicStatus(e.target.value as LicenseStatus)}>
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="READ_ONLY">READ_ONLY</option>
                        <option value="SUSPENDED">SUSPENDED</option>
                      </select>
                      <input type="number" min={1} value={licSeats} onChange={(e) => setLicSeats(Number(e.target.value))} placeholder="Seats" />
                      <input value={licExpiry} onChange={(e) => setLicExpiry(e.target.value)} placeholder="Expires ISO-8601" />
                      <button
                        type="button"
                        className="primary"
                        onClick={() =>
                          void run(async () => {
                            await api.updateTenantLicense(selectedTenant.id, {
                              status: licStatus,
                              seats: licSeats,
                              expiresAt: licExpiry
                            });
                            await inspectTenant(selectedTenant.id);
                            await loadControlPlane();
                          }, 'Tenant license capacity/status updated.')
                        }
                      >
                        Update Tenant License
                      </button>
                    </div>

                    <h3>Allocate License Type Pool</h3>
                    <div className="actions">
                      <select value={allocTypeId} onChange={(e) => setAllocTypeId(e.target.value)}>
                        {licenseTypes.map((lt) => (
                          <option key={lt.id} value={lt.id}>{lt.name} ({lt.code})</option>
                        ))}
                      </select>
                      <input type="number" min={0} value={allocSeats} onChange={(e) => setAllocSeats(Number(e.target.value))} placeholder="Allocated Seats" />
                      <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input type="checkbox" style={{ width: 'auto' }} checked={allocActive} onChange={(e) => setAllocActive(e.target.checked)} />
                        Active
                      </label>
                      <button
                        type="button"
                        className="primary"
                        disabled={!allocTypeId}
                        onClick={() =>
                          void run(async () => {
                            await api.setTenantLicenseAllocation(selectedTenant.id, {
                              licenseTypeId: allocTypeId,
                              allocatedSeats: allocSeats,
                              active: allocActive
                            });
                            await inspectTenant(selectedTenant.id);
                          }, 'License type allocation saved.')
                        }
                      >
                        Save Allocation
                      </button>
                    </div>

                    <h3>Tenant Feature Entitlements</h3>
                    <div className="actions">
                      {features.map((f) => (
                        <span key={f.code} className="actions" style={{ border: '1px solid #dbe3eb', padding: '6px 10px', borderRadius: 6 }}>
                          <strong>{f.label}</strong>
                          <button
                            type="button"
                            onClick={() =>
                              void run(
                                () => api.updateTenantFeature(selectedTenant.id, { code: f.code, enabled: true }).then(() => {}),
                                `Enabled ${f.code}.`
                              )
                            }
                          >
                            Enable
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void run(
                                () => api.updateTenantFeature(selectedTenant.id, { code: f.code, enabled: false }).then(() => {}),
                                `Disabled ${f.code}.`
                              )
                            }
                          >
                            Disable
                          </button>
                        </span>
                      ))}
                    </div>

                    <h3>Tenant Invitations ({tenantInvitations.length})</h3>
                    {tenantInvitations.length === 0 ? (
                      <p>No invitations recorded.</p>
                    ) : (
                      <table>
                        <thead>
                          <tr>
                            <th>Email</th>
                            <th>Role</th>
                            <th>Status</th>
                            <th>Email Delivery</th>
                            <th>Expires</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tenantInvitations.map((inv) => (
                            <tr key={inv.id}>
                              <td>{inv.email}</td>
                              <td>{inv.role}</td>
                              <td>{inv.status}</td>
                              <td>
                                {inv.email_delivery_status ?? 'PENDING'}
                                {inv.email_error ? ` (${inv.email_error})` : ''}
                              </td>
                              <td>{inv.expires_at}</td>
                              <td className="actions">
                                {(inv.status === 'PENDING' || inv.status === 'EXPIRED') && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      if (!window.confirm(`Resend the invitation to ${inv.email}? The previous activation link will stop working.`)) return;
                                      void run(async () => {
                                        const resent = await api.resendPlatformTenantInvitation(selectedTenant.id, inv.id);
                                        await inspectTenant(selectedTenant.id);
                                        setNotice(`Invitation link rotated for ${inv.email}. Email delivery: ${resent.emailDelivery.status}.`);
                                      });
                                    }}
                                  >
                                    Resend
                                  </button>
                                )}
                                {inv.status === 'PENDING' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      if (!window.confirm(`Revoke the invitation for ${inv.email}? Its activation link will stop working.`)) return;
                                      void run(async () => {
                                        await api.revokePlatformTenantInvitation(selectedTenant.id, inv.id);
                                        await inspectTenant(selectedTenant.id);
                                      }, `Revoked invitation for ${inv.email}.`);
                                    }}
                                  >
                                    Revoke
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}

                    <h3>Quota Usage ({tenantQuotas.length})</h3>
                    <table>
                      <thead><tr><th>Metric</th><th>Used</th><th>Limit</th></tr></thead>
                      <tbody>
                        {tenantQuotas.map((q) => (
                          <tr key={q.metric_code}><td>{q.metric_code}</td><td>{q.used_count}</td><td>{q.limit_value}</td></tr>
                        ))}
                      </tbody>
                    </table>

                    <h3>License Audit History ({tenantLicHistory.length})</h3>
                    <table>
                      <thead><tr><th>Action</th><th>Reason</th><th>Timestamp</th></tr></thead>
                      <tbody>
                        {tenantLicHistory.map((h) => (
                          <tr key={h.id}><td>{h.action}</td><td>{h.reason}</td><td>{h.created_at}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  </div>
                ) : (
                  <div className="panel table-panel">
                    <div className="table-toolbar">
                      <label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search tenants" placeholder="Search tenants..." value={tenantSearch} onChange={(e) => setTenantSearch(e.target.value)} /></label>
                      <select aria-label="Filter tenant status" value={tenantStatusFilter} onChange={(e) => setTenantStatusFilter(e.target.value as 'ALL' | TenantLifecycleStatus)}>
                        <option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="TRIAL">Trial</option><option value="SUSPENDED">Suspended</option><option value="EXPIRED">Expired</option><option value="ARCHIVED">Archived</option>
                      </select>
                      <span className="toolbar-count">{filteredTenants.length} tenants</span>
                    </div>
                    {filteredTenants.length === 0 ? (
                      <div className="empty-state large"><span>⌕</span><h3>No tenants found</h3><p>Try a different search or status filter.</p></div>
                    ) : (
                      <table className="data-table">
                        <thead>
                          <tr><th>Organization</th><th>Status</th><th>License seats</th><th>Expires</th><th aria-label="Actions" /></tr>
                        </thead>
                        <tbody>
                          {pagedTenants.map((t) => (
                            <tr key={t.id}>
                              <td><div className="table-primary">{t.name}</div><small className="table-secondary">Tenant ID · {t.id.slice(0, 8)}…</small></td>
                              <td><span className={`status-pill status-${(t.status ?? 'unlicensed').toLowerCase()}`}>{t.status ?? 'Unlicensed'}</span></td>
                              <td><strong>{t.assigned}</strong> <span className="muted">/ {t.seats ?? '—'}</span></td>
                              <td>{t.expires_at ? new Date(t.expires_at).toLocaleDateString() : '—'}</td>
                              <td className="row-action">
                                <button
                                  type="button"
                                  onClick={() => void run(() => inspectTenant(t.id))}
                                >
                                  View details <span aria-hidden="true">→</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {filteredTenants.length > 0 && <div className="pagination"><span>Showing {(tenantPage - 1) * tenantPageSize + 1}–{Math.min(tenantPage * tenantPageSize, filteredTenants.length)} of {filteredTenants.length}</span><div><button type="button" disabled={tenantPage === 1} onClick={() => setTenantPage((page) => Math.max(1, page - 1))}>Previous</button><span className="page-number">{tenantPage} / {tenantPageCount}</span><button type="button" disabled={tenantPage === tenantPageCount} onClick={() => setTenantPage((page) => Math.min(tenantPageCount, page + 1))}>Next</button></div></div>}
                  </div>
                )}
              </>
            )}

            {section === 'subscriptions' && (
              <div className="panel scroll">
                <div className="screen-heading">
                  <div><p className="eyebrow">Commercial operations</p><h1>Subscriptions</h1><p className="screen-summary">Search renewals, adjust plans and review lifecycle status without losing your place.</p></div>
                  <span className="count-badge">{filteredSubscriptions.length} of {subscriptions.length}</span>
                </div>
                <div className="table-toolbar inline-toolbar">
                  <label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search subscriptions" placeholder="Search tenant or plan" value={subscriptionSearch} onChange={(e) => setSubscriptionSearch(e.target.value)} /></label>
                  <select aria-label="Filter subscription status" value={subscriptionStatusFilter} onChange={(e) => setSubscriptionStatusFilter(e.target.value)}>
                    <option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="GRACE_PERIOD">Grace period</option><option value="SUSPENDED">Suspended</option><option value="CANCELLED">Cancelled</option>
                  </select>
                </div>
                <table>
                  <thead><tr><th>Tenant</th><th>Plan</th><th>Cycle</th><th>Status</th><th>Ends</th><th>Actions</th></tr></thead>
                  <tbody>
                    {pagedSubscriptions.map((s) => (
                      <tr key={s.id}>
                        <td>{s.tenant_name}</td>
                        <td>{s.plan_name}</td>
                        <td>{s.billing_cycle}</td>
                        <td><span className={statusClass(s.status)}>{s.status.replaceAll('_', ' ')}</span></td>
                        <td title={formatDateTime(s.ends_at)}>{formatDateTime(s.ends_at)}</td>
                        <td className="actions">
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
                              }, 'Subscription renewed for +1 year.')
                            }
                          >
                            Renew +1y
                          </button>
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              const nextPlanId = e.target.value;
                              if (!nextPlanId) return;
                              void run(async () => {
                                await api.changeSubscriptionPlan(s.tenant_id, nextPlanId, 'Platform admin plan change');
                                await loadControlPlane();
                              }, 'Subscription plan updated.');
                            }}
                          >
                            <option value="">Change Plan...</option>
                            {plans.map((p) => (
                              <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                          </select>
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              const nextSt = e.target.value as 'ACTIVE' | 'GRACE_PERIOD' | 'SUSPENDED' | 'CANCELLED' | '';
                              if (!nextSt) return;
                              void run(async () => {
                                await api.updateSubscriptionStatus(s.tenant_id, {
                                  status: nextSt,
                                  graceEndsAt: nextSt === 'GRACE_PERIOD' ? new Date(Date.now() + 7 * 86400_000).toISOString() : undefined,
                                  reason: `Platform admin transition to ${nextSt}`
                                });
                                await loadControlPlane();
                              }, `Subscription status set to ${nextSt}.`);
                            }}
                          >
                            <option value="">Transition Status...</option>
                            <option value="ACTIVE">ACTIVE</option>
                            <option value="GRACE_PERIOD">GRACE_PERIOD</option>
                            <option value="SUSPENDED">SUSPENDED</option>
                            <option value="CANCELLED">CANCELLED</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredSubscriptions.length === 0 ? <div className="empty-state large"><span>⌕</span><h3>No subscriptions found</h3><p>Try another tenant, plan or status.</p></div> : <div className="pagination"><span>Showing {(subscriptionPage - 1) * subscriptionPageSize + 1}–{Math.min(subscriptionPage * subscriptionPageSize, filteredSubscriptions.length)} of {filteredSubscriptions.length}</span><div><button type="button" disabled={subscriptionPage === 1} onClick={() => setSubscriptionPage((page) => Math.max(1, page - 1))}>Previous</button><span className="page-number">{subscriptionPage} / {subscriptionPageCount}</span><button type="button" disabled={subscriptionPage === subscriptionPageCount} onClick={() => setSubscriptionPage((page) => Math.min(subscriptionPageCount, page + 1))}>Next</button></div></div>}
                <h2>Client Upgrade Requests ({upgradeRequests.length})</h2>
                <table>
                  <thead><tr><th>Tenant</th><th>Seats</th><th>Status</th><th>Notes</th><th>Actions</th></tr></thead>
                  <tbody>
                    {upgradeRequests.map((uq) => (
                      <tr key={uq.id}>
                        <td>{uq.tenant_id}</td>
                        <td>{uq.requested_seats}</td>
                        <td>{uq.status}</td>
                        <td>{uq.notes || '—'}</td>
                        <td className="actions">
                          {uq.status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                className="primary"
                                onClick={() =>
                                  void run(async () => {
                                    await api.reviewUpgradeRequest(uq.id, 'APPROVED');
                                    await loadControlPlane();
                                  }, 'Upgrade request approved.')
                                }
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void run(async () => {
                                    await api.reviewUpgradeRequest(uq.id, 'REJECTED');
                                    await loadControlPlane();
                                  }, 'Upgrade request rejected.')
                                }
                              >
                                Reject
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(section === 'licenses' || section === 'usage') && (
              <div className="panel scroll">
                <div className="screen-heading">
                  <div><p className="eyebrow">Capacity and access</p><h1>{NAV_ITEMS.find((i) => i.id === section)?.label}</h1><p className="screen-summary">Keep seat capacity and access packages understandable at a glance.</p></div>
                  <span className="count-badge">{licenseTypes.length} types</span>
                </div>
                <div className="table-toolbar inline-toolbar"><label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search license types" placeholder="Search code, name or module" value={licenseSearch} onChange={(e) => setLicenseSearch(e.target.value)} /></label><span className="toolbar-count">{filteredLicenseTypes.length} matching</span></div>
                <h2>Configurable License Types ({licenseTypes.length})</h2>
                <table>
                  <thead><tr><th>Code</th><th>Name</th><th>Modules</th><th>Read-Only</th><th>API</th><th>Desktop</th><th>Mobile</th><th>Active</th></tr></thead>
                  <tbody>
                    {filteredLicenseTypes.map((lt) => (
                      <tr key={lt.id}>
                        <td>{lt.code}</td>
                        <td>{lt.name}</td>
                        <td>{lt.allowed_modules.join(', ')}</td>
                        <td>{lt.is_read_only ? 'Yes' : 'No'}</td>
                        <td>{lt.api_access ? 'Yes' : 'No'}</td>
                        <td>{lt.desktop_access ? 'Yes' : 'No'}</td>
                        <td>{lt.mobile_access ? 'Yes' : 'No'}</td>
                        <td>{lt.active ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <h3>Create Configurable License Type</h3>
                <div className="compact-form">
                  <label>Code slug<input aria-label="License type code" placeholder="e.g. growth" value={newLtCode} onChange={(e) => setNewLtCode(e.target.value)} /></label>
                  <label>Display name<input aria-label="License type name" placeholder="e.g. Growth workspace" value={newLtName} onChange={(e) => setNewLtName(e.target.value)} /></label>
                  <label className="wide-field">Allowed modules<input aria-label="Allowed modules" placeholder="sales_orders, reports" value={newLtModules} onChange={(e) => setNewLtModules(e.target.value)} /></label>
                  <label>Maximum permissions<input type="number" min={1} value={newLtMaxPerms} onChange={(e) => setNewLtMaxPerms(Number(e.target.value))} placeholder="150" /></label>
                  <div className="check-row" aria-label="License access capabilities">
                  <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={newLtApi} onChange={(e) => setNewLtApi(e.target.checked)} /> API
                  </label>
                  <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={newLtDesktop} onChange={(e) => setNewLtDesktop(e.target.checked)} /> Desktop
                  </label>
                  <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={newLtMobile} onChange={(e) => setNewLtMobile(e.target.checked)} /> Mobile
                  </label>
                  <label style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input type="checkbox" style={{ width: 'auto' }} checked={newLtReadOnly} onChange={(e) => setNewLtReadOnly(e.target.checked)} /> Read-Only
                  </label>
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !newLtCode || !newLtName}
                    onClick={() =>
                      void run(async () => {
                        await api.createLicenseType({
                          code: newLtCode.trim(),
                          name: newLtName.trim(),
                          allowedModules: newLtModules.split(',').map((s) => s.trim()).filter(Boolean),
                          maxPermissions: newLtMaxPerms,
                          apiAccess: newLtApi,
                          desktopAccess: newLtDesktop,
                          mobileAccess: newLtMobile,
                          isReadOnly: newLtReadOnly
                        });
                        setNewLtCode('');
                        setNewLtName('');
                        await loadControlPlane();
                      }, 'License type created.')
                    }
                  >
                    + Add License Type
                  </button>
                </div>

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
                        <td>{formatDate(t.expires_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {section === 'plans' && (
              <div className="panel scroll">
                <div className="screen-heading">
                  <div><p className="eyebrow">Commercial catalog</p><h1>Subscription plans</h1><p className="screen-summary">Publish clear plan limits and pricing for the tenant portfolio.</p></div>
                  <span className="count-badge">{plans.length} plans</span>
                </div>
                <div className="table-toolbar inline-toolbar"><label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search subscription plans" placeholder="Search code, name or interval" value={planSearch} onChange={(e) => setPlanSearch(e.target.value)} /></label><span className="toolbar-count">{filteredPlans.length} matching</span></div>
                <table>
                  <thead><tr><th>Code</th><th>Name</th><th>Interval</th><th>Max Seats</th><th>Price (Minor)</th></tr></thead>
                  <tbody>
                    {filteredPlans.map((p) => (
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

                <h3>Create Subscription Plan</h3>
                <div className="compact-form">
                  <label>Plan code<input aria-label="Plan code" placeholder="e.g. BUSINESS" value={newPlanCode} onChange={(e) => setNewPlanCode(e.target.value)} /></label>
                  <label>Plan name<input aria-label="Plan name" placeholder="e.g. Business" value={newPlanName} onChange={(e) => setNewPlanName(e.target.value)} /></label>
                  <label>Billing interval<select aria-label="Billing interval" value={newPlanInterval} onChange={(e) => setNewPlanInterval(e.target.value as 'MONTHLY' | 'ANNUAL' | 'CUSTOM')}>
                    <option value="MONTHLY">MONTHLY</option>
                    <option value="ANNUAL">ANNUAL</option>
                    <option value="CUSTOM">CUSTOM</option>
                  </select></label>
                  <label>Maximum seats<input type="number" min={1} value={newPlanSeats} onChange={(e) => setNewPlanSeats(Number(e.target.value))} placeholder="10" /></label>
                  <label>Monthly price (minor)<input type="number" min={0} value={newPlanPrice} onChange={(e) => setNewPlanPrice(Number(e.target.value))} placeholder="199900" /></label>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !newPlanCode || !newPlanName}
                    onClick={() =>
                      void run(async () => {
                        await api.createSubscriptionPlan({
                          code: newPlanCode.trim(),
                          name: newPlanName.trim(),
                          billingInterval: newPlanInterval,
                          maxSeats: newPlanSeats,
                          monthlyPriceMinor: newPlanPrice,
                          currencyCode: 'INR'
                        });
                        setNewPlanCode('');
                        setNewPlanName('');
                        await loadControlPlane();
                      }, 'Subscription plan created.')
                    }
                  >
                    + Add Plan
                  </button>
                </div>
              </div>
            )}

            {section === 'features' && (
              <div className="panel scroll">
                <div className="screen-heading">
                  <div><p className="eyebrow">Entitlements</p><h1>Feature catalog</h1><p className="screen-summary">Search implementation readiness before assigning a commercial entitlement.</p></div>
                  <span className="count-badge">{features.length} features</span>
                </div>
                <div className="table-toolbar inline-toolbar"><label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search feature catalog" placeholder="Search feature, code or category" value={featureSearch} onChange={(e) => setFeatureSearch(e.target.value)} /></label><span className="toolbar-count">{filteredFeatures.length} matching</span></div>
                <p className="screen-note">Implementation availability is tracked independently of tenant commercial entitlements. Toggle per-tenant features inside Tenants &rarr; Inspect.</p>
                <table>
                  <thead><tr><th>Code</th><th>Label</th><th>Category</th><th>Implemented</th><th>Dependencies</th></tr></thead>
                  <tbody>
                    {filteredFeatures.map((f) => (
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
                <div className="screen-heading">
                  <div><p className="eyebrow">Governance</p><h1>Platform operators</h1><p className="screen-summary">Review privileged access and suspend an operator without leaving this view.</p></div>
                  <span className="count-badge">{operators.length} operators</span>
                </div>
                <div className="table-toolbar inline-toolbar"><label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Search platform operators" placeholder="Search email, role or user ID" value={operatorSearch} onChange={(e) => setOperatorSearch(e.target.value)} /></label><span className="toolbar-count">{filteredOperators.length} matching</span></div>
                <table>
                  <thead><tr><th>User ID</th><th>Email</th><th>Role</th><th>Active</th><th>Actions</th></tr></thead>
                  <tbody>
                    {filteredOperators.map((op) => (
                      <tr key={op.user_id}>
                        <td>{op.user_id}</td>
                        <td>{op.email ?? '—'}</td>
                        <td>{op.role}</td>
                        <td>{op.active ? 'ACTIVE' : 'SUSPENDED'}</td>
                        <td>
                          {op.user_id !== session.user.id && (
                            <button
                              type="button"
                              onClick={() =>
                                void run(async () => {
                                  await api.updatePlatformOperator(op.user_id, { active: !op.active });
                                  await loadControlPlane();
                                }, `Operator ${op.active ? 'suspended' : 'activated'}.`)
                              }
                            >
                              {op.active ? 'Suspend' : 'Activate'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <h3>Grant Platform Operator Role</h3>
                <div className="compact-form">
                  <label>User UUID<input aria-label="Provisioned user UUID" placeholder="Paste provisioned user ID" value={newOpUserId} onChange={(e) => setNewOpUserId(e.target.value)} /></label>
                  <label>Operator email<input type="email" aria-label="Operator email" placeholder="operator@company.com" value={newOpEmail} onChange={(e) => setNewOpEmail(e.target.value)} /></label>
                  <label>Role<select aria-label="Operator role" value={newOpRole} onChange={(e) => setNewOpRole(e.target.value as PlatformRole)}>
                    <option value="PLATFORM_ADMIN">PLATFORM_ADMIN</option>
                    <option value="BILLING_ADMIN">BILLING_ADMIN</option>
                    <option value="SUPPORT_ADMIN">SUPPORT_ADMIN</option>
                    <option value="SECURITY_AUDITOR">SECURITY_AUDITOR</option>
                    <option value="READ_ONLY">READ_ONLY</option>
                  </select></label>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !newOpUserId || !newOpEmail}
                    onClick={() =>
                      void run(async () => {
                        await api.createPlatformOperator({
                          userId: newOpUserId.trim(),
                          email: newOpEmail.trim(),
                          role: newOpRole
                        });
                        setNewOpUserId('');
                        setNewOpEmail('');
                        await loadControlPlane();
                      }, 'Platform operator provisioned.')
                    }
                  >
                    + Add Operator
                  </button>
                </div>
              </div>
            )}

            {section === 'audit' && (
              <div className="panel scroll">
                <div className="screen-heading">
                  <div><p className="eyebrow">Governance trail</p><h1>Audit logs</h1><p className="screen-summary">Search immutable control-plane activity and inspect outcomes.</p></div>
                  <span className="count-badge">{filteredAuditLogs.length} events</span>
                </div>
                <div className="table-toolbar inline-toolbar">
                  <label className="search-field"><span aria-hidden="true">⌕</span><input
                    aria-label="Search audit logs"
                    placeholder="Filter by action or reason..."
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                  /></label>
                  <button type="button" onClick={() => void loadControlPlane()}>
                    Search Logs
                  </button>
                </div>
                <table>
                  <thead><tr><th>Action</th><th>Actor</th><th>Outcome</th><th>Reason</th><th>Timestamp</th></tr></thead>
                  <tbody>
                    {pagedAuditLogs.map((log) => (
                      <tr key={log.id}>
                        <td>{log.action}</td>
                        <td>{log.actor}</td>
                        <td><span className={statusClass(log.outcome)}>{log.outcome}</span></td>
                        <td>{log.reason ?? '—'}</td>
                        <td title={formatDateTime(log.created_at)}>{formatDateTime(log.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredAuditLogs.length === 0 ? <div className="empty-state large"><span>⌕</span><h3>No audit events found</h3><p>Try a different action, actor or reason.</p></div> : <div className="pagination"><span>Showing {(auditPage - 1) * auditPageSize + 1}–{Math.min(auditPage * auditPageSize, filteredAuditLogs.length)} of {filteredAuditLogs.length}</span><div><button type="button" disabled={auditPage === 1} onClick={() => setAuditPage((page) => Math.max(1, page - 1))}>Previous</button><span className="page-number">{auditPage} / {auditPageCount}</span><button type="button" disabled={auditPage === auditPageCount} onClick={() => setAuditPage((page) => Math.min(auditPageCount, page + 1))}>Next</button></div></div>}
              </div>
            )}

            {section === 'health' && (
              <div className="panel operational-panel">
                <div className="screen-heading"><div><p className="eyebrow">Runtime confidence</p><h1>System health</h1><p className="screen-summary">Live readiness signals for the control plane and its protected dependencies.</p></div><span className={statusClass(apiStatus)}>{apiStatus}</span></div>
                <div className="health-grid">
                  <div className="health-card"><span>API liveness</span><strong>{apiStatus}</strong><small>HTTP health probe</small></div>
                  <div className="health-card"><span>Database readiness</span><strong>{dashboard?.databaseHealth ?? 'Unverified'}</strong><small>Reported by the control-plane API</small></div>
                  <div className="health-card"><span>Authentication readiness</span><strong>{dashboard?.authHealth ?? 'Unverified'}</strong><small>Better Auth configuration</small></div>
                </div>
              </div>
            )}

            {section === 'support' && (
              <div className="panel operational-panel">
                <div className="screen-heading"><div><p className="eyebrow">Controlled assistance</p><h1>Support center</h1><p className="screen-summary">Resolve operator questions with a clear security boundary.</p></div><span className="status-pill status-active">Protected</span></div>
                <div className="info-callout"><strong>Support access is metadata-only.</strong><p>Sessions are time-limited and explicitly authorized. Unrestricted tenant business-data impersonation is disabled by architecture.</p></div>
                <div className="support-grid"><div><span className="eyebrow">What is available</span><p>Tenant identity, lifecycle and commercial metadata.</p></div><div><span className="eyebrow">What is protected</span><p>Tenant business records and financial transactions.</p></div></div>
              </div>
            )}

            {section === 'settings' && (
              <div className="panel operational-panel">
                <div className="screen-heading"><div><p className="eyebrow">Control-plane identity</p><h1>Platform settings</h1><p className="screen-summary">Read-only product and security configuration for this environment.</p></div><span className="status-pill status-active">MFA enforced</span></div>
                <div className="settings-list"><div><span>Product</span><strong>{branding.productName}</strong></div><div><span>Company</span><strong>{branding.companyName}</strong></div><div><span>Description</span><strong>{branding.description}</strong></div><div><span>Security target</span><strong>OWASP ASVS Level 2 · Mandatory MFA (aal2)</strong></div></div>
              </div>
            )}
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

      <StatusFooter
        label={`${branding.productName} · ${branding.tagline} · Platform Control Center`}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<PlatformAdminApp />);
