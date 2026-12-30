import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
type Config = {
  ai_enabled: boolean;
  provider_mode: string;
  monthly_request_quota: number;
  daily_rate_limit: number;
  retention_days: number;
  requests_this_month: number;
  estimated_cost_usd: string;
};
export function TenantAiSettings({
  api,
  tenantId
}: {
  api: ReturnType<typeof createApiClient>;
  tenantId: string;
}) {
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    setConfig(null);
    setError('');
    setMessage('');
    void api
      .getPlatformTenantAiConfig(tenantId)
      .then((value) => {
        if (active) setConfig(value as unknown as Config);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'AI settings unavailable.');
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, reload]);
  return (
    <section className="panel" aria-label="Tenant AI configuration">
      <h3>Vyapar AI configuration</h3>
      <p>
        These values are stored configuration. Current assistant responses use built-in guidance.
        Provider activation, tenant enablement, quota enforcement, usage metering and retention
        enforcement are not verified by the current backend.
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button type="button" disabled={busy} onClick={() => setReload((value) => value + 1)}>
        Reload AI settings
      </button>
      {!config && !error && <p role="status">Loading settings…</p>}
      {config && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (lock.current) return;
            lock.current = true;
            setBusy(true);
            setError('');
            setMessage('');
            void api
              .updatePlatformTenantAiConfig(tenantId, {
                aiEnabled: config.ai_enabled,
                providerMode: config.provider_mode,
                monthlyRequestQuota: config.monthly_request_quota,
                dailyRateLimit: config.daily_rate_limit,
                retentionDays: config.retention_days
              })
              .then((value) => {
                setConfig(value as unknown as Config);
                setMessage('Configuration saved. This does not confirm runtime enforcement.');
              })
              .catch((reason) =>
                setError(reason instanceof Error ? reason.message : 'Unable to save configuration.')
              )
              .finally(() => {
                lock.current = false;
                setBusy(false);
              });
          }}
        >
          <fieldset disabled={busy}>
            <legend>Stored settings</legend>
            <label>
              <input
                type="checkbox"
                checked={config.ai_enabled}
                onChange={(event) => setConfig({ ...config, ai_enabled: event.target.checked })}
              />{' '}
              Tenant AI enabled (configuration only)
            </label>
            <label>
              Provider mode
              <select
                value={config.provider_mode}
                onChange={(event) => setConfig({ ...config, provider_mode: event.target.value })}
              >
                {['DETERMINISTIC', 'DISABLED', 'OPENAI_COMPATIBLE', 'GEMINI'].map((mode) => (
                  <option key={mode}>{mode}</option>
                ))}
              </select>
            </label>
            {(
              [
                {
                  key: 'monthly_request_quota',
                  label: 'Monthly request quota',
                  min: 0,
                  max: 1000000
                },
                { key: 'daily_rate_limit', label: 'Daily rate limit', min: 0, max: 10000 },
                { key: 'retention_days', label: 'Retention days', min: 1, max: 365 }
              ] as const
            ).map((field) => (
              <label key={field.key}>
                {field.label}
                <input
                  required
                  type="number"
                  step={1}
                  min={field.min}
                  max={field.max}
                  value={config[field.key]}
                  onChange={(event) =>
                    setConfig({ ...config, [field.key]: Number(event.target.value) })
                  }
                />
              </label>
            ))}
            <button className="primary" type="submit">
              Save configuration
            </button>
          </fieldset>
          <p>
            Backend-reported month counter: {config.requests_this_month} · estimated cost USD:{' '}
            {config.estimated_cost_usd}. Counters are not verified metering or billing.
          </p>
        </form>
      )}
    </section>
  );
}
