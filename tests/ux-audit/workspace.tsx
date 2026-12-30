// Audit-only fixture. No authentication, persistence or authorization is simulated as real.
import React, { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { DEFAULT_BRANDING, type TenantContext, type TenantSummary } from '@sv/shared-types';
import { RecordList } from '@sv/ui';
import { RdmsWorkspace } from '../../apps/client-web/src/RdmsWorkspace.js';
import { GettingStartedWizard } from '../../apps/client-web/src/setup/GettingStartedWizard.js';
import { SmartImportCenter } from '../../apps/client-web/src/components/SmartImportCenter.js';
import { VyaparAiDrawer } from '../../apps/client-web/src/components/VyaparAiDrawer.js';
import '../../packages/ui/src/styles.css';
import '../../apps/client-web/src/client-workspace.css';
import '../../packages/ui/src/enterprise.css';
import '../../apps/client-web/src/premium-v3.css';

const api = createApiClient({ baseUrl: '/v1', getAccessToken: async () => null });
const params = new URLSearchParams(location.search);
const records = Array.from({ length: 1000 }, (_, index) => ({ id: `synthetic-${index}`, name: `AUDIT-${String(index).padStart(4, '0')} Synthetic FMCG product`, status: index % 3 ? 'ACTIVE' : 'INACTIVE' }));
function Fixture() {
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');
  const [assistant, setAssistant] = useState(false);
  const onMessage = useCallback((value: string) => setMessage(value), []);
  const ctx = { role: 'OWNER', uiMode: mode, features: ['sales_management', 'purchase_management', 'inventory', 'accounting', 'distribution_management', 'product_catalog', 'customer_management', 'supplier_management', 'pricing_management', 'tax_configuration', 'smart_onboarding', 'smart_import', 'vyapar_ai_assistant'], license: { status: 'ACTIVE' } } as TenantContext;
  if (params.has('table')) return <main className="rdms-app" style={{ display: 'block', padding: 20 }}><h1>Synthetic 1,000-record component benchmark</h1><RecordList records={records}/></main>;
  if (params.has('m11')) return <div className="rdms-app" style={{ display: 'block' }}><header className="rdms-topbar"><strong>Synthetic M11 audit fixture</strong><button type="button" onClick={() => setAssistant(true)}>Assistant</button></header><main className="rdms-content"><div role="status">{message}</div><GettingStartedWizard api={api} tenantId="audit" organizationId="org-1" onNavigate={setMessage}/><SmartImportCenter api={api} tenantId="audit" organizationId="org-1" branchId="branch-1" warehouseId="warehouse-1" onMessage={onMessage}/></main><VyaparAiDrawer open={assistant} onClose={() => setAssistant(false)} tenantId="audit" api={api} currentRoute="setup-onboarding" onNavigate={setMessage}/></div>;
  return <><div role="status" aria-live="polite" style={{ position: 'fixed', bottom: 0, zIndex: 100 }}>{message}</div><RdmsWorkspace tenantId="audit" tenants={[{ id: 'audit', name: 'Synthetic Audit Distributor' } as TenantSummary]} ctx={ctx} api={api} userEmail="audit@example.invalid" branding={DEFAULT_BRANDING} onMessage={onMessage} onPreference={async value => setMode(value)} onSetupMfa={() => setMessage('MFA entry point only — no session established')} onSwitchWorkspace={() => setMessage('Workspace entry point only')} onSignOutAll={() => setMessage('Sign-out entry point only')}/></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
