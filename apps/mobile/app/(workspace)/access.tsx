import { useSession } from '../../src/session';
import { Copy, Heading, Panel, Screen } from '../../src/ui';
export default function Access() {
  const { context, session } = useSession();
  return (
    <Screen title="Account & access" subtitle="Your current business permissions and license.">
      <Panel>
        <Heading>{session?.user.name}</Heading>
        <Copy>{session?.user.email}</Copy>
        <Copy muted>Business role: {context?.role}</Copy>
        <Copy muted>
          Session assurance:{' '}
          {session?.session.aal === 'aal2' ? 'Authenticator verified' : 'Password verified'}
        </Copy>
      </Panel>
      <Panel>
        <Heading>License</Heading>
        <Copy>Status: {context?.license?.status ?? 'Not available'}</Copy>
        <Copy muted>
          Expiry:{' '}
          {context?.license
            ? new Date(context.license.expires_at).toLocaleDateString('en-IN')
            : 'Contact your administrator'}
        </Copy>
      </Panel>
      <Panel>
        <Heading>Enabled features</Heading>
        {context?.features.length ? (
          context.features.map((feature) => (
            <Copy key={feature}>{feature.replaceAll('_', ' ')}</Copy>
          ))
        ) : (
          <Copy muted>No enabled features returned.</Copy>
        )}
      </Panel>
      <Copy muted>
        Visibility is a convenience. The server verifies current membership, licensing, MFA and
        location access on every protected request.
      </Copy>
    </Screen>
  );
}
