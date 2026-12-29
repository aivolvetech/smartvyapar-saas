import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';

type Step = {
  key: string;
  title: string;
  status: string;
  optional: boolean;
  dependsOn: string[];
  whyRequired: string;
  simpleExplanation: string;
  setupRoute: string;
  importEntity: string | null;
  tourKey: string | null;
};
type Wizard = {
  businessType: string;
  currentStepKey: string;
  completionPercent: number;
  overallReady: boolean;
  steps: Step[];
};
export function GettingStartedWizard({
  api,
  tenantId,
  organizationId,
  onNavigate
}: {
  api: ReturnType<typeof createApiClient>;
  tenantId: string;
  organizationId: string;
  onNavigate: (route: string) => void;
}) {
  const [wizard, setWizard] = useState<Wizard | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setWizard(null);
    setError('');
    void api
      .getM11Wizard(tenantId, organizationId || undefined)
      .then((value) => {
        if (active) setWizard(value as unknown as Wizard);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Setup guide unavailable.');
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, organizationId, reload]);
  async function update(change: {
    businessType?: string;
    currentStepKey?: string;
    skipStepKey?: string;
  }) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await api.updateM11Wizard(tenantId, change);
      // PATCH returns tenant-wide readiness. Re-read the selected organization.
      setWizard(
        (await api.getM11Wizard(tenantId, organizationId || undefined)) as unknown as Wizard
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save setup progress.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const selected =
    wizard?.steps.find((step) => step.key === wizard.currentStepKey) ??
    wizard?.steps.find((step) => step.status === 'PENDING') ??
    wizard?.steps[0];
  const prerequisites =
    selected?.dependsOn
      .map((key) => wizard?.steps.find((step) => step.key === key))
      .filter((step) => step && step.status !== 'COMPLETE') ?? [];
  return (
    <section className="panel onboarding-card" aria-label="Getting started wizard" aria-busy={busy}>
      <div className="panel-heading">
        <h3>Getting started</h3>
        <button type="button" disabled={busy} onClick={() => setReload((value) => value + 1)}>
          Refresh setup
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!wizard && !error && <p role="status">Loading your saved setup…</p>}
      {wizard && (
        <>
          <p>
            {wizard.overallReady
              ? 'Your required setup is ready. You can review any step.'
              : 'Resume where you left off. Completed setup does not need repeating.'}
          </p>
          <label>
            Business type
            <select
              value={wizard.businessType}
              disabled={busy}
              onChange={(event) => void update({ businessType: event.target.value })}
            >
              {['RETAILER', 'WHOLESALER', 'DISTRIBUTOR', 'MANUFACTURER', 'TRADING'].map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
          </label>
          <p>{wizard.completionPercent}% of required setup complete</p>
          <progress
            max={100}
            value={wizard.completionPercent}
            aria-label="Required setup completion"
          />
          <label>
            Setup steps
            <select
              value={selected?.key}
              disabled={busy}
              onChange={(event) => void update({ currentStepKey: event.target.value })}
            >
              {wizard.steps.map((step, index) => (
                <option key={step.key} value={step.key}>
                  {index + 1}. {step.title} · {step.status}
                  {step.optional ? ' (optional)' : ''}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <article>
              <h4>{selected.title}</h4>
              <p>{selected.simpleExplanation}</p>
              <p className="field-hint">{selected.whyRequired}</p>
              {!!prerequisites.length && (
                <p role="status">
                  Complete first: {prerequisites.map((step) => step!.title).join(', ')}. Optional
                  skipped steps can still be prerequisites for later actions.
                </p>
              )}
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onNavigate(selected.setupRoute)}
                >
                  Create manually / open setup
                </button>
                {selected.importEntity && (
                  <button
                    type="button"
                    onClick={() =>
                      document
                        .getElementById('smart-import-center')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    }
                  >
                    Import data
                  </button>
                )}
                <button type="button" onClick={() => onNavigate(`guide:${selected.tourKey ?? ''}`)}>
                  Show me how
                </button>
                <button type="button" onClick={() => onNavigate('practice:open')}>
                  Try a demo
                </button>
                {selected.optional && selected.status === 'PENDING' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void update({
                        skipStepKey: selected.key,
                        currentStepKey: wizard.steps.find(
                          (step) => step.key !== selected.key && step.status === 'PENDING'
                        )?.key
                      })
                    }
                  >
                    Skip optional step
                  </button>
                )}
              </div>
            </article>
          )}
          <details>
            <summary>All {wizard.steps.length} setup steps</summary>
            <ol>
              {wizard.steps.map((step) => (
                <li key={step.key}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void update({ currentStepKey: step.key })}
                  >
                    {step.title}
                  </button>{' '}
                  — {step.status}
                  {step.optional ? ' · optional' : ' · required'}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}
