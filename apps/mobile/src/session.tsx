import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { AppState, Platform } from 'react-native';
import type {
  BranchDto,
  OrganizationDto,
  TenantContext,
  TenantSummary,
  WarehouseDto
} from '@sv/shared-types';
import { auth, clearLocalAuth } from './auth';
import { apiOrigin } from './config';
import { createMobileTransport } from './transport';

type Session = {
  user: { id: string; email: string; name: string; twoFactorEnabled?: boolean };
  session: {
    id: string;
    token?: string;
    aal?: string;
    expiresAt: string | Date;
    mfaVerifiedAt?: string | Date | null;
  };
};
type Step = 'loading' | 'sign-in' | 'challenge' | 'enroll' | 'select' | 'ready';
type Location = { organizationId: string; branchId: string; warehouseId: string };
function requireSuccess<T extends { error?: { message?: string } | null }>(result: T): T {
  if (result.error)
    throw new Error(
      'Authentication could not be completed. Check your details or wait before trying again.'
    );
  return result;
}
function useSessionState() {
  const [step, setStep] = useState<Step>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [context, setContext] = useState<TenantContext | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [location, setLocation] = useState<Location>({
    organizationId: '',
    branchId: '',
    warehouseId: ''
  });
  const [connectionError, setConnectionError] = useState('');
  const version = useRef(0);
  const selectedTenant = useRef<string | null>(null);
  const clearWorkspace = useCallback(() => {
    version.current++;
    selectedTenant.current = null;
    setContext(null);
    setOrganizations([]);
    setBranches([]);
    setWarehouses([]);
    setLocation({ organizationId: '', branchId: '', warehouseId: '' });
  }, []);
  const expire = useCallback(
    async (preserveInvitation = false) => {
      clearWorkspace();
      setSession(null);
      setTenants([]);
      setStep('sign-in');
      await clearLocalAuth(preserveInvitation);
    },
    [clearWorkspace]
  );
  const request = useMemo(
    () =>
      createMobileTransport({
        origin: apiOrigin,
        browserCookies: Platform.OS === 'web',
        onUnauthorized: expire,
        getToken: async () => {
          if (Platform.OS === 'web') return null;
          const result = requireSuccess(
            await auth.getSession({ query: { disableCookieCache: true } })
          );
          return result.data?.session.token ?? null;
        }
      }),
    [expire]
  );

  const refresh = useCallback(async () => {
    if (!apiOrigin) {
      setStep('sign-in');
      return;
    }
    setConnectionError('');
    const next = requireSuccess(await auth.getSession({ query: { disableCookieCache: true } }))
      .data as Session | null;
    if (!next) {
      await expire(true);
      return;
    }
    setSession(next);
    const memberships = await request<TenantSummary[]>('/v1/tenants');
    setTenants(memberships);
    if (selectedTenant.current) {
      const id = selectedTenant.current;
      const current = await request<TenantContext>(`/v1/tenants/${encodeURIComponent(id)}/context`);
      if (selectedTenant.current === id) setContext(current);
    }
    if (
      next.session.aal !== 'aal2' &&
      memberships.some((tenant) => tenant.role === 'OWNER' || tenant.role === 'ADMIN')
    )
      setStep('enroll');
    else setStep((current) => (current === 'ready' ? 'ready' : 'select'));
  }, [expire, request]);

  useEffect(() => {
    void refresh().catch(() => {
      setConnectionError('Unable to verify your session. Check your connection and try again.');
      setStep('sign-in');
    });
  }, [refresh]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active')
        void refresh().catch(() => {
          clearWorkspace();
          setConnectionError('Session verification is unavailable. Reconnect before continuing.');
          setStep('select');
        });
    });
    return () => subscription.remove();
  }, [refresh, clearWorkspace]);

  async function signIn(email: string, password: string) {
    if (!apiOrigin) throw new Error('Ask your administrator to configure the API connection.');
    clearWorkspace();
    const result = requireSuccess(await auth.signIn.email({ email: email.trim(), password }));
    if (result.data && 'twoFactorRedirect' in result.data && result.data.twoFactorRedirect) {
      setStep('challenge');
      return;
    }
    await refresh();
  }
  async function verify(code: string) {
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the six-digit code from your authenticator.');
    requireSuccess(await auth.twoFactor.verifyTotp({ code, trustDevice: false }));
    await refresh();
  }
  async function enroll(password: string) {
    const result = requireSuccess(await auth.twoFactor.enable({ password }));
    if (!result.data || !('totpURI' in result.data))
      throw new Error('TOTP authenticator setup is unavailable. Contact your administrator.');
    return result.data;
  }
  async function selectTenant(id: string) {
    clearWorkspace();
    const generation = version.current;
    const root = `/v1/tenants/${encodeURIComponent(id)}`;
    const next = await request<TenantContext>(`${root}/context`);
    const [orgs, branchList, warehouseList] = await Promise.all([
      request<OrganizationDto[]>(`${root}/organizations`),
      request<BranchDto[]>(`${root}/branches`),
      request<WarehouseDto[]>(`${root}/warehouses`)
    ]);
    if (generation !== version.current) return;
    setOrganizations(orgs.filter((org) => org.active));
    setBranches(branchList.filter((branch) => branch.active));
    setWarehouses(warehouseList.filter((warehouse) => warehouse.active));
    setContext(next);
    selectedTenant.current = id;
  }
  function selectLocation(next: Location) {
    if (!context || !organizations.some((org) => org.id === next.organizationId))
      throw new Error('Choose an authorized organization.');
    if (
      next.branchId &&
      !branches.some(
        (branch) => branch.id === next.branchId && branch.organization_id === next.organizationId
      )
    )
      throw new Error('Choose a branch in this organization.');
    if (
      next.warehouseId &&
      !warehouses.some(
        (warehouse) =>
          warehouse.id === next.warehouseId &&
          warehouse.branch_id === next.branchId &&
          warehouse.organization_id === next.organizationId
      )
    )
      throw new Error('Choose a warehouse in this branch.');
    setLocation(next);
    setStep('ready');
  }
  async function signOut() {
    clearWorkspace();
    setStep('loading');
    try {
      requireSuccess(await auth.signOut());
    } finally {
      await expire();
    }
  }
  return {
    step: step === 'ready' && !context ? ('select' as Step) : step,
    session,
    tenants,
    context,
    organizations,
    branches,
    warehouses,
    location,
    connectionError,
    request,
    refresh,
    signIn,
    verify,
    enroll,
    selectTenant,
    selectLocation,
    signOut,
    switchTenant: () => {
      clearWorkspace();
      setStep('select');
    },
    beginMfa: () => setStep(session?.user.twoFactorEnabled ? 'challenge' : 'enroll')
  };
}
type SessionState = ReturnType<typeof useSessionState>;
const SessionContext = createContext<SessionState | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const value = useSessionState();
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('Session provider is missing.');
  return value;
}
