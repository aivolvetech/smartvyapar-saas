import React, { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { TenantSubscriptionOverviewDto, TenantUserDto } from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export interface SubscriptionConsoleProps {
  tenantId: string;
  users: TenantUserDto[];
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}

export function SubscriptionConsole({
  tenantId,
  users,
  api,
  onMessage
}: SubscriptionConsoleProps) {
  const [overview, setOverview] = useState<TenantSubscriptionOverviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedTypeId, setSelectedTypeId] = useState('');
  const [transferToId, setTransferToId] = useState('');
  const [reqSeats, setReqSeats] = useState(10);
  const [reqNotes, setReqNotes] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const data = await api.getTenantSubscriptionOverview(tenantId);
      setOverview(data);
      if (data.licenseTypes[0] && !selectedTypeId) {
        setSelectedTypeId(data.licenseTypes[0].id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load subscription overview.', 'error');
    } finally {
      setBusy(false);
    }
  }, [api, tenantId, selectedTypeId, onMessage]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(fn: () => Promise<void>, successMsg: string) {
    setBusy(true);
    try {
      await fn();
      onMessage(successMsg, 'success');
      await load();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!overview) {
    return <p className="eyebrow">Loading subscription and license details...</p>;
  }

  return (
    <div>
      <div className="cards">
        <div className="panel">
          <p>My Subscription</p>
          <h2>{overview.subscription?.plan_name ?? 'None'}</h2>
          <small>
            {overview.subscription
              ? `${overview.subscription.status} · ${overview.subscription.billing_cycle} · Ends ${overview.subscription.ends_at}`
              : 'No active subscription'}
          </small>
        </div>
        <div className="panel">
          <p>Purchased / Assigned</p>
          <h2>
            {overview.license ? `${overview.license.seats} / ${overview.license.assigned}` : '0 / 0'}
          </h2>
          <small>Available seats: {overview.license?.available ?? 0}</small>
        </div>
        <div className="panel">
          <p>Enabled Modules</p>
          <h2>{overview.enabledFeatures.length}</h2>
          <small>{overview.enabledFeatures.join(', ') || 'None'}</small>
        </div>
      </div>

      <h3>User License Assignment & Transfer</h3>
      <div className="actions">
        <select value={selectedUserId} onChange={(e) => setSelectedUserId(e.target.value)}>
          <option value="">Select User</option>
          {users.map((u) => (
            <option key={u.user_id} value={u.user_id}>
              {u.email || u.user_id}
            </option>
          ))}
        </select>
        <select value={selectedTypeId} onChange={(e) => setSelectedTypeId(e.target.value)}>
          <option value="">Select License Type</option>
          {overview.licenseTypes.map((lt) => (
            <option key={lt.id} value={lt.id}>
              {lt.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="primary"
          disabled={busy || !selectedUserId}
          onClick={() =>
            void runAction(
              () =>
                api
                  .assignUserLicense(tenantId, {
                    userId: selectedUserId,
                    licenseTypeId: selectedTypeId || undefined
                  })
                  .then(() => {}),
              'License assigned.'
            )
          }
        >
          Assign License
        </button>
        <button
          type="button"
          disabled={busy || !selectedUserId}
          onClick={() =>
            void runAction(
              () => api.revokeUserLicense(tenantId, { userId: selectedUserId }).then(() => {}),
              'License revoked.'
            )
          }
        >
          Revoke License
        </button>
      </div>

      <div className="actions" style={{ marginTop: 10 }}>
        <select value={transferToId} onChange={(e) => setTransferToId(e.target.value)}>
          <option value="">Transfer To User</option>
          {users.map((u) => (
            <option key={u.user_id} value={u.user_id}>
              {u.email || u.user_id}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || !selectedUserId || !transferToId}
          onClick={() =>
            void runAction(
              () =>
                api
                  .transferUserLicense(tenantId, {
                    fromUserId: selectedUserId,
                    toUserId: transferToId
                  })
                  .then(() => {}),
              'License transferred.'
            )
          }
        >
          Transfer License
        </button>
      </div>

      <h3>Usage Limits</h3>
      {overview.quotas.length === 0 ? (
        <p>No custom quota limits configured yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Metric</th><th>Used</th><th>Limit</th></tr>
          </thead>
          <tbody>
            {overview.quotas.map((q) => (
              <tr key={q.metric_code}>
                <td>{q.metric_code}</td>
                <td>{q.used_count}</td>
                <td>{q.limit_value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Request Plan / Seat Upgrade</h3>
      <p>Commercial subscription limits are governed by AIVOLVE Tech Platform Administration.</p>
      <div className="actions">
        <input
          type="number"
          min={1}
          value={reqSeats}
          onChange={(e) => setReqSeats(Number(e.target.value))}
          placeholder="Requested seats"
        />
        <input
          value={reqNotes}
          onChange={(e) => setReqNotes(e.target.value)}
          placeholder="Business justification"
        />
        <button
          type="button"
          className="primary"
          disabled={busy || !overview.subscription?.plan_id}
          onClick={() =>
            void runAction(
              () =>
                api
                  .submitUpgradeRequest(tenantId, {
                    targetPlanId: overview.subscription!.plan_id,
                    requestedSeats: reqSeats,
                    notes: reqNotes
                  })
                  .then(() => {
                    setReqNotes('');
                  }),
              'Upgrade request submitted for platform review.'
            )
          }
        >
          Submit Upgrade Request
        </button>
      </div>
    </div>
  );
}
