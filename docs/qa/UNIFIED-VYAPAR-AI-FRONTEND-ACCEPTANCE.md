# Unified Vyapar AI Frontend Acceptance

## Implemented

- Added a responsive expanded Vyapar AI workspace with conversation history, authorized scope context, provider status, capability discovery, BI cards, tables, trend charts with accessible data alternatives, period comparisons, record links, clarification suggestions, action previews, workflow plans, action history, and explicit confirmation/cancellation.
- Preserved the existing M11 contextual drawer, Guide, Help Center, Practice mode, Smart Import integration, and manual module routes. The drawer now links to the expanded workspace.
- Added multiline composer behavior, Enter-to-send, Shift+Enter, loading locks, stale-request protection, English/Hindi/Hinglish selection, and no automatic mutation retry.
- Extended Platform Admin AI settings using the actual backend fields for BI, action agent, workflows, provider model, external sharing, quotas, limits, and cost configuration.

## Verification boundary

- Passed: `npm run build -w @sv/shared-types`, `@sv/api-client`, `@sv/ui`, `@sv/auth-client`, `@sv/client-web`, and `@sv/platform-admin`.
- Not performed: authenticated Chromium acceptance, hosted staging acceptance, live PostgreSQL tests, or the 22 requested browser screenshots. No screenshot evidence is claimed.
- Known warning: the client production bundle remains above Vite's 500 kB advisory threshold; no new UI framework was added.

## Release blockers

- Run authenticated browser acceptance with synthetic tenant data and capture the required evidence under `docs/qa/evidence/unified-vyapar-ai/`.
- Verify MFA-required actions through the existing secure MFA flow and verify unknown timeout outcomes against the action history endpoint.
- Integrate and verify the latest P0 authentication isolation baseline before release acceptance.
