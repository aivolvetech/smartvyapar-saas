import { Redirect, Tabs } from 'expo-router';
import { Text } from 'react-native';
import { useSession } from '../../src/session';
import { useTheme } from '../../src/ui';
export default function WorkspaceLayout() {
  const { step, context } = useSession(),
    { colors } = useTheme();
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
          minHeight: 62,
          paddingTop: 6,
          paddingBottom: 8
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
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 21 }}>⚙</Text>
        }}
      />
    </Tabs>
  );
}
