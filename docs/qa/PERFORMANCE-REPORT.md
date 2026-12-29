# Smart Vyapar RDMS — Performance & Scalability Report

## 1. Latency Instrumentation
- `tests/qa-full-e2e-demo-business.test.mjs` instruments every live HTTP API call (`performance.now()`) across onboarding readiness, operational bootstrap, CSV dry-run/commit imports, opening stock posting, customization queries, and accounting trial balance reports.
- Exact observed p50 and p95 latencies are logged directly in the CI `verify` job output (`QA Demo Business API latency (N calls): p50=...ms, p95=...ms`).

## 2. Database & Query Safeguards
- Parameterized PostgreSQL queries (`$1`, `$2`, ...) across all repositories.
- Transactional inventory & financial posting with idempotency keys (`idempotencyKey`) preventing duplicate commits on retry.
- Indexed tenant-scoped queries (`(tenant_id, ...)` composite keys).

## 3. UI & Build Bundle Notes
- Vite production bundles build cleanly across `@sv/client-web` and `@sv/platform-admin`.
- Responsive layouts verified across `1920x1080`, `1366x768`, `768x1024`, and `390x844` viewports in Chromium evidence and `tests/qa-full-browser-audit.mjs`.
