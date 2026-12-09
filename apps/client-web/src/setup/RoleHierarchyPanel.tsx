import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { RoleTreeNodeDto } from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function RoleHierarchyPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [nodes, setNodes] = useState<RoleTreeNodeDto[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedId, setSelectedId] = useState('');

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newParentId, setNewParentId] = useState('');

  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [moveParentId, setMoveParentId] = useState('');

  const loadTree = useCallback(async () => {
    try {
      const rows = await api.getRoleTree(tenantId);
      setNodes(rows);
      setExpanded((prev) => {
        const next = { ...prev };
        for (const r of rows) {
          if (next[r.id] === undefined) next[r.id] = true;
        }
        return next;
      });
      if (rows[0] && !selectedId) {
        setSelectedId(rows[0].id);
        setEditName(rows[0].name);
        setEditDesc(rows[0].description);
        setMoveParentId(rows[0].parent_role_id ?? '');
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load role hierarchy.', 'error');
    }
  }, [api, tenantId, selectedId, onMessage]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const selectedNode = nodes.find((n) => n.id === selectedId) ?? null;

  function selectNode(node: RoleTreeNodeDto) {
    setSelectedId(node.id);
    setEditName(node.name);
    setEditDesc(node.description);
    setMoveParentId(node.parent_role_id ?? '');
  }

  function renderBranch(parentId: string | null) {
    const children = nodes.filter((n) => n.parent_role_id === parentId);
    if (children.length === 0) return null;
    return children.map((node) => {
      const subCount = nodes.filter((c) => c.parent_role_id === node.id).length;
      const isExpanded = expanded[node.id] ?? true;
      return (
        <div key={node.id} style={{ marginBottom: 6 }}>
          <div
            className="setup-tree-card"
            style={{
              borderColor: node.id === selectedId ? 'var(--rdms-teal)' : undefined
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => setExpanded((e) => ({ ...e, [node.id]: !isExpanded }))}
                aria-label={`Toggle ${node.name}`}
                style={{ width: 28, padding: '2px 0' }}
              >
                {subCount > 0 ? (isExpanded ? '▾' : '▸') : '•'}
              </button>
              <div>
                <strong>{node.name}</strong> <code className="rdms-muted">{node.code}</code>
                {node.description && <div className="rdms-muted">{node.description}</div>}
              </div>
            </div>
            <div className="actions">
              <span className="badge">{node.assigned_user_count} users</span>
              {node.is_system && <span className="setup-tag">System</span>}
              <button type="button" onClick={() => selectNode(node)}>
                Configure
              </button>
            </div>
          </div>
          {subCount > 0 && isExpanded && <div className="setup-tree-branch">{renderBranch(node.id)}</div>}
        </div>
      );
    });
  }

  return (
    <div className="setup-split">
      <div className="panel" style={{ display: 'grid', gap: 14 }}>
        <h3 style={{ margin: 0 }}>Create Role</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              try {
                const created = await api.createRole(tenantId, {
                  code: newCode,
                  name: newName,
                  ...(newDesc ? { description: newDesc } : {})
                } as { code: string; name: string });
                if (newParentId) {
                  await api.moveRole(tenantId, created.id, newParentId);
                }
                setNewCode('');
                setNewName('');
                setNewDesc('');
                setNewParentId('');
                onMessage('Role created in hierarchy.', 'success');
                await loadTree();
              } catch (err: unknown) {
                onMessage(err instanceof Error ? err.message : 'Unable to create role.', 'error');
              }
            })();
          }}
          style={{ display: 'grid', gap: 8 }}
        >
          <label>
            Role Code (UPPER_SNAKE)
            <input required value={newCode} onChange={(e) => setNewCode(e.target.value.toUpperCase())} placeholder="REGIONAL_MGR" />
          </label>
          <label>
            Role Name
            <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Regional Manager" />
          </label>
          <label>
            Description
            <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Oversees regional branches" />
          </label>
          <label>
            Reports To (Parent Role)
            <select value={newParentId} onChange={(e) => setNewParentId(e.target.value)}>
              <option value="">Top-level (Root)</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name} ({n.code})
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="primary">
            Add Role
          </button>
        </form>

        {selectedNode && (
          <div style={{ borderTop: '1px solid var(--rdms-border)', paddingTop: 12, display: 'grid', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Edit Selected Role: {selectedNode.code}</h4>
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
                    await api.updateRole(tenantId, selectedNode.id, { name: editName, description: editDesc });
                    onMessage('Role updated.', 'success');
                    await loadTree();
                  } catch (err: unknown) {
                    onMessage(err instanceof Error ? err.message : 'Update failed.', 'error');
                  }
                })()
              }
            >
              Save Role Details
            </button>

            <label>
              Move Under Parent (Cycle-Protected)
              <select value={moveParentId} onChange={(e) => setMoveParentId(e.target.value)}>
                <option value="">Root (No Parent)</option>
                {nodes
                  .filter((n) => n.id !== selectedNode.id)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} ({n.code})
                    </option>
                  ))}
              </select>
            </label>
            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  void (async () => {
                    try {
                      await api.moveRole(tenantId, selectedNode.id, moveParentId || null);
                      onMessage('Role hierarchy position updated.', 'success');
                      await loadTree();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Move rejected.', 'error');
                    }
                  })()
                }
              >
                Move Role
              </button>
              <button
                type="button"
                disabled={selectedNode.is_system}
                onClick={() =>
                  void (async () => {
                    try {
                      await api.deleteRole(tenantId, selectedNode.id);
                      setSelectedId('');
                      onMessage('Role deleted.', 'success');
                      await loadTree();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Cannot delete role.', 'error');
                    }
                  })()
                }
              >
                Delete Role
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Visual Organizational Role Tree</h3>
            <small className="rdms-muted">
              Reporting hierarchy governs data-sharing foundation without bypassing object, field, or license gates.
            </small>
          </div>
          <button type="button" onClick={() => void loadTree()}>
            Refresh Tree
          </button>
        </div>
        {nodes.length === 0 ? (
          <p className="rdms-empty">No roles defined yet. Create a root role on the left.</p>
        ) : (
          renderBranch(null)
        )}
      </div>
    </div>
  );
}
