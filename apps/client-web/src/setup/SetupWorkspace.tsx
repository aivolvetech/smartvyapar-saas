import { useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { TenantBrandingDto, TenantUserDto, WorkspacePreferenceDto } from '@sv/shared-types';
import { ApprovalProcessPanel } from '../automation/ApprovalProcessPanel.js';
import { WorkflowManagerPanel } from '../automation/WorkflowManagerPanel.js';
import { ObjectManagerPanel } from '../customization/ObjectManagerPanel.js';
import { PageLayoutBuilderPanel } from '../customization/PageLayoutBuilderPanel.js';
import { RecordTypesRulesPanel } from '../customization/RecordTypesRulesPanel.js';
import { SubscriptionConsole } from '../SubscriptionConsole.js';
import type { SetupScope } from './businessSetup.js';
import { CompanyOrgSettingsPanel, type CompanySettingsSection } from './CompanyOrgSettingsPanel.js';
import './compact-setup.css';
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
    | 'Customization'
    | 'Automation'
    | 'Workspace & Apps';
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
    keywords: 'company gstin tax logo branches warehouses departments financial years numbering currency timezone'
  },
  {
    id: 'security',
    category: 'Security & Licensing',
    title: 'Security Center & Audit',
    summary: 'Active sessions, remote revocation, MFA status, failed logins & immutable audit logs.',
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
    category: 'Customization',
    title: 'Object Manager',
    summary: 'Standard & custom objects, 16 field types, object permissions, versions & workspace tabs.',
    keywords: 'object manager custom object fields tabs permissions metadata publish'
  },
  {
    id: 'page-layouts',
    category: 'Customization',
    title: 'Page Layout Builder',
    summary: 'Drag-and-drop 1/2 column layouts, profile layout assignments & preview.',
    keywords: 'page layout sections drag drop preview profile layout'
  },
  {
    id: 'record-types-rules',
    category: 'Customization',
    title: 'Record Types & Rules',
    summary: 'Record types, picklist restrictions & declarative AST validation rules.',
    keywords: 'record types picklist restrictions validation rules formula ast'
  },
  {
    id: 'workflows',
    category: 'Automation',
    title: 'Workflows & Flow Builder',
    summary: 'Visual no-code flows, triggers, decisions, durable worker actions & execution history.',
    keywords: 'workflows flow builder automation trigger decision action wait worker'
  },
  {
    id: 'approvals',
    category: 'Automation',
    title: 'Approval Processes',
    summary: 'Sequential multi-level approvals, record locking, manager hierarchy & final actions.',
    keywords: 'approvals manager sequential locking submit approve reject recall'
  },
  {
    id: 'app-manager',
    category: 'Workspace & Apps',
    title: 'Application Manager',
    summary: 'Configure business applications, navigation menus, profile availability & default routes.',
    keywords: 'application manager app launcher navigation retail sales inventory accounting service'
  },
  {
    id: 'branding',
    category: 'Workspace & Apps',
    title: 'Branding & Theme Settings',
    summary: 'Company logo, application display name, brand color, theme defaults & preference reset.',
    keywords: 'branding theme dark light compact color logo personalization defaults'
  }
];

type SetupMode = 'basic' | 'advanced';
type SetupTarget = { id: SetupSectionId; companySection?: CompanySettingsSection };
type SetupGroup = { id: string; title: string; summary: string; icon: string; targets: SetupTarget[] };
const target = (id: SetupSectionId, companySection?: CompanySettingsSection): SetupTarget => ({ id, companySection });

export const SETUP_GROUPS: Record<SetupMode, SetupGroup[]> = {
  basic: [
    { id: 'company', title: 'Company Setup', summary: 'Company, GST, branches and godowns', icon: 'building', targets: [target('company', 'quick')] },
    { id: 'access', title: 'Users & Access', summary: 'Users, roles and permissions', icon: 'users', targets: [target('users'), target('roles'), target('profiles'), target('permission-sets')] },
    { id: 'preferences', title: 'Business Preferences', summary: 'Financial year, formats and document numbering', icon: 'calendar', targets: [target('company', 'formats')] },
    { id: 'imports', title: 'Data Import', summary: 'Master data, opening stock and go-live readiness', icon: 'upload', targets: [target('onboarding')] },
    { id: 'security', title: 'Security & License', summary: 'Subscription, security and sessions', icon: 'shield', targets: [target('subscription'), target('security')] },
    { id: 'appearance', title: 'Appearance', summary: 'Logo, theme and workspace preferences', icon: 'palette', targets: [target('branding')] }
  ],
  advanced: [
    { id: 'access-config', title: 'Access Configuration', summary: 'Roles, profiles and effective access', icon: 'users', targets: [target('users'), target('roles'), target('profiles'), target('permission-sets'), target('effective-access')] },
    { id: 'customization', title: 'Customization', summary: 'Objects, layouts and record types', icon: 'layout', targets: [target('object-manager'), target('page-layouts'), target('record-types-rules')] },
    { id: 'automation', title: 'Automation', summary: 'Workflows and approval processes', icon: 'automation', targets: [target('workflows'), target('approvals')] },
    { id: 'applications', title: 'Application Management', summary: 'Applications and workspace configuration', icon: 'layout', targets: [target('app-manager'), target('branding')] },
    { id: 'system', title: 'System Administration', summary: 'Organization structure, audit and licensing', icon: 'shield', targets: [target('company', 'structure'), target('security'), target('subscription')] }
  ]
};

const ICON_PATHS: Record<string, string> = {
  home: 'M3 10l9-7 9 7v10H3z M9 20v-7h6v7',
  building: 'M4 21V4h12v17 M16 9h4v12 M2 21h20 M8 8h4 M8 12h4 M8 16h4',
  users: 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M4 21v-2a8 8 0 0 1 16 0v2',
  calendar: 'M3 5h18v16H3z M7 3v4 M17 3v4 M3 10h18 M8 14h3 M14 14h2 M8 17h3',
  upload: 'M12 16V3 M7 8l5-5 5 5 M4 15v6h16v-6',
  shield: 'M12 3l8 3v6c0 5-4 8-8 10-4-2-8-5-8-10V6z M8 12l3 3 5-6',
  palette: 'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h5a3 3 0 0 0 3-3c0-4-4-7-9-7z M7 8h.01 M12 6h.01 M5 13h.01',
  layout: 'M3 3h18v18H3z M3 9h18 M10 9v12',
  automation: 'M4 3h6v6H4z M14 15h6v6h-6z M14 3h6v6h-6z M7 9v9h7 M10 6h4 M17 9v6',
  collapse: 'M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3',
  expand: 'M3 4h18v16H3z M9 4v16 M13 9l3 3-3 3',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M15 15l6 6'
};
function SetupIcon({ name }: { name: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[name] ?? ICON_PATHS.layout} /></svg>;
}

interface SetupStats {
  recent: SetupSectionId[];
  counts: Partial<Record<SetupSectionId, number>>;
  collapsed: boolean;
}
const knownSections = new Set(SETUP_ITEMS.filter(i => i.id !== 'home').map(i => i.id));
export function readSetupStats(raw: string | null): SetupStats {
  const empty: SetupStats = { recent: [], counts: {}, collapsed: false };
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return empty;
    const recent = Array.isArray(parsed.recent)
      ? [...new Set<SetupSectionId>(parsed.recent.filter((id: SetupSectionId) => knownSections.has(id)))].slice(0,5)
      : [];
    const counts: SetupStats['counts'] = {};
    for (const id of knownSections) {
      const count = parsed.counts?.[id];
      if (Number.isSafeInteger(count) && count > 0) counts[id] = count;
    }
    return { recent, counts, collapsed: parsed.collapsed === true };
  } catch { return empty; }
}
export function quickAccessIds(stats: SetupStats): SetupSectionId[] {
  const frequent = [...knownSections].filter(id => (stats.counts[id] ?? 0) > 0)
    .sort((a,b) => (stats.counts[b] ?? 0) - (stats.counts[a] ?? 0));
  return [...new Set([...stats.recent, ...frequent])].slice(0,5);
}
export function searchSetupSettings(text: string) {
  const q = text.trim().toLowerCase();
  return SETUP_ITEMS.filter(item => item.id !== 'home' && (!q ||
    `${item.title} ${item.summary} ${item.keywords}`.toLowerCase().includes(q) ||
    Object.values(SETUP_GROUPS).flat().some(group =>
      group.targets.some(t => t.id === item.id) && `${group.title} ${group.summary}`.toLowerCase().includes(q))
  ));
}
function modeForSection(id: SetupSectionId): SetupMode {
  return id === 'home' || SETUP_GROUPS.basic.some(group => group.targets.some(t => t.id === id)) ? 'basic' : 'advanced';
}
function titleForTarget(t: SetupTarget) {
  if (t.id === 'company' && t.companySection === 'formats') return 'Timezone, Currency & Formats';
  if (t.id === 'company' && t.companySection === 'structure') return 'Advanced Organization Structure';
  return SETUP_ITEMS.find(item => item.id === t.id)?.title ?? t.id;
}

function SetupWorkspaceView({
  tenantId,
  api,
  initialSection,
  onMessage,
  onTabsUpdated,
  onAppsUpdated,
  onBrandingUpdated,
  onPreferencesReset,
  onOpenRoute,
  onStructureUpdated
}: {
  tenantId: string;
  api: ApiClient;
  initialSection?: SetupSectionId;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onTabsUpdated?: () => void;
  onAppsUpdated?: () => void;
  onBrandingUpdated?: (branding: TenantBrandingDto) => void;
  onPreferencesReset?: (prefs: WorkspacePreferenceDto) => void;
  onOpenRoute: (route: string) => void;
  onStructureUpdated?: (scope?: SetupScope) => Promise<boolean>;
}) {
  const storageKey = `sv_setup_nav_${tenantId}`;
  const [activeSection, setActiveSection] = useState<SetupSectionId>(initialSection ?? 'home');
  const [quickFind, setQuickFind] = useState('');
  const [mode, setMode] = useState<SetupMode>(() => modeForSection(initialSection ?? 'home'));
  const lastInitialSection = useRef(initialSection);
  const [groupId, setGroupId] = useState('');
  const [companyStart, setCompanyStart] = useState<CompanySettingsSection>('quick');
  const [companyVisit, setCompanyVisit] = useState(0);
  const [inspectUserId, setInspectUserId] = useState<string | undefined>(undefined);
  const [subUsers, setSubUsers] = useState<TenantUserDto[]>([]);
  const [stats, setStats] = useState<SetupStats>(() => {
    try { return readSetupStats(localStorage.getItem(storageKey)); }
    catch { return readSetupStats(null); }
  });

  useEffect(() => {
    if (lastInitialSection.current === initialSection) return;
    lastInitialSection.current = initialSection;
    if (initialSection) {
      setActiveSection(initialSection);
      setQuickFind('');
      setGroupId('');
      if (initialSection === 'company') {
        setCompanyStart('quick');
        setCompanyVisit(v => v + 1);
      }
      if (initialSection !== 'home') setMode(modeForSection(initialSection));
    }
  }, [initialSection]);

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

  function openSection(id: SetupSectionId, userIdForInspect?: string, companySection: CompanySettingsSection = 'quick') {
    setActiveSection(id);
    setQuickFind('');
    if (id === 'home') setGroupId('');
    else {
      const nextMode = SETUP_GROUPS[mode].some(g => g.targets.some(t => t.id === id)) ? mode : modeForSection(id);
      if (nextMode !== mode) setMode(nextMode);
      setGroupId(prev => SETUP_GROUPS[nextMode].some(g => g.id === prev && g.targets.some(t => t.id === id)) ? prev : '');
    }
    if (id === 'effective-access') setInspectUserId(userIdForInspect);
    if (id === 'company') {
      setCompanyStart(companySection);
      setCompanyVisit(v => v + 1);
    }
    if (id !== 'home') {
      setStats(prev => ({
        ...prev,
        recent: [id, ...prev.recent.filter(x => x !== id)].slice(0,5),
        counts: { ...prev.counts, [id]: Math.min(Number.MAX_SAFE_INTEGER, (prev.counts[id] ?? 0) + 1) }
      }));
    }
  }
  function openTarget(t: SetupTarget) {
    openSection(t.id, undefined, t.companySection);
  }
  function changeMode(next: SetupMode) {
    setMode(next);
    openSection('home');
  }
  function openGroup(group: SetupGroup) {
    setGroupId(group.id);
    if (group.targets.length === 1) openTarget(group.targets[0]!);
    else {
      setActiveSection('home');
      setQuickFind('');
    }
  }
  function selectSearchResult(id: SetupSectionId) {
    setGroupId('');
    openSection(id);
  }
  const filteredItems = useMemo(() => searchSetupSettings(quickFind), [quickFind]);
  const quickIds = useMemo(() => quickAccessIds(stats), [stats]);
  const groups = SETUP_GROUPS[mode];
  const selectedGroup = groups.find(g => g.id === groupId);
  const activeMeta = SETUP_ITEMS.find(i => i.id === activeSection) ?? SETUP_ITEMS[0]!;
  const activeGroupId = selectedGroup?.id ?? groups.find(g => g.targets.some(t =>
    t.id === activeSection && (activeSection !== 'company' || t.companySection === companyStart)
  ))?.id;
  const searching = quickFind.trim().length > 0;

  return (
    <div className={`setup-shell sv-compact-setup ${stats.collapsed ? 'setup-rail-minimized' : ''}`}>
      <nav className="setup-rail sv-setup-nav" aria-label="Setup navigation">
        <div className="sv-setup-nav-heading">
          {!stats.collapsed && <strong>Settings</strong>}
          <button className="sv-setup-collapse" type="button" aria-label={stats.collapsed ? 'Expand settings sidebar' : 'Minimize settings sidebar'} title={stats.collapsed ? 'Expand settings sidebar' : 'Minimize settings sidebar'} aria-expanded={!stats.collapsed} onClick={() => setStats(prev => ({ ...prev, collapsed: !prev.collapsed }))}><SetupIcon name={stats.collapsed ? 'expand' : 'collapse'} /></button>
        </div>
        <div className="sv-setup-nav-links">
          <button type="button" className={`setup-nav-item sv-setup-group-link ${activeSection === 'home' && !selectedGroup ? 'active' : ''}`} onClick={() => openSection('home')} aria-label="Setup Home" title="Setup Home"><SetupIcon name="home"/>{!stats.collapsed && <span>Setup Home</span>}</button>
          {groups.map(group => (
            <button key={group.id} type="button" className={`setup-nav-item sv-setup-group-link ${group.id === activeGroupId ? 'active' : ''}`} aria-label={group.title} title={group.title} onClick={() => openGroup(group)}>
              <SetupIcon name={group.icon}/>{!stats.collapsed && <span>{group.title}</span>}
            </button>
          ))}
        </div>
      </nav>
      <div className="sv-setup-content">
        <div className="panel sv-setup-top">
          <div className="sv-setup-top-heading">
            <div>
              <h2>{searching ? 'Search settings' : activeSection !== 'home' ? activeMeta.title : selectedGroup?.title ?? 'Business Settings'}</h2>
              {activeSection !== 'home' && <p className="rdms-muted">{activeMeta.summary}</p>}
            </div>
            { (activeSection !== 'home' || selectedGroup) && <button type="button" onClick={() => openSection('home')}>← Setup Home</button> }
          </div>
          <div className="sv-setup-controls">
            <div className="sv-setup-modes" aria-label="Settings mode">
              <button type="button" aria-pressed={mode === 'basic'} className={mode === 'basic' ? 'selected' : ''} onClick={() => changeMode('basic')}>Basic Settings</button>
              <button type="button" aria-pressed={mode === 'advanced'} className={mode === 'advanced' ? 'selected' : ''} onClick={() => changeMode('advanced')}>Advanced Settings</button>
            </div>
            <label className="sv-setup-search">
              <SetupIcon name="search"/>
              <input type="search" value={quickFind} aria-label="Quick Find setup settings" placeholder="Find a setting…" onChange={e => { setQuickFind(e.target.value); setActiveSection('home'); setGroupId(''); }}/>
            </label>
          </div>
        </div>

        {activeSection === 'home' && (
          <div className="sv-setup-home">
            {searching ? (
              <div className="panel sv-setup-results">
                {filteredItems.length === 0 ? <p role="status">No settings match your search.</p> : filteredItems.map(item => (
                  <button key={item.id} type="button" className="sv-setup-result" onClick={() => selectSearchResult(item.id)}><span><strong>{item.title}</strong><small>{item.summary}</small></span><span aria-hidden="true">›</span></button>
                ))}
              </div>
            ) : selectedGroup ? (
              <div className="panel sv-setup-results">
                {selectedGroup.targets.map(t => <button type="button" key={t.id + (t.companySection ?? '')} className="sv-setup-result" onClick={() => openTarget(t)}><span><strong>{titleForTarget(t)}</strong><small>{SETUP_ITEMS.find(i => i.id === t.id)?.summary}</small></span><span aria-hidden="true">›</span></button>)}
              </div>
            ) : (
              <>
                {quickIds.length > 0 && <div className="panel sv-setup-quick"><strong>Quick Access</strong><div className="actions">{quickIds.map(id => <button type="button" key={id} onClick={() => selectSearchResult(id)}>{SETUP_ITEMS.find(i => i.id === id)?.title}</button>)}</div></div>}
                <div className="sv-setup-group-grid">
                  {groups.map(group => (
                    <button key={group.id} type="button" className={`sv-setup-group-card sv-setup-tone-${group.icon}`} onClick={() => openGroup(group)}>
                      <span className="sv-setup-card-icon"><SetupIcon name={group.icon}/></span><span className="sv-setup-card-copy"><strong>{group.title}</strong><small>{group.summary}</small></span><span className="sv-setup-card-arrow" aria-hidden="true">›</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {activeSection === 'onboarding' && (
          <OnboardingReadinessPanel
            tenantId={tenantId}
            api={api}
            onMessage={onMessage}
            onOpenSetupSection={(section) => openSection(section)}
            onOpenRoute={onOpenRoute}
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
          <CompanyOrgSettingsPanel key={companyVisit} initialSection={companyStart} tenantId={tenantId} api={api} onMessage={onMessage} onStructureUpdated={onStructureUpdated} onReadiness={() => openSection('onboarding')} />
        )}
        {activeSection === 'security' && (
          <SecurityCenterPanel tenantId={tenantId} api={api} onMessage={onMessage} />
        )}
        {activeSection === 'subscription' && (
          <SubscriptionConsole tenantId={tenantId} users={subUsers} api={api} onMessage={onMessage} />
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


// Remount tenant-local preference state when switching distributors.
export function SetupWorkspace(props: Parameters<typeof SetupWorkspaceView>[0]) {
  return <SetupWorkspaceView key={props.tenantId} {...props} />;
}
