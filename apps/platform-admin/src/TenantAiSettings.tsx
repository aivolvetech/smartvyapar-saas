import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';

type Config = {
  [key: string]: boolean | string | number | string[] | null;
  ai_enabled: boolean;
  bi_enabled: boolean;
  action_agent_enabled: boolean;
  multi_step_workflow_enabled: boolean;
  provider_mode: string;
  provider_model: string | null;
  allow_external_data_sharing: boolean;
  monthly_request_quota: number;
  requests_this_month: number;
  daily_rate_limit: number;
  concurrent_limit: number;
  daily_action_limit: number;
  max_workflow_steps: number;
  max_bulk_action_size: number;
  retention_days: number;
  allowed_action_categories: string[];
  restricted_action_categories: string[];
  estimated_cost_usd: string;
  input_cost_per_1k_usd: string;
  output_cost_per_1k_usd: string;
};
const defaults: Config = {
  ai_enabled: false,
  bi_enabled: true,
  action_agent_enabled: false,
  multi_step_workflow_enabled: false,
  provider_mode: 'DETERMINISTIC',
  provider_model: null,
  allow_external_data_sharing: false,
  monthly_request_quota: 500,
  requests_this_month: 0,
  daily_rate_limit: 60,
  concurrent_limit: 3,
  daily_action_limit: 100,
  max_workflow_steps: 6,
  max_bulk_action_size: 25,
  retention_days: 30,
  allowed_action_categories: [],
  restricted_action_categories: [],
  estimated_cost_usd: '0.0000',
  input_cost_per_1k_usd: '0.000150',
  output_cost_per_1k_usd: '0.000600'
};
const toggles = [
  ['ai_enabled', 'AI enabled'],
  ['bi_enabled', 'Business Intelligence enabled'],
  ['action_agent_enabled', 'Action Agent enabled'],
  ['multi_step_workflow_enabled', 'Multi-step workflow enabled']
] as const;
const limits = [
  ['monthly_request_quota', 'Monthly request quota', 0, 1000000],
  ['daily_rate_limit', 'Daily request limit', 0, 10000],
  ['concurrent_limit', 'Concurrent request limit', 1, 20],
  ['daily_action_limit', 'Daily action limit', 0, 10000],
  ['max_workflow_steps', 'Maximum workflow steps', 1, 60],
  ['max_bulk_action_size', 'Maximum bulk action size', 1, 1000],
  ['retention_days', 'Retention days', 1, 365]
] as const;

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
    void api
      .getPlatformTenantAiConfig(tenantId)
      .then((value) => active && setConfig({ ...defaults, ...(value as Config) }))
      .catch(
        (reason) =>
          active && setError(reason instanceof Error ? reason.message : 'AI settings unavailable.')
      );
    return () => {
      active = false;
    };
  }, [api, tenantId, reload]);
  const update = (key: string, value: unknown) =>
    setConfig((current) => (current ? ({ ...current, [key]: value } as Config) : current));
  async function save() {
    if (!config || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const value = await api.updatePlatformTenantAiConfig(tenantId, {
        aiEnabled: config.ai_enabled,
        biEnabled: config.bi_enabled,
        actionAgentEnabled: config.action_agent_enabled,
        multiStepWorkflowEnabled: config.multi_step_workflow_enabled,
        providerMode: config.provider_mode,
        providerModel: config.provider_model || null,
        allowExternalDataSharing: config.allow_external_data_sharing,
        monthlyRequestQuota: config.monthly_request_quota,
        dailyRateLimit: config.daily_rate_limit,
        concurrentLimit: config.concurrent_limit,
        dailyActionLimit: config.daily_action_limit,
        maxWorkflowSteps: config.max_workflow_steps,
        maxBulkActionSize: config.max_bulk_action_size,
        retentionDays: config.retention_days,
        allowedActionCategories: config.allowed_action_categories,
        restrictedActionCategories: config.restricted_action_categories,
        inputCostPer1kUsd: config.input_cost_per_1k_usd,
        outputCostPer1kUsd: config.output_cost_per_1k_usd
      });
      setConfig({ ...config, ...(value as Config) });
      setMessage('AI configuration saved. Runtime availability remains server-authoritative.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save configuration.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel" aria-label="Tenant AI configuration">
      <h3>Vyapar AI configuration</h3>
      <p>
        Server-reported controls for Guide, Business Intelligence, authorized actions and workflows.
        Provider secrets are never exposed here.
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button type="button" disabled={busy} onClick={() => setReload((value) => value + 1)}>
        Reload settings
      </button>
      {!config && !error && <p role="status">Loading settings…</p>}
      {config && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy}>
            <legend>General AI settings</legend>
            {toggles.map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={config[key]}
                  onChange={(event) => update(key, event.target.checked)}
                />{' '}
                {label}
              </label>
            ))}
            <label>
              Provider mode
              <select
                value={config.provider_mode}
                onChange={(event) => update('provider_mode', event.target.value)}
              >
                {['DETERMINISTIC', 'DISABLED', 'OPENAI_COMPATIBLE', 'GEMINI'].map((mode) => (
                  <option key={mode}>{mode}</option>
                ))}
              </select>
            </label>
            <label>
              Provider model
              <input
                value={config.provider_model ?? ''}
                placeholder="Server default"
                onChange={(event) => update('provider_model', event.target.value || null)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={config.allow_external_data_sharing}
                onChange={(event) => update('allow_external_data_sharing', event.target.checked)}
              />{' '}
              Allow external data sharing
            </label>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Usage and limits</legend>
            {limits.map(([key, label, min, max]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={config[key]}
                  onChange={(event) => update(key, Number(event.target.value))}
                />
              </label>
            ))}
            <p>
              Current month usage: {config.requests_this_month} requests · estimated cost USD{' '}
              {config.estimated_cost_usd}
            </p>
          </fieldset>
          <button className="primary" type="submit">
            Save configuration
          </button>
        </form>
      )}
    </section>
  );
}
