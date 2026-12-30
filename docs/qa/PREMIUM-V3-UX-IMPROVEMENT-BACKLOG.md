# Premium V3 UX improvement backlog

Audit baseline: PR #28, `feature/ui-premium-enterprise-v3`, `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`. QA-only branch: `qa/premium-v3-enterprise-ux-audit`. Evidence window: 2026-12-29T18:14:50.721Z to 2026-12-29T18:16:46.762Z. Runtime source, manifests/lockfile, auth, backend, database, financial logic and deployment configuration remain unchanged. No integration branch was checked out, merged or edited.

Recommendations only. Product-owner approval is required before implementation. P0 blocks scanner-led billing approval; P1 blocks the affected usability/accessibility sign-off. Source-only candidates are explicitly distinguished from reproduced findings. No authoritative financial posting was attempted.

## UX-001 — P0 — Scanner-style failed barcode lookup can add an unrelated cached product

- Affected screen: Sales order entry; same SalesEntry code is used for invoice/POS entry.
- Evidence level: Browser reproduced in 3/3 immediate-Enter trials; settled search control adds zero lines. No save/post was executed.
- Reproduction:
  1. Open Sales Orders and New draft. Wait for initial product suggestions.
  2. Type/scan UNKNOWN-AUDIT-BARCODE and immediately press Enter, before the 200ms search debounce finishes.
  3. The intercepted exact barcode lookup returns 404. The first cached product is added as a line.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/fast-barcode-race-1440x900.png); probes.fastBarcode in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: A cashier can bill or issue stock for an item that was never scanned. This is a serious financial/data-entry risk; hold scanner-led billing sign-off.
- Recommended correction: Keep exact barcode failure explicit; do not substitute a previous search result. Separate deliberate text-result selection from scan handling, bind results to the current query, and test 404/403/network failures with scanner-speed Enter.
- Source: [apps/client-web/src/sales/SalesEntry.tsx:267](../../apps/client-web/src/sales/SalesEntry.tsx#L267).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-002 — P1 — Closing edited sales or purchase tabs silently discards work

- Affected screen: Sales order and purchase order entry.
- Evidence level: Browser reproduced for both forms: zero confirmation dialogs; entry component removed.
- Reproduction:
  1. Open New draft in Sales Orders, add a product and edit its quantity. Close the Sales Orders workspace tab.
  2. Repeat with New purchase order and edited Remarks.
  3. Neither closure asks to discard changes.
- Screenshot/measurement: [browser measurements](evidence/premium-v3-ux-audit/browser-results.json), workflows sale-draft-guard and purchase-draft-guard; [Screenshot](evidence/premium-v3-ux-audit/screenshots/sales-entry-1440x900.png).
- Business impact: Operators lose unsaved commercial documents while using normal tab controls.
- Recommended correction: Connect existing transaction draft state to the workspace dirty guard and unload/close protection; preserve fast entry and avoid extra confirmation after a successful save.
- Source: [apps/client-web/src/RdmsWorkspace.tsx:1599](../../apps/client-web/src/RdmsWorkspace.tsx#L1599); [apps/client-web/src/RdmsWorkspace.tsx:1636](../../apps/client-web/src/RdmsWorkspace.tsx#L1636).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-003 — P1 — Mobile context and Setup popovers extend beyond the viewport

- Affected screen: Header Organization/Branch/Warehouse context and Setup gear.
- Evidence level: Browser geometry and manual screenshot inspection at 390px and 360px widths.
- Reproduction:
  1. At 390px open Workspace context: its 320px panel starts at x=-80px. At 360px it starts at x=-110px.
  2. Open Setup: its 300px menu starts at x=-25px / -55px respectively.
  3. Read or select entries at the clipped left edge.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/context-menu-360x844.png); [Screenshot](evidence/premium-v3-ux-audit/screenshots/setup-menu-390x844.png); probes.popup-* in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Scope names and administrative destinations are cut off on common phones even though body-level overflow checks pass.
- Recommended correction: Constrain floating panels to viewport gutters and account for trigger position. Retest left/right edges, zoom, keyboard focus visibility and both 360/390 widths using the existing V3 tokens.
- Source: [apps/client-web/src/premium-v3.css:221](../../apps/client-web/src/premium-v3.css#L221); [packages/ui/src/enterprise.css:231](../../packages/ui/src/enterprise.css#L231).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-004 — P1 — Universal Search does not contain or reliably restore keyboard focus

- Affected screen: Universal Workspace Search modal.
- Evidence level: Browser reproduced: Tab escapes the modal; Escape on Close leaves it open; focus is not restored. Placeholder-only search input flagged by DOM label probe.
- Reproduction:
  1. Focus the header search trigger and press Alt+K.
  2. Tab from the input to Close and press Escape; the modal remains.
  3. Tab again: focus moves outside the aria-modal dialog. Close from the input with Escape; the original trigger is not focused.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/universal-search-focus-1440x900.png); probes.universalSearchFocus in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Keyboard and screen-reader users can operate obscured background controls or lose their place.
- Recommended correction: Use the existing accessible dialog conventions for containment, a dialog-level Escape handler, explicit input naming and trigger focus return. Do not redesign the search feature.
- Source: [apps/client-web/src/workspace/UniversalSearchModal.tsx:152](../../apps/client-web/src/workspace/UniversalSearchModal.tsx#L152).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-005 — P1 — Workspace capacity eviction does not preserve pinned tabs

- Affected screen: Workspace tabs at the 20-tab limit.
- Evidence level: Browser route-pressure sweep ends with 20 tabs and no originally pinned Dashboard. Dirty capacity eviction is an additional source-review risk, not separately executed.
- Reproduction:
  1. Start with the pinned Executive Dashboard. Open more than 20 distinct standard destinations.
  2. Inspect More and saved open-tabs preferences: the Dashboard is no longer present.
  3. Source slices the previous list before sorting pinned tabs; the capacity path does not call the dirty-close guard.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/tab-pressure-1440x900.png); probes.tabPressure.savedTabs in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Pinned navigation disappears; the same path can bypass deliberate close protections when an old edited tab reaches capacity.
- Recommended correction: Preserve pinned tabs and route all capacity eviction through existing dirty-state checks. Use an explicit capacity decision rather than silently evicting protected state.
- Source: [apps/client-web/src/RdmsWorkspace.tsx:858](../../apps/client-web/src/RdmsWorkspace.tsx#L858).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-015 — P1 — Source-review candidate: document-level edits can leave a previous sales quote visible

- Affected screen: Sales entry financial preview.
- Evidence level: Source-only candidate; no quote response was simulated for this check. Requires targeted authenticated/browser confirmation.
- Reproduction:
  1. Calculate a total using the real quote API.
  2. Change document discount, freight, customer or place of supply without changing a line.
  3. Check whether the old preview remains; then test an earlier quote response arriving after a later edit.
- Screenshot/measurement: [apps/client-web/src/sales/SalesEntry.tsx:111](../../apps/client-web/src/sales/SalesEntry.tsx#L111); only add/line-patch/clear-cart paths call setPreview with an empty value.
- Business impact: A displayed total could describe an earlier document state. This does not establish incorrect authoritative posting; the server remains the financial authority.
- Recommended correction: Revalidate/invalidate the presentation quote when its exact input changes and bind asynchronous results to that input. Confirm the issue before implementing, without moving calculations into React.
- Source: [apps/client-web/src/sales/SalesEntry.tsx:162](../../apps/client-web/src/sales/SalesEntry.tsx#L162).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-006 — P2 — New Product requires eight Tab presses to reach its first field

- Affected screen: Product create form.
- Evidence level: Browser keyboard probe measured eight Tab presses after New Product.
- Reproduction:
  1. Open Products and activate + New Product.
  2. Without clicking into the form, press Tab until Product Code receives focus.
- Screenshot/measurement: [browser measurements](evidence/premium-v3-ux-audit/browser-results.json), probes.newProductKeyboard; [Screenshot](evidence/premium-v3-ux-audit/screenshots/product-form-1440x900.png).
- Business impact: Repeated master entry is slower for keyboard users; toolbar/filter controls intervene before entry starts.
- Recommended correction: Move focus to the first appropriate field when a create form opens and restore the invoking action on cancel, while keeping normal tab order and validation.
- Source: [apps/client-web/src/master-data/ProductMasterPanel.tsx:232](../../apps/client-web/src/master-data/ProductMasterPanel.tsx#L232).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-007 — P2 — Business Reports leads to an unfinished generic placeholder

- Affected screen: Reports > Business Reports.
- Evidence level: Browser and source: COMING SOON with obsolete M06+ explanatory copy.
- Reproduction:
  1. Open Business Reports through screen search or Reports navigation.
  2. Compare with existing authorized Accounting and Distribution report destinations.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/reports-1440x900.png); route reports in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: An accountant reaches an apparent dead end although specific reports exist elsewhere.
- Recommended correction: Present a truthful index of implemented, authorized report destinations or clearly describe the missing consolidated workspace. Do not invent report APIs or statutory capabilities.
- Source: [apps/client-web/src/RdmsWorkspace.tsx:432](../../apps/client-web/src/RdmsWorkspace.tsx#L432).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-008 — P2 — Party details retain obsolete ledger milestone messages

- Affected screen: Customer and supplier record details.
- Evidence level: Source reviewed; synthetic party detail capture available.
- Reproduction:
  1. Open an existing customer or supplier.
  2. Read Ledger / Outstanding or Ledger / Payable Balance.
  3. The text still says Pending M10.4 / no live balances in M10.1.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/customers-1440x900.png); [Screenshot](evidence/premium-v3-ux-audit/screenshots/suppliers-1440x900.png).
- Business impact: Staff cannot tell whether the ledger is unavailable, permission-restricted or simply located in Accounting.
- Recommended correction: Replace stale milestone copy with current truthful availability and, where authorized, a link to the existing ledger. Never calculate a substitute AR/AP balance in the UI.
- Source: [apps/client-web/src/master-data/PartyMasterPanel.tsx:495](../../apps/client-web/src/master-data/PartyMasterPanel.tsx#L495).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-009 — P2 — Line removal action stretches far beyond standard control height

- Affected screen: Sales entry line-item fields.
- Evidence level: Browser measured Remove at 176.2×102.5px in the desktop sample.
- Reproduction:
  1. Add a product to a sales order.
  2. Compare Remove with the adjacent quantity, UOM and discount controls.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/sales-entry-1440x900.png); screens[].tallButtons in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: The oversized action and empty space weaken scanning and increase vertical travel in repeated line entry.
- Recommended correction: Align the existing Remove action with the field row and existing compact control token; retain all tracking fields and keyboard access.
- Source: [apps/client-web/src/sales/SalesEntry.tsx:289](../../apps/client-web/src/sales/SalesEntry.tsx#L289); [apps/client-web/src/sales/sales.css:28](../../apps/client-web/src/sales/sales.css#L28).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-010 — P2 — Initial client bundle and font payload warrant a measured budget

- Affected screen: Production-built Client Portal login.
- Evidence level: Actual file sizes and six local production-login samples; not field or authenticated-dashboard performance.
- Reproduction:
  1. Build the unchanged baseline.
  2. Load the static production login with fresh contexts, then repeat at CPU×4, 80ms RTT and 1.6Mbps download.
- Screenshot/measurement: [Production load samples](evidence/premium-v3-ux-audit/production-load.json); [browser measurements](evidence/premium-v3-ux-audit/browser-results.json), probes.productionAssets.
- Business impact: Low-bandwidth operators pay for a large eager payload before entering a business workflow.
- Recommended correction: First verify compression, caching and route costs on the integrated production-like candidate. Then evaluate measured route splitting and licensed font delivery improvements without changing the approved design.
- Source: [apps/client-web/src/main.tsx:12](../../apps/client-web/src/main.tsx#L12); [packages/ui/src/enterprise.css:2](../../packages/ui/src/enterprise.css#L2).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-011 — P2 — Context-load failures are silently converted to empty state

- Affected screen: Shell organization context and executive overview.
- Evidence level: Controlled 503 on listOrganizations; the shell shows empty organization state without an error alert.
- Reproduction:
  1. Load the fixture with fault=context so only the organization read returns 503.
  2. Inspect the selector, organization count and visible alerts.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/context-outage-1440x900.png); probes.contextFailure in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Users may mistake an outage for lost access or missing setup, with no clear retry path.
- Recommended correction: Show an explicit load/denial state and retry for context reads. Preserve fail-closed server scope handling; do not treat an empty fallback as authorization.
- Source: [apps/client-web/src/RdmsWorkspace.tsx:762](../../apps/client-web/src/RdmsWorkspace.tsx#L762).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-012 — P2 — Platform login metadata is marginally below default AA text contrast

- Affected screen: Platform Admin login eyebrow/footer.
- Evidence level: Computed CSS-colour contrast candidate: 4.48:1, below 4.5:1 for 11px normal text. Verify with final integrated rendering.
- Reproduction:
  1. Open the actual Platform Admin login at desktop size.
  2. Inspect rgb(100,116,139) text over the measured rgb(246,248,252) surface.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/platform-login-1440x900.png); screens platform-login contrastCandidates in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Small operational metadata is harder to read, especially under glare or reduced vision.
- Recommended correction: Confirm the effective background and darken the existing muted-text token enough to meet the target; retain the established palette.
- Source: [packages/ui/src/styles.css:1385](../../packages/ui/src/styles.css#L1385).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-013 — P3 — Compact checkbox and summary hit areas need touch-device review

- Affected screen: Shared record lists.
- Evidence level: 13×13px checkbox and 21px-high summary candidates. This is not an automatic WCAG 2.5.8 failure: label hit areas and spacing exceptions must be assessed.
- Reproduction:
  1. Open a record list at 360px.
  2. Check selection checkboxes and Filters and columns using a real touch device.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/table-1000-360x800.png); screens[].smallTargets in [browser measurements](evidence/premium-v3-ux-audit/browser-results.json).
- Business impact: Optional improvement to reduce missed selection taps without making dense tables unnecessarily large.
- Recommended correction: Review effective clickable labels/spacing first; enlarge only inadequate hit areas using existing density preferences.
- Source: [packages/ui/src/RecordViews.tsx:10](../../packages/ui/src/RecordViews.tsx#L10).
- Implementation status: **Not implemented; awaiting owner approval.**

## UX-014 — P3 — Document ownership of shared versus opt-in portal tokens

- Affected screen: Client Portal and Platform Admin shared UI.
- Evidence level: Source/build comparison: V3 uses opt-in Inter/solid-primary styling; Platform retains system typography and legacy gradient primary. No Platform source/CSS regression was introduced by this audit.
- Reproduction:
  1. Compare current Client Portal and actual Platform login, and inspect stylesheet imports.
  2. Confirm the merged PR #9 source is the current Platform design, not a pending redesign branch.
- Screenshot/measurement: [Screenshot](evidence/premium-v3-ux-audit/screenshots/platform-login-1440x900.png); [Screenshot](evidence/premium-v3-ux-audit/screenshots/dashboard-1440x900.png).
- Business impact: Future shared CSS edits could unintentionally blur portal ownership or create inconsistent states.
- Recommended correction: Record semantic token ownership and preserve opt-in boundaries. Consider a separately approved token-unification task; do not merge or redesign Platform Admin here.
- Source: [apps/client-web/src/main.tsx:17](../../apps/client-web/src/main.tsx#L17); [apps/platform-admin/src/main.tsx:26](../../apps/platform-admin/src/main.tsx#L26).
- Implementation status: **Not implemented; awaiting owner approval.**
