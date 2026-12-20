import { useState } from 'react';
import { Redirect, router } from 'expo-router';
import { useSession } from '../src/session';
import { Button, Choice, Copy, Field, Heading, Loading, Notice, Panel, Screen } from '../src/ui';

export default function SelectWorkspace() {
  const session = useSession();
  const [search, setSearch] = useState(''),
    [org, setOrg] = useState(''),
    [branch, setBranch] = useState(''),
    [warehouse, setWarehouse] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  if (session.step !== 'select') return <Redirect href="/" />;
  const matching = (value: string) => value.toLowerCase().includes(search.trim().toLowerCase());
  async function choose(id: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setOrg('');
    setBranch('');
    setWarehouse('');
    try {
      await session.selectTenant(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load this workspace.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen
      title="Choose your workspace"
      subtitle="Only locations returned by your authorized business account are listed."
    >
      <Field
        label="Find business or location"
        value={search}
        onChangeText={setSearch}
        autoCapitalize="none"
      />
      {Boolean(error || session.connectionError) && (
        <Notice error text={error || session.connectionError} />
      )}
      {busy ? (
        <Loading label="Verifying license and location access…" />
      ) : !session.context ? (
        <>
          <Heading>Your businesses</Heading>
          {session.tenants
            .filter((tenant) => matching(tenant.name))
            .map((tenant) => (
              <Choice
                key={tenant.id}
                label={tenant.name}
                detail={tenant.role}
                onPress={() => void choose(tenant.id)}
              />
            ))}
          {session.tenants.length === 0 && (
            <Panel>
              <Heading>No active business membership</Heading>
              <Copy muted>
                Accept your invitation or contact your administrator. No business data is available
                until access is granted.
              </Copy>
            </Panel>
          )}
          <Button
            label="Review an invitation"
            secondary
            onPress={() => router.push('/invitation')}
          />
        </>
      ) : (
        <>
          <Heading>
            {session.tenants.find((tenant) => tenant.id === session.context?.tenantId)?.name}
          </Heading>
          <Copy muted>
            Select organization, then branch and warehouse. Your selection does not grant additional
            access.
          </Copy>
          {session.organizations
            .filter((item) => matching(item.name))
            .map((item) => (
              <Choice
                key={item.id}
                label={item.name}
                detail={`Organization · ${item.code}`}
                selected={org === item.id}
                onPress={() => {
                  setOrg(item.id);
                  setBranch('');
                  setWarehouse('');
                }}
              />
            ))}
          {Boolean(org) && (
            <>
              <Heading>Branch</Heading>
              {session.branches
                .filter((item) => item.organization_id === org && matching(item.name))
                .map((item) => (
                  <Choice
                    key={item.id}
                    label={item.name}
                    detail={item.code}
                    selected={branch === item.id}
                    onPress={() => {
                      setBranch(item.id);
                      setWarehouse('');
                    }}
                  />
                ))}
            </>
          )}
          {Boolean(branch) && (
            <>
              <Heading>Warehouse</Heading>
              {session.warehouses
                .filter(
                  (item) =>
                    item.organization_id === org && item.branch_id === branch && matching(item.name)
                )
                .map((item) => (
                  <Choice
                    key={item.id}
                    label={item.name}
                    detail={item.code}
                    selected={warehouse === item.id}
                    onPress={() => setWarehouse(item.id)}
                  />
                ))}
            </>
          )}
          {!session.organizations.length && (
            <Notice text="No authorized organization is available. Complete company setup in the Client Portal or contact your administrator." />
          )}
          <Button
            label="Open workspace"
            disabled={!org}
            onPress={() => {
              try {
                session.selectLocation({
                  organizationId: org,
                  branchId: branch,
                  warehouseId: warehouse
                });
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : 'Choose a valid location.');
              }
            }}
          />
          <Button
            label="Choose another business"
            secondary
            onPress={() => {
              session.switchTenant();
              setSearch('');
            }}
          />
        </>
      )}
      {session.session && session.session.session.aal !== 'aal2' && (
        <Button label="Verify or set up authenticator" secondary onPress={session.beginMfa} />
      )}
      <Button
        label="Sign out"
        secondary
        onPress={() =>
          void session
            .signOut()
            .catch(() => setError('Local session cleared. Server sign-out could not be confirmed.'))
        }
      />
    </Screen>
  );
}
