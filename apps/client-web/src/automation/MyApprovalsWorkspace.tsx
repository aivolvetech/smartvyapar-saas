import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  ApprovalRequestDto,
  InAppNotificationDto,
  TenantUserDto,
  WorkflowTaskDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function MyApprovalsWorkspace({
  tenantId,
  api,
  onOpenCustomRecord,
  onMessage,
  onNotificationsChanged
}: {
  tenantId: string;
  api: ApiClient;
  onOpenCustomRecord: (objectApiName: string, recordId: string) => void;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onNotificationsChanged?: () => void;
}) {
  const [scope, setScope] = useState<'assigned' | 'submitted' | 'completed' | 'rejected'>('assigned');
  const [tab, setTab] = useState<'approvals' | 'tasks' | 'notifications'>('approvals');
  const [requests, setRequests] = useState<ApprovalRequestDto[]>([]);
  const [tasks, setTasks] = useState<WorkflowTaskDto[]>([]);
  const [notifications, setNotifications] = useState<InAppNotificationDto[]>([]);
  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [commentByStep, setCommentByStep] = useState<Record<string, string>>({});
  const [reassignTargetByStep, setReassignTargetByStep] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      const [reqList, taskList, notifList] = await Promise.all([
        api.listApprovalRequests(tenantId, scope),
        api.listWorkflowTasks(tenantId),
        api.listInAppNotifications(tenantId)
      ]);
      setRequests(reqList);
      setTasks(taskList);
      setNotifications(notifList);
      try {
        const userList = await api.listTenantUsers(tenantId);
        setUsers(userList);
      } catch {
        // non-admins may not have admin.users read permission
      }
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to load approvals workspace', 'error');
    }
  }, [api, tenantId, scope, onMessage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function decide(stepId: string, decision: 'APPROVED' | 'REJECTED') {
    try {
      const res = await api.decideApprovalStep(tenantId, stepId, {
        decision,
        comment: commentByStep[stepId] ?? ''
      });
      onMessage(`Decision ${decision} saved (Request is now ${res.status}).`, 'success');
      await refresh();
      onNotificationsChanged?.();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Approval decision failed', 'error');
    }
  }

  async function recall(requestId: string) {
    try {
      await api.recallApprovalRequest(tenantId, requestId, 'Recalled by submitter');
      onMessage('Approval request recalled.', 'success');
      await refresh();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Recall failed', 'error');
    }
  }

  async function reassign(stepId: string) {
    const newAssigneeUserId = reassignTargetByStep[stepId];
    if (!newAssigneeUserId) return;
    try {
      await api.reassignApprovalStep(tenantId, stepId, {
        newAssigneeUserId,
        comment: commentByStep[stepId] ?? ''
      });
      onMessage('Approval step reassigned.', 'success');
      await refresh();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Reassign failed', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="panel" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' }}>
        <div className="actions">
          <button type="button" className={tab === 'approvals' ? 'primary' : ''} onClick={() => setTab('approvals')}>
            Approvals
          </button>
          <button type="button" className={tab === 'tasks' ? 'primary' : ''} onClick={() => setTab('tasks')}>
            Assigned Tasks ({tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').length})
          </button>
          <button type="button" className={tab === 'notifications' ? 'primary' : ''} onClick={() => setTab('notifications')}>
            In-App Notifications ({notifications.filter((n) => !n.read_at).length} unread)
          </button>
        </div>
        <button type="button" onClick={() => void refresh()}>Refresh</button>
      </div>

      {tab === 'approvals' && (
        <div className="panel" style={{ display: 'grid', gap: 12 }}>
          <div className="actions">
            {([
              ['assigned', 'Pending My Approval'],
              ['submitted', 'Submitted Requests'],
              ['completed', 'Approved'],
              ['rejected', 'Rejected']
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={scope === key ? 'primary' : ''}
                onClick={() => setScope(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {requests.length === 0 ? (
            <p className="rdms-muted">No approval requests in this queue.</p>
          ) : (
            requests.map((req) => (
              <div key={req.id} className="panel" style={{ borderLeft: '4px solid #0f766e' }}>
                <div className="actions" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{req.process_name ?? req.object_api_name ?? req.object_id}</strong> ·{' '}
                    {req.record_name ?? req.record_id.slice(0, 8)} ·{' '}
                    <span>Status: <strong>{req.status}</strong></span> · Step {req.current_step_order}
                  </div>
                  <div className="actions">
                    {req.object_api_name && (
                      <button
                        type="button"
                        onClick={() => onOpenCustomRecord(req.object_api_name!, req.record_id)}
                      >
                        Open Record
                      </button>
                    )}
                    {req.status === 'PENDING' && (
                      <button type="button" onClick={() => void recall(req.id)}>
                        Recall
                      </button>
                    )}
                  </div>
                </div>
                {req.summary && <p className="rdms-muted" style={{ marginTop: 4 }}>Summary: {req.summary}</p>}
                <div style={{ marginTop: 8, display: 'grid', gap: 8 }}>
                  {(req.steps ?? []).map((step) => (
                    <div key={step.id} className="panel" style={{ padding: 10 }}>
                      <div className="actions" style={{ justifyContent: 'space-between' }}>
                        <span>
                          Level {step.step_order}: <strong>{step.step_name}</strong> — {step.status}
                        </span>
                        {step.decided_at && (
                          <span className="rdms-muted">{new Date(step.decided_at).toLocaleString()}</span>
                        )}
                      </div>
                      {step.comment && <p style={{ margin: '4px 0 0' }}>Decision note: {step.comment}</p>}

                      {step.status === 'PENDING' && req.status === 'PENDING' && (
                        <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                          <input
                            placeholder="Approval / rejection comment..."
                            value={commentByStep[step.id] ?? ''}
                            onChange={(e) =>
                              setCommentByStep((prev) => ({ ...prev, [step.id]: e.target.value }))
                            }
                          />
                          <div className="actions" style={{ flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="primary"
                              onClick={() => void decide(step.id, 'APPROVED')}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void decide(step.id, 'REJECTED')}
                            >
                              Reject
                            </button>
                            {users.length > 0 && (
                              <>
                                <select
                                  value={reassignTargetByStep[step.id] ?? ''}
                                  onChange={(e) =>
                                    setReassignTargetByStep((prev) => ({
                                      ...prev,
                                      [step.id]: e.target.value
                                    }))
                                  }
                                >
                                  <option value="">Reassign to user...</option>
                                  {users.map((u) => (
                                    <option key={u.user_id} value={u.user_id}>
                                      {u.display_name || u.email}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={!reassignTargetByStep[step.id]}
                                  onClick={() => void reassign(step.id)}
                                >
                                  Reassign
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'tasks' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Assigned Tasks</h3>
          {tasks.length === 0 ? (
            <p className="rdms-muted">No tasks assigned to you.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th>Due Date</th>
                  <th>Record</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <strong>{t.title}</strong>
                      {t.description && <div className="rdms-muted">{t.description}</div>}
                    </td>
                    <td>{t.priority}</td>
                    <td>{t.status}</td>
                    <td>{t.due_date ? new Date(t.due_date).toLocaleDateString() : '—'}</td>
                    <td>{t.record_id ? t.record_id.slice(0, 8) + '...' : '—'}</td>
                    <td>
                      <div className="actions">
                        {t.status !== 'COMPLETED' && (
                          <button
                            type="button"
                            onClick={() =>
                              void api.updateWorkflowTask(tenantId, t.id, { status: 'COMPLETED' })
                                .then(() => { onMessage('Task marked completed.', 'success'); return refresh(); })
                                .catch((e) => onMessage(e instanceof Error ? e.message : 'Update failed', 'error'))
                            }
                          >
                            Complete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'notifications' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>In-App Notifications</h3>
          {notifications.length === 0 ? (
            <p className="rdms-muted">No notifications received yet.</p>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className="panel"
                  style={{ opacity: n.read_at ? 0.72 : 1 }}
                >
                  <div className="actions" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong>{n.title}</strong> · <span className="rdms-muted">{new Date(n.created_at).toLocaleString()}</span>
                      <p style={{ margin: '4px 0 0' }}>{n.body}</p>
                    </div>
                    <div className="actions">
                      {n.link_object_api_name && n.link_record_id && (
                        <button
                          type="button"
                          onClick={() => onOpenCustomRecord(n.link_object_api_name!, n.link_record_id!)}
                        >
                          View Record
                        </button>
                      )}
                      {!n.read_at && (
                        <button
                          type="button"
                          onClick={() =>
                            void api.markNotificationRead(tenantId, n.id)
                              .then(() => {
                                onNotificationsChanged?.();
                                return refresh();
                              })
                              .catch((e) => onMessage(e instanceof Error ? e.message : 'Failed', 'error'))
                          }
                        >
                          Mark Read
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
