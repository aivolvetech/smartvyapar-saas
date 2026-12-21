# M11 — Mobile Security Requirements (Android & iOS)

**Baseline:** OWASP MASVS L2 + OWASP ASVS L2 + Smart Vyapar Zero-Trust Invariants (`AGENTS.md`)

---

## 1. Credential & Token Storage
- Store Better Auth bearer session tokens ONLY in **iOS Keychain** / **Android Keystore** (`expo-secure-store` with `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`).
- **Never** store tokens, TOTP secrets, or tenant business data in `AsyncStorage`, `UserDefaults`, `SharedPreferences`, or unencrypted SQLite.
- Clear all secure storage and local caches immediately on sign-out, `401 Unauthorized` (expired/revoked session), or tenant switch.

## 2. Authentication & Session Assurance
- **Mandatory MFA (`aal2`):** `OWNER`, `ADMIN`, and any tenant with `mfa_required_for_all = true` MUST complete TOTP verification before privileged APIs succeed (`403` otherwise).
- **Biometric Unlock (Client Convenience Only):** FaceID / BiometricPrompt may unlock the locally stored Keychain item on-device, but MUST NEVER bypass server-side Better Auth token expiry or TOTP `aal2` checks.
- **No Plaintext Secrets:** Never log `Authorization` headers, session tokens, passwords, or invitation tokens to device logs (`console.log`, Crashlytics, Sentry).

## 3. Channel & Entitlement Enforcement (Server-Authoritative)
- Mobile clients send `X-SV-Client-Channel: MOBILE`.
- The server uses this header ONLY as a restrictive check against `sv_control.license_type.mobile_access` — never to grant or elevate permissions.
- License revocation, suspension, or expiration invalidates mobile access on the very next API request.

## 4. Transport & Certificate Security
- Enforce HTTPS (`TLS 1.2+`) exclusively in release builds (`NSAllowsArbitraryLoads = false` on iOS, `usesCleartextTraffic = false` on Android).
- Disable HTTP response caching (`Cache-Control: no-store` is already returned by `apps/api`).

## 5. Offline Data & Financial Integrity
- Offline SQLite cache (Phase 2) must be encrypted at rest (SQLCipher / FileProtectionComplete) and wiped on logout.
- Never compute authoritative prices, taxes, stock balances, or credit approvals on-device as final truth; every offline-queued order/collection must carry a client-generated UUID `idempotencyKey` and be validated inside PostgreSQL transactions on sync.
- Enforce `jailbreak` / `root` warning posture for sensitive financial/POS operations per enterprise policy.

## 6. Acceptance Criteria for Phase 2 Mobile PRs
- Verified `Authorization: Bearer <token>` login + TOTP `aal2` flow against `BetterAuthIdentityProvider`.
- Verified `403` denial when `license_type.mobile_access = false` or `read_only = true` on mutations.
- Verified `403` cross-tenant denial and branch/warehouse scope enforcement.
- Verified duplicate-submit prevention with `idempotencyKey` on offline-retry simulations.
- Zero secrets in mobile bundles (`EXPO_PUBLIC_*` / `VITE_*` contain only public API base URL).
