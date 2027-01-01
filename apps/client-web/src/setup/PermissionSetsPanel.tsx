import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { PermissionSetDetailDto, PermissionSetDto, TenantUserDto } from '@sv/shared-types';
import { RecordList, type ListRecord } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

export function PermissionSetsPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [sets, setSets] = useState<PermissionSetDto[]>([]);
  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [catalog, setCatalog] = useState<Array<{ code: string; object_name: string; action: string; description: string }>>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<PermissionSetDetailDto | null>(null);

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [cloneCode, setCloneCode] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [permState, setPermState] = useState<Record<string, boolean>>({});
  const [assignUserId, setAssignUserId] = useState('');

  const loadBase = useCallback(async () => {
    try {
      const [s, u, c] = await Promise.all([
        api.listPermissionSets(tenantId),
        api.listTenantUsers(tenantId),
        api.getPermissionCatalog(tenantId)
      ]);
      setSets(s);
      setUsers(u);
      setCatalog(c);
      if (s[0] && !selectedId) setSelectedId(s[0].id);
      if (u[0] && !assignUserId) setAssignUserId(u[0].user_id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load permission sets.', 'error');
    }
  }, [api, tenantId, selectedId, assignUserId, onMessage]);

  const loadDetail = useCallback(
    async (setId: string) => {
      if (!setId) return;
      try {
        const d = await api.getPermissionSet(tenantId, setId);
        setDetail(d);
        setEditName(d.name);
        setEditDesc(d.description);
        const map: Record<string, boolean> = {};
        for (const p of d.permissions) {
          map[p.permission_code] = p.allowed;
        }
        setPermState(map);
      } catch (err: unknown) {
        onMessage(err instanceof Error ? err.message : 'Unable to load permission set detail.', 'error');
      }
    },
    [api, tenantId, onMessage]
  );

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const records: ListRecord[] = sets.map((s) => ({
    id: s.id,
    name: `${s.name} (${s.code})`,
    status: 'PERMISSION_SET'
  }));

  return (
    <div className="setup-split">
      <div style={{ display: 'grid', gap: 14 }}>
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Create Permission Set</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                try {
                  const created = await api.createPermissionSet(tenantId, {
                    code: newCode,
                    name: newName,
                    ...(newDesc ? { description: newDesc } : {})
                  } as { code: string; name: string });
                  setNewCode('');
                  setNewName('');
                  setNewDesc('');
                  setSelectedId(created.id);
                  onMessage('Permission set created.', 'success');
                  await loadBase();
                } catch (err: unknown) {
                  onMessage(err instanceof Error ? err.message : 'Create failed.', 'error');
                }
              })();
            }}
            style={{ display: 'grid', gap: 8 }}
          >
            <label>
              Code
              <input required value={newCode} onChange={(e) => setNewCode(e.target.value.toUpperCase())} placeholder="EXPORT_REPORTS" />
            </label>
            <label>
              Name
              <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Report Export Access" />
            </label>
            <label>
              Description
              <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
            </label>
            <button type="submit" className="primary">
              Create Set
            </button>
          </form>
        </div>

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Permission Sets ({sets.length})</h3>
          <RecordList records={records} objectApiName="permission_set" onOpen={(rec) => setSelectedId(rec.id)} />
        </div>
      </div>

      <div className="panel">
        {!detail ? (
          <p className="rdms-muted">Select a permission set to configure bounded grants and user assignments.</p>
        ) : (
          <div style={{ display: 'grid', gap: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>
                {detail.name} <code>{detail.code}</code>
              </h3>
              <small className="rdms-muted">
                Additive permission sets validate bounded caller delegation and active user license compatibility.
              </small>
            </div>

            <div className="rdms-grid-2">
              <div style={{ display: 'grid', gap: 8 }}>
                <label>
                  Name
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} />
                </label>
                <label>
                  Description
                  <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.updatePermissionSet(tenantId, detail.id, { name: editName, description: editDesc });
                        onMessage('Permission set updated.', 'success');
                        await loadBase();
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Update failed.', 'error');
                      }
                    })()
                  }
                >
                  Save Details
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    try {
                      const cloned = await api.clonePermissionSet(tenantId, detail.id, {
                        code: cloneCode,
                        name: cloneName
                      });
                      setCloneCode('');
                      setCloneName('');
                      setSelectedId(cloned.id);
                      onMessage('Permission set cloned.', 'success');
                      await loadBase();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Clone failed.', 'error');
                    }
                  })();
                }}
                style={{ display: 'grid', gap: 8 }}
              >
                <h4 style={{ margin: 0 }}>Clone Permission Set</h4>
                <label>
                  New Code
                  <input required value={cloneCode} onChange={(e) => setCloneCode(e.target.value.toUpperCase())} placeholder={`${detail.code}_COPY`} />
                </label>
                <label>
                  New Name
                  <input required value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder={`${detail.name} Copy`} />
                </label>
                <button type="submit">Clone Permission Set</button>
              </form>
            </div>

            <div>
              <h4>Permission Grants</h4>
              <table>
                <thead>
                  <tr>
                    <th>Object</th>
                    <th>Permission</th>
                    <th>Action</th>
                    <th>Grant</th>
                  </tr>
                </thead>
                <tbody>
                  {catalog.map((c) => (
                    <tr key={c.code}>
                      <td>{c.object_name}</td>
                      <td>
                        <code>{c.code}</code>
                      </td>
                      <td>{c.action}</td>
                      <td>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={Boolean(permState[c.code])}
                          onChange={(e) => setPermState((s) => ({ ...s, [c.code]: e.target.checked }))}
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
                        await api.setPermissionSetPermissions(
                          tenantId,
                          detail.id,
                          catalog.map((c) => ({ code: c.code, allowed: Boolean(permState[c.code]) }))
                        );
                        onMessage('Permission set permissions saved.', 'success');
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Save failed.', 'error');
                      }
                    })()
                  }
                >
                  Save Permission Set Grants
                </button>
              </div>
            </div>

            <div>
              <h4>User Assignments ({detail.assignedUsers.length})</h4>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <select value={assignUserId} onChange={(e) => setAssignUserId(e.target.value)}>
                  {users.map((u) => (
                    <option key={u.user_id} value={u.user_id}>
                      {u.display_name || u.email} ({u.email})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="primary"
                  disabled={!assignUserId}
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.assignPermissionSet(tenantId, detail.id, assignUserId);
                        onMessage('User assigned to permission set.', 'success');
                        await loadDetail(detail.id);
                      } catch (err: unknown) {
                        onMessage(err instanceof Error ? err.message : 'Assignment rejected.', 'error');
                      }
                    })()
                  }
                >
                  Assign User
                </button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Email</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.assignedUsers.map((u) => (
                    <tr key={u.user_id}>
                      <td>{u.display_name || u.email}</td>
                      <td>{u.email}</td>
                      <td>
                        <button
                          type="button"
                          onClick={() =>
                            void (async () => {
                              try {
                                await api.unassignPermissionSet(tenantId, detail.id, u.user_id);
                                onMessage('Permission set assignment removed.', 'success');
                                await loadDetail(detail.id);
                              } catch (err: unknown) {
                                onMessage(err instanceof Error ? err.message : 'Removal failed.', 'error');
                              }
                            })()
                          }
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
