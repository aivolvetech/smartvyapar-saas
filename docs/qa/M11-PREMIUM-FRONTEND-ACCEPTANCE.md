# M11 premium frontend integration acceptance

## Provenance and integration

- Repository: `aivolvetech/smartvyapar-saas`; remote refs fetched independently on 2026-12-29.
- Foundation: `feature/enterprise-saas-foundation`, `c7af70143e65daec12c75c37f53224be31b1a76d`.
- Verified development base: `feature/m11-intelligent-onboarding-ai-guide`, `fc25c12bc270d1a2a8bafe9322328afca928d780`.
- Development branch: `feature/ui-m11-premium-integration`; final SHA and draft PR are reported in delivery rather than embedded into their own commit.
- PR #25 is open, draft, mergeable; head `22e5c9a7061322db246ebb0c015a42c6ecefc7f8`. PR #26 is open, draft, mergeable at the verified M11 base.
- PR #25 CI run `52467411188` and PR #26 base CI run `52480292990` completed successfully. This is base evidence, not integration-branch CI.
- PR #25 and #26 both modify `docs/ENGINEERING-MEMORY.md` and `package.json`. Preserve both histories and scripts during eventual integration. PR #25 manuals describe CSV-only legacy imports; its PDF/DOCX/screenshots must be regenerated after M11 acceptance. Desktop history was not merged.
- Existing untracked `docs/PHASE1-UAT-DATASET-AND-ACCEPTANCE.md` belongs to the user and is excluded from delivery.
- Concurrent backend/migration/test edits appeared in the original workspace during development. They are preserved there and excluded from this frontend branch. Final verification runs in `.worktrees/ui-m11-premium-integration` against the committed verified backend base. Source-review handoff findings refer to that base; uncommitted external fixes are not accepted as verified remediation.

## Implemented frontend behavior

- Seven-stage Smart Import layout with human-readable catalog of all 14 registrations and accurate unavailable states for incomplete persistence or unsafe stock/balance semantics.
- Blank/filled CSV/XLSX downloads independent of customer uploads; bounded file upload and drop, safe workbook encoding, worksheet selection, server sample rows, text-preserving mapping, required-field and unique-destination checks, explicit mapping confirmation.
- Backend mapping currently cannot ignore source columns safely. Every source column must map to a supported unique destination; unsupported source columns must be removed before re-upload. Unsupported customer billing-address columns are intentionally not offered as persisted destinations.
- Create Only / Skip Existing policies; Update Existing is explained but disabled pending server permission verification. Missing units/categories/brands require an individual name and creation confirmation; tax dependencies route to Tax Rates. Dependency correction invalidates review and requires revalidation.
- Review binds full upload, mapping, policy and tenant/org/branch/warehouse context. Commit requires current successful nonempty validation and explicit review confirmation. Network/unknown commit outcomes retain the same request/key, prevent conflicting edits, and never announce success. Keys persist in memory while the page remains mounted; reload recovery uses history and does not guarantee the same retry key.
- Server created/updated/skipped/failed counts, authorized job details, rejected rows, history loading/empty/error/access-denial and atomic-failure explanations. Failed jobs may be absent because of the backend rollback finding.
- Server-defined 17-step setup guide, authoritative displayed score/status, saved business type/current step, optional-only skipping, dependencies and manual/import/guide/practice entry points. Wizard refreshes after confirmed Smart persistence. Existing legacy CSV and opening-stock workflows remain under an expandable section with payload-sensitive validation and stable in-session keys.
- Organization/branch/warehouse selectors filter the actual hierarchy and display selected scope. Upload/review work participates in workspace dirty-tab and Setup-section guards plus browser unload prompts.
- Assistant supports English/Hindi/Hinglish, non-overlapping requests, current route context, suggested questions, server-reported provider mode, errors/offline guidance, route allowlisting and Setup subsection routing. Responsive nonmodal drawer reserves desktop width or mobile bottom space; Escape restores entry-point focus.
- Tours use reviewed existing selectors, highlight available regions and explain unavailable targets, offer Previous/Next/Skip/Exit, and retain position while collapsed. Existing definitions are mostly region-level, not full per-field walkthroughs; durable progress API does not exist.
- Practice displays synthetic records and ten supported conceptual exercises; records completion through practice-only APIs and confirms reset. It is not a transaction simulator or live master editor.
- Platform tenant detail integrates stored AI provider/enablement/quota/rate/retention settings and server counters with explicit enforcement/metering limitations. Authentication, MFA and server roles remain unchanged.
- Classic/Modern stored preferences and the existing workspace shell remain supported.

## Actual validation

See [evidence and browser results](evidence/m11-premium/results.json). Screenshots render real baseline/current React components with synthetic intercepted API responses, not authenticated business sessions. Baseline SmartImportCenter is read from the verified M11 commit at test runtime.

Viewports: 1920×1080, 1366×768, 768×1024, 390×844. Before/after PNGs are in `evidence/m11-premium/`.

| Check | Result |
| --- | --- |
| Production build | Passed; existing >500 kB client bundle warning remains. |
| ESLint and workspace typecheck | Passed in the isolated frontend worktree. |
| Secret scan | 0 findings in the isolated frontend worktree. |
| Production npm audit | Passed, 0 vulnerabilities after authorized registry access. |
| Prisma | Valid using workspace CLI with a local placeholder URL; validation does not connect to PostgreSQL. Root `npx prisma validate` cannot locate workspace-only Prisma. |
| Unit/static/security/accounting/inventory/distribution regression | 126 unit tests pass with loopback access for the existing synthetic SMTP test. Initial restricted execution had 125 pass/1 SMTP failure. |
| Live PostgreSQL suites | 43 skipped: no credentials configured; Docker executable absent, so disposable setup is blocked. These are not passing live acceptance. |
| Lockfile installation | `npm ci` passed in the isolated worktree; 362 packages installed, 372 audited, 0 vulnerabilities. Manifest dependencies and lockfile are unchanged. |
| Dedicated Chromium fixture suite | Passed in the isolated worktree: seven grouped scenario checks, 12 screenshots, no failed requests, only deliberate synthetic 403/503 console errors. See results.json. Deliberate synthetic 403/503 responses exercise error paths. |
| Authenticated browser / live financial acceptance | Blocked by unavailable disposable PostgreSQL; no shared staging data used. |
| Integration GitHub Actions | Draft PR / run details recorded in delivery. Base CI is not substituted for branch CI. |

First pushed checkpoint `e5dd8b1`: existing CI run `52494370133`; dedicated component run `52494370363` exposed a test-navigation race on Linux (a wizard fetch was cancelled by the test's next navigation). The test now waits for pending requests before its own navigation/reload; the assertion against failed requests is retained. Final checkpoint/run outcomes are recorded in delivery.

In that first repository CI run, Container image builds, authenticated Client Portal prototype acceptance and Distribution Chromium passed. Accounting Chromium timed out waiting for its initial Accounting Dashboard heading; cause is not established and it is not reported as passing. The connector lacks permission to rerun individual jobs; the next pushed checkpoint triggers a fresh full run. Draft PR creation is also blocked by the connector's collaborator restriction; no collaborator rights are implied by its read access.

Draft [PR #27](https://github.com/aivolvetech/smartvyapar-saas/pull/27) was subsequently created using repository Git authentication after explicit user approval. The Linux runner also cancels a wizard GET during deliberate test document navigation. Such cancellations are now recorded with an explicit navigation flag and exact GET/path/error checks; failed writes and all unexpected failures remain test failures. They must not be described as zero failed requests if present in the CI artifact.

Checkpoint `7fe929b` / repository run `52495257100`: Accounting Chromium, Client Portal and Container jobs passed; Distribution Chromium failed selecting an option that became unavailable/hidden. No production regression cause is established. The subsequent local fixture test also verifies raw XLSX display headers against normalized server sample keys, preserving the displayed `00123` value. Final CI remains a separate gate.

Checkpoint `0a572e8` component run `52496485217` correctly failed on a cancelled wizard PATCH (writes are never exempted). The test had relied on `waitForLoadState`, which can already be satisfied before an event-triggered request begins. It now registers explicit PATCH and subsequent scoped GET response waits before each wizard edit, then waits for the wizard's busy state to clear before testing reload/resume.

## Remaining release gates

Not production-merge-ready. Complete [backend handoff](M11-BACKEND-HANDOFF.md), authenticated API/browser acceptance, real permission/MFA/scope denials, all enabled entity persistence, and CI. Review visual contrast, screen-reader behavior and per-control tour design in the authenticated application; component screenshots do not certify WCAG or ASVS compliance.

## Changed files

- `.github/workflows/m11-premium-frontend.yml`
- `apps/client-web/src/RdmsWorkspace.tsx`
- `apps/client-web/src/components/SmartImportCenter.tsx`
- `apps/client-web/src/components/VyaparAiDrawer.tsx`
- `apps/client-web/src/components/m11-import-model.ts`
- `apps/client-web/src/components/m11.css`
- `apps/client-web/src/setup/GettingStartedWizard.tsx`
- `apps/client-web/src/setup/OnboardingReadinessPanel.tsx`
- `apps/client-web/src/setup/SetupWorkspace.tsx`
- `apps/platform-admin/src/TenantAiSettings.tsx`
- `apps/platform-admin/src/main.tsx`
- `docs/ENGINEERING-MEMORY.md`
- `docs/qa/M11-ACCEPTANCE-REPORT.md`
- `docs/qa/M11-BACKEND-HANDOFF.md`
- `docs/qa/M11-IMPORT-REGRESSION-REPORT.md`
- `docs/qa/M11-PR25-DOCUMENTATION-RECONCILIATION.md`
- `docs/qa/M11-PREMIUM-FRONTEND-ACCEPTANCE.md`
- `docs/qa/evidence/m11-premium/after-1366x768.png`
- `docs/qa/evidence/m11-premium/after-1920x1080.png`
- `docs/qa/evidence/m11-premium/after-390x844.png`
- `docs/qa/evidence/m11-premium/after-768x1024.png`
- `docs/qa/evidence/m11-premium/before-1366x768.png`
- `docs/qa/evidence/m11-premium/before-1920x1080.png`
- `docs/qa/evidence/m11-premium/before-390x844.png`
- `docs/qa/evidence/m11-premium/before-768x1024.png`
- `docs/qa/evidence/m11-premium/mapping-1366x768.png`
- `docs/qa/evidence/m11-premium/mapping-1920x1080.png`
- `docs/qa/evidence/m11-premium/mapping-390x844.png`
- `docs/qa/evidence/m11-premium/mapping-768x1024.png`
- `docs/qa/evidence/m11-premium/results.json`
- `docs/user-manual/SMART-IMPORT-GUIDE.md`
- `docs/user-manual/SMART-SETUP-GUIDE.md`
- `packages/api-client/src/index.ts`
- `tests/fixtures/m11-premium.html`
- `tests/fixtures/m11-premium.tsx`
- `tests/m11-premium-browser.mjs`
