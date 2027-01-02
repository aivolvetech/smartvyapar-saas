import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MfaPanel } from '../../packages/ui/src/index.js';
import '@sv/ui/styles.css';

const enrollmentUris = [
  'otpauth://totp/Smart%20Vyapar%20QA:client@example.invalid?secret=JBSWY3DPEHPK3PXP&issuer=Smart%20Vyapar%20QA',
  'otpauth://totp/Smart%20Vyapar%20QA:restart@example.invalid?secret=KRSXG5A2KRSXG5A2&issuer=Smart%20Vyapar%20QA'
];

function App() {
  const [active, setActive] = useState(true);
  const [index, setIndex] = useState(0);
  const [code, setCode] = useState('');
  return (
    <main style={{ maxWidth: 560, margin: '24px auto', padding: 16 }}>
      <button type="button" onClick={() => { setIndex((value) => (value + 1) % enrollmentUris.length); setActive(true); setCode(''); }}>
        Restart enrollment
      </button>{' '}
      <button type="button" onClick={() => setActive(false)}>Cancel enrollment</button>
      {active && (
        <MfaPanel
          title="Complete Authenticator Enrollment"
          totpUri={enrollmentUris[index]}
          secret={index === 0 ? 'JBSW Y3DP EHPK 3PXP' : 'KRSX G5A2 KRSX G5A2'}
          backupCodes={['11111111', '22222222']}
          code={code}
          busy={false}
          onCodeChange={setCode}
          onVerify={async () => undefined}
          onCancel={() => setActive(false)}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
