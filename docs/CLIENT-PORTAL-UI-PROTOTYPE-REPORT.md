# Client Portal UI Prototype

This branch contains the first four-screen Client Portal prototype, rebased onto foundation merge `a25903a242155cd154e3c53b10da4cefcf6d7c70` (including the M10.6.1 distribution integration and M10.7 release-readiness changes).

## Scope

- shared client navigation with collapsible sidebar and browser-style workspace tabs;
- API-backed dashboard and organization/branch directory;
- Product Master search and server-side list presentation;
- Sales Order Entry with warehouse and customer selection, product search, quantity editing, server quote calculation and draft persistence.

The existing authentication, TOTP MFA, tenant/branch/warehouse authorization, API contracts, decimal calculations and business services remain unchanged. The presentation uses one compact client workspace treatment and preserves the server-provided UI preference and theme behavior.

## Browser evidence

`docs/evidence/client-portal/` contains sanitized screenshots at 1366×768, 1920×1080 and 390×844 for the dashboard, product master, order entry and the persisted order state, plus `results.json`. The browser run signs in through the real Better Auth form, completes a generated TOTP challenge in memory, selects the fixture tenant, searches the product API, calculates a server quote and saves a real DRAFT sales order.

## Validation

- `npm run build` passed.
- `npm run typecheck` passed.
- `npm run lint` passed with no errors (the existing repository warning budget is unchanged).
- `npm run test:unit` passed: 110 tests, 0 failures, 0 skips.
- `npm audit --omit=dev --audit-level=high` passed with 0 vulnerabilities.
- `npm run security:secrets` passed.
- authenticated Chromium prototype passed: real sign-in + TOTP, product search, server quote (`INR 20.0000`) and persisted order (`DRAFT`, quantity `2.000000`), with no page errors.

Prisma engine validation could not download its checksum in this restricted environment (HTTP 403 from the Prisma CDN). Foundation CI and both PR CI workflows validate Prisma successfully.

The local disposable PostgreSQL suite completed 36/39 tests. The three failures reproduce byte-for-byte against a detached worktree at foundation `a25903a…`, using the same QA database and API build: M10.4 sales controls fails invoice retrieval with HTTP 500, M10.6.1 approved schemes fails order creation with HTTP 500, and M10.6.1 targets fails the scheme-utilization report with HTTP 500. This branch changes no API, database, authorization or failing-test source, and foundation CI run [49781230218](https://github.com/aivolvetech/smartvyapar-saas/actions/runs/49781230218) passed. They remain backend follow-up risks outside this UI PR.

DEF-05 was reviewed during integration. The Client Portal does not expose a disabled Financial Year selector: secured year switching is not part of the available API contract, so the misleading control was removed rather than presenting a non-functional action.

## Deliberate limits

This is an initial four-screen prototype. Other client modules keep their existing screens and are outside this branch's approved scope. No production, staging or desktop repository was changed, and no database migration or backend source was modified.
