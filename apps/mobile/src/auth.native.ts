import { createAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { expoClient } from '@better-auth/expo/client';
import * as SecureStore from 'expo-secure-store';
import { apiOrigin, storagePrefix } from './config';

const deviceOnly = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export const secureStorage = {
  getItem: (key: string) => SecureStore.getItem(key),
  getItemAsync: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItem(key, value, deviceOnly),
  setItemAsync: (key: string, value: string) => SecureStore.setItemAsync(key, value, deviceOnly)
};
// The official adapter preserves Better Auth's signed, short-lived MFA challenge cookies.
// A bearer session does not exist until the TOTP login challenge completes.
export const auth = createAuthClient({
  baseURL: apiOrigin || 'https://unconfigured.invalid',
  plugins: [
    twoFactorClient(),
    expoClient({
      scheme: 'smartvyapar',
      storage: secureStorage,
      storagePrefix,
      disableCache: true
    })
  ],
  fetchOptions: { retry: 0, timeout: 15000 }
});
export const invitationStore = {
  get: () => SecureStore.getItemAsync(`${storagePrefix}_invitation`),
  set: (token: string) =>
    SecureStore.setItemAsync(`${storagePrefix}_invitation`, token, deviceOnly),
  clear: () => SecureStore.deleteItemAsync(`${storagePrefix}_invitation`)
};
export async function clearLocalAuth(preserveInvitation = false) {
  await Promise.all(
    (preserveInvitation
      ? ['cookie', 'session_data']
      : ['cookie', 'session_data', 'invitation']
    ).map((key) => SecureStore.deleteItemAsync(`${storagePrefix}_${key}`))
  );
}
