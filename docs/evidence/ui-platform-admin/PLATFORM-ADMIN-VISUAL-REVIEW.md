# Platform Admin UI — Visual Review

Branch: `feature/ui-platform-admin-redesign`

## Scope reviewed

The authenticated Platform Admin shell, grouped navigation, dashboard composition, tenant list/detail layout, onboarding wizard, subscription and license operations, feature catalog, operator governance, audit logs, responsive breakpoints and protected login/MFA states were reviewed against the isolated QA environment. This pass changed frontend presentation and client-side interaction only; backend code, API contracts, permissions and migrations were not changed.

## Evidence

| Viewport | Initial branding checkpoint | Reviewed branch |
| --- | --- | --- |
| 1366×768 | [before](./before/platform-admin-before-1366x768.png) | Authenticated captures in local QA evidence folder |
| 1920×1080 | [before](./before/platform-admin-before-1920x1080.png) | Authenticated captures in local QA evidence folder |
| 390×844 | — | Authenticated mobile captures in local QA evidence folder |

Authenticated captures are preserved in this branch under [`authenticated/`](./authenticated/), including dashboard, tenant list/detail, subscriptions and collapsed navigation at 1366×768, 1920×1080 and 390×844. The broader sweep remains available in the isolated QA evidence directory `/workspace/scratch/sv-rdms-local-qa/screenshots-final/`; no credentials or session cookies are stored in Git.

## Browser observations

- Login renders the branded header, labelled email/password fields, protected-auth notice, API status and recovery action without console/page errors.
- Recovery navigation renders `Operator Password Recovery` at all three tested viewports.
- The dedicated QA operator authenticated through Better Auth and completed the real TOTP MFA challenge (`aal2`); no bypass or synthetic session was used.
- The authenticated sweep covered dashboard, tenant list/search/pagination, tenant detail, onboarding step/review, subscriptions/search/status filter/pagination, license management, plans/search, feature catalog/search, platform operators/search, audit log search/pagination, system health, platform settings and expanded/collapsed navigation.
- The sweep also covered a 390×844 mobile tenant view and the open mobile navigation drawer. Section changes now return to the top of the view so sticky headers never obscure screen headings.
- The final automated sweep reported `consoleErrors: []`, `failedResponses: []`, authenticated API access, and no horizontal overflow at the mobile viewport (`scrollWidth = 390`).
- The final focused Chromium capture reported `authenticatedLogin: true`, `totpMfa: true`, `tenantDetailCaptured: true` and no page errors. The tenant table showed live API-backed records (including long organization names, status pills, seat counts and pagination); no fabricated rows were added.

## Validation

- Platform Admin typecheck: passed.
- Platform Admin production build: passed.
- Shared package dependency build (`shared-types`, `authorization`, `api-client`, `auth-client`, `ui`): passed.
- ESLint: passed.
- Secret scan: passed with 0 findings.
- `git diff --check`: passed.
- Authenticated Chromium sweep: passed through the isolated QA operator with real Better Auth + TOTP MFA, no console errors and no 5xx responses.
- Focused evidence run: passed with real Better Auth + TOTP MFA, dashboard/list/detail/subscription navigation, responsive captures and collapsed navigation.

## Refinements delivered

- Added clear screen-level hierarchy and operational summaries for commercial, entitlement and governance screens.
- Reframed the dashboard as a concise control-plane snapshot with a single restrained summary strip instead of a greeting-led card grid.
- Added client-side search/filter/pagination for subscriptions and audit logs, plus search for plans, license types, features and operators.
- Added human-readable dates, status pills, empty states and result counts to reduce scanning effort.
- Reworked plan, license and operator forms with persistent labels and grouped controls instead of placeholder-only fields.
- Contained dashboard activity tables at 1366×768 with deliberate ellipsis behavior and preserved mobile overflow handling.
- Reset scroll position on section changes so the sticky header cannot cover the active screen heading.
- Restored the primary sidebar position after MFA step-up so verification does not strand the operator in the lower utility actions.
- Gave System Health, Support Center and Platform Settings intentional read-only layouts with clear status, protection and configuration hierarchy.

## Changed files

- `apps/platform-admin/src/main.tsx`
- `apps/platform-admin/index.html`
- `packages/ui/src/styles.css`
- `docs/evidence/ui-platform-admin/PLATFORM-ADMIN-VISUAL-REVIEW.md`

## Remaining limitations

- Browser captures validate the control-plane UI against isolated QA data and real API responses. They do not certify production deployment, statutory compliance or backend behavior outside the existing API contract.
- The local QA environment must remain running for another operator to reproduce authenticated captures; its password and TOTP secret stay in the mode-600 local operator file and are intentionally not documented here.
