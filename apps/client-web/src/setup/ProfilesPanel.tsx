import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { ProfileDetailDto, ProfileDto } from '@sv/shared-types';
import { RecordList, type ListRecord } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

const MODULE_OPTIONS = ['core', 'admin', 'sales', 'purchase', 'inventory', 'accounting', 'reports', 'pos'];

export function ProfilesPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [catalog, setCatalog] = useState<Array<{ code: string; object_name: string; action: string; description: string }>>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<ProfileDetailDto | null>(null);

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');

  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editModules, setEditModules] = useState<string[]>([]);
  const [permState, setPermState] = useState<Record<string, boolean>>({});
  const [cloneCode, setCloneCode] = useState('');
  const [cloneName, setCloneName] = useState('');

  const [flsObject, setFlsObject] = useState('customer');
  const [flsField, setFlsField] = useState('credit_limit');
  const [flsRead, setFlsRead] = useState(true);
  const [flsEdit, setFlsEdit] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const [p, cat] = await Promise.all([api.listProfiles(tenantId), api.getPermissionCatalog(tenantId)]);
      setProfiles(p);
      setCatalog(cat);
      if (p[0] && !selectedId) setSelectedId(p[0].id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load profiles.', 'error');
    }
  }, [api, tenantId, selectedId, onMessage]);

  const loadDetail = useCallback(
    async (profileId: string) => {
      if (!profileId) return;
      try {
        const d = await api.getProfile(tenantId, profileId);
        setDetail(d);
        setEditName(d.name);
        setEditDesc(d.description);
        setEditModules(d.allowed_modules);
        const map: Record<string, boolean> = {};
        for (const p of d.permissions) {
          map[p.permission_code] = p.allowed;
        }
        setPermState(map);
      } catch (err: unknown) {
        onMessage(err instanceof Error ? err.message : 'Unable to load profile details.', 'error');
      }
    },
    [api, tenantId, onMessage]
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const records: ListRecord[] = profiles.map((p) => ({
    id: p.id,
    name: `${p.name} (${p.code})`,
    status: 'PROFILE'
  }));

  return (
    <div className="setup-split">
      <div style={{ display: 'grid', gap: 14 }}>
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Create Profile</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                try {
                  const created = await api.createProfile(tenantId, { code: newCode, name: newName, description: newDesc });
                  setNewCode('');
                  setNewName('');
                  setNewDesc('');
                  setSelectedId(created.id);
                  onMessage('Profile created.', 'success');
                  await loadList();
                } catch (err: unknown) {
                  onMessage(err instanceof Error ? err.message : 'Create profile failed.', 'error');
                }
              })();
            }}
            style={{ display: 'grid', gap: 8 }}
          >
            <label>
              Profile Code
              <input required value={newCode} onChange={(e) => setNewCode(e.target.value.toUpperCase())} placeholder="BRANCH_CASHIER" />
            </label>
            <label>
              Name
              <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Branch Cashier" />
            </label>
            <label>
              Description
              <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
            </label>
            <button type="submit" className="primary">
              Create Profile
            </button>
          </form>
        </div>

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Profiles ({profiles.length})</h3>
          <RecordList records={records} objectApiName="profile" onOpen={(rec) => setSelectedId(rec.id)} />
        </div>
      </div>

      <div className="panel">
        {!detail ? (
          <p className="rdms-muted">Select a profile to configure object, module, and field-level security.</p>
        ) : (
          <div style={{ display: 'grid', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 style={{ margin: 0 }}>
                  {detail.name} <code>{detail.code}</code>
                </h3>
                <span className="rdms-muted">{detail.assignedUsers.length} assigned user(s)</span>
              </div>
              <button
                type="button"
                disabled={detail.is_system}
                onClick={() =>
                  void (async () => {
                    try {
                      await api.deleteProfile(tenantId, detail.id);
                      setSelectedId('');
                      setDetail(null);
                      onMessage('Profile deleted.', 'success');
                      await loadList();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Delete blocked.', 'error');
                    }
                  })()
                }
              >
                {detail.is_system ? 'System Profile Protected' : 'Delete Profile'}
              </button>
            </div>

            <div className="rdms-grid-2">
              <div style={{ display: 'grid', gap: 8 }}>
                <label>
                  Profile Name
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} />
                </label>
                <label>
                  Description
                  <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
                </label>
                <div>
                  <strong style={{ fontSize: 12 }}>Module Visibility</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                    {MODULE_OPTIONS.map((mod) => (
                      <label key={mod} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, margin: 0 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={editModules.includes(mod)}
                          onChange={(e) =>
                            setEditModules((m) => (e.target.checked ? [...m, mod] : m.filter((x) => x !== mod)))
                          }
                        />
                        {mod}
                      </label>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.updateProfile(tenantId, detail.id, {
                          name: editName,
                          description: editDesc,
                          allowedModules: editModules
                        });
                        onMessage('Profile updated.', 'success');
                        await loadList();
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Update failed.', 'error');
                      }
                    })()
                  }
                >
                  Save Metadata & Modules
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    try {
                      const cloned = await api.cloneProfile(tenantId, detail.id, {
                        code: cloneCode,
                        name: cloneName
                      });
                      setCloneCode('');
                      setCloneName('');
                      setSelectedId(cloned.id);
                      onMessage('Profile cloned with all object & field permissions.', 'success');
                      await loadList();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Clone failed.', 'error');
                    }
                  })();
                }}
                style={{ display: 'grid', gap: 8 }}
              >
                <h4 style={{ margin: 0 }}>Clone Profile</h4>
                <label>
                  New Profile Code
                  <input required value={cloneCode} onChange={(e) => setCloneCode(e.target.value.toUpperCase())} placeholder={`${detail.code}_COPY`} />
                </label>
                <label>
                  New Profile Name
                  <input required value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder={`${detail.name} Copy`} />
                </label>
                <button type="submit">Clone Profile</button>
              </form>
            </div>

            <div>
              <h4>Object & System Permission Matrix (Bounded by Delegation & License Caps)</h4>
              <table>
                <thead>
                  <tr>
                    <th>Object</th>
                    <th>Permission</th>
                    <th>Action</th>
                    <th>Description</th>
                    <th>Allow</th>
                  </tr>
                </thead>
                <tbody>
                  {catalog.map((item) => (
                    <tr key={item.code}>
                      <td>{item.object_name}</td>
                      <td>
                        <code>{item.code}</code>
                      </td>
                      <td>{item.action}</td>
                      <td>{item.description}</td>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={Boolean(permState[item.code])}
                          onChange={(e) => setPermState((s) => ({ ...s, [item.code]: e.target.checked }))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.setProfilePermissions(
                          tenantId,
                          detail.id,
                          catalog.map((c) => ({ code: c.code, allowed: Boolean(permState[c.code]) }))
                        );
                        onMessage('Profile permission matrix saved.', 'success');
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Unable to save permissions.', 'error');
                      }
                    })()
                  }
                >
                  Save Object & System Matrix
                </button>
              </div>
            </div>

            <div>
              <h4>Field-Level Security Matrix</h4>
              <table>
                <thead>
                  <tr>
                    <th>Object</th>
                    <th>Field</th>
                    <th>Can Read</th>
                    <th>Can Edit</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.fieldPermissions.map((fp) => (
                    <tr key={`${fp.object_name}.${fp.field_name}`}>
                      <td>{fp.object_name}</td>
                      <td>{fp.field_name}</td>
                      <td>{fp.can_read ? 'Yes' : 'No'}</td>
                      <td>{fp.can_edit ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto auto auto', gap: 8, marginTop: 10, alignItems: 'end' }}>
                <label>
                  Object
                  <input value={flsObject} onChange={(e) => setFlsObject(e.target.value)} />
                </label>
                <label>
                  Field
                  <input value={flsField} onChange={(e) => setFlsField(e.target.value)} />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={flsRead} onChange={(e) => setFlsRead(e.target.checked)} />
                  Read
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={flsEdit} onChange={(e) => setFlsEdit(e.target.checked)} />
                  Edit
                </label>
                <button
                  type="button"
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.setFieldPermissions(tenantId, detail.id, [
                          { objectName: flsObject, fieldName: flsField, canRead: flsRead, canEdit: flsEdit }
                        ]);
                        onMessage('Field-level security rule saved.', 'success');
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Field rule failed.', 'error');
                      }
                    })()
                  }
                >
                  Upsert FLS Rule
                </button>
              </div>
            </div>

            <div>
              <h4>Assigned Users ({detail.assignedUsers.length})</h4>
              {detail.assignedUsers.length === 0 ? (
                <p className="rdms-muted">No users currently assigned to this profile.</p>
              ) : (
                detail.assignedUsers.map((u) => (
                  <span key={u.user_id} className="setup-tag">
                    {u.display_name || u.email} ({u.email})
                  </span>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
