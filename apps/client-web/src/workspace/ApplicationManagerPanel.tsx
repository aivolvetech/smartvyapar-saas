import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  AppNavItemDto,
  BusinessApplicationDto,
  CustomObjectDto,
  DashboardDefinitionDto,
  ProfileDto,
  TabIconKey
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

const ICON_OPTIONS: TabIconKey[] = [
  'briefcase',
  'tag',
  'truck',
  'box',
  'file',
  'wrench',
  'clipboard',
  'layers',
  'users',
  'shield'
];

export function ApplicationManagerPanel({
  tenantId,
  api,
  onMessage,
  onAppsUpdated
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onAppsUpdated?: () => void;
}) {
  const [apps, setApps] = useState<BusinessApplicationDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [customObjects, setCustomObjects] = useState<CustomObjectDto[]>([]);
  const [dashboards, setDashboards] = useState<DashboardDefinitionDto[]>([]);
  const [selectedId, setSelectedId] = useState('');

  // Create new app
  const [newApiName, setNewApiName] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newIcon, setNewIcon] = useState<TabIconKey>('briefcase');

  // Edit selected app
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editIcon, setEditIcon] = useState<TabIconKey>('briefcase');
  const [editDefaultRoute, setEditDefaultRoute] = useState('dashboard');
  const [editSortOrder, setEditSortOrder] = useState(10);
  const [editNavItems, setEditNavItems] = useState<AppNavItemDto[]>([]);
  const [editProfileIds, setEditProfileIds] = useState<string[]>([]);

  // Clone app
  const [cloneApiName, setCloneApiName] = useState('');
  const [cloneName, setCloneName] = useState('');

  // Add nav item helper
  const [addKind, setAddKind] = useState<AppNavItemDto['kind']>('CUSTOM_OBJECT');
  const [addTarget, setAddTarget] = useState('');
  const [addLabel, setAddLabel] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [appList, profs, objs, dashList] = await Promise.all([
        api.listWorkspaceApps(tenantId, true),
        api.listProfiles(tenantId),
        api.listCustomObjects(tenantId).catch(() => []),
        api.listDashboards(tenantId).catch(() => [])
      ]);
      setApps(appList);
      setProfiles(profs);
      setCustomObjects(objs.filter((o) => o.status === 'PUBLISHED'));
      setDashboards(dashList.filter((d) => d.visibility === 'SHARED'));
      if (appList[0] && !appList.some((a) => a.id === selectedId)) {
        setSelectedId(appList[0].id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load applications.', 'error');
    }
  }, [api, tenantId, selectedId, onMessage]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selected = apps.find((a) => a.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected) return;
    setEditName(selected.name);
    setEditDesc(selected.description ?? '');
    setEditIcon(selected.icon_key);
    setEditDefaultRoute(selected.default_route);
    setEditSortOrder(selected.sort_order);
    setEditNavItems(selected.nav_items_json ?? []);
    setEditProfileIds(selected.allowed_profile_ids ?? []);
  }, [selected]);

  async function handleSeedStarter() {
    try {
      await api.seedStarterApps(tenantId);
      onMessage('Starter business applications provisioned.', 'success');
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Seed starter failed.', 'error');
    }
  }

  async function handleCreateApp(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createWorkspaceApp(tenantId, {
        apiName: newApiName.trim().toLowerCase(),
        name: newName.trim(),
        description: newDesc.trim(),
        iconKey: newIcon,
        defaultRoute: 'dashboard',
        navItems: [
          { id: `n_${Date.now()}_dash`, kind: 'DASHBOARD', route: 'dashboard', label: 'Dashboard' },
          { id: `n_${Date.now()}_app`, kind: 'APPROVALS', route: 'approvals', label: 'My Approvals & Tasks' }
        ]
      });
      onMessage(`Created application "${created.name}". Configure nav items & publish.`, 'success');
      setNewApiName('');
      setNewName('');
      setNewDesc('');
      setSelectedId(created.id);
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create application.', 'error');
    }
  }

  async function handleSaveDraft() {
    if (!selected) return;
    try {
      await api.updateWorkspaceApp(tenantId, selected.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        iconKey: editIcon,
        defaultRoute: editDefaultRoute.trim() || 'dashboard',
        sortOrder: editSortOrder,
        navItems: editNavItems,
        allowedProfileIds: editProfileIds
      });
      onMessage('Application draft saved.', 'success');
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save application.', 'error');
    }
  }

  async function handlePublish(activate = true) {
    if (!selected) return;
    try {
      await api.updateWorkspaceApp(tenantId, selected.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        iconKey: editIcon,
        defaultRoute: editDefaultRoute.trim() || 'dashboard',
        sortOrder: editSortOrder,
        navItems: editNavItems,
        allowedProfileIds: editProfileIds
      });
      const published = await api.publishWorkspaceApp(tenantId, selected.id, activate);
      onMessage(
        `Published "${published.name}" v${published.published_version} (${published.active ? 'ACTIVE' : 'INACTIVE'}).`,
        'success'
      );
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Publish failed.', 'error');
    }
  }

  async function handleToggleActive(app: BusinessApplicationDto) {
    try {
      await api.updateWorkspaceApp(tenantId, app.id, { active: !app.active });
      onMessage(`Application "${app.name}" ${!app.active ? 'activated' : 'deactivated'}.`, 'success');
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to toggle activation.', 'error');
    }
  }

  async function handleClone(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    try {
      const cloned = await api.cloneWorkspaceApp(tenantId, selected.id, {
        apiName: cloneApiName.trim().toLowerCase(),
        name: cloneName.trim()
      });
      onMessage(`Cloned application as "${cloned.name}".`, 'success');
      setCloneApiName('');
      setCloneName('');
      setSelectedId(cloned.id);
      await loadAll();
      onAppsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Clone failed.', 'error');
    }
  }

  function addNavEntry() {
    let route = addTarget.trim() || 'dashboard';
    let label = addLabel.trim() || route;
    let objectApiName: string | undefined;
    let dashboardId: string | undefined;

    if (addKind === 'CUSTOM_OBJECT') {
      const obj = customObjects.find((o) => o.api_name === addTarget) ?? customObjects[0];
      if (!obj) {
        onMessage('Publish at least one custom object first.', 'error');
        return;
      }
      route = `object:${obj.api_name}`;
      label = addLabel.trim() || obj.plural_label;
      objectApiName = obj.api_name;
    } else if (addKind === 'DASHBOARD') {
      const dash = dashboards.find((d) => d.id === addTarget) ?? dashboards[0];
      route = 'dashboard';
      label = addLabel.trim() || dash?.name || 'Dashboard';
      dashboardId = dash?.id;
    } else if (addKind === 'APPROVALS') {
      route = 'approvals';
      label = addLabel.trim() || 'My Approvals & Tasks';
    } else if (addKind === 'SETUP') {
      route = 'setup';
      label = addLabel.trim() || 'Client Setup';
    }

    setEditNavItems((prev) => [
      ...prev,
      {
        id: `nav_${Date.now()}_${prev.length}`,
        kind: addKind,
        route,
        label,
        ...(objectApiName ? { objectApiName } : {}),
        ...(dashboardId ? { dashboardId } : {})
      }
    ]);
    setAddLabel('');
  }

  function moveNavItem(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= editNavItems.length) return;
    setEditNavItems((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item!);
      return copy;
    });
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <div className="actions" style={{ justifyContent: 'space-between' }}>
          <div>
            <p className="eyebrow">M09 APPLICATION MANAGER</p>
            <h2>Business Applications & App Launcher</h2>
            <p className="rdms-muted">
              Configure domain apps (Retail, Distribution, Sales, Inventory, Accounting, Service, or Custom). App visibility filters
              workspace navigation only and never grants backend permissions.
            </p>
          </div>
          <button type="button" className="primary" onClick={handleSeedStarter}>
            Provision Starter Apps
          </button>
        </div>

        <form onSubmit={handleCreateApp} className="form-grid" style={{ marginTop: 12 }}>
          <label>
            API Name *
            <input
              required
              pattern="[a-z][a-z0-9_]{1,63}"
              placeholder="field_service_app"
              value={newApiName}
              onChange={(e) => setNewApiName(e.target.value)}
            />
          </label>
          <label>
            Display Name *
            <input required placeholder="Field Service App" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <label>
            Icon
            <select value={newIcon} onChange={(e) => setNewIcon(e.target.value as TabIconKey)}>
              {ICON_OPTIONS.map((ic) => (
                <option key={ic} value={ic}>
                  {ic}
                </option>
              ))}
            </select>
          </label>
          <label>
            Description
            <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Purpose and audience" />
          </label>
          <div className="actions" style={{ alignItems: 'end' }}>
            <button type="submit" className="primary">
              Create Draft App
            </button>
          </div>
        </form>
      </section>

      <div className="setup-split">
        <section className="panel">
          <h3>Configured Apps ({apps.length})</h3>
          <div style={{ display: 'grid', gap: 8 }}>
            {apps.map((app) => (
              <div
                key={app.id}
                className="setup-tree-card"
                style={{
                  borderColor: app.id === selectedId ? 'var(--rdms-teal)' : undefined
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong>{app.name}</strong>
                  <div className="rdms-muted" style={{ fontSize: 12 }}>
                    <code>{app.api_name}</code> · v{app.published_version} · {app.status} · Order #{app.sort_order}
                  </div>
                </div>
                <div className="actions">
                  <button type="button" onClick={() => setSelectedId(app.id)}>
                    Configure
                  </button>
                  <button type="button" onClick={() => handleToggleActive(app)} disabled={app.status !== 'PUBLISHED'}>
                    {app.active ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              </div>
            ))}
            {apps.length === 0 && (
              <p className="rdms-muted">No applications configured yet. Click "Provision Starter Apps" or create one above.</p>
            )}
          </div>
        </section>

        {selected && (
          <section className="panel" style={{ display: 'grid', gap: 14 }}>
            <div className="actions" style={{ justifyContent: 'space-between' }}>
              <div>
                <h3 style={{ margin: 0 }}>{selected.name}</h3>
                <small className="rdms-muted">
                  <code>{selected.api_name}</code> · Published v{selected.published_version} ·{' '}
                  {selected.active ? 'Active' : 'Inactive'}
                </small>
              </div>
              <div className="actions">
                <button type="button" onClick={handleSaveDraft}>
                  Save Draft
                </button>
                <button type="button" className="primary" onClick={() => handlePublish(true)}>
                  Publish & Activate
                </button>
              </div>
            </div>

            <div className="form-grid">
              <label>
                Application Name
                <input value={editName} onChange={(e) => setEditName(e.target.value)} />
              </label>
              <label>
                Icon
                <select value={editIcon} onChange={(e) => setEditIcon(e.target.value as TabIconKey)}>
                  {ICON_OPTIONS.map((ic) => (
                    <option key={ic} value={ic}>
                      {ic}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Default Landing Route
                <input value={editDefaultRoute} onChange={(e) => setEditDefaultRoute(e.target.value)} />
              </label>
              <label>
                Sort Order
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={editSortOrder}
                  onChange={(e) => setEditSortOrder(Number(e.target.value) || 0)}
                />
              </label>
            </div>
            <label>
              Description
              <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
            </label>

            <div>
              <h4>Navigation Items ({editNavItems.length})</h4>
              <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
                {editNavItems.map((item, idx) => (
                  <div key={item.id} className="setup-tree-card" style={{ marginBottom: 0 }}>
                    <span>
                      <strong>{item.label}</strong> <small className="rdms-muted">({item.kind} · {item.route})</small>
                    </span>
                    <div className="actions">
                      <button type="button" onClick={() => moveNavItem(idx, -1)}>
                        ▲
                      </button>
                      <button type="button" onClick={() => moveNavItem(idx, 1)}>
                        ▼
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditNavItems((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="form-grid">
                <label>
                  Kind
                  <select value={addKind} onChange={(e) => setAddKind(e.target.value as AppNavItemDto['kind'])}>
                    <option value="STANDARD">Standard Module Route</option>
                    <option value="CUSTOM_OBJECT">Custom Object</option>
                    <option value="DASHBOARD">Dashboard</option>
                    <option value="APPROVALS">My Approvals & Tasks</option>
                    <option value="SETUP">Setup Workspace</option>
                  </select>
                </label>
                {addKind === 'CUSTOM_OBJECT' ? (
                  <label>
                    Custom Object
                    <select value={addTarget} onChange={(e) => setAddTarget(e.target.value)}>
                      <option value="">Select Object</option>
                      {customObjects.map((o) => (
                        <option key={o.id} value={o.api_name}>
                          {o.plural_label} ({o.api_name})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : addKind === 'DASHBOARD' ? (
                  <label>
                    Shared Dashboard
                    <select value={addTarget} onChange={(e) => setAddTarget(e.target.value)}>
                      <option value="">Default Dashboard</option>
                      {dashboards.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>
                    Route Slug
                    <input
                      placeholder="customers / products / sales-orders"
                      value={addTarget}
                      onChange={(e) => setAddTarget(e.target.value)}
                    />
                  </label>
                )}
                <label>
                  Display Label
                  <input value={addLabel} onChange={(e) => setAddLabel(e.target.value)} placeholder="Optional label" />
                </label>
                <div className="actions" style={{ alignItems: 'end' }}>
                  <button type="button" onClick={addNavEntry}>
                    + Add Item
                  </button>
                </div>
              </div>
            </div>

            <div>
              <h4>Profile Visibility (Empty = All Authorized Profiles)</h4>
              <div className="actions" style={{ flexWrap: 'wrap' }}>
                {profiles.map((p) => (
                  <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={editProfileIds.includes(p.id)}
                      onChange={(e) =>
                        setEditProfileIds((prev) =>
                          e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                        )
                      }
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </div>

            <form onSubmit={handleClone} className="form-grid">
              <label>
                Clone API Name
                <input
                  required
                  pattern="[a-z][a-z0-9_]{1,63}"
                  value={cloneApiName}
                  onChange={(e) => setCloneApiName(e.target.value)}
                />
              </label>
              <label>
                Clone Display Name
                <input required value={cloneName} onChange={(e) => setCloneName(e.target.value)} />
              </label>
              <div className="actions" style={{ alignItems: 'end' }}>
                <button type="submit">Clone Application</button>
              </div>
            </form>
          </section>
        )}
      </div>
    </div>
  );
}
