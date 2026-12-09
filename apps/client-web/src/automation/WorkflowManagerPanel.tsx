import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  ApprovalProcessDto,
  CustomObjectDto,
  WorkflowDefinitionDto,
  WorkflowExecutionDto,
  WorkflowExecutionStepDto,
  WorkflowGraphDto,
  WorkflowTriggerType,
  WorkflowVersionDto
} from '@sv/shared-types';
import { VisualFlowBuilderPanel } from './VisualFlowBuilderPanel.js';

type ApiClient = ReturnType<typeof createApiClient>;

const DEFAULT_GRAPH: WorkflowGraphDto = {
  nodes: [
    { id: 'start_1', type: 'START', label: 'Record Trigger', x: 40, y: 120, config: {} },
    {
      id: 'decision_1',
      type: 'DECISION',
      label: 'Amount > 50,000?',
      x: 250,
      y: 120,
      config: {
        outcomes: [
          {
            name: 'HIGH_VALUE',
            label: 'Requires Manager Approval',
            conditionAst: { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'GT', value: 50000 }
          }
        ]
      }
    },
    {
      id: 'action_auto',
      type: 'ACTION',
      label: 'Auto Approve',
      x: 500,
      y: 220,
      config: { actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: 'Approved' } }
    },
    {
      id: 'approval_1',
      type: 'APPROVAL',
      label: 'Submit Approval',
      x: 500,
      y: 60,
      config: {}
    },
    { id: 'end_1', type: 'END', label: 'Completed', x: 740, y: 140, config: {} }
  ],
  edges: [
    { id: 'e1', source: 'start_1', target: 'decision_1' },
    { id: 'e2', source: 'decision_1', target: 'approval_1', outcome: 'HIGH_VALUE', label: 'HIGH_VALUE' },
    { id: 'e3', source: 'decision_1', target: 'action_auto', outcome: 'DEFAULT', label: 'DEFAULT' },
    { id: 'e4', source: 'approval_1', target: 'end_1' },
    { id: 'e5', source: 'action_auto', target: 'end_1' }
  ]
};

export function WorkflowManagerPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [workflows, setWorkflows] = useState<WorkflowDefinitionDto[]>([]);
  const [objects, setObjects] = useState<CustomObjectDto[]>([]);
  const [approvalProcesses, setApprovalProcesses] = useState<ApprovalProcessDto[]>([]);
  const [executions, setExecutions] = useState<WorkflowExecutionDto[]>([]);
  const [versions, setVersions] = useState<WorkflowVersionDto[]>([]);
  const [selectedExecution, setSelectedExecution] = useState<{
    execution: WorkflowExecutionDto;
    steps: WorkflowExecutionStepDto[];
  } | null>(null);
  const [providers, setProviders] = useState<
    Array<{ channel: string; configured: boolean; reason: string }>
  >([]);

  const [search, setSearch] = useState('');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState('');
  const [tab, setTab] = useState<'list' | 'builder' | 'versions' | 'executions'>('list');

  const [newApiName, setNewApiName] = useState('');
  const [newName, setNewName] = useState('');
  const [newObjectId, setNewObjectId] = useState('');
  const [newTrigger, setNewTrigger] = useState<WorkflowTriggerType>('RECORD_CREATED');
  const [newPriority, setNewPriority] = useState(100);
  const [newDescription, setNewDescription] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [wfList, objList, apList, exList, provList] = await Promise.all([
        api.listWorkflows(tenantId, search || undefined),
        api.listCustomObjects(tenantId),
        api.listApprovalProcesses(tenantId),
        api.listWorkflowExecutions(tenantId),
        api.listMessagingProviders(tenantId)
      ]);
      setWorkflows(wfList);
      setObjects(objList);
      setApprovalProcesses(apList);
      setExecutions(exList);
      setProviders(provList);
      if (!selectedWorkflowId && wfList[0]) {
        setSelectedWorkflowId(wfList[0].id);
      }
      if (!newObjectId && objList[0]) {
        setNewObjectId(objList[0].id);
      }
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to load workflows', 'error');
    }
  }, [api, tenantId, search, selectedWorkflowId, newObjectId, onMessage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectedWorkflow = workflows.find((w) => w.id === selectedWorkflowId) ?? null;

  async function loadVersions(workflowId: string) {
    try {
      const v = await api.listWorkflowVersions(tenantId, workflowId);
      setVersions(v);
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to load versions', 'error');
    }
  }

  async function createWorkflow() {
    try {
      const created = await api.createWorkflow(tenantId, {
        apiName: newApiName.trim(),
        name: newName.trim(),
        description: newDescription.trim(),
        objectId: newObjectId || null,
        triggerType: newTrigger,
        priority: newPriority,
        graphJson: DEFAULT_GRAPH
      });
      setNewApiName('');
      setNewName('');
      setNewDescription('');
      setSelectedWorkflowId(created.id);
      setTab('builder');
      onMessage(`Workflow "${created.name}" created in draft.`, 'success');
      await refresh();
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Create workflow failed', 'error');
    }
  }

  async function inspectExecution(executionId: string) {
    try {
      const detail = await api.getWorkflowExecution(tenantId, executionId);
      setSelectedExecution(detail);
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to inspect execution', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="panel" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="actions">
          <button type="button" className={tab === 'list' ? 'primary' : ''} onClick={() => setTab('list')}>
            Workflow Directory ({workflows.length})
          </button>
          <button
            type="button"
            disabled={!selectedWorkflow}
            className={tab === 'builder' ? 'primary' : ''}
            onClick={() => setTab('builder')}
          >
            Visual Flow Builder
          </button>
          <button
            type="button"
            disabled={!selectedWorkflow}
            className={tab === 'versions' ? 'primary' : ''}
            onClick={() => {
              if (selectedWorkflow) void loadVersions(selectedWorkflow.id);
              setTab('versions');
            }}
          >
            Version History
          </button>
          <button type="button" className={tab === 'executions' ? 'primary' : ''} onClick={() => setTab('executions')}>
            Execution History ({executions.length})
          </button>
        </div>

        <div className="actions">
          <button
            type="button"
            onClick={() => {
              void api.triggerWorkerSweep(tenantId).then((r) => {
                onMessage(`Worker sweep: processed=${r.processed}, scheduled=${r.scheduledEnqueued}`, 'success');
                void refresh();
              }).catch((e) => onMessage(e instanceof Error ? e.message : 'Sweep failed', 'error'));
            }}
          >
            Run Worker Sweep
          </button>
        </div>
      </div>

      {tab === 'list' && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Create New Workflow</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              <label>
                Workflow Name
                <input value={newName} placeholder="Service Request Approval" onChange={(e) => setNewName(e.target.value)} />
              </label>
              <label>
                API Name
                <input value={newApiName} placeholder="service_request_auto_flow" onChange={(e) => setNewApiName(e.target.value)} />
              </label>
              <label>
                Target Object
                <select value={newObjectId} onChange={(e) => setNewObjectId(e.target.value)}>
                  <option value="">Global / Unbound</option>
                  {objects.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.singular_label} ({o.api_name})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Trigger Type
                <select value={newTrigger} onChange={(e) => setNewTrigger(e.target.value as WorkflowTriggerType)}>
                  <option value="RECORD_CREATED">Record Created</option>
                  <option value="RECORD_UPDATED">Record Updated</option>
                  <option value="RECORD_ARCHIVED">Record Archived</option>
                  <option value="FIELD_CHANGED">Field Value Changed</option>
                  <option value="MANUAL">Manual Execution</option>
                  <option value="SCHEDULED">Scheduled Execution</option>
                  <option value="DATE_BASED">Date-Based Execution</option>
                </select>
              </label>
              <label>
                Priority
                <input type="number" value={newPriority} onChange={(e) => setNewPriority(Number(e.target.value) || 100)} />
              </label>
              <label>
                Description
                <input value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
              </label>
            </div>
            <button
              type="button"
              className="primary"
              style={{ marginTop: 10 }}
              disabled={!newName.trim() || !newApiName.trim()}
              onClick={() => void createWorkflow()}
            >
              Create Workflow &amp; Open Builder
            </button>
          </div>

          <div className="panel">
            <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>Configured Workflows</h3>
              <input
                placeholder="Search workflows..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ maxWidth: 260 }}
              />
            </div>

            {workflows.length === 0 ? (
              <p className="rdms-muted">No workflows found.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Trigger</th>
                    <th>Object</th>
                    <th>Status</th>
                    <th>Version</th>
                    <th>Priority</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {workflows.map((wf) => (
                    <tr key={wf.id}>
                      <td>
                        <strong>{wf.name}</strong>
                        <div className="rdms-muted">{wf.api_name}</div>
                      </td>
                      <td>{wf.trigger_type}</td>
                      <td>{wf.object_api_name ?? 'Global'}</td>
                      <td>{wf.active ? 'Active' : wf.status}</td>
                      <td>v{wf.published_version}</td>
                      <td>{wf.priority}</td>
                      <td>
                        <div className="actions" style={{ flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedWorkflowId(wf.id);
                              setTab('builder');
                            }}
                          >
                            Edit Flow
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void api.publishWorkflow(tenantId, wf.id)
                                .then(() => { onMessage(`Published "${wf.name}".`, 'success'); return refresh(); })
                                .catch((e) => onMessage(e instanceof Error ? e.message : 'Publish failed', 'error'))
                            }
                          >
                            Publish
                          </button>
                          {wf.active ? (
                            <button
                              type="button"
                              onClick={() =>
                                void api.deactivateWorkflow(tenantId, wf.id)
                                  .then(() => { onMessage(`Deactivated "${wf.name}".`, 'success'); return refresh(); })
                                  .catch((e) => onMessage(e instanceof Error ? e.message : 'Deactivate failed', 'error'))
                              }
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void api.activateWorkflow(tenantId, wf.id)
                                  .then(() => { onMessage(`Activated "${wf.name}".`, 'success'); return refresh(); })
                                  .catch((e) => onMessage(e instanceof Error ? e.message : 'Activate failed', 'error'))
                              }
                            >
                              Activate
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void api.cloneWorkflow(tenantId, wf.id, `${wf.api_name}_copy`, `${wf.name} (Copy)`)
                                .then(() => { onMessage(`Cloned "${wf.name}".`, 'success'); return refresh(); })
                                .catch((e) => onMessage(e instanceof Error ? e.message : 'Clone failed', 'error'))
                            }
                          >
                            Clone
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void api.runWorkflowManually(tenantId, wf.id, {})
                                .then((ex) => { onMessage(`Manual execution queued (${ex.id}).`, 'success'); return refresh(); })
                                .catch((e) => onMessage(e instanceof Error ? e.message : 'Run failed', 'error'))
                            }
                          >
                            Run Now
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h4 style={{ marginTop: 0 }}>External Messaging Providers (Fail-Closed Status)</h4>
            <ul>
              {providers.map((p) => (
                <li key={p.channel}>
                  <strong>{p.channel}:</strong> {p.configured ? 'Configured' : `Disabled — ${p.reason}`}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {tab === 'builder' && selectedWorkflow && (
        <VisualFlowBuilderPanel
          key={selectedWorkflow.id}
          tenantId={tenantId}
          workflow={selectedWorkflow}
          approvalProcesses={approvalProcesses}
          api={api}
          onSaveGraph={async (graphJson) => {
            await api.updateWorkflow(tenantId, selectedWorkflow.id, { graphJson });
            await refresh();
          }}
          onMessage={onMessage}
        />
      )}

      {tab === 'versions' && selectedWorkflow && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Published Version History: {selectedWorkflow.name}</h3>
          {versions.length === 0 ? (
            <p className="rdms-muted">No published versions yet.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Published At</th>
                  <th>Nodes</th>
                  <th>Edges</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td>v{v.version_number}</td>
                    <td>{new Date(v.published_at).toLocaleString()}</td>
                    <td>{v.graph_json?.nodes?.length ?? 0}</td>
                    <td>{v.graph_json?.edges?.length ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'executions' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Durable Workflow Execution History</h3>
          {executions.length === 0 ? (
            <p className="rdms-muted">No executions recorded yet.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Execution ID</th>
                  <th>Trigger</th>
                  <th>Status</th>
                  <th>Current Node</th>
                  <th>Retries</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((ex) => (
                  <tr key={ex.id}>
                    <td>{ex.id.slice(0, 8)}...</td>
                    <td>{ex.trigger_type}</td>
                    <td>{ex.status}</td>
                    <td>{ex.current_node_id ?? '—'}</td>
                    <td>{ex.retry_count}</td>
                    <td>{new Date(ex.started_at ?? ex.created_at).toLocaleString()}</td>
                    <td>
                      <div className="actions">
                        <button type="button" onClick={() => void inspectExecution(ex.id)}>
                          Inspect Steps
                        </button>
                        {(ex.status === 'QUEUED' || ex.status === 'RUNNING' || ex.status === 'WAITING' || ex.status === 'PAUSED_APPROVAL') && (
                          <button
                            type="button"
                            onClick={() =>
                              void api.cancelWorkflowExecution(tenantId, ex.id)
                                .then(() => { onMessage('Execution cancelled.', 'success'); return refresh(); })
                                .catch((e) => onMessage(e instanceof Error ? e.message : 'Cancel failed', 'error'))
                            }
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {selectedExecution && (
            <div className="panel" style={{ marginTop: 12 }}>
              <div className="actions" style={{ justifyContent: 'space-between' }}>
                <h4 style={{ margin: 0 }}>
                  Execution Trace ({selectedExecution.execution.id}) — {selectedExecution.execution.status}
                </h4>
                <button type="button" onClick={() => setSelectedExecution(null)}>Close</button>
              </div>
              {selectedExecution.execution.error_message && (
                <p style={{ color: '#dc2626' }}>{selectedExecution.execution.error_message}</p>
              )}
              <ul>
                {selectedExecution.steps.map((s) => (
                  <li key={s.id}>
                    <strong>[{s.node_type}] {s.node_label} ({s.node_id})</strong> — {s.status} ({new Date(s.executed_at).toLocaleTimeString()})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
