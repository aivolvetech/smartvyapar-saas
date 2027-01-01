# Authenticated Live Staging Setup Guide (Zero-Secret Template)

To execute authenticated hosted staging E2E workflows (`scripts/live-staging-qa.mjs --full`) without storing credentials inside Git or exposing TOTP/passwords in logs, configure an **external** environment file outside the repository.

---

## 1. Minimum Required External Credentials

Create `%USERPROFILE%\.smartvyapar-staging-qa.env` on Windows (or `$HOME/.smartvyapar-staging-qa.env` on Linux/macOS):

```ini
# Hosted Staging Portals (defaults shown)
STAGING_CLIENT_URL=https://staging.aivolvetech.in
STAGING_ADMIN_URL=https://staging-admin.aivolvetech.in
STAGING_API_URL=https://staging-api.aivolvetech.in

# Dedicated QA Platform Admin Operator (must have active Platform Operator role + TOTP enrolled)
STAGING_PLATFORM_EMAIL=qa-platform-operator@example.invalid
STAGING_PLATFORM_PASSWORD=<REPLACE_WITH_TEMPORARY_QA_PASSWORD>
STAGING_PLATFORM_TOTP_SECRET=<REPLACE_WITH_BASE32_TOTP_SECRET>

# Synthetic QA Tenant Initial Admin Receiving Addresses (real controlled test inboxes for email verification)
STAGING_QA_ADMIN_EMAIL_FMCG=qa-fmcg-admin+staging@example.invalid
STAGING_QA_ADMIN_EMAIL_RETAIL=qa-retail-admin+staging@example.invalid
```

### Optional Variables (For Real Email Delivery & PITR Checks)
- **Synthetic Inbox Retrieval (optional):** Provide IMAP/API reader token externally if automating email link pickup rather than inspecting inbox UI.
- **Neon PITR Drill (optional):** Non-production staging branch restore requires an operator-scoped Neon API key used solely on isolated branch `br-qa-pitr-*` (never against production or live primary staging branch).

---

## 2. Security Safeguards Built Into `scripts/live-staging-qa.mjs`

1. **Refuses In-Repo Env Files:** If `STAGING_QA_ENV_FILE` resolves inside the Git repository directory, the script aborts immediately so `.env` credentials cannot accidentally be committed or scanned.
2. **Fail-Closed `--full` Mode:** Without valid Platform Admin credentials, `--full` exits cleanly with code `2` (`BLOCKED`) instead of falling back to weak auth bypasses or mock tokens.
3. **Synthetic Tenant Guardrails:** Automated tenant onboarding uses unique `QA-ANTIGRAVITY-FMCG-<RUN_ID>` and `QA-ANTIGRAVITY-RETAIL-<RUN_ID>` prefixes only, never touching existing tenants such as `Pal Sons LLP`.
4. **No Secret Echoing:** Passwords, cookies, bearer tokens, and `STAGING_PLATFORM_TOTP_SECRET` are never written to console logs, JSON summaries, or screenshot paths.

---

## 3. Execution Commands

- **Unauthenticated baseline & public portal responsiveness check:**
  ```bash
  node scripts/live-staging-qa.mjs --probe-only
  ```
- **Authenticated live staging regression (once external `.smartvyapar-staging-qa.env` is populated and PR #40 is deployed):**
  ```bash
  node scripts/live-staging-qa.mjs --full
  ```
