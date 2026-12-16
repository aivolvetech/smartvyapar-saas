# Client Portal UI Prototype

This branch contains the first four-screen Client Portal prototype, based on foundation merge `0009a12fc5d96a9352119c6fdb06c3e6d2843c98` (including the M10.6.1 distribution integration).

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

Prisma engine validation could not download its checksum in this restricted environment (HTTP 403 from the Prisma CDN). The repository CI validation remains authoritative for that check. The full live regression suite is run separately against the disposable PostgreSQL 18 QA database before review.

## Deliberate limits

This is an initial four-screen prototype. Other client modules keep their existing screens and are outside this branch's approved scope. No production, staging or desktop repository was changed, and no database migration or backend source was modified.
