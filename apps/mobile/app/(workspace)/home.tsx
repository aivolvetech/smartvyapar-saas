import { useState } from 'react';
import { Linking, View } from 'react-native';
import { router } from 'expo-router';
import { clientOrigin } from '../../src/config';
import { useSession } from '../../src/session';
import { visibleModules } from '../../src/access';
import { SalesOverview } from '../../src/sales-overview';
import { Button, Copy, Heading, Notice, Panel, Screen } from '../../src/ui';

export default function Workspace() {
  const state = useSession(),
    [error, setError] = useState('');
  const tenant = state.tenants.find((item) => item.id === state.context?.tenantId);
  const org = state.organizations.find((item) => item.id === state.location.organizationId),
    branch = state.branches.find((item) => item.id === state.location.branchId),
    warehouse = state.warehouses.find((item) => item.id === state.location.warehouseId);
  return (
    <Screen
      title={tenant?.name ?? 'Your workspace'}
      subtitle="Business access verified. Choose the right location before you work."
    >
      <Panel>
        <Heading>{org?.name}</Heading>
        <Copy>
          {branch?.name ?? 'No branch selected'} · {warehouse?.name ?? 'No warehouse selected'}
        </Copy>
        <Button label="Change business or location" secondary onPress={state.switchTenant} />
      </Panel>
      <SalesOverview />
      <Heading>Your licensed modules</Heading>
      <Panel>
        {state.context &&
          visibleModules(state.context).map((module) => (
            <View key={module.key} style={{ paddingVertical: 6 }}>
              <Heading>{module.label}</Heading>
              <Copy muted>{module.description}</Copy>
            </View>
          ))}
      </Panel>
      {state.context && visibleModules(state.context).length === 0 && (
        <Notice text="No operational modules are visible with your current permissions and entitlements. Your administrator can review access." />
      )}
      <Button
        label="Open Client Portal"
        disabled={!clientOrigin}
        onPress={() => {
          try {
            const url = new URL(clientOrigin);
            if (
              url.protocol !== 'https:' &&
              !(
                typeof __DEV__ !== 'undefined' &&
                __DEV__ &&
                ['localhost', '127.0.0.1'].includes(url.hostname)
              )
            )
              throw new Error('A secure Client Portal URL is required.');
            void Linking.openURL(url.origin).catch(() =>
              setError('Unable to open the Client Portal.')
            );
          } catch {
            setError('Ask your administrator to configure an authorized Client Portal URL.');
          }
        }}
      />
      <Button label="Review an invitation" secondary onPress={() => router.push('/invitation')} />
      {Boolean(error) && <Notice error text={error} />}
      <Copy muted>
        This foundation build does not post orders, payments or offline transactions. Financial and
        stock values remain authoritative on the server.
      </Copy>
    </Screen>
  );
}
