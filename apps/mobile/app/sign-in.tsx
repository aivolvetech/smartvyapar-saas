import { useState } from 'react';
import { Redirect, router } from 'expo-router';
import { apiOrigin } from '../src/config';
import { useSession } from '../src/session';
import { Button, Copy, Field, Notice, Panel, Screen } from '../src/ui';

export default function SignIn() {
  const state = useSession();
  const [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  if (!['sign-in', 'loading'].includes(state.step)) return <Redirect href="/" />;
  async function submit() {
    if (busy) return;
    if (!email.includes('@') || !password) {
      setError('Enter your work email and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await state.signIn(email, password);
      setPassword('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen
      title="Sign in to your business"
      subtitle="Your orders, stock and teams. One secure workspace."
    >
      <Panel>
        <Field
          label="Work email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="username"
          returnKeyType="next"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        {Boolean(error || state.connectionError) && (
          <Notice error text={error || state.connectionError} />
        )}
        <Button
          label="Sign in securely"
          busy={busy}
          disabled={!apiOrigin}
          onPress={() => void submit()}
        />
        <Copy muted>
          Authenticator verification is required when enabled for your account. Access is checked by
          your business license and permissions.
        </Copy>
      </Panel>
      {!apiOrigin && (
        <Notice text="The API connection is not configured in this build. Ask your administrator for an authorized build." />
      )}
      <Button label="Open an invitation" secondary onPress={() => router.push('/invitation')} />
      <Copy muted>
        Use the credentials from your business administrator. Registration is by invitation only.
      </Copy>
    </Screen>
  );
}
