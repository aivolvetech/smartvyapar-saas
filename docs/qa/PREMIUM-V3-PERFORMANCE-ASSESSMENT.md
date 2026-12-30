# Premium V3 performance assessment

Audit baseline: PR #28, `feature/ui-premium-enterprise-v3`, `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`. QA-only branch: `qa/premium-v3-enterprise-ux-audit`. Evidence window: 2026-12-29T18:14:50.721Z to 2026-12-29T18:16:46.762Z. Runtime source, manifests/lockfile, auth, backend, database, financial logic and deployment configuration remain unchanged. No integration branch was checked out, merged or edited.

## Measured production-built login

Actual production-built Client Portal login only; no authenticated dashboard. Local HTTP, no service backend, fresh context for each sample. Lab data, not field Core Web Vitals. Browser: 159.0.8154.113; viewport 1366×768. Three fresh contexts per profile; HTTP cache disabled, but browser/OS font caching may persist. The static harness serves uncompressed assets with no-store, unlike an unknown production CDN configuration. Backend health is deliberately unavailable/intercepted. Do not present these values as deployed performance or field Core Web Vitals.

| Profile | Samples | Median DOMContentLoaded ms | Median FCP ms | Median observed LCP ms | Observed LCP range ms |
| --- | ---: | ---: | ---: | ---: | --- |
| local-unthrottled | 3 | 61.3 | 172.0 | 172.0 | 152.0–308.0 |
| cpu4x-network1.6Mbps | 3 | 5295.9 | 5800.0 | 5800.0 | 5800.0–6356.0 |

Constrained profile: CPU×4, 80ms RTT, download 1.6Mbps, upload 0.75Mbps. Long-task durations are in the raw report; they are small-sample lab observations, not a statistical field INP result. New login page errors: 0.

## Exact built asset sizes

| App | Asset | Raw bytes | Locally computed gzip bytes |
| --- | --- | ---: | ---: |
| client-web | index-RJve88tE.css | 82,773 | 16,466 |
| client-web | index-TsVP_dJ6.js | 828,176 | 209,992 |
| client-web | inter-bold-CGGXExDp.ttf | 344,072 | 171,565 |
| client-web | inter-regular-C_F0_eS_.ttf | 342,408 | 166,431 |
| platform-admin | index-Bsn3FqDX.css | 52,381 | 10,886 |
| platform-admin | index-Bvzk0tH6.js | 293,151 | 80,560 |

Gzip sizes are a local calculation, not a claim that hosting serves gzip. The existing Vite >500kB warning is reproducible. The client loads a large eager application bundle before login and two TTF assets; investigate measured delivery budgets after the integrated deployment-like baseline exists (UX-010). Do not prematurely optimize or change dependencies during the audit.

## Component interaction and memory observations

- Synthetic 1,000-record shared RecordList benchmark renders a paginated subset; seven filter fill/render samples: 43.3, 27.3, 24.3, 26.9, 26.8, 24.3, 22.7ms; median 26.8ms. This includes Playwright interaction overhead, runs through Vite dev transforms and does not measure server search, a 1,000-row DOM or production INP.
- Standard destination traces and entry click timings are in the [UX audit](PREMIUM-V3-ENTERPRISE-UX-AUDIT.md). The 320ms explicit debounce-settle wait means these are not intrinsic render durations.
- After the route-pressure sweep, retained tabs: 20; DOM nodes 330 → 2944; reported JS heap 62497079 → 77584017 bytes. Browser GC was not controlled. This is **not proof of a memory leak**; retained panels intentionally preserve state. UX-005 separately confirms pinned-state eviction.
- The request log records paths, query strings, method, synthetic status and timestamps. Repeated requests during route mounting are not automatically bugs; identical collection reads across independently mounted panels are candidates for profiling. No backend API latency or authorization conclusion follows from intercepted responses.
- React render counts and production authenticated dashboard rendering were not instrumented; no unmeasured re-render claim is made. Browser heap, network and DOM data are in the raw evidence.

## Reproduction and follow-up

Run unchanged baseline build, then `node tests/ux-audit/production-load.mjs` and `node tests/ux-audit/browser-audit.mjs` with local Chromium/loopback access. Use the saved synthetic data, close other workloads, repeat larger samples, and record hardware before comparing revisions. Re-run production-like compression/cache, authenticated dashboard, real server search, long sessions, low-end devices and React profiling only after the unified candidate is stable. No Lighthouse score, performance SLA, scalability certification or end-user completion-time claim is made.

[Raw production load](evidence/premium-v3-ux-audit/production-load.json) · [browser measurements](evidence/premium-v3-ux-audit/browser-results.json) · [Prior PR #25 methodology](https://github.com/aivolvetech/smartvyapar-saas/blob/22e5c9a7061322db246ebb0c015a42c6ecefc7f8/docs/qa/PERFORMANCE-REPORT.md).
