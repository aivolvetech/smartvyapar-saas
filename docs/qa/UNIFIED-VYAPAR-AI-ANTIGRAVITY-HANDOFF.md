# Unified Vyapar AI Antigravity Handoff

The isolated frontend branch is `feature/ui-unified-vyapar-ai-enterprise`, based on verified M11.3 commit `670ec3d`.

## Integration notes

- The client uses the existing `@sv/api-client` methods: conversation APIs, provider status, capability discovery, action confirm/cancel, workflow confirm/cancel, and action history.
- The new workspace is mounted additively from `RdmsWorkspace`; existing modules, routes, Setup gear, and manual forms are unchanged.
- Platform Admin settings submit the actual camelCase PATCH fields supported by `platformAiConfigSchema`.
- No database migrations, customer records, deployment aliases, or provider secrets were changed.

## Backend dependencies / release blockers

- Confirm the latest P0 portal-isolation branch is integrated before release.
- Provide an authenticated staging tenant with synthetic data for browser screenshots and MFA/timeout/unknown-outcome acceptance.
- Confirm the backend returns complete structured payloads for conversation history, especially response type, provenance, action plans, and workflow plans.
- Confirm the secure MFA handoff expected by the current client auth components for `requiresMfa` actions.
