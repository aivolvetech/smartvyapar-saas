# M11.2 sanitized local QA evidence

Disposable PostgreSQL 18, synthetic accounts, actual API and Better Auth/TOTP. Chromium Expo-web preview is **not Android/iOS device acceptance**.

Nine UI workflows passed: password/TOTP login, authorized locations, persisted warehouse Sales count, real product search/pagination, cross-tenant denial, access/theme/connection, sign-out/direct-route protection, first-time invitation/password/MFA enrollment, and existing-account invitation acceptance.

The additional raw-native HTTP protocol case **failed**: password sign-in returned 200, but TOTP with the genuine signed challenge cookie and Expo headers returned `403 MISSING_OR_NULL_ORIGIN`. No forged browser Origin, authentication bypass or skipped assertion is used. See results.json and the Antigravity handoff in the integration status report.

- [Product catalogue](catalogue-390.png)
- [Actual warehouse Sales document status](sales-overview-390.png)
- [Workspace](workspace-390.png)
- [Dark settings](settings-dark-390.png)
- [Tablet settings](settings-dark-tablet.png)
- [Executable results](results.json)

Only business/settings screens are retained. Authentication keys, invitation URLs, cookies, passwords and diagnostic failure screenshots are excluded.
