# Tenant MFA Self-Service QA

## Implemented in this branch

- Client Setup → Security Center now includes **My Security · Two-factor authentication**.
- It reads the live tenant system-settings response and reports the supported effective state as `REQUIRED` or `OPTIONAL`.
- Optional enrollment uses the existing Better Auth password-protected TOTP enrollment and verification flow, including QR/manual secret and recovery-code presentation.
- Required policy remains server-authoritative and the UI does not offer a disable action.
- The UI explicitly reports that `DISABLED`, platform-admin per-tenant policy editing, and secure personal disable are unavailable in the current backend contract. See [TENANT-MFA-POLICY-BACKEND-HANDOFF.md](TENANT-MFA-POLICY-BACKEND-HANDOFF.md).

## Evidence classification

| Scenario                                 | Status           | Evidence                                                                 |
| ---------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| Existing backend boolean policy read     | Implemented      | `SecurityCenterPanel.tsx` calls `getSystemSettings`                      |
| Personal factor status                   | Implemented      | Better Auth `listVerifiedTotpFactors()`                                  |
| Optional enrollment and verification     | Implemented      | Existing `enrollTotp` / `verifyTotp` flow reused                         |
| Required policy enforcement              | Backend existing | `verifyTenantContext(...)` requires `aal2`                               |
| REQUIRED / OPTIONAL / DISABLED tri-state | Blocked          | Missing backend contract                                                 |
| Platform Admin tenant MFA editor         | Blocked          | Missing platform endpoint and audit contract                             |
| Personal MFA disable                     | Blocked          | Missing secure backend disable contract                                  |
| Live authenticated Chromium acceptance   | Pending          | No authorized synthetic credentials/environment supplied for this branch |

No customer or shared staging data was modified.
