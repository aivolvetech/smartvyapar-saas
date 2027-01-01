# Unified Vyapar AI Frontend Acceptance

## Implemented

- **P1 blank-page closure:** Normalized partial/legacy M11 AI responses before rendering. Missing structured fields now fall back to a safe text response, so the expanded workspace remains mounted instead of crashing when an older backend omits newer arrays or provenance data.
- **Compact assistant drawer:** Reduced the existing contextual drawer to a 360px desktop rail with compact controls and a bounded mobile bottom sheet. The expanded workspace, structured cards, action confirmations and workflow confirmations remain separate and unchanged.
- Added a responsive expanded Vyapar AI workspace with conversation history, authorized scope context, provider status, capability discovery, BI cards, tables, trend charts with accessible data alternatives, period comparisons, record links, clarification suggestions, action previews, workflow plans, action history, and explicit confirmation/cancellation.
- Preserved the existing M11 contextual drawer, Guide, Help Center, Practice mode, Smart Import integration, and manual module routes. The drawer now links to the expanded workspace.
- Added multiline composer behavior, Enter-to-send, Shift+Enter, loading locks, stale-request protection, English/Hindi/Hinglish selection, and no automatic mutation retry.
- Extended Platform Admin AI settings using the actual backend fields for BI, action agent, workflows, provider model, external sharing, quotas, limits, and cost configuration.

## Verification boundary

- Passed: `npm run build -w @sv/shared-types`, `@sv/api-client`, `@sv/ui`, `@sv/auth-client`, `@sv/client-web`, and `@sv/platform-admin`.
- Passed: `npm run test:unit` with loopback access: **137/137**, 0 failed, 0 skipped.
- Passed: `tests/m11-premium-browser.mjs`: 12 synthetic M11 regression screenshots/checks.
- Passed: `tests/unified-vyapar-ai-browser.mjs`: 17 component-level Chromium screenshots/checks at 1920, 1366, 768, and 390 widths. These use synthetic intercepted API responses and are not authenticated backend acceptance.
- Passed: `tests/unified-vyapar-ai-legacy-browser.mjs`: partial legacy response renders without a page error or blank workspace.
- Not performed: authenticated Chromium acceptance, hosted staging acceptance, and live PostgreSQL tests. No live business action or customer record was touched.
- Known warning: the client production bundle remains above Vite's 500 kB advisory threshold; no new UI framework was added.

## Screenshot evidence

Component-level evidence is under `docs/qa/evidence/unified-vyapar-ai/`: `welcome-{desktop,laptop,tablet,mobile}.png`, `kpi-response.png`, `table-response.png`, `trend-response.png`, `comparison-response.png`, `product-preview.png`, `action-success.png`, `sales-order-preview.png`, `action-cancelled.png`, `workflow-plan.png`, `workflow-success.png`, `permission-denied.png`, `capabilities.png`, and `action-history.png`.

The M11 regression evidence is under `docs/qa/evidence/unified-vyapar-ai/m11-premium/`.

## Release blockers

- Run authenticated browser acceptance with synthetic tenant data for the full 22-screen matrix; current evidence is component-level synthetic only.
- Verify MFA-required actions through the existing secure MFA flow and verify unknown timeout outcomes against the action history endpoint.
- Integrate and verify the latest P0 authentication isolation baseline before release acceptance.
