import { useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { BusinessStructure, SetupChoice, SetupPlan, SetupScope } from './businessSetup.js';
import { executeBusinessSetup, indiaBusinessDate, planBusinessSetup } from './businessSetup.js';
import './quick-business-setup.css';

type Api = ReturnType<typeof createApiClient>;
const initialChoice: SetupChoice = { organizationId: '', branchId: '', warehouseId: '', branchName: 'Main Branch', warehouseName: 'Main Warehouse' };

export function QuickBusinessSetup({ api, tenantId, data, loading, error, onRefresh, onComplete, onAdvanced, onCompany, onBusyChange, onReadiness }: {
  api: Api; tenantId: string; data: BusinessStructure; loading: boolean; error: string;
  onRefresh: () => Promise<boolean>; onComplete: (scope?: SetupScope) => Promise<boolean>;
  onAdvanced: () => void; onCompany: () => void; onBusyChange?: (busy: boolean) => void; onReadiness?: () => void;
}) {
  const [choice, setChoice] = useState(initialChoice);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState('');
  const [notice, setNotice] = useState('');
  const [success, setSuccess] = useState(false);
  const lock = useRef(false);
  const activeOrgs = data.orgs.filter(item => item.active);
  const orgId = choice.organizationId || (activeOrgs.length === 1 ? activeOrgs[0]!.id : '');
  const activeBranches = data.branches.filter(item => item.active && item.organization_id === orgId);
  const branchId = choice.branchId || (activeBranches.length === 1 ? activeBranches[0]!.id : '');
  const activeWarehouses = data.warehouses.filter(item => item.active && item.organization_id === orgId && item.branch_id === branchId);
  let plan: SetupPlan | undefined;
  let reason = '';
  if (!loading && !error) {
    try { plan = planBusinessSetup(data, choice, indiaBusinessDate()); }
    catch (err) { reason = err instanceof Error ? err.message : 'Review your business structure.'; }
  }
  const remaining = plan ? [plan.branch, plan.warehouse, plan.year].filter(item => !item.id).length : 0;
  const change = (patch: Partial<SetupChoice>) => {
    setChoice(prev => ({ ...prev, ...patch })); setNotice(''); setSuccess(false);
  };
  async function run() {
    if (!plan || lock.current || loading || error) return;
    lock.current = true; setBusy(true); onBusyChange?.(true); setNotice(''); setSuccess(false);
    try {
      const scope = await executeBusinessSetup(api, tenantId, choice, plan, setStep);
      const refreshed = await onRefresh();
      const workspaceRefreshed = await onComplete(scope);
      setChoice(prev => ({ ...prev, organizationId: scope.organizationId, branchId: scope.branchId, warehouseId: scope.warehouseId }));
      setSuccess(refreshed && workspaceRefreshed);
      setNotice(refreshed && workspaceRefreshed ? 'Business location selected. Complete any remaining company, product and customer setup before trading.' : 'Setup was processed, but verification or workspace refresh was incomplete. Refresh before continuing.');
    } catch (err) {
      setNotice(`${err instanceof Error ? err.message : 'Setup failed.'} Any completed steps are retained. Refresh and review before trying again.`);
      await onRefresh();
      await onComplete();
    } finally { lock.current = false; setBusy(false); onBusyChange?.(false); setStep(''); }
  }
  return (
    <section className="sv-business-setup" aria-label="Quick business setup">
      <div className="panel sv-bs-header">
        <div><span className="sv-bs-eyebrow">BUSINESS ESSENTIALS</span><h3>Get your business ready</h3><p>Use your existing organization and set up the missing branch, godown and financial year in one action.</p></div>
        <button type="button" onClick={onAdvanced} disabled={busy}>Advanced structure →</button>
      </div>
      {loading ? <div className="panel" role="status">Checking existing business settings…</div> : error ? (
        <div className="panel" role="alert">{error} <button type="button" onClick={() => void onRefresh()}>Retry</button></div>
      ) : (
        <form className="panel sv-bs-form" onSubmit={e => { e.preventDefault(); void run(); }}>
          <div className="sv-bs-heading"><h3>1. Business location</h3><span className="sv-bs-tag">{activeOrgs.length} active organizations</span></div>
          <fieldset disabled={busy} className="sv-bs-fields">
            <label>Company / Organization<select value={orgId} onChange={e => change({ organizationId: e.target.value, branchId: '', warehouseId: '' })}>
              <option value="">Select organization</option>{activeOrgs.map(item => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}
            </select></label>
            {orgId && (activeBranches.length ? <label>Branch<select value={branchId} onChange={e => change({ branchId: e.target.value, warehouseId: '' })}><option value="">Select branch</option>{activeBranches.map(item => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}</select></label> : <label>Branch name<input required maxLength={160} value={choice.branchName} onChange={e => change({ branchName: e.target.value })}/></label>)}
            {orgId && (branchId || !activeBranches.length) && (activeWarehouses.length ? <label>Warehouse / Godown<select value={choice.warehouseId || (activeWarehouses.length === 1 ? activeWarehouses[0]!.id : '')} onChange={e => change({ warehouseId: e.target.value })}><option value="">Select warehouse</option>{activeWarehouses.map(item => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}</select></label> : <label>Warehouse / Godown name<input required maxLength={160} value={choice.warehouseName} onChange={e => change({ warehouseName: e.target.value })}/></label>)}
          </fieldset>
          <div className="sv-bs-heading"><h3>2. Review automatic setup</h3>{plan && <span className="sv-bs-tag">{3 - remaining} of 3 configured</span>}</div>
          {reason && <p className="sv-bs-warning" role="status">{reason}</p>}
          {plan && <div className="sv-bs-checklist">
            {[{ label: 'Branch', ...plan.branch }, { label: 'Warehouse / Godown', ...plan.warehouse }, { label: 'Financial year', ...plan.year, name: `${plan.year.startsOn} – ${plan.year.endsOn}` }].map(item => (
              <div className="sv-bs-item" key={item.label}><div><strong>{item.label}</strong><p>{item.name} <small>({item.code})</small></p></div><span className={item.id ? 'sv-bs-existing' : 'sv-bs-pending'}>{item.id ? 'Already configured' : 'Will create'}</span></div>
            ))}
          </div>}
          <p className="sv-bs-hint">Suggests the Indian April–March financial year only when no year covers today. Existing records, tax settings, financial balances and security policies are not changed. Successful setup selects this location in the workspace.</p>
          {notice && <p role="status" className={success ? 'sv-bs-existing sv-bs-notice' : 'sv-bs-warning'}>{notice}</p>}
          <div className="sv-bs-actions">
            <button type="button" onClick={onCompany} disabled={busy}>Company & GST details</button>
            <button type="submit" className="primary" disabled={busy || !plan}>{busy ? step || 'Checking setup…' : remaining ? 'Create missing essentials' : plan ? 'Use this location' : 'Review setup'}</button>
          </div>
          {plan && !remaining && <div className="sv-bs-actions"><p className="sv-bs-hint">Location and financial year are configured. Product, customer, tax and opening-stock setup may still be required.</p>{onReadiness && <button type="button" onClick={onReadiness} disabled={busy}>Continue to Go-live Readiness →</button>}</div>}
        </form>
      )}
    </section>
  );
}
