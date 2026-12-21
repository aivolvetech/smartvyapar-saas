import { Redirect, Tabs } from 'expo-router';
import { Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../src/session';
import { useTheme } from '../../src/ui';
export default function WorkspaceLayout() {
  const { step, context } = useSession(),
    { colors } = useTheme();
  const bottomPadding = Math.max(useSafeAreaInsets().bottom, 8);
  if (step !== 'ready' || !context) return <Redirect href="/" />;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.line,
          height: 56 + bottomPadding,
          paddingTop: 6,
          paddingBottom: bottomPadding
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' }
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: 'Workspace',
          tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 21 }}>▦</Text>
        }}
      />
      <Tabs.Screen
        name="access"
        options={{
          title: 'Access',
          tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 21 }}>≡</Text>
        }}
      />
      <Tabs.Screen
        name="catalogue"
        options={{
          title: 'Products',
          href:
            context.grants.includes('products.read') && context.features.includes('product_catalog')
              ? undefined
              : null,
          tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 21 }}>▤</Text>
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 21 }}>⚙</Text>
        }}
      />
    </Tabs>
  );
}
