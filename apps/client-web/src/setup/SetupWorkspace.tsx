import { useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { AuthClient } from '@sv/auth-client';
import type { TenantBrandingDto, TenantUserDto, WorkspacePreferenceDto } from '@sv/shared-types';
import { ApprovalProcessPanel } from '../automation/ApprovalProcessPanel.js';
import { WorkflowManagerPanel } from '../automation/WorkflowManagerPanel.js';
import { ObjectManagerPanel } from '../customization/ObjectManagerPanel.js';
import { PageLayoutBuilderPanel } from '../customization/PageLayoutBuilderPanel.js';
import { RecordTypesRulesPanel } from '../customization/RecordTypesRulesPanel.js';
import { SubscriptionConsole } from '../SubscriptionConsole.js';
import { CompanyOrgSettingsPanel } from './CompanyOrgSettingsPanel.js';
import { EffectiveAccessPanel } from './EffectiveAccessPanel.js';
import { PermissionSetsPanel } from './PermissionSetsPanel.js';
import { ProfilesPanel } from './ProfilesPanel.js';
import { RoleHierarchyPanel } from './RoleHierarchyPanel.js';
import { SecurityCenterPanel } from './SecurityCenterPanel.js';
import { UsersManagementPanel } from './UsersManagementPanel.js';
import { ApplicationManagerPanel } from '../workspace/ApplicationManagerPanel.js';
import { BrandingPersonalizationPanel } from '../workspace/BrandingPersonalizationPanel.js';
import { OnboardingReadinessPanel } from './OnboardingReadinessPanel.js';

type ApiClient = ReturnType<typeof createApiClient>;

export type SetupSectionId =
  | 'home'
  | 'onboarding'
  | 'users'
  | 'roles'
  | 'profiles'
  | 'permission-sets'
  | 'effective-access'
  | 'company'
  | 'security'
  | 'subscription'
  | 'object-manager'
  | 'page-layouts'
  | 'record-types-rules'
  | 'workflows'
  | 'approvals'
  | 'app-manager'
  | 'branding';

interface SetupCatalogItem {
  id: SetupSectionId;
  category:
    | 'Overview'
    | 'Identity & Access'
    | 'Company & Structure'
    | 'Security & Licensing'
    | 'Customization (M07)'
    | 'Automation (M08)'
    | 'Workspace & Apps (M09)';
  title: string;
  summary: string;
  keywords: string;
}

export const SETUP_ITEMS: SetupCatalogItem[] = [
  {
    id: 'home',
    category: 'Overview',
    title: 'Setup Home',
    summary: 'Quick Find, recently visited tools, and client administration overview.',
    keywords: 'home setup overview search quick find'
  },
  {
    id: 'onboarding',
    category: 'Overview',
    title: 'Go-live Readiness',
    summary: 'Guided business setup, operational bootstrap and validated bulk imports.',
    keywords: 'onboarding readiness checklist bootstrap csv import opening stock go live'
  },
  {
    id: 'users',
    category: 'Identity & Access',
    title: 'User Management',
    summary: 'Invite users, manage roles, assign licenses, branches, warehouses & permission sets.',
    keywords: 'users invitations activate deactivate roles licenses membership'
  },
  {
    id: 'roles',
    category: 'Identity & Access',
    title: 'Roles & Hierarchy',
    summary: 'Visual expandable reporting tree with circular hierarchy prevention.',
    keywords: 'roles hierarchy tree reporting parent child move'
  },
  {
    id: 'profiles',
    category: 'Identity & Access',
    title: 'Profiles',
    summary: 'Clone, edit, and configure object, module & field-level security matrices.',
    keywords: 'profiles permissions matrix field level security clone module'
  },
  {
    id: 'permission-sets',
    category: 'Identity & Access',
    title: 'Permission Sets',
    summary: 'Additive bounded-delegation permission sets and user assignment management.',
    keywords: 'permission sets delegation assign clone grants'
  },
  {
    id: 'effective-access',
    category: 'Identity & Access',
    title: 'Effective Access Inspector',
    summary: 'Evaluate live server-side authorization, scope, and explicit denial reasons.',
    keywords: 'effective access inspector permissions sources debug check'
  },
  {
    id: 'company',
    category: 'Company & Structure',
    title: 'Company & Organization Settings',
    summary: 'GSTIN, logo, addresses, timezone, currency, orgs, branches, warehouses & numbering.',
    keywords:
      'company gstin tax logo branches warehouses departments financial years numbering currency timezone'
  },
  {
    id: 'security',
    category: 'Security & Licensing',
    title: 'Security Center & Audit',
    summary:
      'Active sessions, remote revocation, MFA status, failed logins & immutable audit logs.',
    keywords: 'security center sessions revoke mfa login failed audit logs history m07'
  },
  {
    id: 'subscription',
    category: 'Security & Licensing',
    title: 'Subscription & Licensing',
    summary: 'Plan entitlements, seat capacity, license allocations, quotas & upgrade requests.',
    keywords: 'subscription license capacity quota upgrade request expiration'
  },
  {
    id: 'object-manager',
    category: 'Customization (M07)',
    title: 'Object Manager',
    summary:
      'Standard & custom objects, 16 field types, object permissions, versions & workspace tabs.',
    keywords: 'object manager custom object fields tabs permissions metadata publish'
  },
  {
    id: 'page-layouts',
    category: 'Customization (M07)',
    title: 'Page Layout Builder',
    summary: 'Drag-and-drop 1/2 column layouts, profile layout assignments & preview.',
    keywords: 'page layout sections drag drop preview profile layout'
  },
  {
    id: 'record-types-rules',
    category: 'Customization (M07)',
    title: 'Record Types & Rules',
    summary: 'Record types, picklist restrictions & declarative AST validation rules.',
    keywords: 'record types picklist restrictions validation rules formula ast'
  },
  {
    id: 'workflows',
    category: 'Automation (M08)',
    title: 'Workflows & Flow Builder',
    summary:
      'Visual no-code flows, triggers, decisions, durable worker actions & execution history.',
    keywords: 'workflows flow builder automation trigger decision action wait worker'
  },
  {
    id: 'approvals',
    category: 'Automation (M08)',
    title: 'Approval Processes',
    summary: 'Sequential multi-level approvals, record locking, manager hierarchy & final actions.',
    keywords: 'approvals manager sequential locking submit approve reject recall'
  },
  {
    id: 'app-manager',
    category: 'Workspace & Apps (M09)',
    title: 'Application Manager',
    summary:
      'Configure business applications, navigation menus, profile availability & default routes.',
    keywords:
      'application manager app launcher navigation retail sales inventory accounting service'
  },
  {
    id: 'branding',
    category: 'Workspace & Apps (M09)',
    title: 'Branding & Theme Settings',
    summary:
      'Company logo, application display name, brand color, theme defaults & preference reset.',
    keywords: 'branding theme dark light compact color logo personalization defaults'
  }
];

interface SetupStats {
  recent: SetupSectionId[];
  counts: Partial<Record<SetupSectionId, number>>;
}

export function SetupWorkspace({
  tenantId,
  api,
  authClient,
  initialSection,
  navigationRevision,
  onMessage,
  onTabsUpdated,
  onAppsUpdated,
  onBrandingUpdated,
  onPreferencesReset,
  onOpenRoute,
  onDirtyChange
}: {
  tenantId: string;
  api: ApiClient;
  authClient: AuthClient;
  initialSection?: SetupSectionId;
  navigationRevision?: number;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onTabsUpdated?: () => void;
  onAppsUpdated?: () => void;
  onBrandingUpdated?: (branding: TenantBrandingDto) => void;
  onPreferencesReset?: (prefs: WorkspacePreferenceDto) => void;
  onOpenRoute: (route: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const storageKey = `sv_setup_nav_${tenantId}`;
  const [activeSection, setActiveSection] = useState<SetupSectionId>(initialSection ?? 'home');
  const [quickFind, setQuickFind] = useState('');
  const onboardingDirty = useRef(false);
  const sectionRef = useRef(activeSection);
  sectionRef.current = activeSection;
  const [inspectUserId, setInspectUserId] = useState<string | undefined>(undefined);
  const [subUsers, setSubUsers] = useState<TenantUserDto[]>([]);
  const [stats, setStats] = useState<SetupStats>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw
        ? (JSON.parse(raw) as SetupStats)
        : { recent: ['users', 'profiles', 'security'], counts: {} };
    } catch {
      return { recent: ['users', 'profiles', 'security'], counts: {} };
    }
  });

  useEffect(() => {
    if (initialSection && initialSection !== sectionRef.current) {
      if (
        onboardingDirty.current &&
        !window.confirm('Discard the current import work and leave setup?')
      )
        return;
      setActiveSection(initialSection);
    }
  }, [initialSection, navigationRevision]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(stats));
    } catch {
      // Ignore storage quota exceptions in private browsing modes.
    }
  }, [storageKey, stats]);

  useEffect(() => {
    if (activeSection !== 'subscription') return;
    void api
      .listTenantUsers(tenantId)
      .then(setSubUsers)
      .catch(() => setSubUsers([]));
  }, [activeSection, api, tenantId]);

  function openSection(id: SetupSectionId, userIdForInspect?: string) {
    if (
      id !== activeSection &&
      onboardingDirty.current &&
      !window.confirm('Discard the current import work and leave this section?')
    )
      return;
    setActiveSection(id);
    if (userIdForInspect) setInspectUserId(userIdForInspect);
    if (id !== 'home') {
      setStats((prev) => ({
        recent: [id, ...prev.recent.filter((x) => x !== id)].slice(0, 5),
        counts: { ...prev.counts, [id]: (prev.counts[id] ?? 0) + 1 }
      }));
    }
  }

  const filteredItems = useMemo(() => {
    const q = quickFind.trim().toLowerCase();
    if (!q) return SETUP_ITEMS;
    return SETUP_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [quickFind]);

  const frequentItems = useMemo(() => {
    return Object.entries(stats.counts)
      .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
      .slice(0, 4)
      .map(([id]) => SETUP_ITEMS.find((i) => i.id === id))
      .filter((x): x is SetupCatalogItem => Boolean(x));
  }, [stats.counts]);

  const recentItems = useMemo(
    () =>
      stats.recent
        .map((id) => SETUP_ITEMS.find((i) => i.id === id))
        .filter((x): x is SetupCatalogItem => Boolean(x)),
    [stats.recent]
  );

  const categories = Array.from(new Set(filteredItems.map((i) => i.category)));
  const activeMeta = SETUP_ITEMS.find((i) => i.id === activeSection) ?? SETUP_ITEMS[0]!;

  return (
    <div className="setup-shell">
      <nav className="setup-rail" aria-label="Setup navigation">
        <label style={{ margin: 0 }}>
          Quick Find
          <input
            type="search"
            value={quickFind}
            onChange={(e) => setQuickFind(e.target.value)}
            placeholder="Find setup tool…"
            aria-label="Quick Find setup settings"
          />
        </label>

        {categories.map((cat) => (
          <div key={cat}>
            <div className="setup-cat">{cat}</div>
            {filteredItems
              .filter((i) => i.category === cat)
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`setup-nav-item ${activeSection === item.id ? 'active' : ''}`}
                  onClick={() => openSection(item.id)}
                >
                  {item.title}
                </button>
              ))}
          </div>
        ))}
      </nav>

      <div style={{ display: 'grid', gap: 16 }}>
        <div
          className="panel"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            alignItems: 'center'
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>{activeMeta.title}</h2>
            <p className="rdms-muted" style={{ margin: '4px 0 0' }}>
              {activeMeta.summary}
            </p>
          </div>
          {activeSection !== 'home' && (
            <button type="button" onClick={() => openSection('home')}>
              ← Setup Home
            </button>
          )}
        </div>

        {activeSection === 'home' && (
          <div style={{ display: 'grid', gap: 16 }}>
            <div className="rdms-grid-2">
              <div className="panel">
                <h3 style={{ marginTop: 0 }}>Recently Visited Settings</h3>
                <div className="actions">
                  {recentItems.map((item) => (
                    <button key={item.id} type="button" onClick={() => openSection(item.id)}>
                      {item.title}
                    </button>
                  ))}
                </div>
              </div>
              <div className="panel">
                <h3 style={{ marginTop: 0 }}>Frequently Used Settings</h3>
                {frequentItems.length === 0 ? (
                  <p className="rdms-muted">
                    Open setup tools to populate your frequently used shortcuts.
                  </p>
                ) : (
                  <div className="actions">
                    {frequentItems.map((item) => (
                      <button key={item.id} type="button" onClick={() => openSection(item.id)}>
                        {item.title} ({stats.counts[item.id] ?? 0})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="setup-cards">
              {filteredItems
                .filter((i) => i.id !== 'home')
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="setup-tile"
                    onClick={() => openSection(item.id)}
                  >
                    <strong>{item.title}</strong>
                    <small>{item.summary}</small>
                  </button>
                ))}
            </div>
          </div>
        )}

        {activeSection === 'onboarding' && (
          <OnboardingReadinessPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onOpenSetupSection={(section) => openSection(section)}
            onOpenRoute={onOpenRoute}
            onDirtyChange={(dirty) => {
              onboardingDirty.current = dirty;
              onDirtyChange?.(dirty);
            }}
          />
        )}

        {activeSection === 'users' && (
          <UsersManagementPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onInspectEffectiveAccess={(userId) => openSection('effective-access', userId)}
          />
        )}
        {activeSection === 'roles' && (
          <RoleHierarchyPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'profiles' && (
          <ProfilesPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'permission-sets' && (
          <PermissionSetsPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'effective-access' && (
          <EffectiveAccessPanel
            tenantId={tenantId}
            api={api}
            initialUserId={inspectUserId}
            onMessage={onMessage}
          />
        )}
        {activeSection === 'company' && (
          <CompanyOrgSettingsPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'security' && (
          <SecurityCenterPanel tenantId={tenantId} api={api} authClient={authClient} onMessage={onMessage} />
        )}
        {activeSection === 'subscription' && (
          <SubscriptionConsole
            tenantId={tenantId}
            users={subUsers}
            api={api}
            onMessage={onMessage}
          />
        )}
        {activeSection === 'object-manager' && (
          <ObjectManagerPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onTabsUpdated={onTabsUpdated}
          />
        )}
        {activeSection === 'page-layouts' && (
          <PageLayoutBuilderPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'record-types-rules' && (
          <RecordTypesRulesPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'workflows' && (
          <WorkflowManagerPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'approvals' && (
          <ApprovalProcessPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'app-manager' && (
          <ApplicationManagerPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onAppsUpdated={onAppsUpdated}
          />
        )}
        {activeSection === 'branding' && (
          <BrandingPersonalizationPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onBrandingUpdated={onBrandingUpdated}
            onPreferencesReset={onPreferencesReset}
          />
        )}
      </div>
    </div>
  );
}
