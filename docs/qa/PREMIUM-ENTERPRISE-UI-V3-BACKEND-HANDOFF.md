# Premium Enterprise V3 — Antigravity / Gemini handoff

Frontend branch: `feature/ui-premium-enterprise-v3`, stacked on PR #27 (`91e685e891eb72eec3bd91871485c3c2f2207b8c`). No backend/schema/financial corrections are included.

## Verified dependency state

On 2026-12-29 the integration ref remains `c7af70143e65daec12c75c37f53224be31b1a76d`. PRs [#25](https://github.com/aivolvetech/smartvyapar-saas/pull/25), [#26](https://github.com/aivolvetech/smartvyapar-saas/pull/26) and [#27](https://github.com/aivolvetech/smartvyapar-saas/pull/27) remain open drafts. The current #26 backend head is `bcac31cdd233d03b0e0fab577fbc8f7b1c0f9e2d`; #27 is based on the earlier compatible M11 backend checkpoint and has not incorporated every later #26 change. Preserve both histories during owner-approved integration.

Backend head CI [52504270219](https://github.com/aivolvetech/smartvyapar-saas/actions/runs/52504270219) failed its live integration step. The log includes `Cannot use a pool after calling end on the pool` and failing M11 live test 43. Unit/static tests, builds and the accounting/distribution/client browser jobs passed in that backend run. Those successful jobs do not make the failed backend release-ready.

## Required independent backend acceptance

- Resolve and independently verify the failing M11 live test, including connection lifecycle and cleanup. Do not weaken assertions.
- Revalidate every P0/P1 finding in [the inherited M11 handoff](M11-BACKEND-HANDOFF.md) against the final backend head: auxiliary entity persistence, opening stock UOM/tracking/atomicity, signed AR/AP opening balances, update permissions/FLS/hooks, per-master dependency authorization, failed-import history, AI provider/quota/metering and scoped wizard completion. The V3 frontend retains the existing safe unavailable states and import retry behavior. Backend fixes claimed in another branch are not certified by this UI work.
- The default executive overview has authorized location/feature counts. Business charts, recent records and approval/task panels use existing configured dashboard widgets. No default synthetic revenue, margin, cash, receivables or stock valuation chart has been introduced. Provide any desired consolidated executive API through the usual protected tenant boundary before wiring new business metrics.
- Run authenticated PostgreSQL/Better Auth/MFA/negative-scope acceptance and the existing financial/inventory journeys on the final integrated commit. Local V3 component tests intercept synthetic APIs and do not establish RLS or financial correctness.

## Environment and integration

`node scripts/setup-local-qa.mjs` was attempted and failed because Docker is unavailable (`spawnSync docker ENOENT`). All 43 local live suites reported skipped. No shared staging, production or customer data was used. The existing CI retains disposable PostgreSQL checks and is the next executable environment for authenticated acceptance.

Do not merge or deploy this draft without owner approval and passing applicable gates. Retarget the V3 PR to the foundation only after its #26/#27 prerequisites have been integrated and revalidated; do not merge open PRs to assemble the UI branch.
