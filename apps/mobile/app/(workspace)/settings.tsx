import { useState } from 'react';
import { apiOrigin } from '../../src/config';
import { useSession } from '../../src/session';
import { Button, Choice, Copy, Heading, Notice, Panel, Screen, useTheme } from '../../src/ui';
export default function Settings() {
  const theme = useTheme(),
    session = useSession();
  const [status, setStatus] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function check() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await session.request<{ status: string }>('/v1/health', undefined, true);
      setStatus(
        response.status === 'ok'
          ? 'API is reachable.'
          : 'API responded. Check service readiness with your administrator.'
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Connection failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen
      title="Settings"
      subtitle="Make the workspace comfortable and keep your account secure."
    >
      <Heading>Appearance</Heading>
      {[
        ['system', 'Use device setting'],
        ['light', 'Light'],
        ['dark', 'Dark']
      ].map(([key, label]) => (
        <Choice
          key={key}
          label={label!}
          selected={theme.preference === key}
          onPress={() => theme.setPreference(key!)}
        />
      ))}
      <Panel>
        <Heading>API connection</Heading>
        <Copy muted>{apiOrigin || 'Not configured'}</Copy>
        <Button label="Check connection" secondary busy={busy} onPress={() => void check()} />
        {Boolean(status) && <Notice text={status} />}
        {Boolean(error) && <Notice error text={error} />}
      </Panel>
      <Button
        label="Sign out securely"
        secondary
        onPress={() =>
          void session
            .signOut()
            .catch(() =>
              setError(
                'Device credentials were cleared. Server revocation could not be confirmed; reconnect to complete sign-out.'
              )
            )
        }
      />
      <Copy muted>
        Signing out clears device session material and business context. Offline posting,
        biometrics, push notifications and Bluetooth printing are not enabled in this milestone.
      </Copy>
    </Screen>
  );
}
