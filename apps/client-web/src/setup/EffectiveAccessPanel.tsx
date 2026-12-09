import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { EffectiveAccessReportDto, TenantUserDto } from '@sv/shared-types';
import { RecordDetail } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

export function EffectiveAccessPanel({
  tenantId,
  api,
  initialUserId,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  initialUserId?: string;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [selectedUserId, setSelectedUserId] = useState(initialUserId ?? '');
  const [report, setReport] = useState<EffectiveAccessReportDto | null>(null);
  const [filterText, setFilterText] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialUserId) setSelectedUserId(initialUserId);
  }, [initialUserId]);

  useEffect(() => {
    void api
      .listTenantUsers(tenantId)
      .then((list) => {
        setUsers(list);
        if (!selectedUserId && list[0]) {
          setSelectedUserId(list[0].user_id);
        }
      })
      .catch((err: unknown) => {
        onMessage(err instanceof Error ? err.message : 'Unable to load tenant users.', 'error');
      });
  }, [api, tenantId, selectedUserId, onMessage]);

  const evaluate = useCallback(
    async (userId: string) => {
      if (!userId) return;
      setLoading(true);
      try {
        const res = await api.getUserEffectiveAccess(tenantId, userId);
        setReport(res);
      } catch (err: unknown) {
        onMessage(err instanceof Error ? err.message : 'Unable to inspect effective access.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [api, tenantId, onMessage]
  );

  useEffect(() => {
    if (selectedUserId) {
      void evaluate(selectedUserId);
    }
  }, [selectedUserId, evaluate]);

  const filteredPermissions = (report?.effectivePermissions ?? []).filter(
    (p) =>
      !filterText ||
      p.code.toLowerCase().includes(filterText.toLowerCase()) ||
      p.objectName.toLowerCase().includes(filterText.toLowerCase())
  );

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="panel" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
        <label style={{ flex: 1, minWidth: 260, margin: 0 }}>
          Inspect User Effective Access (Evaluated Server-Side)
          <select value={selectedUserId} onChange={(e) => setSelectedUserId(e.target.value)}>
            <option value="">Select user</option>
            {users.map((u) => (
              <option key={u.user_id} value={u.user_id}>
                {u.display_name || u.email} ({u.email} · {u.role})
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="primary" disabled={!selectedUserId || loading} onClick={() => void evaluate(selectedUserId)}>
          {loading ? 'Evaluating…' : 'Re-Evaluate Access'}
        </button>
      </div>

      {report && (
        <>
          {report.denialReasons.length > 0 ? (
            <div className="message error" role="alert">
              <strong>Access Denial Reasons Detected ({report.denialReasons.length}):</strong>
              <ul style={{ margin: '6px 0 0 18px' }}>
                {report.denialReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="message" role="status">
              All account, membership, subscription, license, and entitlement checks pass for{' '}
              <strong>{report.displayName || report.email}</strong>.
            </div>
          )}

          <div className="rdms-grid-2">
            <RecordDetail
              title="Identity, Subscription & License Evaluation"
              fields={{
                'Account Status': report.accountActive ? 'ACTIVE' : 'SUSPENDED',
                'Membership Status': `${report.membershipRole ?? 'NONE'} (${report.membershipActive ? 'Active' : 'Inactive'})`,
                'Tenant Lifecycle': report.tenantStatus ?? 'UNKNOWN',
                'Subscription': `${report.subscriptionStatus ?? 'NONE'} (Ends: ${report.subscriptionEndsAt ? new Date(report.subscriptionEndsAt).toLocaleDateString() : '—'})`,
                'Assigned License': report.licenseTypeName
                  ? `${report.licenseTypeName} [${report.licenseStatus}]`
                  : report.licenseStatus ?? 'UNLICENSED',
                'License Expires': report.licenseExpiresAt ? new Date(report.licenseExpiresAt).toLocaleDateString() : '—',
                'Read-Only Enforced': report.isReadOnly ? 'Yes (Writes Blocked)' : 'No'
              }}
            />

            <RecordDetail
              title="RBAC Assignments & Organizational Scope"
              fields={{
                'Assigned Profile': report.profile ? `${report.profile.name} (${report.profile.code})` : 'None',
                'Role Hierarchy Node': report.roleHierarchy ? `${report.roleHierarchy.name} (${report.roleHierarchy.code})` : 'None',
                'Permission Sets': report.permissionSets.map((p) => p.name).join(', ') || 'None',
                'Allowed License Modules': report.allowedModules.join(', ') || 'All Entitled',
                'Enabled Tenant Features': report.enabledTenantFeatures.join(', ') || 'Core Only',
                'Organizations': report.organizationScope.map((o) => `${o.code} (${o.name})`).join(', ') || 'None',
                'Branch Scope': report.branchScope.map((b) => b.code).join(', ') || (report.membershipRole === 'OWNER' || report.membershipRole === 'ADMIN' ? 'All Tenant Branches' : 'Unscoped'),
                'Warehouse Scope': report.warehouseScope.map((w) => w.code).join(', ') || (report.membershipRole === 'OWNER' || report.membershipRole === 'ADMIN' ? 'All Tenant Warehouses' : 'Unscoped')
              }}
            />
          </div>

          <div className="panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>
                Effective Object & System Permissions ({report.effectivePermissions.length})
              </h3>
              <input
                style={{ maxWidth: 260 }}
                placeholder="Filter permission or object…"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
            </div>
            <table>
              <thead>
                <tr>
                  <th>Permission Code</th>
                  <th>Object</th>
                  <th>Action</th>
                  <th>Source Attribution</th>
                </tr>
              </thead>
              <tbody>
                {filteredPermissions.map((p) => (
                  <tr key={p.code}>
                    <td>
                      <code>{p.code}</code>
                    </td>
                    <td>{p.objectName}</td>
                    <td>{p.action}</td>
                    <td>
                      {p.sources.map((src) => (
                        <span key={src} className="setup-tag">
                          {src}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Effective Field-Level Security ({report.fieldPermissions.length})</h3>
            {report.fieldPermissions.length === 0 ? (
              <p className="rdms-muted">No profile field-level security overrides configured for this user.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Object</th>
                    <th>Field</th>
                    <th>Read</th>
                    <th>Edit</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {report.fieldPermissions.map((fp) => (
                    <tr key={`${fp.objectName}.${fp.fieldName}`}>
                      <td>{fp.objectName}</td>
                      <td>{fp.fieldName}</td>
                      <td>{fp.canRead ? 'Allowed' : 'Hidden'}</td>
                      <td>{fp.canEdit ? 'Allowed' : 'Read-Only'}</td>
                      <td>{fp.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
