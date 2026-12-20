# M11 — Smart Vyapar RDMS Mobile Architecture (Android & iOS)

**Target Stack:** React Native (Expo / bare RN with TypeScript) for Android & iOS  
**Backend:** Existing NestJS modular monolith (`apps/api`, `/v1/*`) + PostgreSQL 18 (`FORCE RLS`) + Better Auth  
**Rule:** Reuse existing backend modules and shared domain engines. Do NOT create a separate mobile database or duplicate pricing, inventory, tax, or accounting calculations on the client.

---

## 1. High-Level Architecture

```
React Native (Android / iOS)
  ├── Secure Token Store (iOS Keychain / Android Keystore via expo-secure-store)
  ├── Auth & MFA Client (Better Auth /api/auth/* + Authorization: Bearer <token>)
  ├── Channel Header: X-SV-Client-Channel: MOBILE
  ├── Network Layer (timeouts, exponential backoff for GET/idempotent POST, Idempotency-Key)
  └── Local Read Cache + Outbox Queue (planned Phase 2 offline sync)
          │
          ▼ HTTPS (TLS 1.2+)
Smart Vyapar NestJS API (/v1/* + /api/auth/*)
  ├── AuthService (Bearer session token -> BetterAuthIdentityProvider -> aal1/aal2)
  ├── verifyTenantContext (8-condition entitlement + lt.mobile_access enforcement)
  └── Existing Domain Services (MasterData, Pricing, Inventory, Sales, Distribution, Accounting)
          │
          ▼ Transaction-local GUCs (app.current_tenant_id, app.current_user_id)
Neon PostgreSQL 18 (sv_auth, sv_control, sv_data with FORCE RLS)
```

---

## 2. Authentication, Session Persistence & MFA

- **Login:** `POST /api/auth/sign-in/email` with `{ email, password }`. Better Auth `bearer()` plugin returns the session token in the `set-auth-token` response header (and JSON body), which React Native stores ONLY in hardware-backed `Keychain` / `Keystore` (never `AsyncStorage`).
- **Session Persistence:** All subsequent API requests send `Authorization: Bearer <token>` and `X-SV-Client-Channel: MOBILE`.
- **MFA (`aal2`):**
  - If `twoFactorRedirect: true` on sign-in, prompt 6-digit TOTP and call `POST /api/auth/two-factor/verify-totp`.
  - If user role is `OWNER`/`ADMIN` or tenant `mfa_required_for_all` is enabled, enroll via `POST /api/auth/two-factor/enable` + `POST /api/auth/two-factor/verify-totp`.
  - Refresh stored token if Better Auth rotates it on `set-auth-token`.
- **Logout / Revocation:** `POST /api/auth/sign-out` and clear local Keychain/Keystore + cached tenant data.

---

## 3. Channel & License Entitlement Enforcement

- Every mobile request sends `X-SV-Client-Channel: MOBILE`.
- `verifyTenantContext` (`apps/api/src/common/tenant-guard.helper.ts`) checks `sv_control.license_type.mobile_access`:
  - `mobile_access = false` -> `403 Forbidden` (`License type does not permit access from this client channel`).
  - `read_only = true` -> all write operations (`write: true`) return `403 Forbidden`.
  - Inactive/expired user license, suspended tenant, or expired subscription -> `403 Forbidden` immediately on existing sessions.

---

## 4. Network Resilience, Timeouts & Offline Sync Strategy

- **Timeouts:** Default 15s request timeout (`AbortSignal.timeout(15000)`), 30s for PDF/report downloads.
- **Safe Retries:**
  - `GET` requests: safe to retry up to 2 times with jittered backoff on network timeout / `502`/`503`/`504`.
  - `POST` mutations (orders, collections, visits, stock transfers): NEVER auto-retry without a deterministic `idempotencyKey` (UUID generated once when the user taps Submit or queues offline).
- **Planned Offline Sync (Phase 2 Sprint 2):**
  - **Catalog & Customer Cache:** Pull incremental pages (`limit` + `offset`) of products, price books, customers, beat plans, and stock balances into local encrypted SQLite.
  - **Outbox Queue:** Store offline orders, outlet visits, and collections with client-generated UUID `idempotencyKey` + `capturedAt` timestamp.
  - **Conflict Resolution:** Server remains authoritative for stock availability, credit limits, and pricing (`SalesPostingService` / `PricingService`). Failed sync items (e.g. `INSUFFICIENT_STOCK` or `CREDIT_LIMIT_EXCEEDED`) surface to the rep for explicit adjustment rather than silent overwrite.

---

## 5. Native Device Integrations (Planned Phase 2 Client + Existing/Future API)

- **Barcode Scanning:** Use device camera (`expo-camera` / `react-native-vision-camera`) to scan EAN/UPC/Code128 barcodes -> query `GET /v1/tenants/:id/master-data/products?search=<barcode>`.
- **GPS / Geo-Tagging:** Capture `latitude`, `longitude`, and `accuracy` on `POST /v1/tenants/:tenantId/distribution/outlet-visits/:id/transition` (check-in / check-out).
- **Push Notifications (Gap — Requires Phase 2 Backend Endpoint):** Add `sv_control.user_device_token` table + `POST /v1/me/devices` endpoint for FCM (Android) and APNs (iOS) alerts (order approvals, scheme updates, credit holds).
