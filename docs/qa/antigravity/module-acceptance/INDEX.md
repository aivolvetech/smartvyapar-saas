# Smart Vyapar RDMS — Module Acceptance Index

**Baseline SHA:** `f763b028d2064cbe30b25597661f1fcf570dbb8d`  
**QA / Fix Branch:** `qa/antigravity-full-app-test-fix`  

## Evidence Labeling Legend
- **PG18 Live / Chromium E2E:** Verified against real NestJS API, Better Auth TOTP, PostgreSQL 18 (migrations `000`–`061`), and Chromium browser automation in disposable QA environment / GitHub Actions CI.
- **Staging Live Probe (`--probe-only`):** Verified unauthenticated against `https://staging.aivolvetech.in/`, `https://staging-admin.aivolvetech.in/`, and `https://staging-api.aivolvetech.in/` (`scripts/live-staging-qa.mjs --probe-only`).
- **BLOCKED (Auth Staging):** Authenticated hosted sandbox UI execution against `staging.aivolvetech.in` / `staging-admin.aivolvetech.in` is blocked pending authorized temporary staging QA credentials (`$HOME/.smartvyapar-staging-qa.env` absent; zero credential bypass permitted).
- **Synthetic Parity / UI Component:** Verified with Vite + Playwright against real React components with mocked APIs (`tests/premium-v3-browser.mjs`, `tests/m11-premium-browser.mjs`, `tests/mfa-qr-rendering-browser.mjs`).

## Module Acceptance Documents

| # | Module | Document | PG18 + Chromium E2E | Staging Probe | Auth Sandbox | Open Defects |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 01 | Platform Admin & Tenant Governance | [01-platform-admin.md](01-platform-admin.md) | PASS | PASS | BLOCKED | — |
| 02 | Client Onboarding & Company Setup | [02-onboarding-company-setup.md](02-onboarding-company-setup.md) | PASS (Backend Fix) | PASS | BLOCKED | `DEF-APP-01` (Fixed), `DEF-UI-01` (Codex) |
| 03 | Master Data, Pricing & Tax | [03-master-data-pricing-tax.md](03-master-data-pricing-tax.md) | PASS | PASS | BLOCKED | — |
| 04 | Purchase Management & Schemes | [04-purchase-management.md](04-purchase-management.md) | PASS (Backend Fix) | PASS | BLOCKED | `DEF-APP-01` (Fixed), `DEF-UI-02` (Codex) |
| 05 | Inventory & Warehouse Operations | [05-inventory-management.md](05-inventory-management.md) | PASS | PASS | BLOCKED | — |
| 06 | Sales Order & Distribution | [06-sales-distribution.md](06-sales-distribution.md) | PASS | PASS | BLOCKED | — |
| 07 | Accounting, Banking & Reconciliation | [07-accounting-banking.md](07-accounting-banking.md) | PASS | PASS | BLOCKED | — |
| 08 | Automation, Customization & Reports | [08-automation-customization-reports.md](08-automation-customization-reports.md) | PASS | PASS | BLOCKED | — |
| 09 | Vyapar AI 2.0 Copilot | [09-vyapar-ai-copilot.md](09-vyapar-ai-copilot.md) | PASS | PASS | BLOCKED | — |
| 10 | Security, RBAC, MFA & Isolation | [10-security-rbac-mfa-isolation.md](10-security-rbac-mfa-isolation.md) | PASS | PASS | BLOCKED | — |
