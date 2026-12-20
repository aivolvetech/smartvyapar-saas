import { createAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { apiOrigin, storagePrefix } from './config';

// Web preview uses the existing HTTP-only browser session, never localStorage bearer tokens.
export const auth = createAuthClient({
  baseURL: apiOrigin || 'https://unconfigured.invalid',
  plugins: [twoFactorClient()],
  fetchOptions: { credentials: 'include', retry: 0, timeout: 15000 }
});
export const invitationStore = {
  get: async () => sessionStorage.getItem(`${storagePrefix}_invitation`),
  set: async (token: string) => {
    sessionStorage.setItem(`${storagePrefix}_invitation`, token);
  },
  clear: async () => {
    sessionStorage.removeItem(`${storagePrefix}_invitation`);
  }
};
export async function clearLocalAuth(preserveInvitation = false) {
  if (!preserveInvitation) await invitationStore.clear();
}
