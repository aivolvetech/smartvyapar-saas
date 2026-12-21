import { validateApiOrigin } from './transport';

export const apiOrigin = validateApiOrigin(process.env.EXPO_PUBLIC_API_ORIGIN ?? '', __DEV__);
export const clientOrigin = process.env.EXPO_PUBLIC_CLIENT_ORIGIN ?? '';
export const storagePrefix = `sv_mobile_${(apiOrigin ? new URL(apiOrigin).host : 'unconfigured').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
