import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  AuditLogDto,
  LicenseHistoryDto,
  TenantAuthEventDto,
  TenantSecuritySessionDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function SecurityCenterPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [tab, setTab] = useState<'sessions' | 'auth' | 'audit' | 'licenses' | 'm07'>('sessions');
  const [sessions, setSessions] = useState<TenantSecuritySessionDto[]>([]);
  const [authEvents, setAuthEvents] = useState<TenantAuthEventDto[]>([]);
  const [audits, setAudits] = useState<AuditLogDto[]>([]);
  const [auditFilter, setAuditFilter] = useState<'ALL' | 'PERMISSIONS'>('ALL');
  const [licHistory, setLicHistory] = useState<LicenseHistoryDto[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [s, e, a, lh] = await Promise.all([
        api.listSecuritySessions(tenantId),
        api.listSecurityAuthEvents(tenantId),
        api.listSecurityAuditLogs(tenantId, auditFilter),
        api.listTenantLicenseHistory(tenantId)
      ]);
      setSessions(s);
      setAuthEvents(e);
      setAudits(a);
      setLicHistory(lh);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load Security Center data.', 'error');
    }
  }, [api, tenantId, auditFilter, onMessage]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const failedLogins = authEvents.filter((e) => e.event_type === 'LOGIN_FAILED').length;
  const mfaActiveSessions = sessions.filter((s) => s.aal === 'aal2').length;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="rdms-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        <div className="rdms-kpi">
          <span>Active Sessions</span>
          <strong>{sessions.length}</strong>
          <small>{mfaActiveSessions} verified MFA (aal2)</small>
        </div>
        <div className="rdms-kpi">
          <span>Failed Logins</span>
          <strong>{failedLogins}</strong>
          <small>Recent tenant identity events</small>
        </div>
        <div className="rdms-kpi">
          <span>Immutable Audits</span>
          <strong>{audits.length}</strong>
          <small>Append-only control trail</small>
        </div>
        <div className="rdms-kpi">
          <span>License Changes</span>
          <strong>{licHistory.length}</strong>
          <small>Commercial & seat history</small>
        </div>
      </div>

      <div className="actions">
        <button type="button" className={tab === 'sessions' ? 'primary' : ''} onClick={() => setTab('sessions')}>
          Active Sessions & MFA ({sessions.length})
        </button>
        <button type="button" className={tab === 'auth' ? 'primary' : ''} onClick={() => setTab('auth')}>
          Login & Failed Auth History ({authEvents.length})
        </button>
        <button type="button" className={tab === 'audit' ? 'primary' : ''} onClick={() => setTab('audit')}>
          Admin & Permission Audit ({audits.length})
        </button>
        <button type="button" className={tab === 'licenses' ? 'primary' : ''} onClick={() => setTab('licenses')}>
          License Change History ({licHistory.length})
        </button>
        <button type="button" className={tab === 'm07' ? 'primary' : ''} onClick={() => setTab('m07')}>
          M07 Schema Readiness
        </button>
        <button type="button" onClick={() => void loadAll()}>
          Refresh
        </button>
      </div>

      {tab === 'sessions' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Active Sessions (Session Tokens Redacted Server-Side)</h3>
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>MFA Enrolled</th>
                <th>Assurance</th>
                <th>IP</th>
                <th>User Agent</th>
                <th>Expires</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.session_id}>
                  <td>
                    {s.display_name || s.email}
                    <div className="rdms-muted">{s.email}</div>
                  </td>
                  <td>{s.mfa_enabled ? 'Yes' : 'No'}</td>
                  <td>
                    <span className="badge">{s.aal.toUpperCase()}</span>
                  </td>
                  <td>{s.ip_address ?? '—'}</td>
                  <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.user_agent ?? '—'}
                  </td>
                  <td>{new Date(s.expires_at).toLocaleString()}</td>
                  <td>
                    <button
                      type="button"
                      onClick={() =>
                        void api
                          .revokeSecuritySession(tenantId, { userId: s.user_id, sessionId: s.session_id })
                          .then(() => {
                            onMessage(`Session revoked for ${s.email}.`, 'success');
                            return loadAll();
                          })
                          .catch((err: unknown) => onMessage(err instanceof Error ? err.message : 'Revoke failed.', 'error'))
                      }
                    >
                      Revoke Session
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'auth' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Authentication, MFA & Failed Login Events</h3>
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Email</th>
                <th>Event</th>
                <th>IP Address</th>
                <th>Client</th>
              </tr>
            </thead>
            <tbody>
              {authEvents.map((ev) => (
                <tr key={ev.id}>
                  <td>{new Date(ev.created_at).toLocaleString()}</td>
                  <td>{ev.email || '—'}</td>
                  <td>
                    <span className={ev.event_type === 'LOGIN_FAILED' ? 'setup-tag danger' : 'setup-tag'}>
                      {ev.event_type}
                    </span>
                  </td>
                  <td>{ev.ip_address ?? '—'}</td>
                  <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ev.user_agent ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'audit' && (
        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Immutable Administrative & Permission Audit Logs</h3>
            <select
              style={{ maxWidth: 240 }}
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value as 'ALL' | 'PERMISSIONS')}
            >
              <option value="ALL">All Tenant Admin Actions</option>
              <option value="PERMISSIONS">Permission, Role & Profile Changes</option>
            </select>
          </div>
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Actor</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.created_at).toLocaleString()}</td>
                  <td>
                    <code>{a.action}</code>
                  </td>
                  <td>
                    {a.entity_type ?? '—'} {a.entity_id ? `(${a.entity_id.slice(0, 8)}…)` : ''}
                  </td>
                  <td>{a.actor.slice(0, 8)}…</td>
                  <td>{a.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'licenses' && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>License Assignment & Capacity History</h3>
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Target User</th>
                <th>Actor</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {licHistory.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.created_at).toLocaleString()}</td>
                  <td>{h.action}</td>
                  <td>{h.user_id ? `${h.user_id.slice(0, 8)}…` : 'Tenant Pool'}</td>
                  <td>{h.actor.slice(0, 8)}…</td>
                  <td>{h.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'm07' && (
        <div className="panel">
          <span className="rdms-status">M07 FOUNDATION ONLY — NOT YET ACTIVE</span>
          <h3>Extensible Object & Metadata Contracts</h3>
          <p className="rdms-muted">
            Type-safe metadata contracts have been prepared in <code>@sv/shared-types</code> for M07 without activating runtime custom schemas:
          </p>
          <ul>
            <li><code>CustomObjectMetadata</code> — tenant-customizable object definitions with audit & branch scoping flags</li>
            <li><code>CustomFieldMetadata</code> — typed fields (TEXT, NUMBER, DECIMAL, PICKLIST, LOOKUP)</li>
            <li><code>PageLayoutMetadata</code> & <code>RecordTypeMetadata</code> — UI layout and record-type contracts</li>
            <li><code>ListViewMetadata</code> & <code>ValidationRuleMetadata</code> — list columns and server validation contracts</li>
          </ul>
        </div>
      )}
    </div>
  );
}
