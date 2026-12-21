# Smart Vyapar mobile — M11.1

React Native / Expo Router foundation for Android and iOS. This is an independent workspace; the approved web applications keep React 18. Mobile uses the Expo SDK 58 template's compatible React 19 / React Native 0.88 versions, pinned in the lockfile.

## Authorized development

Install from the repository root with `npm ci`. Set only public connection origins in your shell:

```sh
EXPO_PUBLIC_API_ORIGIN=https://your-authorized-qa-api.example
EXPO_PUBLIC_CLIENT_ORIGIN=https://your-authorized-qa-client.example
npm run start -w @sv/mobile
```

Do not place credentials, database URLs, session tokens or TOTP secrets in `EXPO_PUBLIC_*`. Release builds accept HTTPS only. Development permits HTTP only for `localhost`, `127.0.0.1` and Android emulator host `10.0.2.2`. A physical device needs an authorized HTTPS QA service. Never use production data for testing.

Android development builds require an installed SDK/emulator: `npm run android -w @sv/mobile`. iOS requires macOS/Xcode: `npm run ios -w @sv/mobile`. Web preview: `npm run web -w @sv/mobile`. Expo Go can be opened through `npm run start -w @sv/mobile -- --android`. For restricted environments, the Expo CLI supports `EXPO_NO_TELEMETRY=1` and a writable `__UNSAFE_EXPO_HOME_DIRECTORY` outside Git; do not change HOME or global Git configuration.

The existing approved web logo is reused in the app and splash. Expo's splash compiler requires PNG; `scripts/render-brand.mjs` captures the unchanged reference SVG with the repository's pinned Chromium tooling. Regenerate only when the approved logo changes. Native output remains generated and ignored by Git.

## Authentication and backend dependency

Backend PR #18 (`feature/m10-11-release-mobile-readiness`, initially reviewed at `c3040cf`) supplies Better Auth `bearer()` and opaque-token verification. Native uses the official `@better-auth/expo` adapter with device-only SecureStore, session caching disabled, and the existing two-factor client. The adapter retains signed short-lived MFA challenge cookies; no authenticated bearer exists while password sign-in is waiting for TOTP. Protected domain requests use the server-issued session token and the restrictive `MOBILE` channel. Web preview uses HTTP-only browser cookies.

The actual tenant context returns role, grants, features, license and UI preference. Location choices come from the existing organization, branch and warehouse APIs, not undocumented context properties. Frontend navigation never grants access; all protected operations remain server-authorized.

Invitation activation reuses existing preview/register/accept endpoints. No display-name field is added. Existing accounts keep their password. Pending invitation material uses device SecureStore (sessionStorage in the web preview) and is cleared after acceptance or sign-out. Link parameters are removed from the web address bar.

## Included and deferred

Included: responsive mobile design system, light/dark/device theme, Expo Router bottom navigation, password sign-in, TOTP verification/enrollment screens, invitation activation, current-session validation, tenant/location selection, entitlement-aware module discovery, connection/error/empty states and secure sign-out handling.

M11.2 starts with real product catalogue/search/pagination and warehouse Sales document-status counts. Transaction-entry screens remain pending. Module discovery opens the existing Client Portal; it does not pretend to create native orders or payments. Offline synchronization, GPS, camera/barcodes, push, biometrics, attachments, invoice sharing and Bluetooth printing remain future work. There is no direct PostgreSQL connection or local financial engine.

## Verification

```sh
npm run typecheck -w @sv/mobile
npm run test -w @sv/mobile
npm run build -w @sv/mobile
npm run build:android-js -w @sv/mobile
```

Android JavaScript export is a bundle check, not an APK build or device test. Expo web Chromium evidence is browser evidence, not Android/iOS runtime evidence. Device acceptance and native secure-storage verification are mandatory before release.

## Android QA APK

The dedicated Android QA APK workflow builds a standalone testing APK with bundled JavaScript, the isolated `.qa` Android package and public staging origins. See the workflow artifact for the exact source SHA and APK checksum. It uses a disposable debug signing key and must never be published as a production/store release. It does not provision accounts, bypass MFA, deploy the backend, or prove device acceptance. Verify the staging API includes PR #18 before using authorized staging-only accounts. Locally, JDK 17, Android SDK and accepted SDK licenses are required; SDK-less JS exports are not APKs.
