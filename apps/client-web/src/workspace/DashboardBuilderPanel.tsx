import { useCallback, useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  CustomFieldDto,
  CustomObjectDto,
  DashboardDefinitionDto,
  DashboardExecutionResultDto,
  DashboardWidgetDto,
  DashboardWidgetResultDto,
  DashboardWidgetType,
  OrganizationDto,
  ProfileDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

const CHART_PALETTE = ['#0f766e', '#0369a1', '#b45309', '#6d28d9', '#be123c', '#047857'];

function SvgBarChart({ series }: { series: Array<{ label: string; value: number }> }) {
  if (series.length === 0) return <p className="rdms-muted">No matching records to plot.</p>;
  const maxVal = Math.max(...series.map((s) => Math.abs(s.value)), 1);
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {series.slice(0, 8).map((s, idx) => {
        const pct = Math.max((Math.abs(s.value) / maxVal) * 100, 4);
        return (
          <div key={s.label} style={{ display: 'grid', gridTemplateColumns: '110px 1fr 56px', alignItems: 'center', gap: 8 }}>
            <small title={s.label} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {s.label}
            </small>
            <svg height="16" width="100%" viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
              <rect x="0" y="2" width="200" height="12" rx="4" fill="rgba(148,163,184,0.2)" />
              <rect
                x="0"
                y="2"
                width={Math.round((pct / 100) * 200)}
                height="12"
                rx="4"
                fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
              />
            </svg>
            <strong style={{ fontSize: 12, textAlign: 'right' }}>{s.value}</strong>
          </div>
        );
      })}
    </div>
  );
}

function SvgLineChart({ series }: { series: Array<{ label: string; value: number }> }) {
  if (series.length === 0) return <p className="rdms-muted">No matching records to plot.</p>;
  const maxVal = Math.max(...series.map((s) => s.value), 1);
  const minVal = Math.min(...series.map((s) => s.value), 0);
  const span = Math.max(maxVal - minVal, 1);
  const w = 260;
  const h = 110;
  const pts = series.map((s, idx) => {
    const x = series.length === 1 ? w / 2 : 16 + (idx / (series.length - 1)) * (w - 32);
    const y = h - 18 - ((s.value - minVal) / span) * (h - 32);
    return { x, y, label: s.label, value: s.value };
  });
  const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', maxHeight: 130 }} role="img" aria-label="Line chart">
        <polyline fill="none" stroke="var(--rdms-teal)" strokeWidth="2.5" points={poly} />
        {pts.map((p) => (
          <g key={p.label}>
            <circle cx={p.x} cy={p.y} r="4" fill="var(--rdms-teal)" />
            <title>{`${p.label}: ${p.value}`}</title>
          </g>
        ))}
      </svg>
      <div className="actions" style={{ justifyContent: 'space-between', fontSize: 11 }}>
        {series.slice(0, 6).map((s) => (
          <span key={s.label} className="rdms-muted">
            {s.label}: {s.value}
          </span>
        ))}
      </div>
    </div>
  );
}

function SvgPieChart({ series }: { series: Array<{ label: string; value: number }> }) {
  const positive = series.filter((s) => s.value > 0);
  const total = positive.reduce((acc, s) => acc + s.value, 0);
  if (total <= 0) return <p className="rdms-muted">No positive values to display.</p>;
  let accAngle = 0;
  const cx = 56;
  const cy = 56;
  const r = 44;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      <svg width="112" height="112" viewBox="0 0 112 112" role="img" aria-label="Pie distribution">
        {positive.map((s, idx) => {
          const slice = (s.value / total) * Math.PI * 2;
          const start = accAngle;
          const end = accAngle + slice;
          accAngle = end;
          const x1 = cx + r * Math.cos(start - Math.PI / 2);
          const y1 = cy + r * Math.sin(start - Math.PI / 2);
          const x2 = cx + r * Math.cos(end - Math.PI / 2);
          const y2 = cy + r * Math.sin(end - Math.PI / 2);
          if (positive.length === 1) {
            return <circle key={s.label} cx={cx} cy={cy} r={r} fill={CHART_PALETTE[0]} />;
          }
          const largeArc = slice > Math.PI ? 1 : 0;
          const d = `M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
          return (
            <path key={s.label} d={d} fill={CHART_PALETTE[idx % CHART_PALETTE.length]}>
              <title>{`${s.label}: ${s.value}`}</title>
            </path>
          );
        })}
      </svg>
      <div style={{ display: 'grid', gap: 4, fontSize: 12 }}>
        {positive.slice(0, 6).map((s, idx) => (
          <div key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                background: CHART_PALETTE[idx % CHART_PALETTE.length],
                display: 'inline-block'
              }}
            />
            <span>
              {s.label}: <strong>{s.value}</strong>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardBuilderPanel({
  tenantId,
  api,
  canManageShared,
  defaultDashboardId,
  organizations = [],
  branches = [],
  onOpenRecord,
  onOpenApprovals,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  canManageShared: boolean;
  defaultDashboardId?: string | null;
  organizations?: OrganizationDto[];
  branches?: BranchDto[];
  onOpenRecord?: (objectApiName: string, recordId: string, title: string) => void;
  onOpenApprovals?: () => void;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [dashboards, setDashboards] = useState<DashboardDefinitionDto[]>([]);
  const [customObjects, setCustomObjects] = useState<CustomObjectDto[]>([]);
  const [objectFields, setObjectFields] = useState<CustomFieldDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [selectedDashId, setSelectedDashId] = useState(defaultDashboardId ?? '');
  const [previewDraft, setPreviewDraft] = useState(false);
  const [filterOrgId, setFilterOrgId] = useState('');
  const [filterBranchId, setFilterBranchId] = useState('');
  const [execResult, setExecResult] = useState<DashboardExecutionResultDto | null>(null);
  const [loadingExec, setLoadingExec] = useState(false);

  const [editMode, setEditMode] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newApiName, setNewApiName] = useState('');
  const [newName, setNewName] = useState('');
  const [newVisibility, setNewVisibility] = useState<'PERSONAL' | 'SHARED'>('PERSONAL');

  const [editName, setEditName] = useState('');
  const [editWidgets, setEditWidgets] = useState<DashboardWidgetDto[]>([]);
  const [editProfileIds, setEditProfileIds] = useState<string[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Add Widget form
  const [wType, setWType] = useState<DashboardWidgetType>('KPI');
  const [wTitle, setWTitle] = useState('');
  const [wColSpan, setWColSpan] = useState<1 | 2 | 3>(1);
  const [wObjectApiName, setWObjectApiName] = useState('');
  const [wMetric, setWMetric] = useState<'COUNT' | 'SUM' | 'AVG'>('COUNT');
  const [wValueField, setWValueField] = useState('');
  const [wGroupField, setWGroupField] = useState('');

  const loadCatalog = useCallback(async () => {
    try {
      const [dList, objs, profs] = await Promise.all([
        api.listDashboards(tenantId),
        api.listCustomObjects(tenantId).catch(() => []),
        api.listProfiles(tenantId).catch(() => [])
      ]);
      setDashboards(dList);
      const publishedObjs = objs.filter((o) => o.status === 'PUBLISHED');
      setCustomObjects(publishedObjs);
      setProfiles(profs);
      if (publishedObjs[0] && !wObjectApiName) {
        setWObjectApiName(publishedObjs[0].api_name);
      }
      if (dList.length > 0) {
        const preferred =
          (defaultDashboardId && dList.find((d) => d.id === defaultDashboardId)?.id) ||
          (selectedDashId && dList.find((d) => d.id === selectedDashId)?.id) ||
          dList[0]!.id;
        setSelectedDashId(preferred);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load dashboards.', 'error');
    }
  }, [api, tenantId, defaultDashboardId, selectedDashId, wObjectApiName, onMessage]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const selectedDash = useMemo(
    () => dashboards.find((d) => d.id === selectedDashId) ?? null,
    [dashboards, selectedDashId]
  );

  useEffect(() => {
    if (!selectedDash) return;
    setEditName(selectedDash.name);
    setEditWidgets(selectedDash.widgets_json ?? []);
    setEditProfileIds(selectedDash.allowed_profile_ids ?? []);
  }, [selectedDash]);

  useEffect(() => {
    const obj = customObjects.find((o) => o.api_name === wObjectApiName);
    if (!obj) {
      setObjectFields([]);
      return;
    }
    void api
      .listCustomFields(tenantId, obj.id)
      .then((list) => setObjectFields(list.filter((f) => f.status !== 'ARCHIVED')))
      .catch(() => setObjectFields([]));
  }, [api, tenantId, customObjects, wObjectApiName]);

  const runDashboard = useCallback(async () => {
    if (!selectedDashId) {
      setExecResult(null);
      return;
    }
    setLoadingExec(true);
    try {
      const res = await api.executeDashboard(tenantId, selectedDashId, {
        previewDraft,
        organizationId: filterOrgId || null,
        branchId: filterBranchId || null
      });
      setExecResult(res);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to execute dashboard.', 'error');
    } finally {
      setLoadingExec(false);
    }
  }, [api, tenantId, selectedDashId, previewDraft, filterOrgId, filterBranchId, onMessage]);

  useEffect(() => {
    void runDashboard();
  }, [runDashboard]);

  async function handleCreateDashboard(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createDashboard(tenantId, {
        apiName: newApiName.trim().toLowerCase(),
        name: newName.trim(),
        visibility: newVisibility,
        widgets: [
          { id: `w_${Date.now()}_a`, type: 'PENDING_APPROVALS', title: 'Pending Approvals', colSpan: 1, limit: 6 },
          { id: `w_${Date.now()}_t`, type: 'ASSIGNED_TASKS', title: 'Assigned Tasks', colSpan: 1, limit: 6 },
          { id: `w_${Date.now()}_wf`, type: 'WORKFLOW_SUMMARY', title: 'Workflow Activity', colSpan: 1, limit: 10 }
        ]
      });
      onMessage(`Created dashboard "${created.name}".`, 'success');
      setShowCreateForm(false);
      setNewApiName('');
      setNewName('');
      setSelectedDashId(created.id);
      setEditMode(true);
      setPreviewDraft(true);
      await loadCatalog();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create dashboard.', 'error');
    }
  }

  async function handleSaveDashboard() {
    if (!selectedDash) return;
    try {
      await api.updateDashboard(tenantId, selectedDash.id, {
        name: editName.trim(),
        widgets: editWidgets,
        allowedProfileIds: editProfileIds
      });
      onMessage('Dashboard draft saved.', 'success');
      await loadCatalog();
      await runDashboard();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save dashboard.', 'error');
    }
  }

  async function handlePublishDashboard() {
    if (!selectedDash) return;
    try {
      await api.updateDashboard(tenantId, selectedDash.id, {
        name: editName.trim(),
        widgets: editWidgets,
        allowedProfileIds: editProfileIds
      });
      const published = await api.publishDashboard(tenantId, selectedDash.id);
      onMessage(`Published dashboard "${published.name}" v${published.published_version}.`, 'success');
      setPreviewDraft(false);
      await loadCatalog();
      await runDashboard();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to publish dashboard.', 'error');
    }
  }

  function handleAddWidget() {
    const widget: DashboardWidgetDto = {
      id: `w_${Date.now()}`,
      type: wType,
      title: wTitle.trim() || `${wType} Widget`,
      colSpan: wColSpan,
      ...(wObjectApiName && ['KPI', 'TABLE', 'BAR', 'LINE', 'PIE', 'RECENT_RECORDS'].includes(wType)
        ? { objectApiName: wObjectApiName }
        : {}),
      ...(wType === 'KPI' || wType === 'BAR' || wType === 'LINE' || wType === 'PIE' ? { metric: wMetric } : {}),
      ...(wValueField && wMetric !== 'COUNT' ? { valueField: wValueField } : {}),
      ...(wGroupField && ['BAR', 'LINE', 'PIE'].includes(wType) ? { groupByField: wGroupField } : {}),
      limit: 8
    };
    setEditWidgets((prev) => [...prev, widget]);
    setWTitle('');
  }

  function moveWidget(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= editWidgets.length) return;
    setEditWidgets((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return copy;
    });
  }

  function renderWidgetBody(w: DashboardWidgetResultDto) {
    if (!w.allowed) {
      return (
        <p className="rdms-muted" role="status">
          Restricted: {w.denialReason ?? 'Access denied by object/field security policy.'}
        </p>
      );
    }
    if (w.type === 'KPI') {
      return (
        <div>
          <strong style={{ fontSize: 28 }}>{w.kpiValue ?? 0}</strong>
          <div className="rdms-muted" style={{ fontSize: 12 }}>
            {w.kpiLabel ?? 'Metric'}
          </div>
        </div>
      );
    }
    if (w.type === 'BAR') return <SvgBarChart series={w.series ?? []} />;
    if (w.type === 'LINE') return <SvgLineChart series={w.series ?? []} />;
    if (w.type === 'PIE') return <SvgPieChart series={w.series ?? []} />;
    if (w.type === 'WORKFLOW_SUMMARY') {
      return <SvgBarChart series={w.series ?? []} />;
    }

    const rows = w.rows ?? [];
    if (rows.length === 0) {
      return <p className="rdms-muted">No records in this view.</p>;
    }
    if (w.type === 'PENDING_APPROVALS') {
      return (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {rows.map((r) => (
            <li key={String(r['id'])} style={{ marginBottom: 6 }}>
              <strong>{String(r['summary'] || r['object_api_name'])}</strong> ·{' '}
              <button
                type="button"
                onClick={() => onOpenApprovals?.()}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                Open Approvals
              </button>
            </li>
          ))}
        </ul>
      );
    }
    if (w.type === 'ASSIGNED_TASKS') {
      return (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {rows.map((r) => (
            <li key={String(r['id'])} style={{ marginBottom: 4 }}>
              <strong>{String(r['title'])}</strong> ({String(r['priority'])})
            </li>
          ))}
        </ul>
      );
    }
    // TABLE or RECENT_RECORDS
    return (
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Number</th>
              <th>Name</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const objName =
                typeof r['object_api_name'] === 'string'
                  ? r['object_api_name']
                  : editWidgets.find((ew) => ew.id === w.widgetId)?.objectApiName ?? '';
              return (
                <tr key={String(r['id'])}>
                  <td>{String(r['record_number'] ?? '—')}</td>
                  <td>
                    {onOpenRecord && objName ? (
                      <button
                        type="button"
                        onClick={() => onOpenRecord(objName, String(r['id']), String(r['name']))}
                      >
                        {String(r['name'])}
                      </button>
                    ) : (
                      String(r['name'])
                    )}
                  </td>
                  <td>{String(r['updated_at'] ?? '').slice(0, 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="rdms-dashboard-builder" style={{ display: 'grid', gap: 14 }}>
      <section className="panel">
        <div className="actions rdms-dashboard-controls" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="actions" style={{ flexWrap: 'wrap' }}>
            <select
              aria-label="Select dashboard"
              value={selectedDashId}
              onChange={(e) => setSelectedDashId(e.target.value)}
            >
              {dashboards.length === 0 && <option value="">No custom dashboards yet</option>}
              {dashboards.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.visibility} · {d.status})
                </option>
              ))}
            </select>
            <select aria-label="Filter by organization" value={filterOrgId} onChange={(e) => setFilterOrgId(e.target.value)}>
              <option value="">All Authorized Organizations</option>
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <select aria-label="Filter by branch" value={filterBranchId} onChange={(e) => setFilterBranchId(e.target.value)}>
              <option value="">All Authorized Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div className="actions" style={{ flexWrap: 'wrap' }}>
            {selectedDash && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={previewDraft}
                  onChange={(e) => setPreviewDraft(e.target.checked)}
                />
                Preview Draft
              </label>
            )}
            <button type="button" onClick={runDashboard} disabled={!selectedDashId || loadingExec}>
              {loadingExec ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" onClick={() => setShowCreateForm((v) => !v)}>
              + New Dashboard
            </button>
            {selectedDash && (
              <button type="button" className={editMode ? 'primary' : ''} onClick={() => setEditMode((v) => !v)}>
                {editMode ? 'Close Builder' : 'Customize Widgets'}
              </button>
            )}
          </div>
        </div>

        {showCreateForm && (
          <form onSubmit={handleCreateDashboard} className="form-grid" style={{ marginTop: 12 }}>
            <label>
              Dashboard API Name *
              <input
                required
                pattern="[a-z][a-z0-9_]{1,63}"
                placeholder="ops_overview"
                value={newApiName}
                onChange={(e) => setNewApiName(e.target.value)}
              />
            </label>
            <label>
              Dashboard Name *
              <input required placeholder="Operations Overview" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <label>
              Visibility
              <select value={newVisibility} onChange={(e) => setNewVisibility(e.target.value as 'PERSONAL' | 'SHARED')}>
                <option value="PERSONAL">Personal (Private to me)</option>
                {canManageShared && <option value="SHARED">Shared (Profile-Gated)</option>}
              </select>
            </label>
            <div className="actions" style={{ alignItems: 'end' }}>
              <button type="submit" className="primary">
                Create Dashboard
              </button>
            </div>
          </form>
        )}
      </section>

      {!selectedDash && !showCreateForm && <section className="panel" role="status"><h2>Business charts</h2><p className="rdms-muted">No dashboard is configured yet. Create a dashboard to choose authorized charts, recent records, pending approvals and tasks.</p></section>}

      {editMode && selectedDash && (
        <section className="panel" style={{ display: 'grid', gap: 12 }}>
          <div className="actions" style={{ justifyContent: 'space-between' }}>
            <h3 style={{ margin: 0 }}>Dashboard Builder — {selectedDash.name}</h3>
            <div className="actions">
              <button type="button" onClick={handleSaveDashboard}>
                Save Draft
              </button>
              <button type="button" className="primary" onClick={handlePublishDashboard}>
                Publish Dashboard
              </button>
            </div>
          </div>
          <div className="form-grid">
            <label>
              Dashboard Title
              <input value={editName} onChange={(e) => setEditName(e.target.value)} />
            </label>
            {selectedDash.visibility === 'SHARED' && profiles.length > 0 && (
              <div>
                <small>Allowed Profiles (empty = all)</small>
                <div className="actions" style={{ flexWrap: 'wrap' }}>
                  {profiles.map((p) => (
                    <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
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
            )}
          </div>

          <div className="form-grid">
            <label>
              Widget Type
              <select value={wType} onChange={(e) => setWType(e.target.value as DashboardWidgetType)}>
                <option value="KPI">KPI Card</option>
                <option value="BAR">Bar Chart</option>
                <option value="LINE">Line Chart</option>
                <option value="PIE">Pie Chart</option>
                <option value="TABLE">Table</option>
                <option value="RECENT_RECORDS">Recent Records</option>
                <option value="PENDING_APPROVALS">Pending Approvals</option>
                <option value="ASSIGNED_TASKS">Assigned Tasks</option>
                <option value="WORKFLOW_SUMMARY">Workflow Executions</option>
              </select>
            </label>
            <label>
              Widget Title
              <input value={wTitle} onChange={(e) => setWTitle(e.target.value)} placeholder="e.g. Requests by Priority" />
            </label>
            <label>
              Width (Columns)
              <select value={wColSpan} onChange={(e) => setWColSpan(Number(e.target.value) as 1 | 2 | 3)}>
                <option value={1}>1 Column</option>
                <option value={2}>2 Columns</option>
                <option value={3}>Full Row (3 Cols)</option>
              </select>
            </label>
            {['KPI', 'TABLE', 'BAR', 'LINE', 'PIE', 'RECENT_RECORDS'].includes(wType) && (
              <label>
                Custom Object
                <select value={wObjectApiName} onChange={(e) => setWObjectApiName(e.target.value)}>
                  <option value="">Select Object</option>
                  {customObjects.map((o) => (
                    <option key={o.id} value={o.api_name}>
                      {o.plural_label} ({o.api_name})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {['KPI', 'BAR', 'LINE', 'PIE'].includes(wType) && (
              <label>
                Metric
                <select value={wMetric} onChange={(e) => setWMetric(e.target.value as 'COUNT' | 'SUM' | 'AVG')}>
                  <option value="COUNT">COUNT</option>
                  <option value="SUM">SUM</option>
                  <option value="AVG">AVG</option>
                </select>
              </label>
            )}
            {['KPI', 'BAR', 'LINE', 'PIE'].includes(wType) && wMetric !== 'COUNT' && (
              <label>
                Numeric Field
                <select value={wValueField} onChange={(e) => setWValueField(e.target.value)}>
                  <option value="">Select Numeric Field</option>
                  {objectFields
                    .filter((f) => ['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(f.field_type))
                    .map((f) => (
                      <option key={f.id} value={f.api_name}>
                        {f.label} ({f.api_name})
                      </option>
                    ))}
                </select>
              </label>
            )}
            {['BAR', 'LINE', 'PIE'].includes(wType) && (
              <label>
                Group By Field
                <select value={wGroupField} onChange={(e) => setWGroupField(e.target.value)}>
                  <option value="">(None / Record Status)</option>
                  {objectFields.map((f) => (
                    <option key={f.id} value={f.api_name}>
                      {f.label} ({f.api_name})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="actions" style={{ alignItems: 'end' }}>
              <button type="button" className="primary" onClick={handleAddWidget}>
                + Add Widget
              </button>
            </div>
          </div>
        </section>
      )}

      {execResult && (
        <div className="rdms-dash-grid">
          {execResult.widgets.map((wr, idx) => {
            const cfg = editWidgets.find((ew) => ew.id === wr.widgetId);
            const colSpan = cfg?.colSpan ?? 1;
            return (
              <article
                key={wr.widgetId}
                className={`panel rdms-col-${colSpan}`}
                draggable={editMode}
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => {
                  if (editMode) e.preventDefault();
                }}
                onDrop={() => {
                  if (!editMode || dragIdx === null || dragIdx === idx) return;
                  setEditWidgets((prev) => {
                    const copy = [...prev];
                    const [moved] = copy.splice(dragIdx, 1);
                    copy.splice(idx, 0, moved!);
                    return copy;
                  });
                  setDragIdx(null);
                }}
              >
                <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                  <h4 style={{ margin: 0 }}>{wr.title}</h4>
                  {editMode && cfg && (
                    <div className="actions">
                      <button type="button" onClick={() => moveWidget(idx, -1)} aria-label="Move widget earlier">
                        ◀
                      </button>
                      <button type="button" onClick={() => moveWidget(idx, 1)} aria-label="Move widget later">
                        ▶
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditWidgets((prev) =>
                            prev.map((w) =>
                              w.id === wr.widgetId
                                ? { ...w, colSpan: ((w.colSpan % 3) + 1) as 1 | 2 | 3 }
                                : w
                            )
                          )
                        }
                      >
                        {colSpan}c
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditWidgets((prev) => prev.filter((w) => w.id !== wr.widgetId))}
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>
                {renderWidgetBody(wr)}
              </article>
            );
          })}
          {execResult.widgets.length === 0 && (
            <section className="panel rdms-col-3">
              <p className="rdms-muted">
                This dashboard has no published widgets yet. Click "Customize Widgets" and toggle "Preview Draft" or publish your layout.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
