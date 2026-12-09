import { useCallback, useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  CustomFieldDto,
  CustomObjectDto,
  DynamicObjectRuntimeBundleDto,
  DynamicRecordDto,
  DynamicRecordHistoryDto,
  ListViewFilterDto,
  PageLayoutDto,
  PageLayoutSectionDto
} from '@sv/shared-types';
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

export function DynamicObjectWorkspace({
  tenantId,
  objectApiName,
  api,
  selectedOrgId,
  selectedBranchId,
  selectedWarehouseId,
  onMessage
}: {
  tenantId: string;
  objectApiName: string;
  api: ApiClient;
  selectedOrgId: string;
  selectedBranchId: string;
  selectedWarehouseId: string;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [runtime, setRuntime] = useState<DynamicObjectRuntimeBundleDto | null>(null);
  const [allObjects, setAllObjects] = useState<CustomObjectDto[]>([]);
  const [lookupOptions, setLookupOptions] = useState<Record<string, DynamicRecordDto[]>>({});

  const [selectedViewId, setSelectedViewId] = useState('');
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [records, setRecords] = useState<DynamicRecordDto[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);

  const [selectedDetail, setSelectedDetail] = useState<{
    record: DynamicRecordDto;
    history: DynamicRecordHistoryDto[];
  } | null>(null);

  // Create / Edit record form
  const [formMode, setFormMode] = useState<'NONE' | 'CREATE' | 'EDIT'>('NONE');
  const [editingRecord, setEditingRecord] = useState<DynamicRecordDto | null>(null);
  const [formName, setFormName] = useState('');
  const [formRecordTypeId, setFormRecordTypeId] = useState('');
  const [formData, setFormData] = useState<Record<string, unknown>>({});

  // List View Builder
  const [showViewForm, setShowViewForm] = useState(false);
  const [viewName, setViewName] = useState('');
  const [viewVisibility, setViewVisibility] = useState<'PERSONAL' | 'SHARED'>('PERSONAL');
  const [viewIsDefault, setViewIsDefault] = useState(false);
  const [viewColumns, setViewColumns] = useState<string[]>(['name', 'record_number']);
  const [viewFilters, setViewFilters] = useState<ListViewFilterDto[]>([]);
  const [viewFilterLogic, setViewFilterLogic] = useState<'AND' | 'OR'>('AND');

  const loadRuntime = useCallback(async () => {
    try {
      const [bundle, objs] = await Promise.all([
        api.getDynamicObjectRuntime(tenantId, objectApiName),
        api.listCustomObjects(tenantId).catch(() => [])
      ]);
      setRuntime(bundle);
      setAllObjects(objs);
      const defView = bundle.listViews.find((v) => v.is_default) ?? bundle.listViews[0];
      setSelectedViewId(defView?.id ?? '');
      setViewColumns(['name', 'record_number', ...bundle.fields.slice(0, 4).map((f) => f.api_name)]);

      // Preload lookup record choices for LOOKUP fields
      const lookupEntries: Record<string, DynamicRecordDto[]> = {};
      for (const f of bundle.fields) {
        if (f.field_type === 'LOOKUP' && f.lookup_object_id) {
          const targetObj = objs.find((o) => o.id === f.lookup_object_id);
          if (targetObj) {
            const list = await api
              .listDynamicRecords(tenantId, targetObj.api_name, { limit: 50 })
              .catch(() => ({ items: [] }));
            lookupEntries[f.api_name] = list.items;
          }
        }
      }
      setLookupOptions(lookupEntries);
    } catch (err: unknown) {
      setRuntime(null);
      onMessage(err instanceof Error ? err.message : 'Unable to load object metadata.', 'error');
    }
  }, [api, tenantId, objectApiName, onMessage]);

  const loadRecords = useCallback(async () => {
    if (!runtime) return;
    try {
      const res = await api.listDynamicRecords(tenantId, objectApiName, {
        viewId: selectedViewId || undefined,
        search: search.trim() || undefined,
        archived: showArchived,
        limit: 20,
        offset
      });
      setRecords(res.items);
      setTotal(res.total);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to query records.', 'error');
    }
  }, [api, tenantId, objectApiName, runtime, selectedViewId, search, showArchived, offset, onMessage]);

  useEffect(() => {
    setSelectedDetail(null);
    setFormMode('NONE');
    setOffset(0);
    void loadRuntime();
  }, [loadRuntime]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  async function openRecord(recId: string) {
    try {
      const res = await api.getDynamicRecord(tenantId, objectApiName, recId);
      setSelectedDetail(res);
      setFormMode('NONE');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load record detail.', 'error');
    }
  }

  function startCreate() {
    if (!runtime) return;
    const defRt = runtime.recordTypes.find((rt) => rt.is_default) ?? runtime.recordTypes[0];
    setFormRecordTypeId(defRt?.id ?? '');
    setFormName('');
    setFormData({});
    setEditingRecord(null);
    setFormMode('CREATE');
  }

  function startEdit(rec: DynamicRecordDto) {
    setEditingRecord(rec);
    setFormName(rec.name);
    setFormRecordTypeId(rec.record_type_id ?? '');
    setFormData({ ...(rec.data_json ?? {}) });
    setFormMode('EDIT');
  }

  const activeRecordType = useMemo(
    () => runtime?.recordTypes.find((rt) => rt.id === formRecordTypeId) ?? null,
    [runtime, formRecordTypeId]
  );

  const activeLayout: PageLayoutDto | null = useMemo(() => {
    if (!runtime) return null;
    if (activeRecordType?.layout_id) {
      const found = runtime.layouts.find((l) => l.id === activeRecordType.layout_id);
      if (found) return found;
    }
    const modeTag = formMode === 'CREATE' ? 'CREATE' : formMode === 'EDIT' ? 'EDIT' : 'DETAIL';
    return (
      runtime.layouts.find((l) => l.layout_type === modeTag) ??
      runtime.layouts.find((l) => l.is_default) ??
      runtime.layouts[0] ??
      null
    );
  }, [runtime, activeRecordType, formMode]);

  async function handleSubmitRecord(e: React.FormEvent) {
    e.preventDefault();
    if (!runtime) return;
    try {
      // Only send editable fields so FLS-restricted fields are never modified
      const cleanData: Record<string, unknown> = {};
      for (const f of runtime.fields) {
        if (!f.effectiveEdit) continue;
        if (Object.prototype.hasOwnProperty.call(formData, f.api_name)) {
          cleanData[f.api_name] = formData[f.api_name];
        }
      }

      if (formMode === 'CREATE') {
        const created = await api.createDynamicRecord(tenantId, objectApiName, {
          name: formName.trim() || undefined,
          recordTypeId: formRecordTypeId || null,
          organizationId: selectedOrgId || null,
          branchId: selectedBranchId || null,
          warehouseId: selectedWarehouseId || null,
          data: cleanData
        });
        onMessage(`Created ${runtime.object.singular_label}: ${created.name}`, 'success');
        setFormMode('NONE');
        await loadRecords();
        await openRecord(created.id);
      } else if (formMode === 'EDIT' && editingRecord) {
        const updated = await api.updateDynamicRecord(tenantId, objectApiName, editingRecord.id, {
          version: editingRecord.version,
          name: formName.trim(),
          recordTypeId: formRecordTypeId || null,
          data: cleanData
        });
        onMessage(`Updated ${updated.name} (v${updated.version}).`, 'success');
        setFormMode('NONE');
        await loadRecords();
        await openRecord(updated.id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save record.', 'error');
    }
  }

  async function handleArchive(recId: string) {
    try {
      await api.archiveDynamicRecord(tenantId, objectApiName, recId);
      onMessage('Record archived.', 'success');
      setSelectedDetail(null);
      await loadRecords();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to archive record.', 'error');
    }
  }

  async function handleRestore(recId: string) {
    try {
      await api.restoreDynamicRecord(tenantId, objectApiName, recId);
      onMessage('Record restored.', 'success');
      setSelectedDetail(null);
      await loadRecords();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to restore record.', 'error');
    }
  }

  async function handleCreateView(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createDynamicView(tenantId, objectApiName, {
        name: viewName.trim(),
        visibility: viewVisibility,
        isDefault: viewIsDefault,
        columns: viewColumns,
        filters: viewFilters,
        filterLogic: viewFilterLogic
      });
      onMessage(`List view "${created.name}" saved.`, 'success');
      setShowViewForm(false);
      setViewName('');
      await loadRuntime();
      setSelectedViewId(created.id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save list view.', 'error');
    }
  }

  if (!runtime) {
    return (
      <section className="panel">
        <p role="status">Loading {objectApiName} workspace…</p>
      </section>
    );
  }

  const activeView = runtime.listViews.find((v) => v.id === selectedViewId) ?? null;
  const visibleColumns = activeView?.columns_json?.length
    ? activeView.columns_json
    : ['name', 'record_number', ...runtime.fields.slice(0, 4).map((f) => f.api_name)];

  const listRecords: ListRecord[] = records.map((r) => ({
    id: r.id,
    name: r.record_number ? `${r.record_number} — ${r.name}` : r.name,
    status: r.archived ? 'ARCHIVED' : 'ACTIVE'
  }));

  function renderFieldInput(field: CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }) {
    const val = formData[field.api_name];
    const disabled = !field.effectiveEdit;
    const allowedPicklist =
      activeRecordType?.picklist_restrictions_json?.[field.api_name] ?? field.picklist_values;

    if (field.field_type === 'AUTO_NUMBER') {
      return <input disabled value={String(val ?? 'Auto-generated on save')} />;
    }
    if (field.field_type === 'CHECKBOX') {
      return (
        <input
          type="checkbox"
          style={{ width: 'auto' }}
          disabled={disabled}
          checked={Boolean(val)}
          onChange={(e) => setFormData((prev) => ({ ...prev, [field.api_name]: e.target.checked }))}
        />
      );
    }
    if (field.field_type === 'LONG_TEXT') {
      return (
        <textarea
          disabled={disabled}
          value={String(val ?? '')}
          onChange={(e) => setFormData((prev) => ({ ...prev, [field.api_name]: e.target.value }))}
        />
      );
    }
    if (field.field_type === 'PICKLIST') {
      return (
        <select
          disabled={disabled}
          value={String(val ?? '')}
          onChange={(e) => setFormData((prev) => ({ ...prev, [field.api_name]: e.target.value }))}
        >
          <option value="">Select…</option>
          {allowedPicklist.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );
    }
    if (field.field_type === 'MULTI_PICKLIST') {
      const selectedArr = Array.isArray(val) ? (val as string[]) : [];
      return (
        <div className="actions" style={{ flexWrap: 'wrap' }}>
          {allowedPicklist.map((opt) => (
            <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={disabled}
                checked={selectedArr.includes(opt)}
                onChange={(e) =>
                  setFormData((prev) => {
                    const curr = Array.isArray(prev[field.api_name]) ? (prev[field.api_name] as string[]) : [];
                    return {
                      ...prev,
                      [field.api_name]: e.target.checked ? [...curr, opt] : curr.filter((x) => x !== opt)
                    };
                  })
                }
              />
              {opt}
            </label>
          ))}
        </div>
      );
    }
    if (field.field_type === 'LOOKUP') {
      const opts = lookupOptions[field.api_name] ?? [];
      return (
        <select
          disabled={disabled}
          value={String(val ?? '')}
          onChange={(e) => setFormData((prev) => ({ ...prev, [field.api_name]: e.target.value || null }))}
        >
          <option value="">Select related record…</option>
          {opts.map((rec) => (
            <option key={rec.id} value={rec.id}>
              {rec.record_number ? `${rec.record_number} — ${rec.name}` : rec.name}
            </option>
          ))}
        </select>
      );
    }

    const inputType =
      field.field_type === 'INTEGER' ||
      field.field_type === 'DECIMAL' ||
      field.field_type === 'CURRENCY' ||
      field.field_type === 'PERCENTAGE'
        ? 'number'
        : field.field_type === 'DATE'
          ? 'date'
          : field.field_type === 'DATETIME'
            ? 'datetime-local'
            : field.field_type === 'EMAIL'
              ? 'email'
              : field.field_type === 'PHONE'
                ? 'tel'
                : field.field_type === 'URL'
                  ? 'url'
                  : 'text';

    return (
      <input
        type={inputType}
        step={field.field_type === 'INTEGER' ? '1' : 'any'}
        disabled={disabled}
        required={field.required && field.effectiveEdit}
        value={String(val ?? '')}
        onChange={(e) => setFormData((prev) => ({ ...prev, [field.api_name]: e.target.value }))}
      />
    );
  }

  const orderedSections: PageLayoutSectionDto[] =
    activeLayout?.sections_json?.length
      ? activeLayout.sections_json
      : [
          {
            id: 'default',
            title: `${runtime.object.singular_label} Fields`,
            columns: 2,
            fields: runtime.fields.map((f) => ({ fieldApiName: f.api_name }))
          }
        ];

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <div className="actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div>
            <p className="eyebrow">CUSTOM OBJECT · v{runtime.object.published_version}</p>
            <h1>{runtime.object.plural_label}</h1>
            <p className="rdms-muted">{runtime.object.description || `Live records for ${runtime.object.api_name}`}</p>
          </div>
          <div className="actions">
            {runtime.permissions.canCreate && (
              <button type="button" className="primary" onClick={startCreate}>
                + New {runtime.object.singular_label}
              </button>
            )}
            <button type="button" onClick={() => setShowViewForm(!showViewForm)}>
              + Save List View
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginTop: 12 }}>
          <label>
            List View
            <select
              value={selectedViewId}
              onChange={(e) => {
                setSelectedViewId(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All Records</option>
              {runtime.listViews.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.visibility})
                </option>
              ))}
            </select>
          </label>
          <label>
            Search {runtime.object.plural_label}
            <input
              placeholder="Search permitted fields…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={showArchived}
              onChange={(e) => {
                setShowArchived(e.target.checked);
                setOffset(0);
              }}
            />
            Show Archived
          </label>
        </div>

        {showViewForm && (
          <form onSubmit={handleCreateView} className="panel" style={{ marginTop: 12 }}>
            <h3>Save Custom List View</h3>
            <div className="form-grid">
              <label>
                View Name
                <input required value={viewName} onChange={(e) => setViewName(e.target.value)} />
              </label>
              <label>
                Visibility
                <select
                  value={viewVisibility}
                  onChange={(e) => setViewVisibility(e.target.value as 'PERSONAL' | 'SHARED')}
                >
                  <option value="PERSONAL">Personal View</option>
                  <option value="SHARED">Shared View (Admin)</option>
                </select>
              </label>
              <label>
                Filter Combinator
                <select
                  value={viewFilterLogic}
                  onChange={(e) => setViewFilterLogic(e.target.value as 'AND' | 'OR')}
                >
                  <option value="AND">Match ALL filters (AND)</option>
                  <option value="OR">Match ANY filter (OR)</option>
                </select>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={viewIsDefault}
                  onChange={(e) => setViewIsDefault(e.target.checked)}
                />
                Default View
              </label>
            </div>
            <div style={{ marginTop: 8 }}>
              <strong>Visible Columns (FLS Permitted):</strong>
              <div className="actions" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                {['name', 'record_number', ...runtime.fields.map((f) => f.api_name)].map((col) => (
                  <label key={col} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={viewColumns.includes(col)}
                      onChange={(e) =>
                        setViewColumns((prev) =>
                          e.target.checked ? [...prev, col] : prev.filter((c) => c !== col)
                        )
                      }
                    />
                    {col}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                onClick={() =>
                  setViewFilters((prev) => [
                    ...prev,
                    { field: runtime.fields[0]?.api_name ?? 'name', operator: 'EQUALS', value: '' }
                  ])
                }
              >
                + Add Filter
              </button>
              {viewFilters.map((vf, idx) => (
                <div key={idx} className="actions" style={{ marginTop: 6 }}>
                  <select
                    value={vf.field}
                    onChange={(e) =>
                      setViewFilters((prev) =>
                        prev.map((x, xi) => (xi === idx ? { ...x, field: e.target.value } : x))
                      )
                    }
                  >
                    {['name', 'record_number', ...runtime.fields.map((f) => f.api_name)].map((fn) => (
                      <option key={fn} value={fn}>
                        {fn}
                      </option>
                    ))}
                  </select>
                  <select
                    value={vf.operator}
                    onChange={(e) =>
                      setViewFilters((prev) =>
                        prev.map((x, xi) =>
                          xi === idx ? { ...x, operator: e.target.value as ListViewFilterDto['operator'] } : x
                        )
                      )
                    }
                  >
                    <option value="EQUALS">Equals</option>
                    <option value="NOT_EQUALS">Not Equals</option>
                    <option value="CONTAINS">Contains</option>
                    <option value="GT">&gt;</option>
                    <option value="LT">&lt;</option>
                    <option value="GTE">&gt;=</option>
                    <option value="LTE">&lt;=</option>
                  </select>
                  <input
                    value={String(vf.value)}
                    onChange={(e) =>
                      setViewFilters((prev) =>
                        prev.map((x, xi) => (xi === idx ? { ...x, value: e.target.value } : x))
                      )
                    }
                  />
                  <button
                    type="button"
                    onClick={() => setViewFilters((prev) => prev.filter((_, xi) => xi !== idx))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
            <div className="actions" style={{ marginTop: 10 }}>
              <button type="submit" className="primary">
                Save View
              </button>
            </div>
          </form>
        )}
      </section>

      {formMode !== 'NONE' && (
        <section className="panel">
          <div className="actions" style={{ justifyContent: 'space-between' }}>
            <h2>
              {formMode === 'CREATE'
                ? `New ${runtime.object.singular_label}`
                : `Edit ${editingRecord?.name ?? runtime.object.singular_label}`}
            </h2>
            <button type="button" onClick={() => setFormMode('NONE')}>
              Cancel
            </button>
          </div>
          <form onSubmit={handleSubmitRecord} style={{ display: 'grid', gap: 14 }}>
            <div className="form-grid">
              {runtime.recordTypes.length > 0 && (
                <label>
                  Record Type
                  <select value={formRecordTypeId} onChange={(e) => setFormRecordTypeId(e.target.value)}>
                    <option value="">None</option>
                    {runtime.recordTypes.map((rt) => (
                      <option key={rt.id} value={rt.id}>
                        {rt.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {runtime.object.record_name_type === 'TEXT' && (
                <label>
                  {runtime.object.record_name_label} *
                  <input required value={formName} onChange={(e) => setFormName(e.target.value)} />
                </label>
              )}
            </div>

            {orderedSections.map((sec) => (
              <div key={sec.id} className="panel">
                <h3>{sec.title}</h3>
                <div
                  style={{
                    display: 'grid',
                    gap: 12,
                    gridTemplateColumns: sec.columns === 2 ? 'repeat(2, minmax(0, 1fr))' : '1fr'
                  }}
                >
                  {sec.fields.map((item) => {
                    const f = runtime.fields.find((cf) => cf.api_name === item.fieldApiName);
                    if (!f) return null;
                    return (
                      <label key={f.api_name}>
                        {f.label} {f.required || item.requiredUi ? '*' : ''}
                        {renderFieldInput(f)}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}

            <div className="actions">
              <button type="submit" className="primary">
                {formMode === 'CREATE' ? 'Create Record' : 'Save Changes'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel">
        <h3>
          Records ({total}) {activeView ? `· View: ${activeView.name}` : ''}
        </h3>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {visibleColumns.map((col) => (
                  <th key={col}>{runtime.fields.find((f) => f.api_name === col)?.label ?? col}</th>
                ))}
                <th>Version</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  {visibleColumns.map((col) => {
                    const val =
                      col === 'name'
                        ? r.name
                        : col === 'record_number'
                          ? r.record_number
                          : col === 'created_at'
                            ? r.created_at
                            : r.data_json?.[col];
                    return <td key={col}>{Array.isArray(val) ? val.join(', ') : String(val ?? '—')}</td>;
                  })}
                  <td>v{r.version}</td>
                  <td>
                    <button type="button" onClick={() => openRecord(r.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
              {records.length === 0 && (
                <tr>
                  <td colSpan={visibleColumns.length + 2}>No records match the active view or search.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="actions" style={{ marginTop: 10 }}>
          <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>
            Previous
          </button>
          <button type="button" disabled={offset + 20 >= total} onClick={() => setOffset(offset + 20)}>
            Next
          </button>
        </div>

        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: 'pointer' }}>Standard RDMS Quick List ({listRecords.length})</summary>
          <RecordList records={listRecords} onOpen={(rec) => openRecord(rec.id)} />
        </details>
      </section>

      {selectedDetail && (
        <RecordDetail
          title={`${selectedDetail.record.record_number ? `${selectedDetail.record.record_number} · ` : ''}${selectedDetail.record.name}`}
          fields={{
            ID: selectedDetail.record.id,
            Name: selectedDetail.record.name,
            ...(selectedDetail.record.record_number
              ? { Number: selectedDetail.record.record_number }
              : {}),
            Version: `v${selectedDetail.record.version}`,
            Status: selectedDetail.record.archived ? 'ARCHIVED' : 'ACTIVE',
            ...Object.fromEntries(
              runtime.fields.map((f) => {
                const v = selectedDetail.record.data_json?.[f.api_name];
                return [f.label, Array.isArray(v) ? v.join(', ') : String(v ?? '—')];
              })
            )
          }}
          related={
            allObjects.length ? (
              <p className="rdms-muted">
                Related lookup definitions can be inspected via Object Manager ({activeLayout?.related_sections_json?.length ?? 0}{' '}
                configured sections).
              </p>
            ) : undefined
          }
          history={
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Action</th>
                    <th>Changes (FLS Permitted)</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedDetail.history.map((h) => (
                    <tr key={h.id}>
                      <td>{h.created_at}</td>
                      <td>{h.action}</td>
                      <td>
                        <code>{JSON.stringify(h.changes_json)}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          }
          actions={
            <div className="actions">
              {!selectedDetail.record.archived && runtime.permissions.canUpdate && (
                <button type="button" className="primary" onClick={() => startEdit(selectedDetail.record)}>
                  Edit
                </button>
              )}
              {!selectedDetail.record.archived &&
                (runtime.permissions.canDelete || runtime.permissions.canUpdate) && (
                  <button type="button" onClick={() => handleArchive(selectedDetail.record.id)}>
                    Archive
                  </button>
                )}
              {selectedDetail.record.archived && runtime.permissions.canUpdate && (
                <button type="button" className="primary" onClick={() => handleRestore(selectedDetail.record.id)}>
                  Restore
                </button>
              )}
              <button type="button" onClick={() => setSelectedDetail(null)}>
                Close
              </button>
            </div>
          }
        />
      )}
    </div>
  );
}
