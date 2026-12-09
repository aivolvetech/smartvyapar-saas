import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  ApprovalProcessDto,
  ApprovalProcessStepConfigDto,
  CustomObjectDto,
  RoleDto,
  TenantUserDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function ApprovalProcessPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [processes, setProcesses] = useState<ApprovalProcessDto[]>([]);
  const [objects, setObjects] = useState<CustomObjectDto[]>([]);
  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [roles, setRoles] = useState<RoleDto[]>([]);

  const [apiName, setApiName] = useState('');
  const [name, setName] = useState('');
  const [objectId, setObjectId] = useState('');
  const [description, setDescription] = useState('');
  const [lockOnPending, setLockOnPending] = useState(true);
  const [allowRecall, setAllowRecall] = useState(true);
  const [preventSelfApproval, setPreventSelfApproval] = useState(true);
  const [entryJson, setEntryJson] = useState('{\n  "op": "GREATER_THAN",\n  "field": "estimated_amount",\n  "value": 50000\n}');

  const [steps, setSteps] = useState<ApprovalProcessStepConfigDto[]>([
    { stepOrder: 1, stepName: 'Manager Approval', approverType: 'MANAGER' }
  ]);
  const [finalApproveStatus, setFinalApproveStatus] = useState('Approved');
  const [finalRejectStatus, setFinalRejectStatus] = useState('Rejected');

  const [managerTargetUserId, setManagerTargetUserId] = useState('');
  const [managerUserId, setManagerUserId] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [pList, oList, uList, rList] = await Promise.all([
        api.listApprovalProcesses(tenantId),
        api.listCustomObjects(tenantId),
        api.listTenantUsers(tenantId),
        api.listRoles(tenantId)
      ]);
      setProcesses(pList);
      setObjects(oList);
      setUsers(uList);
      setRoles(rList);
      if (!objectId && oList[0]) {
        setObjectId(oList[0].id);
      }
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to load approval processes', 'error');
    }
  }, [api, tenantId, objectId, onMessage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function addStep() {
    setSteps((prev) => [
      ...prev,
      { stepOrder: prev.length + 1, stepName: `Level ${prev.length + 1} Review`, approverType: 'ROLE' }
    ]);
  }

  function updateStep(index: number, patch: Partial<ApprovalProcessStepConfigDto>) {
    setSteps((prev) => prev.map((s, idx) => (idx === index ? { ...s, ...patch } : s)));
  }

  function removeStep(index: number) {
    setSteps((prev) =>
      prev.filter((_, idx) => idx !== index).map((s, idx) => ({ ...s, stepOrder: idx + 1 }))
    );
  }

  async function createProcess() {
    try {
      const entryConditionJson = entryJson.trim()
        ? (JSON.parse(entryJson) as Record<string, unknown>)
        : null;
      await api.createApprovalProcess(tenantId, {
        apiName: apiName.trim(),
        name: name.trim(),
        description: description.trim(),
        objectId,
        entryConditionJson,
        recordLockOnSubmit: lockOnPending,
        allowRecall,
        allowSelfApproval: !preventSelfApproval,
        steps,
        onApproveActions: [{ actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: finalApproveStatus } }],
        onRejectActions: [{ actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: finalRejectStatus } }],
        active: true
      });
      setApiName('');
      setName('');
      setDescription('');
      onMessage('Approval process created and activated.', 'success');
      await refresh();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to create approval process', 'error');
    }
  }

  async function saveManager() {
    if (!managerTargetUserId) return;
    try {
      await api.setUserManager(tenantId, managerTargetUserId, managerUserId || null);
      onMessage('Reporting manager updated.', 'success');
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to update manager', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Create Sequential Approval Process</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
          <label>
            Process Name
            <input value={name} placeholder="Service Request Manager Approval" onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            API Name
            <input value={apiName} placeholder="sr_manager_approval" onChange={(e) => setApiName(e.target.value)} />
          </label>
          <label>
            Target Object
            <select value={objectId} onChange={(e) => setObjectId(e.target.value)}>
              <option value="">Select object...</option>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.singular_label} ({o.api_name})
                </option>
              ))}
            </select>
          </label>
          <label>
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
        </div>

        <div className="actions" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <label><input type="checkbox" checked={lockOnPending} onChange={(e) => setLockOnPending(e.target.checked)} /> Lock record while pending</label>
          <label><input type="checkbox" checked={allowRecall} onChange={(e) => setAllowRecall(e.target.checked)} /> Allow submitter recall</label>
          <label><input type="checkbox" checked={preventSelfApproval} onChange={(e) => setPreventSelfApproval(e.target.checked)} /> Prevent self-approval</label>
        </div>

        <label style={{ display: 'block', marginTop: 8 }}>
          Entry Condition AST JSON (optional)
          <textarea rows={3} value={entryJson} onChange={(e) => setEntryJson(e.target.value)} />
        </label>

        <div style={{ marginTop: 10 }}>
          <div className="actions" style={{ justifyContent: 'space-between' }}>
            <strong>Sequential Approval Levels ({steps.length})</strong>
            <button type="button" onClick={addStep}>+ Add Step</button>
          </div>
          {steps.map((s, idx) => (
            <div
              key={idx}
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 160px 1fr auto',
                gap: 8,
                marginTop: 6,
                alignItems: 'center'
              }}
            >
              <input
                value={s.stepName}
                placeholder="Step name"
                onChange={(e) => updateStep(idx, { stepName: e.target.value })}
              />
              <select
                value={s.approverType}
                onChange={(e) =>
                  updateStep(idx, {
                    approverType: e.target.value as 'USER' | 'ROLE' | 'MANAGER',
                    targetUserId: undefined,
                    targetRoleId: undefined
                  })
                }
              >
                <option value="MANAGER">Direct Manager</option>
                <option value="USER">Specific User</option>
                <option value="ROLE">Role Group</option>
              </select>
              {s.approverType === 'USER' ? (
                <select
                  value={s.targetUserId ?? ''}
                  onChange={(e) => updateStep(idx, { targetUserId: e.target.value || undefined })}
                >
                  <option value="">Select user...</option>
                  {users.map((u) => (
                    <option key={u.user_id} value={u.user_id}>
                      {u.display_name || u.email} ({u.role})
                    </option>
                  ))}
                </select>
              ) : s.approverType === 'ROLE' ? (
                <select
                  value={s.targetRoleId ?? ''}
                  onChange={(e) => updateStep(idx, { targetRoleId: e.target.value || undefined })}
                >
                  <option value="">Select role...</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="rdms-muted">Resolves submitter&apos;s manager at runtime</span>
              )}
              {steps.length > 1 && (
                <button type="button" onClick={() => removeStep(idx)}>Remove</button>
              )}
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
          <label>
            Final Approval Status Field Update
            <input value={finalApproveStatus} onChange={(e) => setFinalApproveStatus(e.target.value)} />
          </label>
          <label>
            Final Rejection Status Field Update
            <input value={finalRejectStatus} onChange={(e) => setFinalRejectStatus(e.target.value)} />
          </label>
        </div>

        <button
          type="button"
          className="primary"
          style={{ marginTop: 10 }}
          disabled={!apiName.trim() || !name.trim() || !objectId}
          onClick={() => void createProcess()}
        >
          Save &amp; Activate Approval Process
        </button>
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Configured Approval Processes ({processes.length})</h3>
        {processes.length === 0 ? (
          <p className="rdms-muted">No approval processes configured yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Object</th>
                <th>Levels</th>
                <th>Locking</th>
                <th>Status</th>
                <th>Toggle</th>
              </tr>
            </thead>
            <tbody>
              {processes.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="rdms-muted">{p.api_name}</div>
                  </td>
                  <td>{p.object_api_name ?? p.object_id}</td>
                  <td>{p.steps_json?.length ?? 0} step(s)</td>
                  <td>{p.record_lock_on_submit ? 'Locked while Pending' : 'Unlocked'}</td>
                  <td>{p.active ? 'Active' : 'Inactive'}</td>
                  <td>
                    <button
                      type="button"
                      onClick={() =>
                        void api.updateApprovalProcess(tenantId, p.id, { active: !p.active })
                          .then(() => { onMessage(`Updated "${p.name}".`, 'success'); return refresh(); })
                          .catch((e) => onMessage(e instanceof Error ? e.message : 'Toggle failed', 'error'))
                      }
                    >
                      {p.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>User Manager Assignment (for Manager-Based Approvers)</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'end' }}>
          <label>
            Employee / Submitter
            <select value={managerTargetUserId} onChange={(e) => setManagerTargetUserId(e.target.value)}>
              <option value="">Select employee...</option>
              {users.map((u) => (
                <option key={u.user_id} value={u.user_id}>
                  {u.display_name || u.email} ({u.email})
                </option>
              ))}
            </select>
          </label>
          <label>
            Direct Manager
            <select value={managerUserId} onChange={(e) => setManagerUserId(e.target.value)}>
              <option value="">None / Unassigned</option>
              {users
                .filter((u) => u.user_id !== managerTargetUserId)
                .map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.display_name || u.email} ({u.email})
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="primary" disabled={!managerTargetUserId} onClick={() => void saveManager()}>
            Save Manager
          </button>
        </div>
      </div>
    </div>
  );
}
