import { useState } from 'react';
import { Redirect } from 'expo-router';
import { Linking, View } from 'react-native';
import { useSession } from '../src/session';
import { Button, Copy, Field, Heading, Notice, Panel, Screen } from '../src/ui';

export default function Mfa() {
  const session = useSession();
  const [password, setPassword] = useState(''),
    [code, setCode] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [enrollment, setEnrollment] = useState<{ totpURI: string; backupCodes: string[] } | null>(
    null
  );
  const [showBackupCodes, setShowBackupCodes] = useState(false);
  if (session.step !== 'challenge' && session.step !== 'enroll') return <Redirect href="/" />;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Verification failed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const secret = enrollment ? new URL(enrollment.totpURI).searchParams.get('secret') : null;
  return (
    <Screen
      title={session.step === 'enroll' ? 'Secure your account' : 'Authenticator verification'}
      subtitle={
        session.step === 'enroll'
          ? 'Connect an authenticator to protect your account. Your business may require it before access.'
          : 'Enter the current code from your authenticator app.'
      }
    >
      <Panel>
        {session.step === 'enroll' && !enrollment ? (
          <>
            <Field
              label="Current password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
            />
            <Button
              label="Set up authenticator"
              busy={busy}
              disabled={!password}
              onPress={() =>
                void run(async () => {
                  setEnrollment(await session.enroll(password));
                  setPassword('');
                })
              }
            />
          </>
        ) : (
          <>
            {enrollment && (
              <>
                <Heading>Connect an authenticator</Heading>
                <Button
                  label="Open authenticator app"
                  secondary
                  onPress={() =>
                    void Linking.openURL(enrollment.totpURI).catch(() =>
                      setError('No authenticator was found. Enter the setup key manually.')
                    )
                  }
                />
                <Copy muted>Or enter this setup key manually. Keep it private.</Copy>
                <View accessibilityLabel="Private authenticator setup key">
                  <Copy>{secret}</Copy>
                </View>
                <Button
                  label={showBackupCodes ? 'Hide recovery codes' : 'Show recovery codes'}
                  secondary
                  onPress={() => setShowBackupCodes(!showBackupCodes)}
                />
                {showBackupCodes && (
                  <>
                    <Copy muted>
                      Save these codes in a password manager. Each code can be used only once.
                    </Copy>
                    {enrollment.backupCodes.map((value) => (
                      <Copy key={value}>{value}</Copy>
                    ))}
                  </>
                )}
              </>
            )}
            <Field
              label="Six-digit authenticator code"
              value={code}
              onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              maxLength={6}
              onSubmitEditing={() => void run(() => session.verify(code))}
            />
            <Button
              label="Verify code"
              busy={busy}
              disabled={code.length !== 6}
              onPress={() =>
                void run(async () => {
                  await session.verify(code);
                  setCode('');
                  setEnrollment(null);
                })
              }
            />
          </>
        )}
        {Boolean(error) && <Notice error text={error} />}
      </Panel>
      <Button
        label="Cancel and sign out"
        secondary
        onPress={() => void run(() => session.signOut())}
      />
    </Screen>
  );
}
