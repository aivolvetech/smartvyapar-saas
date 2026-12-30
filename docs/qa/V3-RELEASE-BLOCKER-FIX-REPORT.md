# V3 release blocker fix: UX-001 through UX-005 and UX-015

## Baseline and scope

- Audited source: PR #28 `feature/ui-premium-enterprise-v3` at `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`; audit branch `qa/premium-v3-enterprise-ux-audit` at `fec0790bb3463be9882ff9742e41edc81d36300a`.
- The unchanged baseline was rerun in Chromium before editing. It again added the first cached synthetic product after an unknown barcode and immediate Enter. The committed [audit report](https://github.com/aivolvetech/smartvyapar-saas/blob/fec0790bb3463be9882ff9742e41edc81d36300a/docs/qa/PREMIUM-V3-ENTERPRISE-UX-AUDIT.md) records the original 3/3 reproduction and [before screenshot](https://github.com/aivolvetech/smartvyapar-saas/blob/fec0790bb3463be9882ff9742e41edc81d36300a/docs/qa/evidence/premium-v3-ux-audit/screenshots/fast-barcode-race-1440x900.png).
- This branch is based directly on PR #28. PR #29 remains a separate release integration draft; the fix should be reviewed against PR #28 and then incorporated into the unified release candidate at a recorded SHA. No merge or deployment is performed here.
- Backend financial logic, auth/security rules, API contracts, schema/migrations and Platform Admin source are unchanged.

## Root cause and correction

`SalesEntry` called the exact barcode API on Enter. Its rejection handler then selected `products[0]`, a debounced manual-search list that could still contain an unrelated product from an earlier query. The selected item was therefore neither tied to the submitted barcode nor to the lookup response. Repeated Enter could also issue concurrent requests, and late responses could add after the input changed.

Sales entry now captures the current DOM value on Enter, rejects blank scans, suppresses repeat key events and concurrent same-value requests, and only adds the product from a successful exact lookup while its input revision still matches. Changing the input clears stale manual results and invalidates pending scan responses. A 404 shows an explicit product-not-found status; other failures show a retryable lookup failure. Neither path changes transaction lines. Deliberate manual selection still uses the visible result button. An intentional repeat after the first lookup resolves remains possible. The same `SalesEntry` serves sales orders, invoices and POS; purchase barcode entry and Product Master exact lookup now have corresponding stale-response guards.

The server's existing `product_barcode(tenant_id, normalized_barcode)` active unique index prevents two active mappings for one tenant. A simulated ambiguous/conflict response fails closed in the frontend regression; no server control was changed. Pricing, GST, quantity, UOM, batch, serial and inventory posting remain on their existing paths. The financial quote is still server-calculated.

## Confirmed P1 fixes

| Audit ID | Correction | Verification |
| --- | --- | --- |
| UX-002 | Sales and purchase entry report actual draft changes to workspace tab guards. Canceled close retains both drafts; accepted close clears dirty state. Internal form navigation and browser unload warn on dirty drafts. | Synthetic Chromium close/cancel and unload probe |
| UX-003 | Mobile context and Setup menus use viewport gutters at widths up to 700px. Tablet/desktop positioning stays anchored. | 360px and 390px geometry and screenshots |
| UX-004 | Universal Search has an explicit input name, dialog-level Escape, Tab containment and focus return to the invoking control. Stale search requests no longer replace newer results. | Chromium keyboard probe |
| UX-005 | At 20 tabs, only a clean unpinned inactive tab can be evicted. If none exists, opening is denied with a message. Existing pinned/dirty tabs remain. | Chromium 22-route pressure probe |
| UX-015 | The audit's source-only quote-preview candidate was confirmed by the missing document-level invalidation paths in source review. A preview now only displays for the exact current request input and stale responses are ignored. | Chromium delayed-quote/document-discount/freight probe; authenticated quote rerun remains pending |

## Regression evidence

- [Focused Chromium results](evidence/v3-release-blockers/release-results.json): 18/18 scenarios passed, **100/100 unknown immediate-Enter iterations with zero incorrect product additions**, zero page errors. These use intercepted synthetic APIs and do not establish authenticated business or persistence behavior.
- [After unknown barcode](evidence/v3-release-blockers/after-unknown-barcode.png) shows an explicit not-found message and no order line. [Mobile POS](evidence/v3-release-blockers/after-mobile-pos.png), [context](evidence/v3-release-blockers/after-context-360.png), [Setup](evidence/v3-release-blockers/after-setup-360.png) and [Universal Search](evidence/v3-release-blockers/after-universal-search.png) show the corrected surfaces.
- The existing Premium V3 browser script was rerun and its `after-*` captures under `evidence/premium-v3/` were refreshed for visual comparison. Its original `before-*` baseline captures were retained.
- The matrix covers known leading-zero barcode, unknown before/after valid, same-code deliberate repeat, pending-key repeat, out-of-order responses, slow network, API failure, simulated duplicate mapping, empty input, manual selection, scanner-speed keyboard events, sales order/invoice/POS, purchase, desktop and mobile. Pinned Dashboard and an edited sales draft survived 20-tab pressure. Physical scanner hardware was not available locally.
- Existing V3 parity tests and V3 browser acceptance were rerun after the source changes. M11 browser acceptance and the full repository checks are recorded in the PR check runs and final handoff once complete.
- The CI Client Portal Chromium job now inserts a unique `000123` barcode into its **disposable local PostgreSQL 18** fixture, signs in with real Better Auth and TOTP, repeats the unknown immediate-Enter scenario 100 times against the real API, then verifies a known barcode and a later unknown barcode. It does not save or post a transaction during the scan checks. The same job's pre-existing synthetic draft-order save remains confined to the disposable fixture. Its artifact contains sanitized screenshots and counts, never credentials.

## Remaining audit findings and handoff

UX-006 through UX-014 remain P2/P3 review items. Product-create focus, report discoverability, party-detail milestone copy, line-action height, payload budget, context-read failure, Platform login contrast and touch targets are documented in the audit backlog. UX-014 is token-ownership documentation. None is represented as fixed by this release blocker branch. Prior inherited M11 backend handoff items also remain owned by their integration review; this branch makes no backend claim or change.

Local authenticated testing is unavailable because Docker and a disposable QA configuration are absent from this Windows workspace. The CI disposable QA job is the authenticated acceptance gate. Product Owner approval is still required before merging PR #28 integration or PR #29 release and before deployment. Recheck the unified candidate's actual SHA, full CI, authenticated scanner workflow, financial reconciliation and owner UAT after integration.
