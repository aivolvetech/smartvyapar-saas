export function validateApiOrigin(value: string, development: boolean): string {
  if (!value) return '';
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('Configure an API origin without credentials, paths or query parameters.');
  if (url.protocol !== 'https:' && !(development && local && url.protocol === 'http:'))
    throw new Error(
      'The mobile API requires HTTPS. Development HTTP is limited to the local QA host.'
    );
  return url.origin;
}

export class MobileApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(
      status === 401
        ? 'Your session has expired. Sign in again.'
        : status === 403
          ? 'Access is unavailable for this account, license or location. Contact your administrator.'
          : status === 429
            ? 'Too many attempts. Wait a moment before trying again.'
            : status === 409
              ? 'This request conflicts with an existing record. Refresh before trying again.'
              : 'The service could not complete the request. Try again.'
    );
    this.status = status;
  }
}

export function createMobileTransport(options: {
  origin: string;
  getToken: () => Promise<string | null>;
  onUnauthorized: () => Promise<void>;
  browserCookies?: boolean;
  fetcher?: typeof fetch;
}) {
  const send = options.fetcher ?? fetch;
  return async function request<T>(path: string, body?: object, publicRequest = false): Promise<T> {
    if (!options.origin)
      throw new Error('The API connection has not been configured. Contact your administrator.');
    // Keep credentials on the configured API only. No caller-controlled absolute URLs or redirects.
    if (!path.startsWith('/v1/') || path.includes('://') || path.includes('..'))
      throw new Error('Invalid API path.');
    const token = publicRequest ? null : await options.getToken();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await send(`${options.origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SV-Client-Channel': 'MOBILE',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        credentials: options.browserCookies ? 'include' : 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      if (!response.ok) {
        if (response.status === 401 && !publicRequest) await options.onUnauthorized();
        // Do not surface response bodies that might contain invitation tokens or internal details.
        throw new MobileApiError(response.status);
      }
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof MobileApiError) throw error;
      throw new Error('The connection could not be completed. Check your network and try again.');
    } finally {
      clearTimeout(timeout);
    }
  };
}
