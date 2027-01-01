// Synthetic component fixture only. Never imported by the application.
import React, { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from '@sv/api-client';
import { DEFAULT_BRANDING, type TenantContext, type TenantSummary } from '@sv/shared-types';
import { RdmsWorkspace } from '../../apps/client-web/src/RdmsWorkspace.js';
import '../../packages/ui/src/styles.css';
import '../../apps/client-web/src/client-workspace.css';
import '../../packages/ui/src/enterprise.css';
import '../../apps/client-web/src/premium-v3.css';

const api = createApiClient({ baseUrl: '/v1', getAccessToken: async () => null });
function Fixture() {
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');
  const onMessage = useCallback((value: string) => setMessage(value), []);
  const member = new URLSearchParams(location.search).has('member');
  const ctx = {
    role: member ? 'MEMBER' : 'OWNER',
    uiMode: mode,
    features: ['sales', 'inventory', 'purchase', 'accounting', 'distribution'],
    license: { status: 'ACTIVE' }
  } as TenantContext;
  return (
    <>
      <div role="status" style={{ position: 'fixed', bottom: 0, zIndex: 100 }}>
        {message}
      </div>
      <RdmsWorkspace
        tenantId="synthetic"
        tenants={[{ id: 'synthetic', name: 'Synthetic QA distributor' } as TenantSummary]}
        ctx={ctx}
        api={api}
        userEmail="qa@example.invalid"
        branding={DEFAULT_BRANDING}
        onMessage={onMessage}
        onPreference={async (value) => setMode(value)}
        onSetupMfa={() => setMessage('MFA entry point')}
        onSwitchWorkspace={() => setMessage('Workspace entry point')}
        onSignOutAll={() => setMessage('Sign out all entry point')}
      />
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
