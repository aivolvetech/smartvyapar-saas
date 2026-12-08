# Authentication Architecture — Smart Vyapar RDMS (M03)

## Primary Provider: Better Auth
- Mounted at `/api/auth/*` via `toNodeHandler(betterAuth(...))` before `express.json()` in [main.ts](file:///D:/smartvyapar-saas/apps/api/src/main.ts).
- Backed by the restricted `sv_auth_api` PostgreSQL pool (`sv_auth.ba_*` tables in [003_m03_auth_and_access.sql](file:///D:/smartvyapar-saas/packages/database/migrations/003_m03_auth_and_access.sql)).
- Security controls:
  - `disableSignUp: true` (invitation-only registration)
  - `requireEmailVerification: true`
  - Built-in rate limiting (`20` requests / `60s`)
  - `twoFactor` TOTP MFA + recovery codes
  - `httpOnly`, `sameSite: 'lax'`, `secure` (in production) cookies + `trustedOrigins` CSRF protection
  - `cookieCache: { enabled: false }` for server-side session validation & immediate revocation.

## Optional Isolated Adapters
- **OIDC / JWKS (`OidcJwtIdentityProvider`)**: Powered by `jose` (`jwtVerify`, `createRemoteJWKSet` / `createLocalJWKSet`) for `RS256` / `ES256`.
- **Supabase (`SupabaseIdentityProvider`)**: Optional adapter verifying bearer tokens against `/auth/v1/user`.
- No silent fallback between providers (`AUTH_PROVIDER` selects one explicitly).
