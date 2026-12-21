import { Redirect } from 'expo-router';
import { useSession } from '../src/session';
import { Loading, Screen } from '../src/ui';
import { entryRoute } from '../src/routing';
export default function Index() {
  const { step } = useSession();
  if (step === 'loading')
    return (
      <Screen title="Welcome back">
        <Loading />
      </Screen>
    );
  return <Redirect href={entryRoute(step) ?? '/sign-in'} />;
}
