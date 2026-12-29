// Isolated component acceptance. All HTTP responses are supplied by Playwright.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { SmartImportCenter } from '../../apps/client-web/src/components/SmartImportCenter.js';
import { SmartImportCenter as BeforeImport } from './m11-before.generated.js';
import { GettingStartedWizard } from '../../apps/client-web/src/setup/GettingStartedWizard.js';
import { VyaparAiDrawer } from '../../apps/client-web/src/components/VyaparAiDrawer.js';
import { TenantAiSettings } from '../../apps/platform-admin/src/TenantAiSettings.js';
import '../../packages/ui/src/styles.css';
import '../../apps/client-web/src/client-workspace.css';
import '../../apps/client-web/src/components/m11.css';
import '../../packages/ui/src/enterprise.css';
import '../../apps/client-web/src/premium-v3.css';
const api = createApiClient({ baseUrl: '/v1', getAccessToken: async () => null });
function Fixture() {
  const [branch, setBranch] = useState('branch-1');
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const [route, setRoute] = useState('setup-onboarding');
  const before = new URLSearchParams(location.search).has('before');
  const Import = before ? BeforeImport : SmartImportCenter;
  return (
    <div className={`rdms-app ${open ? 'm11-assistant-open' : ''}`} style={{ display: 'block' }}>
      <header className="rdms-topbar">
        <strong>Smart Vyapar RDMS · synthetic QA</strong>
        <button type="button" onClick={() => setOpen(true)}>
          Open assistant
        </button>
      </header>
      <main className="rdms-main" style={{ margin: 0, padding: 16 }}>
        <p role="status">{message}</p>
        <p>Current route: {route}</p>
        <button
          type="button"
          onClick={() => setBranch((value) => (value === 'branch-1' ? 'branch-2' : 'branch-1'))}
        >
          Change scope
        </button>
        <GettingStartedWizard
          api={api}
          tenantId="synthetic"
          organizationId="organization-1"
          onNavigate={setRoute}
        />
        <Import
          tenantId="synthetic"
          api={api}
          organizationId="organization-1"
          branchId={branch}
          onMessage={setMessage}
        />
        <TenantAiSettings api={api} tenantId="synthetic" />
      </main>
      <VyaparAiDrawer
        open={open}
        onClose={() => setOpen(false)}
        tenantId="synthetic"
        api={api}
        currentRoute={route}
        onNavigate={setRoute}
      />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
