import { useState, type MouseEvent } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  ApprovalProcessDto,
  WorkflowActionKind,
  WorkflowDefinitionDto,
  WorkflowEdgeDto,
  WorkflowGraphDto,
  WorkflowNodeDto,
  WorkflowNodeType
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

const NODE_COLORS: Record<WorkflowNodeType, string> = {
  START: '#0f766e',
  DECISION: '#b45309',
  ACTION: '#1d4ed8',
  APPROVAL: '#7c3aed',
  WAIT: '#0369a1',
  END: '#334155'
};

const ACTION_KINDS: Array<{ value: WorkflowActionKind; label: string }> = [
  { value: 'UPDATE_RECORD', label: 'Update Record Fields' },
  { value: 'CREATE_RECORD', label: 'Create Dynamic Record' },
  { value: 'ASSIGN_OWNER', label: 'Assign Record Owner' },
  { value: 'CREATE_TASK', label: 'Create User Task' },
  { value: 'CREATE_NOTIFICATION', label: 'Create In-App Notification' },
  { value: 'SUBMIT_APPROVAL', label: 'Submit for Approval' },
  { value: 'SET_VARIABLE', label: 'Set Workflow Variable' },
  { value: 'EMAIL_STUB', label: 'Email (Disabled — No Provider)' },
  { value: 'SMS_STUB', label: 'SMS (Disabled — No Provider)' },
  { value: 'WHATSAPP_STUB', label: 'WhatsApp (Disabled — No Provider)' }
];

export function VisualFlowBuilderPanel({
  tenantId,
  workflow,
  approvalProcesses,
  api,
  onSaveGraph,
  onMessage
}: {
  tenantId: string;
  workflow: WorkflowDefinitionDto;
  approvalProcesses: ApprovalProcessDto[];
  api: ApiClient;
  onSaveGraph: (graph: WorkflowGraphDto) => Promise<void>;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [graph, setGraph] = useState<WorkflowGraphDto>(workflow.graph_json);
  const [selectedNodeId, setSelectedNodeId] = useState<string>(workflow.graph_json.nodes[0]?.id ?? '');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);

  const [newEdgeTarget, setNewEdgeTarget] = useState('');
  const [newEdgeOutcome, setNewEdgeOutcome] = useState('');

  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    errors: string[];
    warnings?: string[];
  } | null>(null);
  const [sampleJson, setSampleJson] = useState('{\n  "estimated_amount": 75000,\n  "status": "New"\n}');
  const [dryRunTrace, setDryRunTrace] = useState<Array<{
    nodeId: string;
    nodeType: string;
    label: string;
    outcome?: string;
    note: string;
  }> | null>(null);

  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId) ?? null;

  function addNode(type: WorkflowNodeType) {
    const id = `${type.toLowerCase()}_${Date.now().toString(36)}`;
    const maxX = graph.nodes.reduce((m, n) => Math.max(m, n.x ?? 40), 40);
    const node: WorkflowNodeDto = {
      id,
      type,
      label:
        type === 'DECISION'
          ? 'Check Condition'
          : type === 'ACTION'
            ? 'Run Action'
            : type === 'APPROVAL'
              ? 'Approval Step'
              : type === 'WAIT'
                ? 'Wait Timer'
                : type,
      x: Math.min(maxX + 180, 920),
      y: 120 + (graph.nodes.length % 3) * 110,
      config:
        type === 'ACTION'
          ? { actionKind: 'CREATE_NOTIFICATION', notificationTitle: 'Automation Notice', notificationBody: 'Workflow executed' }
          : type === 'DECISION'
            ? {
                outcomes: [
                  {
                    name: 'HIGH_VALUE',
                    label: 'Condition Matched',
                    conditionAst: { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'GT', value: 50000 }
                  }
                ]
              }
            : type === 'WAIT'
              ? { waitMinutes: 5 }
              : {}
    };
    setGraph({ ...graph, nodes: [...graph.nodes, node] });
    setSelectedNodeId(id);
  }

  function updateNode(nodeId: string, updater: (node: WorkflowNodeDto) => WorkflowNodeDto) {
    setGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? updater(n) : n))
    }));
  }

  function deleteSelectedNode() {
    if (!selectedNode || selectedNode.type === 'START') {
      onMessage('Cannot delete the Start node.', 'error');
      return;
    }
    setGraph((prev) => ({
      nodes: prev.nodes.filter((n) => n.id !== selectedNode.id),
      edges: prev.edges.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id)
    }));
    setSelectedNodeId(graph.nodes[0]?.id ?? '');
  }

  function addEdge() {
    if (!selectedNode || !newEdgeTarget) return;
    if (selectedNode.id === newEdgeTarget) {
      onMessage('Self-loop edges are not permitted.', 'error');
      return;
    }
    const edge: WorkflowEdgeDto = {
      id: `edge_${Date.now().toString(36)}`,
      source: selectedNode.id,
      target: newEdgeTarget,
      outcome: newEdgeOutcome.trim() || undefined,
      label: newEdgeOutcome.trim() || undefined
    };
    setGraph((prev) => ({ ...prev, edges: [...prev.edges, edge] }));
    setNewEdgeTarget('');
    setNewEdgeOutcome('');
  }

  function removeEdge(edgeId: string) {
    setGraph((prev) => ({ ...prev, edges: prev.edges.filter((e) => e.id !== edgeId) }));
  }

  function handleNodeMouseDown(e: MouseEvent<HTMLDivElement>, node: WorkflowNodeDto) {
    setSelectedNodeId(node.id);
    setDraggingNodeId(node.id);
    setDragOffset({
      x: e.clientX / zoom - node.x,
      y: e.clientY / zoom - node.y
    });
  }

  function handleCanvasMouseMove(e: MouseEvent<HTMLDivElement>) {
    if (!draggingNodeId) return;
    const x = Math.max(10, Math.round(e.clientX / zoom - dragOffset.x));
    const y = Math.max(10, Math.round(e.clientY / zoom - dragOffset.y));
    updateNode(draggingNodeId, (n) => ({ ...n, x, y }));
  }

  function handleCanvasMouseUp() {
    setDraggingNodeId(null);
  }

  async function saveAndValidate() {
    setSaving(true);
    try {
      await onSaveGraph(graph);
      const res = await api.validateWorkflow(tenantId, workflow.id);
      setValidationResult(res);
      onMessage(
        res.valid ? 'Flow saved and validated.' : `Saved with ${res.errors.length} validation error(s).`,
        res.valid ? 'success' : 'error'
      );
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Failed to save flow graph', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function runDryRun() {
    try {
      const sampleData = JSON.parse(sampleJson || '{}') as Record<string, unknown>;
      await onSaveGraph(graph);
      const res = await api.dryRunWorkflow(tenantId, workflow.id, { sampleData });
      setValidationResult({ valid: res.valid, errors: res.errors });
      setDryRunTrace(res.trace);
      onMessage(`Dry-run completed (${res.trace.length} node steps).`, res.valid ? 'success' : 'error');
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'Dry-run failed', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="panel" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div className="actions" style={{ flexWrap: 'wrap' }}>
          <strong style={{ marginRight: 6 }}>Add Node:</strong>
          {(['DECISION', 'ACTION', 'APPROVAL', 'WAIT', 'END'] as WorkflowNodeType[]).map((t) => (
            <button key={t} type="button" onClick={() => addNode(t)}>
              + {t}
            </button>
          ))}
        </div>
        <div className="actions">
          <button type="button" onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(1))))}>
            Zoom -
          </button>
          <span className="rdms-muted">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(1))))}>
            Zoom +
          </button>
          <button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>
            Reset View
          </button>
          <button type="button" className="primary" disabled={saving} onClick={() => void saveAndValidate()}>
            {saving ? 'Saving...' : 'Save & Validate Flow'}
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(300px, 1fr)', gap: 14 }}>
        <div
          className="panel"
          style={{
            position: 'relative',
            minHeight: 440,
            overflow: 'auto',
            background: 'var(--bg-subtle, rgba(148,163,184,0.08))',
            borderRadius: 8,
            cursor: draggingNodeId ? 'grabbing' : 'default'
          }}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onMouseLeave={handleCanvasMouseUp}
        >
          <div
            style={{
              position: 'relative',
              width: 1100,
              height: 460,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'top left'
            }}
          >
            <svg width={1100} height={460} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
              <defs>
                <marker id="flow-arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto">
                  <path d="M0,0 L0,6 L9,3 z" fill="#64748b" />
                </marker>
              </defs>
              {graph.edges.map((edge) => {
                const src = graph.nodes.find((n) => n.id === edge.source);
                const tgt = graph.nodes.find((n) => n.id === edge.target);
                if (!src || !tgt) return null;
                const x1 = src.x + 150;
                const y1 = src.y + 32;
                const x2 = tgt.x;
                const y2 = tgt.y + 32;
                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2;
                return (
                  <g key={edge.id}>
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#64748b" strokeWidth="2" markerEnd="url(#flow-arrow)" />
                    {(edge.outcome || edge.label) && (
                      <text x={midX} y={midY - 6} fontSize="11" fill="#475569" textAnchor="middle">
                        {edge.outcome ?? edge.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {graph.nodes.map((node) => {
              const selected = node.id === selectedNodeId;
              const badge = NODE_COLORS[node.type] ?? '#334155';
              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  onMouseDown={(e) => handleNodeMouseDown(e, node)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedNodeId(node.id);
                    if (e.key === 'ArrowRight') updateNode(node.id, (n) => ({ ...n, x: n.x + 20 }));
                    if (e.key === 'ArrowLeft') updateNode(node.id, (n) => ({ ...n, x: Math.max(10, n.x - 20) }));
                    if (e.key === 'ArrowDown') updateNode(node.id, (n) => ({ ...n, y: n.y + 20 }));
                    if (e.key === 'ArrowUp') updateNode(node.id, (n) => ({ ...n, y: Math.max(10, n.y - 20) }));
                  }}
                  style={{
                    position: 'absolute',
                    left: node.x,
                    top: node.y,
                    width: 150,
                    minHeight: 62,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-surface, #ffffff)',
                    color: 'var(--text-primary, #0f172a)',
                    border: selected ? `2px solid ${badge}` : '1px solid rgba(148,163,184,0.5)',
                    boxShadow: selected ? '0 4px 14px rgba(15,23,42,0.16)' : '0 2px 5px rgba(15,23,42,0.08)',
                    cursor: 'grab',
                    userSelect: 'none'
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: badge, letterSpacing: 0.4 }}>
                    {node.type}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {node.label}
                  </div>
                  <div className="rdms-muted" style={{ fontSize: 11 }}>
                    {node.config.actionKind ?? (node.config.waitMinutes ? `${node.config.waitMinutes}m wait` : node.id)}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="actions" style={{ marginTop: 8 }}>
            <button type="button" onClick={() => setPan((p) => ({ ...p, x: p.x + 40 }))}>Pan Left</button>
            <button type="button" onClick={() => setPan((p) => ({ ...p, x: p.x - 40 }))}>Pan Right</button>
            <span className="rdms-muted">Drag nodes or use arrow keys while selected.</span>
          </div>
        </div>

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Node Configuration</h3>
          {!selectedNode ? (
            <p className="rdms-muted">Select a node on the canvas to configure it.</p>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              <label>
                Node Label
                <input
                  value={selectedNode.label}
                  onChange={(e) => updateNode(selectedNode.id, (n) => ({ ...n, label: e.target.value }))}
                />
              </label>

              {selectedNode.type === 'ACTION' && (
                <>
                  <label>
                    Action Kind
                    <select
                      value={selectedNode.config.actionKind ?? 'CREATE_NOTIFICATION'}
                      onChange={(e) =>
                        updateNode(selectedNode.id, (n) => ({
                          ...n,
                          config: { ...n.config, actionKind: e.target.value as WorkflowActionKind }
                        }))
                      }
                    >
                      {ACTION_KINDS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(selectedNode.config.actionKind === 'EMAIL_STUB' ||
                    selectedNode.config.actionKind === 'SMS_STUB' ||
                    selectedNode.config.actionKind === 'WHATSAPP_STUB') && (
                    <div className="panel" style={{ background: 'rgba(220,38,38,0.08)' }}>
                      External messaging actions remain disabled until a real authorized provider is configured.
                    </div>
                  )}
                  {(selectedNode.config.actionKind === 'UPDATE_RECORD' || selectedNode.config.actionKind === 'CREATE_RECORD') && (
                    <>
                      <label>
                        Target Object API Name (for Create Record)
                        <input
                          value={selectedNode.config.targetObjectApiName ?? ''}
                          placeholder={workflow.object_api_name ?? 'service_request'}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, targetObjectApiName: e.target.value || undefined }
                            }))
                          }
                        />
                      </label>
                      <label>
                        Field Values JSON
                        <textarea
                          rows={3}
                          value={JSON.stringify(selectedNode.config.fieldValuesJson ?? { status: 'Approved' }, null, 2)}
                          onChange={(e) => {
                            try {
                              const parsed = JSON.parse(e.target.value) as Record<string, unknown>;
                              updateNode(selectedNode.id, (n) => ({
                                ...n,
                                config: { ...n.config, fieldValuesJson: parsed }
                              }));
                            } catch {
                              // continue typing
                            }
                          }}
                        />
                      </label>
                    </>
                  )}
                  {selectedNode.config.actionKind === 'CREATE_NOTIFICATION' && (
                    <>
                      <label>
                        Notification Title
                        <input
                          value={selectedNode.config.notificationTitle ?? ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, notificationTitle: e.target.value }
                            }))
                          }
                        />
                      </label>
                      <label>
                        Notification Body
                        <textarea
                          rows={2}
                          value={selectedNode.config.notificationBody ?? ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, notificationBody: e.target.value }
                            }))
                          }
                        />
                      </label>
                    </>
                  )}
                  {selectedNode.config.actionKind === 'CREATE_TASK' && (
                    <>
                      <label>
                        Task Title
                        <input
                          value={selectedNode.config.taskTitle ?? ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, taskTitle: e.target.value }
                            }))
                          }
                        />
                      </label>
                      <label>
                        Task Description
                        <textarea
                          rows={2}
                          value={selectedNode.config.taskDescription ?? ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, taskDescription: e.target.value }
                            }))
                          }
                        />
                      </label>
                    </>
                  )}
                  {selectedNode.config.actionKind === 'SET_VARIABLE' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label>
                        Variable Name
                        <input
                          value={selectedNode.config.variableName ?? ''}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, variableName: e.target.value }
                            }))
                          }
                        />
                      </label>
                      <label>
                        Variable Value
                        <input
                          value={String(selectedNode.config.variableValue ?? '')}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({
                              ...n,
                              config: { ...n.config, variableValue: e.target.value }
                            }))
                          }
                        />
                      </label>
                    </div>
                  )}
                </>
              )}

              {selectedNode.type === 'DECISION' && (
                <label>
                  Decision Outcomes JSON (Declarative AST)
                  <textarea
                    rows={6}
                    value={JSON.stringify(selectedNode.config.outcomes ?? [], null, 2)}
                    onChange={(e) => {
                      try {
                        const parsed = JSON.parse(e.target.value);
                        if (Array.isArray(parsed)) {
                          updateNode(selectedNode.id, (n) => ({
                            ...n,
                            config: { ...n.config, outcomes: parsed }
                          }));
                        }
                      } catch {
                        // ignore invalid intermediate JSON
                      }
                    }}
                  />
                </label>
              )}

              {selectedNode.type === 'APPROVAL' && (
                <label>
                  Approval Process
                  <select
                    value={selectedNode.config.approvalProcessId ?? ''}
                    onChange={(e) =>
                      updateNode(selectedNode.id, (n) => ({
                        ...n,
                        config: { ...n.config, approvalProcessId: e.target.value || undefined }
                      }))
                    }
                  >
                    <option value="">Select approval process...</option>
                    {approvalProcesses.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.object_api_name ?? p.object_id})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {selectedNode.type === 'WAIT' && (
                <label>
                  Delay (Minutes)
                  <input
                    type="number"
                    min={1}
                    max={43200}
                    value={selectedNode.config.waitMinutes ?? 5}
                    onChange={(e) =>
                      updateNode(selectedNode.id, (n) => ({
                        ...n,
                        config: { ...n.config, waitMinutes: Number(e.target.value) || 1 }
                      }))
                    }
                  />
                </label>
              )}

              <hr />
              <div>
                <strong>Outgoing Connections</strong>
                {graph.edges
                  .filter((e) => e.source === selectedNode.id)
                  .map((edge) => {
                    const target = graph.nodes.find((n) => n.id === edge.target);
                    return (
                      <div key={edge.id} className="actions" style={{ justifyContent: 'space-between', marginTop: 4 }}>
                        <span>
                          -&gt; {target?.label ?? edge.target} {edge.outcome ? `[${edge.outcome}]` : ''}
                        </span>
                        <button type="button" onClick={() => removeEdge(edge.id)}>
                          Remove
                        </button>
                      </div>
                    );
                  })}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px auto', gap: 6, marginTop: 8 }}>
                  <select value={newEdgeTarget} onChange={(e) => setNewEdgeTarget(e.target.value)}>
                    <option value="">Target node...</option>
                    {graph.nodes
                      .filter((n) => n.id !== selectedNode.id)
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label} ({n.type})
                        </option>
                      ))}
                  </select>
                  <input
                    placeholder="Outcome name"
                    value={newEdgeOutcome}
                    onChange={(e) => setNewEdgeOutcome(e.target.value)}
                  />
                  <button type="button" onClick={addEdge}>
                    Connect
                  </button>
                </div>
              </div>

              {selectedNode.type !== 'START' && (
                <button type="button" onClick={deleteSelectedNode}>
                  Delete Node
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <div className="panel">
          <h4 style={{ marginTop: 0 }}>Validation Status</h4>
          {!validationResult ? (
            <p className="rdms-muted">Click "Save &amp; Validate Flow" to check cycles, reachability and safety.</p>
          ) : (
            <div>
              <p>
                <strong>Status:</strong> {validationResult.valid ? 'Valid' : 'Invalid'}
              </p>
              {validationResult.errors.map((err, i) => (
                <p key={i} style={{ color: '#dc2626', margin: '4px 0' }}>
                  • {err}
                </p>
              ))}
              {(validationResult.warnings ?? []).map((w, i) => (
                <p key={i} style={{ color: '#b45309', margin: '4px 0' }}>
                  • {w}
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <h4 style={{ marginTop: 0 }}>Debug &amp; Dry-Run Simulator</h4>
          <label>
            Sample Record Data JSON
            <textarea rows={3} value={sampleJson} onChange={(e) => setSampleJson(e.target.value)} />
          </label>
          <button type="button" className="primary" style={{ marginTop: 8 }} onClick={() => void runDryRun()}>
            Run Dry-Run Simulation
          </button>
          {dryRunTrace && (
            <ol style={{ marginTop: 8, paddingLeft: 18 }}>
              {dryRunTrace.map((t, idx) => (
                <li key={idx} style={{ marginBottom: 4 }}>
                  <strong>{t.label}</strong> ({t.nodeType}){t.outcome ? ` -> ${t.outcome}` : ''}: {t.note}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
