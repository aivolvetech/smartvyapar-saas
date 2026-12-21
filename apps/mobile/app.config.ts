import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Smart Vyapar RDMS',
  slug: 'smart-vyapar-rdms',
  scheme: 'smartvyapar',
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    infoPlist: { NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } }
  },
  android: { package: 'in.aivolvetech.smartvyapar', predictiveBackGestureEnabled: true },
  web: { bundler: 'metro', output: 'single', name: 'Smart Vyapar Mobile' },
  plugins: [
    'expo-router',
    'expo-secure-store',
    ['expo-build-properties', { android: { usesCleartextTraffic: false } }],
    [
      'expo-splash-screen',
      { backgroundColor: '#ffffff', image: './assets/splash-logo.png', imageWidth: 260 }
    ]
  ],
  experiments: { typedRoutes: false }
};
export default config;
