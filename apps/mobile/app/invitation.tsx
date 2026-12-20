import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { router, useLocalSearchParams, useRootNavigationState } from 'expo-router';
import type { InvitationPreviewDto } from '@sv/shared-types';
import { invitationStore } from '../src/auth';
import { useSession } from '../src/session';
import { Button, Copy, Field, Heading, Notice, Panel, Screen } from '../src/ui';

function invitationToken(value: string) {
  try {
    const url = new URL(value);
    return url.searchParams.get('invite') ?? url.searchParams.get('token') ?? '';
  } catch {
    return value.trim();
  }
}
export default function Invitation() {
  const session = useSession();
  const { request } = session;
  const params = useLocalSearchParams<{ token?: string; invite?: string }>();
  const navigation = useRootNavigationState();
  const [token, setToken] = useState(''),
    [input, setInput] = useState(''),
    [password, setPassword] = useState(''),
    [preview, setPreview] = useState<InvitationPreviewDto | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!navigation?.key) return;
    let active = true;
    const received = params.token ?? params.invite;
    if (received) {
      void invitationStore.set(received).then(() => {
        if (active) {
          setToken(received);
          router.replace('/invitation');
        }
      });
      // Scrub token-bearing links before any application navigation or screenshots.
      if (Platform.OS === 'web')
        window.history.replaceState(window.history.state, '', '/invitation');
    } else
      void invitationStore.get().then((saved) => {
        if (active && saved) setToken(saved);
      });
    return () => {
      active = false;
    };
  }, [params.token, params.invite, navigation?.key]);
  useEffect(() => {
    if (!token) return;
    let active = true;
    setPreview(null);
    setError('');
    void request<InvitationPreviewDto>(
      `/v1/invitations/preview?token=${encodeURIComponent(token)}`,
      undefined,
      true
    )
      .then((result) => {
        if (active) setPreview(result);
      })
      .catch((cause) => {
        if (active)
          setError(cause instanceof Error ? cause.message : 'Unable to check this invitation.');
      });
    return () => {
      active = false;
    };
  }, [token, request]);
  async function accept() {
    if (busy || !preview?.valid) return;
    setBusy(true);
    setError('');
    const displayName =
      preview.recipientName?.trim() || preview.email?.split('@')[0] || 'Business user';
    try {
      if (!session.session) {
        if (preview.accountExists) {
          router.push('/sign-in');
          return;
        }
        if (
          password.length < 12 ||
          !/[a-z]/.test(password) ||
          !/[A-Z]/.test(password) ||
          !/\d/.test(password)
        )
          throw new Error('Use at least 12 characters with uppercase, lowercase and a number.');
        await session.request('/v1/invitations/register', { token, displayName, password }, true);
        setPreview((current) => (current ? { ...current, accountExists: true } : current));
        await session.signIn(preview.email ?? '', password);
        setPassword('');
        router.replace('/');
        return;
      }
      await session.request('/v1/invitations/accept', { token, displayName });
      await invitationStore.clear();
      setToken('');
      setPreview(null);
      session.switchTenant();
      await session.refresh();
      router.replace('/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invitation acceptance failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen
      title="Join your business"
      subtitle="Accept the secure invitation sent by your administrator."
    >
      {!token ? (
        <Panel>
          <Field
            label="Invitation link"
            value={input}
            onChangeText={setInput}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <Button
            label="Check invitation"
            disabled={!input.trim()}
            onPress={() => {
              const value = invitationToken(input);
              if (value.length < 16) {
                setError('Enter the complete invitation link from your email.');
                return;
              }
              void invitationStore.set(value).then(() => {
                setToken(value);
                setInput('');
              });
            }}
          />
        </Panel>
      ) : preview ? (
        <Panel>
          <Heading>{preview.companyName ?? preview.tenantName ?? 'Business invitation'}</Heading>
          {preview.valid ? (
            <>
              <Copy>{preview.email}</Copy>
              <Copy muted>Role: {preview.role ?? 'Assigned by your administrator'}</Copy>
              {session.session ? (
                <>
                  <Copy muted>
                    Signed in as {session.session.user.email}. Only the invited account can accept
                    this invitation.
                  </Copy>
                  <Button
                    label="Accept invitation"
                    disabled={
                      session.session.user.email.toLowerCase() !== preview.email?.toLowerCase()
                    }
                    busy={busy}
                    onPress={() => void accept()}
                  />
                </>
              ) : preview.accountExists ? (
                <>
                  <Copy muted>
                    You already have an account. Sign in with your existing password, then return
                    here to accept.
                  </Copy>
                  <Button label="Continue to sign in" onPress={() => router.push('/sign-in')} />
                </>
              ) : (
                <>
                  <Field
                    label="Create password"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoComplete="new-password"
                  />
                  <Copy muted>
                    At least 12 characters, including uppercase, lowercase and a number. Your name
                    comes from the invitation; no display name is required.
                  </Copy>
                  <Button
                    label="Create account and continue"
                    busy={busy}
                    onPress={() => void accept()}
                  />
                </>
              )}
            </>
          ) : (
            <Notice
              error
              text={`This invitation is ${preview.status.toLowerCase().replaceAll('_', ' ')}. Ask your administrator for a new link.`}
            />
          )}
        </Panel>
      ) : (
        <Notice text="Checking invitation…" />
      )}
      {Boolean(error) && <Notice error text={error} />}
      <Button
        label="Use another invitation"
        secondary
        onPress={() => {
          void invitationStore.clear();
          setToken('');
          setPreview(null);
          setError('');
        }}
      />
      <Button label="Back to sign in" secondary onPress={() => router.replace('/')} />
    </Screen>
  );
}
