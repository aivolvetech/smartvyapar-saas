import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  CustomFieldDto,
  CustomObjectDto,
  PageLayoutDto,
  PageLayoutSectionDto,
  PageLayoutVersionDto,
  PageQuickActionKey,
  ProfileDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function PageLayoutBuilderPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [objects, setObjects] = useState<CustomObjectDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [selectedObjId, setSelectedObjId] = useState('');
  const [fields, setFields] = useState<CustomFieldDto[]>([]);
  const [layouts, setLayouts] = useState<PageLayoutDto[]>([]);
  const [selectedLayoutId, setSelectedLayoutId] = useState('');
  const [versions, setVersions] = useState<PageLayoutVersionDto[]>([]);

  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<'ALL' | 'CREATE' | 'EDIT' | 'DETAIL'>('ALL');
  const [newDefault, setNewDefault] = useState(true);

  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<'ALL' | 'CREATE' | 'EDIT' | 'DETAIL'>('ALL');
  const [editDefault, setEditDefault] = useState(false);
  const [sections, setSections] = useState<PageLayoutSectionDto[]>([]);
  const [relatedSections, setRelatedSections] = useState<Array<{ title: string; objectApiName: string }>>([]);
  const [highlightsFields, setHighlightsFields] = useState<string[]>([]);
  const [quickActions, setQuickActions] = useState<PageQuickActionKey[]>(['EDIT', 'SUBMIT_APPROVAL', 'ARCHIVE']);
  const [profileAssign, setProfileAssign] = useState<Record<string, boolean>>({});
  const [previewMode, setPreviewMode] = useState(false);
  const [dragFieldApiName, setDragFieldApiName] = useState<string | null>(null);

  const loadBase = useCallback(async () => {
    try {
      const [objs, profs] = await Promise.all([api.listCustomObjects(tenantId), api.listProfiles(tenantId)]);
      const activeObjs = objs.filter((o) => o.status !== 'ARCHIVED');
      setObjects(activeObjs);
      setProfiles(profs);
      if (activeObjs[0] && !selectedObjId) {
        setSelectedObjId(activeObjs[0].id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load objects.', 'error');
    }
  }, [api, tenantId, selectedObjId, onMessage]);

  const loadObjectLayouts = useCallback(async () => {
    if (!selectedObjId) return;
    try {
      const [fList, lList] = await Promise.all([
        api.listCustomFields(tenantId, selectedObjId),
        api.listPageLayouts(tenantId, selectedObjId)
      ]);
      setFields(fList.filter((f) => f.status !== 'ARCHIVED'));
      setLayouts(lList);
      if (lList[0] && !lList.some((l) => l.id === selectedLayoutId)) {
        setSelectedLayoutId(lList[0].id);
      } else if (lList.length === 0) {
        setSelectedLayoutId('');
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load page layouts.', 'error');
    }
  }, [api, tenantId, selectedObjId, selectedLayoutId, onMessage]);

  const selectedLayout = layouts.find((l) => l.id === selectedLayoutId) ?? null;

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    void loadObjectLayouts();
  }, [loadObjectLayouts]);

  useEffect(() => {
    if (!selectedLayout) {
      setVersions([]);
      return;
    }
    setEditName(selectedLayout.name);
    setEditType(selectedLayout.layout_type);
    setEditDefault(selectedLayout.is_default);
    setSections(selectedLayout.sections_json ?? []);
    setRelatedSections(selectedLayout.related_sections_json ?? []);
    setHighlightsFields(selectedLayout.highlights_fields_json ?? []);
    setQuickActions(selectedLayout.quick_actions_json ?? ['EDIT', 'SUBMIT_APPROVAL', 'ARCHIVE']);
    setProfileAssign(selectedLayout.profile_assignments_json ?? {});
    void api
      .listLayoutVersions(tenantId, selectedLayout.id)
      .then(setVersions)
      .catch(() => setVersions([]));
  }, [api, tenantId, selectedLayout]);

  async function handleCreateLayout(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObjId) return;
    try {
      const initialSection: PageLayoutSectionDto = {
        id: `sec_${Date.now()}`,
        title: 'Primary Details',
        columns: 2,
        fields: fields.slice(0, 4).map((f) => ({ fieldApiName: f.api_name }))
      };
      const created = await api.createPageLayout(tenantId, selectedObjId, {
        name: newName.trim(),
        layoutType: newType,
        isDefault: newDefault,
        sections: [initialSection]
      });
      onMessage(`Created layout "${created.name}".`, 'success');
      setNewName('');
      setSelectedLayoutId(created.id);
      await loadObjectLayouts();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create layout.', 'error');
    }
  }

  function addSection() {
    setSections((prev) => [
      ...prev,
      { id: `sec_${Date.now()}`, title: `Section ${prev.length + 1}`, columns: 2, fields: [] }
    ]);
  }

  function addFieldToSection(sectionIdx: number, fieldApiName: string) {
    setSections((prev) =>
      prev.map((sec, idx) => {
        if (idx !== sectionIdx) return sec;
        if (sec.fields.some((f) => f.fieldApiName === fieldApiName)) return sec;
        return { ...sec, fields: [...sec.fields, { fieldApiName }] };
      })
    );
  }

  function moveField(sectionIdx: number, fieldIdx: number, delta: -1 | 1) {
    setSections((prev) =>
      prev.map((sec, idx) => {
        if (idx !== sectionIdx) return sec;
        const target = fieldIdx + delta;
        if (target < 0 || target >= sec.fields.length) return sec;
        const copy = [...sec.fields];
        const [item] = copy.splice(fieldIdx, 1);
        copy.splice(target, 0, item!);
        return { ...sec, fields: copy };
      })
    );
  }

  async function handleSaveLayout() {
    if (!selectedLayout) return;
    try {
      await api.updatePageLayout(tenantId, selectedLayout.id, {
        name: editName.trim(),
        layoutType: editType,
        isDefault: editDefault,
        sections,
        relatedSections,
        highlightsFields,
        quickActions,
        profileAssignments: profileAssign
      });
      onMessage('Layout draft saved.', 'success');
      await loadObjectLayouts();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save layout.', 'error');
    }
  }

  async function handlePublishLayout() {
    if (!selectedLayout) return;
    try {
      await handleSaveLayout();
      await api.publishPageLayout(tenantId, selectedLayout.id);
      onMessage(`Published layout "${editName}" (snapshot recorded).`, 'success');
      await loadObjectLayouts();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Publish layout failed.', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <p className="eyebrow">M07 PAGE LAYOUT DESIGNER</p>
        <h2>Drag-and-Drop Page Layouts</h2>
        <p className="rdms-muted">
          Configure sections, 1/2 columns, related record sections, and profile assignments. Field-Level Security
          always takes precedence over layout flags on the server.
        </p>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          <label>
            Target Object
            <select value={selectedObjId} onChange={(e) => setSelectedObjId(e.target.value)}>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.singular_label} ({o.api_name})
                </option>
              ))}
            </select>
          </label>
          <label>
            Select Layout
            <select value={selectedLayoutId} onChange={(e) => setSelectedLayoutId(e.target.value)}>
              <option value="">Select layout…</option>
              {layouts.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} [{l.layout_type} · {l.status} · v{l.published_version}]
                </option>
              ))}
            </select>
          </label>
        </div>

        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>+ Create New Page Layout</summary>
          <form onSubmit={handleCreateLayout} className="form-grid" style={{ marginTop: 12 }}>
            <label>
              Layout Name
              <input
                required
                placeholder="Service Request Standard Layout"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label>
              Mode
              <select value={newType} onChange={(e) => setNewType(e.target.value as typeof newType)}>
                <option value="ALL">ALL (Create / Edit / Detail)</option>
                <option value="CREATE">CREATE</option>
                <option value="EDIT">EDIT</option>
                <option value="DETAIL">DETAIL</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={newDefault}
                onChange={(e) => setNewDefault(e.target.checked)}
              />
              Default Layout
            </label>
            <div className="actions">
              <button type="submit" className="primary">
                Create Layout Draft
              </button>
            </div>
          </form>
        </details>
      </section>

      {selectedLayout && (
        <section className="panel">
          <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h3>
              Editing: {selectedLayout.name} (<code>{selectedLayout.status}</code> · v{selectedLayout.published_version})
            </h3>
            <div className="actions">
              <button type="button" onClick={() => setPreviewMode(!previewMode)}>
                {previewMode ? 'Back to Designer' : 'Live Layout Preview'}
              </button>
              <button type="button" onClick={handleSaveLayout}>
                Save Draft
              </button>
              <button type="button" className="primary" onClick={handlePublishLayout}>
                Publish Layout
              </button>
            </div>
          </div>

          <div className="form-grid" style={{ marginBottom: 14 }}>
            <label>
              Layout Name
              <input value={editName} onChange={(e) => setEditName(e.target.value)} />
            </label>
            <label>
              Mode
              <select value={editType} onChange={(e) => setEditType(e.target.value as typeof editType)}>
                <option value="ALL">ALL</option>
                <option value="CREATE">CREATE</option>
                <option value="EDIT">EDIT</option>
                <option value="DETAIL">DETAIL</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={editDefault}
                onChange={(e) => setEditDefault(e.target.checked)}
              />
              Default Layout
            </label>
          </div>

          {previewMode ? (
            <div className="panel" style={{ border: '1px dashed var(--accent, #2563eb)' }}>
              <p className="eyebrow">INTERACTIVE LAYOUT PREVIEW ({editType})</p>
              {sections.map((sec) => (
                <div key={sec.id} style={{ marginBottom: 16 }}>
                  <h4>{sec.title}</h4>
                  <div
                    style={{
                      display: 'grid',
                      gap: 12,
                      gridTemplateColumns: sec.columns === 2 ? 'repeat(2, minmax(0, 1fr))' : '1fr'
                    }}
                  >
                    {sec.fields.map((item) => {
                      const def = fields.find((f) => f.api_name === item.fieldApiName);
                      return (
                        <label key={item.fieldApiName}>
                          {def?.label ?? item.fieldApiName}{' '}
                          {item.requiredUi || def?.required ? '*' : ''}{' '}
                          {(item.readOnlyUi || def?.read_only) ? '(Read-Only UI)' : ''}
                          <input disabled placeholder={def?.field_type ?? 'FIELD'} />
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 16, gridTemplateColumns: '260px minmax(0, 1fr)' }}>
              <aside className="panel">
                <h4>Field Palette (Drag onto Section)</h4>
                <div style={{ display: 'grid', gap: 6 }}>
                  {fields.map((f) => (
                    <div
                      key={f.id}
                      draggable
                      onDragStart={() => setDragFieldApiName(f.api_name)}
                      style={{
                        padding: '8px 10px',
                        border: '1px solid rgba(148,163,184,0.35)',
                        borderRadius: 6,
                        cursor: 'grab'
                      }}
                    >
                      <strong>{f.label}</strong>
                      <div className="rdms-muted" style={{ fontSize: 12 }}>
                        <code>{f.api_name}</code> · {f.field_type}
                      </div>
                      {sections.length > 0 && (
                        <button
                          type="button"
                          style={{ marginTop: 4 }}
                          onClick={() => addFieldToSection(0, f.api_name)}
                        >
                          + Add to Section 1
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </aside>

              <div style={{ display: 'grid', gap: 12 }}>
                <div className="actions">
                  <button type="button" onClick={addSection}>
                    + Add Section
                  </button>
                </div>
                {sections.map((sec, sIdx) => (
                  <div
                    key={sec.id}
                    className="panel"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragFieldApiName) {
                        addFieldToSection(sIdx, dragFieldApiName);
                        setDragFieldApiName(null);
                      }
                    }}
                  >
                    <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                      <input
                        aria-label="Section title"
                        value={sec.title}
                        onChange={(e) =>
                          setSections((prev) =>
                            prev.map((s, idx) => (idx === sIdx ? { ...s, title: e.target.value } : s))
                          )
                        }
                      />
                      <div className="actions">
                        <select
                          aria-label="Section columns"
                          value={sec.columns}
                          onChange={(e) =>
                            setSections((prev) =>
                              prev.map((s, idx) =>
                                idx === sIdx ? { ...s, columns: Number(e.target.value) === 1 ? 1 : 2 } : s
                              )
                            )
                          }
                        >
                          <option value={1}>1 Column</option>
                          <option value={2}>2 Columns</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => setSections((prev) => prev.filter((_, idx) => idx !== sIdx))}
                        >
                          Remove Section
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gap: 8,
                        gridTemplateColumns: sec.columns === 2 ? 'repeat(2, minmax(0, 1fr))' : '1fr'
                      }}
                    >
                      {sec.fields.map((item, fIdx) => {
                        const def = fields.find((f) => f.api_name === item.fieldApiName);
                        return (
                          <div
                            key={item.fieldApiName}
                            style={{
                              padding: 8,
                              border: '1px solid rgba(148,163,184,0.35)',
                              borderRadius: 6
                            }}
                          >
                            <strong>{def?.label ?? item.fieldApiName}</strong> (<code>{item.fieldApiName}</code>)
                            <div className="actions" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="checkbox"
                                  style={{ width: 'auto' }}
                                  checked={Boolean(item.requiredUi)}
                                  onChange={(e) =>
                                    setSections((prev) =>
                                      prev.map((s, idx) =>
                                        idx === sIdx
                                          ? {
                                              ...s,
                                              fields: s.fields.map((fl, fi) =>
                                                fi === fIdx ? { ...fl, requiredUi: e.target.checked } : fl
                                              )
                                            }
                                          : s
                                      )
                                    )
                                  }
                                />
                                Req UI
                              </label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="checkbox"
                                  style={{ width: 'auto' }}
                                  checked={Boolean(item.readOnlyUi)}
                                  onChange={(e) =>
                                    setSections((prev) =>
                                      prev.map((s, idx) =>
                                        idx === sIdx
                                          ? {
                                              ...s,
                                              fields: s.fields.map((fl, fi) =>
                                                fi === fIdx ? { ...fl, readOnlyUi: e.target.checked } : fl
                                              )
                                            }
                                          : s
                                      )
                                    )
                                  }
                                />
                                ReadOnly UI
                              </label>
                              <button type="button" onClick={() => moveField(sIdx, fIdx, -1)}>
                                ▲
                              </button>
                              <button type="button" onClick={() => moveField(sIdx, fIdx, 1)}>
                                ▼
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSections((prev) =>
                                    prev.map((s, idx) =>
                                      idx === sIdx ? { ...s, fields: s.fields.filter((_, fi) => fi !== fIdx) } : s
                                    )
                                  )
                                }
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      {sec.fields.length === 0 && (
                        <p className="rdms-muted">Drop fields here or click "+ Add to Section 1".</p>
                      )}
                    </div>
                  </div>
                ))}

                <div className="panel">
                  <h4>M09 Highlights Panel Fields (up to 6) & Quick Actions</h4>
                  <div className="actions" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
                    {fields.map((f) => (
                      <label key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={highlightsFields.includes(f.api_name)}
                          onChange={(e) =>
                            setHighlightsFields((prev) =>
                              e.target.checked
                                ? prev.length < 6
                                  ? [...prev, f.api_name]
                                  : prev
                                : prev.filter((x) => x !== f.api_name)
                            )
                          }
                        />
                        {f.label}
                      </label>
                    ))}
                  </div>
                  <div className="actions" style={{ flexWrap: 'wrap' }}>
                    {(['EDIT', 'CLONE', 'SUBMIT_APPROVAL', 'RUN_WORKFLOW', 'ARCHIVE'] as PageQuickActionKey[]).map(
                      (qa) => (
                        <label key={qa} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={quickActions.includes(qa)}
                            onChange={(e) =>
                              setQuickActions((prev) =>
                                e.target.checked ? [...prev, qa] : prev.filter((x) => x !== qa)
                              )
                            }
                          />
                          {qa}
                        </label>
                      )
                    )}
                  </div>
                </div>

                <div className="panel">
                  <h4>Profile Assignments</h4>
                  <div className="actions" style={{ flexWrap: 'wrap' }}>
                    {profiles.map((p) => (
                      <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={Boolean(profileAssign[p.id])}
                          onChange={(e) =>
                            setProfileAssign((prev) => ({ ...prev, [p.id]: e.target.checked }))
                          }
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                </div>

                {versions.length > 0 && (
                  <div className="panel">
                    <h4>Layout Version History ({versions.length})</h4>
                    <ul>
                      {versions.map((v) => (
                        <li key={v.id}>
                          v{v.version_number} · published {v.published_at}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
