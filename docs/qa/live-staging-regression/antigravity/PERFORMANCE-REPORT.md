# Live Staging & CI Performance Report

**Measured Target Endpoints (`scripts/live-staging-qa.mjs --probe-only`, Run `202701010523`):**
- `https://staging.aivolvetech.in/` (Client Portal, Vercel, `index-B50JamOL.js`)
- `https://staging-admin.aivolvetech.in/` (Platform Admin, Vercel, `index-2o3d8hGj.js`)
- `https://staging-api.aivolvetech.in/v1/health/ready` (NestJS API, Render + Neon PostgreSQL 18)

---

## 1. Live Staging API Readiness Latency

Measured via 5 sequential warm HTTPS requests to `https://staging-api.aivolvetech.in/v1/health/ready`:
- **Status:** `HTTP 200` (`{"status":"ready","databaseConfigured":true,"authConfigured":true}`)
- **Min:** `133 ms`
- **p50:** `139 ms`
- **p95:** `503 ms`
- **Max:** `503 ms`

---

## 2. Live Staging Browser First-Load & Responsive Metrics (Headless Playwright Chromium)

| Portal | Viewport | HTTP Status | Load Time (networkidle) | Horizontal Overflow | Console / Page / Request Errors |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Client Portal (`staging.aivolvetech.in`) | Desktop (`1440x900`) | 200 | `2174 ms` | `false` | `0` |
| Client Portal (`staging.aivolvetech.in`) | Tablet (`768x1024`) | 200 | `2096 ms` | `false` | `0` |
| Client Portal (`staging.aivolvetech.in`) | Mobile (`390x844`) | 200 | `2084 ms` | `false` | `0` |
| Platform Admin (`staging-admin.aivolvetech.in`) | Desktop (`1440x900`) | 200 | `1484 ms` | `false` | `0` |
| Platform Admin (`staging-admin.aivolvetech.in`) | Tablet (`768x1024`) | 200 | `1707 ms` | `false` | `0` |
| Platform Admin (`staging-admin.aivolvetech.in`) | Mobile (`390x844`) | 200 | `2274 ms` | `false` | `0` |

*Evidence screenshots captured in `docs/qa/live-staging-regression/antigravity/screenshots/staging-*.png`.*

---

## 3. Authenticated Workflow Latency & Scale Status

- **Disposable PG18 CI Benchmarks:** Instrumented across unit + 52 PG18 live suites in GitHub Actions `CI` (`53083877501` — `completed | success`).
- **Live Hosted Multi-User Load & Search Latency:** Queued for execution inside `scripts/live-staging-qa.mjs --full` once temporary Platform Admin staging credentials are supplied.
