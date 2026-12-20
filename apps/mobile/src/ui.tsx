import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  type TextInputProps
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const light = {
  background: '#f6f6f8',
  surface: '#ffffff',
  ink: '#25242c',
  muted: '#696672',
  line: '#dedce3',
  accent: '#69418d',
  accentSoft: '#f0eaf6',
  danger: '#a92e40',
  onAccent: '#fff'
};
const dark = {
  background: '#19191f',
  surface: '#24242d',
  ink: '#f0edf5',
  muted: '#b2adbd',
  line: '#3b3945',
  accent: '#c7a3e9',
  accentSoft: '#372b43',
  danger: '#ff9dad',
  onAccent: '#281336'
};
type Theme = typeof light;
const ThemeContext = createContext({
  colors: light,
  dark: false,
  preference: 'system',
  setPreference: (_value: string) => {}
});
export function ThemeProvider({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  const [preference, setPreference] = useState('system');
  const isDark = preference === 'system' ? scheme === 'dark' : preference === 'dark';
  const value = useMemo(
    () => ({ colors: isDark ? dark : light, dark: isDark, preference, setPreference }),
    [isDark, preference]
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
export const useTheme = () => useContext(ThemeContext);
export function Screen({
  title,
  subtitle,
  children
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: colors.background }]}
      edges={['top', 'left', 'right']}
    >
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={styles.brand}>
          <View style={[styles.monogram, { backgroundColor: colors.accent }]}>
            <Text style={{ color: colors.onAccent, fontSize: 15, fontWeight: '800' }}>SV</Text>
          </View>
          <View>
            <Text style={[styles.brandName, { color: colors.ink }]}>
              Smart Vyapar <Text style={{ fontWeight: '400' }}>RDMS</Text>
            </Text>
            <Text style={{ color: colors.muted, fontSize: 11 }}>Powered by AIVOLVE Tech</Text>
          </View>
        </View>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>
            {title}
          </Text>
          {Boolean(subtitle) && (
            <Text style={[styles.subtitle, { color: colors.muted }]}>{subtitle}</Text>
          )}
        </View>
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}
export function Panel({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.panel, { borderColor: colors.line, backgroundColor: colors.surface }]}>
      {children}
    </View>
  );
}
export function Copy({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  const { colors } = useTheme();
  return (
    <Text style={{ color: muted ? colors.muted : colors.ink, fontSize: 14, lineHeight: 21 }}>
      {children}
    </Text>
  );
}
export function Heading({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{ color: colors.ink, fontSize: 16, fontWeight: '600', marginBottom: 4 }}
    >
      {children}
    </Text>
  );
}
export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 6, marginBottom: 14 }}>
      <Text style={{ color: colors.ink, fontSize: 13, fontWeight: '600' }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={[
          styles.input,
          { color: colors.ink, borderColor: colors.line, backgroundColor: colors.surface }
        ]}
        {...props}
      />
    </View>
  );
}
export function Button({
  label,
  onPress,
  secondary = false,
  disabled = false,
  busy = false
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
  busy?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: secondary ? colors.surface : colors.accent,
          borderColor: secondary ? colors.line : colors.accent,
          opacity: disabled || busy ? 0.5 : pressed ? 0.78 : 1
        }
      ]}
    >
      {busy ? (
        <ActivityIndicator color={secondary ? colors.accent : colors.onAccent} />
      ) : (
        <Text
          style={{
            fontSize: 14,
            fontWeight: '600',
            color: secondary ? colors.ink : colors.onAccent
          }}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}
export function Notice({ text, error = false }: { text: string; error?: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole={error ? 'alert' : undefined}
      style={[
        styles.notice,
        {
          backgroundColor: colors.accentSoft,
          borderLeftColor: error ? colors.danger : colors.accent
        }
      ]}
    >
      <Text style={{ color: error ? colors.danger : colors.ink, fontSize: 13, lineHeight: 20 }}>
        {text}
      </Text>
    </View>
  );
}
export function Loading({ label = 'Checking your workspace…' }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ padding: 28, gap: 16, alignItems: 'center' }}>
      <ActivityIndicator color={colors.accent} />
      <Copy muted>{label}</Copy>
    </View>
  );
}
export function Choice({
  label,
  detail,
  selected,
  onPress
}: {
  label: string;
  detail?: string;
  selected?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        {
          backgroundColor: selected || pressed ? colors.accentSoft : colors.surface,
          borderColor: selected ? colors.accent : colors.line
        }
      ]}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: colors.ink, fontSize: 15, fontWeight: '600' }}>{label}</Text>
        {Boolean(detail) && (
          <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18 }}>{detail}</Text>
        )}
      </View>
      <Text style={{ color: colors.accent, fontSize: 18 }}>{selected ? '✓' : '›'}</Text>
    </Pressable>
  );
}
export function themeColors(): Theme {
  return light;
}
const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: {
    padding: 20,
    paddingBottom: 36,
    maxWidth: 600,
    width: '100%',
    alignSelf: 'center',
    gap: 12
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 18 },
  monogram: {
    width: 38,
    height: 38,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  },
  brandName: { fontSize: 17, fontWeight: '700', letterSpacing: -0.3 },
  heading: { gap: 7, marginBottom: 8 },
  title: { fontSize: 25, fontWeight: '700', letterSpacing: -0.5 },
  subtitle: { fontSize: 14, lineHeight: 21 },
  panel: { borderWidth: 1, borderRadius: 8, padding: 16, gap: 10 },
  input: {
    borderWidth: 1,
    borderRadius: 5,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16
  },
  button: {
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4
  },
  choice: {
    minHeight: 64,
    borderWidth: 1,
    borderRadius: 6,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  notice: { padding: 12, borderLeftWidth: 3, borderRadius: 4 }
});
