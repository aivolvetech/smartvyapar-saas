import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  CustomFieldDto,
  CustomFieldType,
  CustomObjectDto,
  CustomObjectPermissionDto,
  CustomObjectVersionDto,
  CustomTabDto,
  ProfileDto,
  TabIconKey
} from '@sv/shared-types';
import { RecordList, type ListRecord } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

const FIELD_TYPES: CustomFieldType[] = [
  'TEXT',
  'LONG_TEXT',
  'INTEGER',
  'DECIMAL',
  'CURRENCY',
  'PERCENTAGE',
  'CHECKBOX',
  'DATE',
  'DATETIME',
  'EMAIL',
  'PHONE',
  'URL',
  'PICKLIST',
  'MULTI_PICKLIST',
  'LOOKUP',
  'AUTO_NUMBER'
];

const ICON_KEYS: TabIconKey[] = [
  'layers',
  'briefcase',
  'clipboard',
  'box',
  'file',
  'wrench',
  'users',
  'shield',
  'tag',
  'truck'
];

export function ObjectManagerPanel({
  tenantId,
  api,
  onMessage,
  onTabsUpdated
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onTabsUpdated?: () => void;
}) {
  const [objects, setObjects] = useState<CustomObjectDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [subTab, setSubTab] = useState<'details' | 'fields' | 'permissions' | 'tab' | 'versions'>('details');

  const [fields, setFields] = useState<CustomFieldDto[]>([]);
  const [objPerms, setObjPerms] = useState<Record<string, { canRead: boolean; canCreate: boolean; canUpdate: boolean; canDelete: boolean }>>({});
  const [versions, setVersions] = useState<CustomObjectVersionDto[]>([]);
  const [tabs, setTabs] = useState<CustomTabDto[]>([]);

  // New Object form
  const [apiName, setApiName] = useState('');
  const [singularLabel, setSingularLabel] = useState('');
  const [pluralLabel, setPluralLabel] = useState('');
  const [description, setDescription] = useState('');
  const [recordNameLabel, setRecordNameLabel] = useState('Record Name');
  const [recordNameType, setRecordNameType] = useState<'TEXT' | 'AUTO_NUMBER'>('TEXT');
  const [autoNumberFormat, setAutoNumberFormat] = useState('REC-{0000}');

  // Edit Selected Object form
  const [editApiName, setEditApiName] = useState('');
  const [editSingular, setEditSingular] = useState('');
  const [editPlural, setEditPlural] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editHelp, setEditHelp] = useState('');
  const [editActive, setEditActive] = useState(true);

  // New Field form
  const [fieldApiName, setFieldApiName] = useState('');
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldType, setFieldType] = useState<CustomFieldType>('TEXT');
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldUnique, setFieldUnique] = useState(false);
  const [fieldReadOnly, setFieldReadOnly] = useState(false);
  const [fieldPicklist, setFieldPicklist] = useState('');
  const [fieldLookupId, setFieldLookupId] = useState('');
  const [fieldAutoFmt, setFieldAutoFmt] = useState('NUM-{0000}');
  const [fieldHelp, setFieldHelp] = useState('');

  // Tab configuration
  const [tabLabel, setTabLabel] = useState('');
  const [tabIcon, setTabIcon] = useState<TabIconKey>('layers');
  const [tabOrder, setTabOrder] = useState(100);
  const [tabProfiles, setTabProfiles] = useState<string[]>([]);
  const [tabActive, setTabActive] = useState(true);

  const loadObjects = useCallback(async () => {
    try {
      const [objs, profs, tabList] = await Promise.all([
        api.listCustomObjects(tenantId),
        api.listProfiles(tenantId),
        api.listCustomTabs(tenantId).catch(() => [])
      ]);
      setObjects(objs);
      setProfiles(profs);
      setTabs(tabList);
      if (objs[0] && !objs.some((o) => o.id === selectedId)) {
        setSelectedId(objs[0].id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load objects.', 'error');
    }
  }, [api, tenantId, selectedId, onMessage]);

  const selectedObj = objects.find((o) => o.id === selectedId) ?? null;

  const loadSelectedDetails = useCallback(async () => {
    if (!selectedObj) return;
    setEditApiName(selectedObj.api_name);
    setEditSingular(selectedObj.singular_label);
    setEditPlural(selectedObj.plural_label);
    setEditDesc(selectedObj.description);
    setEditHelp(selectedObj.help_text);
    setEditActive(selectedObj.active);

    const existingTab = tabs.find((t) => t.object_id === selectedObj.id);
    setTabLabel(existingTab?.label ?? selectedObj.plural_label);
    setTabIcon(existingTab?.icon_key ?? 'layers');
    setTabOrder(existingTab?.sort_order ?? 100);
    setTabProfiles(existingTab?.allowed_profile_ids ?? []);
    setTabActive(existingTab?.active ?? true);

    try {
      const [fList, pList, vList] = await Promise.all([
        api.listCustomFields(tenantId, selectedObj.id),
        api.listObjectPermissions(tenantId, selectedObj.id),
        api.listObjectVersions(tenantId, selectedObj.id)
      ]);
      setFields(fList);
      setVersions(vList);
      const permMap: Record<string, { canRead: boolean; canCreate: boolean; canUpdate: boolean; canDelete: boolean }> = {};
      for (const p of profiles) {
        const found = pList.find((row: CustomObjectPermissionDto) => row.profile_id === p.id);
        permMap[p.id] = found
          ? {
              canRead: found.can_read,
              canCreate: found.can_create,
              canUpdate: found.can_update,
              canDelete: found.can_delete
            }
          : { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
      }
      setObjPerms(permMap);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load object metadata details.', 'error');
    }
  }, [api, tenantId, selectedObj, profiles, tabs, onMessage]);

  useEffect(() => {
    void loadObjects();
  }, [loadObjects]);

  useEffect(() => {
    void loadSelectedDetails();
  }, [loadSelectedDetails]);

  async function handleSyncStandard() {
    try {
      await api.syncStandardObjects(tenantId);
      await api.seedStandardMasterObjects(tenantId);
      onMessage('Standard RDMS & Master Data objects registered in Object Manager.', 'success');
      await loadObjects();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Sync failed.', 'error');
    }
  }

  async function handleCreateObject(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createCustomObject(tenantId, {
        apiName: apiName.trim(),
        singularLabel: singularLabel.trim(),
        pluralLabel: pluralLabel.trim(),
        description: description.trim() || undefined,
        recordNameLabel: recordNameLabel.trim() || undefined,
        recordNameType,
        autoNumberFormat: recordNameType === 'AUTO_NUMBER' ? autoNumberFormat.trim() : undefined
      });
      onMessage(`Custom object ${created.singular_label} created (${created.api_name}).`, 'success');
      setApiName('');
      setSingularLabel('');
      setPluralLabel('');
      setDescription('');
      setSelectedId(created.id);
      await loadObjects();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create custom object.', 'error');
    }
  }

  async function handleUpdateObject(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObj) return;
    try {
      await api.updateCustomObject(tenantId, selectedObj.id, {
        ...(selectedObj.status === 'DRAFT' ? { apiName: editApiName.trim() } : {}),
        singularLabel: editSingular.trim(),
        pluralLabel: editPlural.trim(),
        description: editDesc.trim(),
        helpText: editHelp.trim(),
        active: editActive
      });
      onMessage('Object metadata saved.', 'success');
      await loadObjects();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  }

  async function handlePublishObject() {
    if (!selectedObj) return;
    try {
      await api.publishCustomObject(tenantId, selectedObj.id);
      onMessage(`Published ${selectedObj.singular_label} (immutable snapshot recorded).`, 'success');
      await loadObjects();
      onTabsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Publish failed.', 'error');
    }
  }

  async function handleArchiveObject() {
    if (!selectedObj) return;
    try {
      await api.archiveCustomObject(tenantId, selectedObj.id);
      onMessage(`Archived ${selectedObj.singular_label} and released custom_objects quota.`, 'success');
      await loadObjects();
      onTabsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Archive failed.', 'error');
    }
  }

  async function handleCreateField(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObj) return;
    try {
      const picklistValues =
        fieldType === 'PICKLIST' || fieldType === 'MULTI_PICKLIST'
          ? fieldPicklist
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      await api.createCustomField(tenantId, selectedObj.id, {
        apiName: fieldApiName.trim(),
        label: fieldLabel.trim(),
        fieldType,
        required: fieldRequired,
        uniqueEnforced: fieldUnique,
        readOnly: fieldReadOnly,
        picklistValues,
        lookupObjectId: fieldType === 'LOOKUP' ? fieldLookupId || null : undefined,
        autoNumberFormat: fieldType === 'AUTO_NUMBER' ? fieldAutoFmt.trim() : undefined,
        helpText: fieldHelp.trim() || undefined,
        sortOrder: (fields.length + 1) * 10
      });
      onMessage(`Field ${fieldLabel} created.`, 'success');
      setFieldApiName('');
      setFieldLabel('');
      setFieldPicklist('');
      setFieldHelp('');
      setFieldRequired(false);
      setFieldUnique(false);
      setFieldReadOnly(false);
      await loadSelectedDetails();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create field.', 'error');
    }
  }

  async function handleArchiveField(fieldId: string) {
    try {
      await api.archiveCustomField(tenantId, fieldId);
      onMessage('Field archived and custom_fields quota released.', 'success');
      await loadSelectedDetails();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to archive field.', 'error');
    }
  }

  async function handleSavePermissions() {
    if (!selectedObj) return;
    try {
      const payload = Object.entries(objPerms).map(([profileId, p]) => ({
        profileId,
        ...p
      }));
      await api.setObjectPermissions(tenantId, selectedObj.id, payload);
      onMessage('Object CRUD permissions saved.', 'success');
      await loadSelectedDetails();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save object permissions.', 'error');
    }
  }

  async function handleSaveTab(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObj) return;
    try {
      await api.upsertCustomTab(tenantId, selectedObj.id, {
        label: tabLabel.trim(),
        iconKey: tabIcon,
        sortOrder: Number(tabOrder) || 100,
        allowedProfileIds: tabProfiles,
        active: tabActive
      });
      onMessage('Workspace navigation tab saved.', 'success');
      await loadObjects();
      onTabsUpdated?.();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to save navigation tab.', 'error');
    }
  }

  const listRecords: ListRecord[] = objects.map((o) => ({
    id: o.id,
    name: `${o.singular_label} (${o.api_name})${o.is_standard ? ' [Standard]' : ''}`,
    status: `${o.status}${o.active ? '' : ' (INACTIVE)'}`
  }));

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <div className="actions" style={{ justifyContent: 'space-between' }}>
          <div>
            <p className="eyebrow">M07 OBJECT MANAGER</p>
            <h2>Business Objects &amp; Custom Fields</h2>
            <p className="rdms-muted">
              Metadata-driven objects stored securely via JSONB + relational constraints (zero dynamic SQL/DDL).
            </p>
          </div>
          <button type="button" onClick={handleSyncStandard}>
            Sync Standard Objects
          </button>
        </div>

        <details style={{ marginBottom: 14 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>+ Create New Custom Object</summary>
          <form onSubmit={handleCreateObject} className="form-grid" style={{ marginTop: 12 }}>
            <label>
              API Name (snake_case)
              <input
                required
                placeholder="service_request"
                value={apiName}
                onChange={(e) => setApiName(e.target.value)}
              />
            </label>
            <label>
              Singular Label
              <input
                required
                placeholder="Service Request"
                value={singularLabel}
                onChange={(e) => setSingularLabel(e.target.value)}
              />
            </label>
            <label>
              Plural Label
              <input
                required
                placeholder="Service Requests"
                value={pluralLabel}
                onChange={(e) => setPluralLabel(e.target.value)}
              />
            </label>
            <label>
              Record Name Label
              <input value={recordNameLabel} onChange={(e) => setRecordNameLabel(e.target.value)} />
            </label>
            <label>
              Record Name Type
              <select
                value={recordNameType}
                onChange={(e) => setRecordNameType(e.target.value as 'TEXT' | 'AUTO_NUMBER')}
              >
                <option value="TEXT">Text</option>
                <option value="AUTO_NUMBER">Auto Number</option>
              </select>
            </label>
            {recordNameType === 'AUTO_NUMBER' && (
              <label>
                Auto-Number Format
                <input value={autoNumberFormat} onChange={(e) => setAutoNumberFormat(e.target.value)} />
              </label>
            )}
            <label>
              Description
              <input value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <div className="actions">
              <button type="submit" className="primary">
                Create Custom Object
              </button>
            </div>
          </form>
        </details>

        <RecordList records={listRecords} objectApiName="custom_object" onOpen={(rec) => setSelectedId(rec.id)} />
      </section>

      {selectedObj && (
        <section className="panel">
          <div className="actions" style={{ justifyContent: 'space-between' }}>
            <div>
              <p className="eyebrow">SELECTED OBJECT · v{selectedObj.published_version}</p>
              <h2>
                {selectedObj.singular_label} (<code>{selectedObj.api_name}</code>)
              </h2>
            </div>
            <div className="actions">
              <button type="button" className="primary" onClick={handlePublishObject}>
                Publish Object &amp; Fields
              </button>
              {!selectedObj.is_standard && selectedObj.status !== 'ARCHIVED' && (
                <button type="button" onClick={handleArchiveObject}>
                  Archive Object
                </button>
              )}
            </div>
          </div>

          <div className="actions" style={{ marginBottom: 12 }}>
            {(
              [
                ['details', 'Details'],
                ['fields', `Fields (${fields.length})`],
                ['permissions', 'Object Permissions'],
                ['tab', 'Navigation Tab'],
                ['versions', `Versions (${versions.length})`]
              ] as const
            ).map(([k, label]) => (
              <button
                type="button"
                key={k}
                className={subTab === k ? 'primary' : ''}
                onClick={() => setSubTab(k)}
              >
                {label}
              </button>
            ))}
          </div>

          {subTab === 'details' && (
            <form onSubmit={handleUpdateObject} className="form-grid">
              <label>
                API Name {selectedObj.status !== 'DRAFT' ? '(Locked after publish)' : ''}
                <input
                  value={editApiName}
                  disabled={selectedObj.status !== 'DRAFT' || selectedObj.is_standard}
                  onChange={(e) => setEditApiName(e.target.value)}
                />
              </label>
              <label>
                Singular Label
                <input required value={editSingular} onChange={(e) => setEditSingular(e.target.value)} />
              </label>
              <label>
                Plural Label
                <input required value={editPlural} onChange={(e) => setEditPlural(e.target.value)} />
              </label>
              <label>
                Description
                <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
              </label>
              <label>
                Help Text
                <input value={editHelp} onChange={(e) => setEditHelp(e.target.value)} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={editActive}
                  onChange={(e) => setEditActive(e.target.checked)}
                />
                Active
              </label>
              <div className="actions">
                <button type="submit" className="primary">
                  Save Object Details
                </button>
              </div>
            </form>
          )}

          {subTab === 'fields' && (
            <div>
              <details style={{ marginBottom: 14 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>+ Add Custom Field</summary>
                <form onSubmit={handleCreateField} className="form-grid" style={{ marginTop: 12 }}>
                  <label>
                    API Name
                    <input
                      required
                      placeholder="estimated_amount"
                      value={fieldApiName}
                      onChange={(e) => setFieldApiName(e.target.value)}
                    />
                  </label>
                  <label>
                    Label
                    <input
                      required
                      placeholder="Estimated Amount"
                      value={fieldLabel}
                      onChange={(e) => setFieldLabel(e.target.value)}
                    />
                  </label>
                  <label>
                    Field Type
                    <select value={fieldType} onChange={(e) => setFieldType(e.target.value as CustomFieldType)}>
                      {FIELD_TYPES.map((ft) => (
                        <option key={ft} value={ft}>
                          {ft}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(fieldType === 'PICKLIST' || fieldType === 'MULTI_PICKLIST') && (
                    <label>
                      Picklist Values (comma-separated)
                      <input
                        required
                        placeholder="Low, Medium, High, Critical"
                        value={fieldPicklist}
                        onChange={(e) => setFieldPicklist(e.target.value)}
                      />
                    </label>
                  )}
                  {fieldType === 'LOOKUP' && (
                    <label>
                      Lookup Target Object
                      <select required value={fieldLookupId} onChange={(e) => setFieldLookupId(e.target.value)}>
                        <option value="">Select target object…</option>
                        {objects
                          .filter((o) => o.status !== 'ARCHIVED')
                          .map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.singular_label} ({o.api_name})
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {fieldType === 'AUTO_NUMBER' && (
                    <label>
                      Auto-Number Format
                      <input value={fieldAutoFmt} onChange={(e) => setFieldAutoFmt(e.target.value)} />
                    </label>
                  )}
                  <label>
                    Help Text
                    <input value={fieldHelp} onChange={(e) => setFieldHelp(e.target.value)} />
                  </label>
                  <div className="actions">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={fieldRequired}
                        onChange={(e) => setFieldRequired(e.target.checked)}
                      />
                      Required
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={fieldUnique}
                        onChange={(e) => setFieldUnique(e.target.checked)}
                      />
                      Unique
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={fieldReadOnly}
                        onChange={(e) => setFieldReadOnly(e.target.checked)}
                      />
                      Read-only
                    </label>
                  </div>
                  <div className="actions">
                    <button type="submit" className="primary">
                      Create Field
                    </button>
                  </div>
                </form>
              </details>

              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Label</th>
                      <th>API Name</th>
                      <th>Type</th>
                      <th>Flags</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fields.map((f) => (
                      <tr key={f.id}>
                        <td>{f.label}</td>
                        <td>
                          <code>{f.api_name}</code>
                        </td>
                        <td>{f.field_type}</td>
                        <td>
                          {[
                            f.required ? 'Required' : '',
                            f.unique_enforced ? 'Unique' : '',
                            f.read_only ? 'ReadOnly' : ''
                          ]
                            .filter(Boolean)
                            .join(', ') || '—'}
                        </td>
                        <td>{f.status}</td>
                        <td>
                          {f.status !== 'ARCHIVED' && (
                            <button type="button" onClick={() => handleArchiveField(f.id)}>
                              Archive
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {subTab === 'permissions' && (
            <div>
              <p className="rdms-muted">
                Enforces object-level CRUD permissions per profile at runtime (never trusts frontend UI alone).
              </p>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Profile</th>
                      <th>Read</th>
                      <th>Create</th>
                      <th>Update</th>
                      <th>Delete</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profiles.map((p) => {
                      const row = objPerms[p.id] ?? {
                        canRead: false,
                        canCreate: false,
                        canUpdate: false,
                        canDelete: false
                      };
                      return (
                        <tr key={p.id}>
                          <td>
                            {p.name} (<code>{p.code}</code>)
                          </td>
                          {(['canRead', 'canCreate', 'canUpdate', 'canDelete'] as const).map((flag) => (
                            <td key={flag}>
                              <input
                                type="checkbox"
                                style={{ width: 'auto' }}
                                checked={row[flag]}
                                onChange={(e) =>
                                  setObjPerms((prev) => ({
                                    ...prev,
                                    [p.id]: { ...row, [flag]: e.target.checked }
                                  }))
                                }
                              />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="actions" style={{ marginTop: 12 }}>
                <button type="button" className="primary" onClick={handleSavePermissions}>
                  Save Object Permissions
                </button>
              </div>
            </div>
          )}

          {subTab === 'tab' && (
            <form onSubmit={handleSaveTab} className="form-grid">
              <label>
                Tab Label
                <input required value={tabLabel} onChange={(e) => setTabLabel(e.target.value)} />
              </label>
              <label>
                Approved Icon
                <select value={tabIcon} onChange={(e) => setTabIcon(e.target.value as TabIconKey)}>
                  {ICON_KEYS.map((icon) => (
                    <option key={icon} value={icon}>
                      {icon}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Navigation Order
                <input
                  type="number"
                  value={tabOrder}
                  onChange={(e) => setTabOrder(Number(e.target.value) || 100)}
                />
              </label>
              <div>
                <strong>Visible Profiles (leave empty for all profiles)</strong>
                <div className="actions" style={{ flexWrap: 'wrap', marginTop: 6 }}>
                  {profiles.map((p) => (
                    <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={tabProfiles.includes(p.id)}
                        onChange={(e) =>
                          setTabProfiles((prev) =>
                            e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                          )
                        }
                      />
                      {p.name}
                    </label>
                  ))}
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={tabActive}
                  onChange={(e) => setTabActive(e.target.checked)}
                />
                Show in Workspace Navigation
              </label>
              <div className="actions">
                <button type="submit" className="primary">
                  Save Navigation Tab
                </button>
              </div>
            </form>
          )}

          {subTab === 'versions' && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Published At</th>
                    <th>Published By</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version_number}</td>
                      <td>{v.published_at}</td>
                      <td>
                        <code>{v.published_by}</code>
                      </td>
                    </tr>
                  ))}
                  {versions.length === 0 && (
                    <tr>
                      <td colSpan={3}>No published snapshots yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
