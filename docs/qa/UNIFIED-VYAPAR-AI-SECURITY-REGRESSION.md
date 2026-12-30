# Unified Vyapar AI Security Regression

## Frontend controls implemented

- Uses server-reported provider status and capability authorization for display; client visibility is not treated as authorization.
- Sends backend-issued confirmation tokens and payload hashes only through typed confirm calls. Tokens are not rendered, persisted, placed in URLs, or logged by the new UI.
- Requires an explicit click for action and workflow confirmation; duplicate submission is disabled while the request is in progress.
- Deletes conversations separately from business data and explains that audit and business records are unaffected.
- Treats generated text as text content and uses backend-provided routes only for navigation.
- Uses tenant, organization, branch, warehouse, and route context from the current authorized workspace; server-side context remains authoritative.

## Verification boundary

Static TypeScript and production builds passed. Cross-tenant, MFA, replay, tampered hash, timeout, permission revocation, and Platform Admin isolation tests require authenticated API/browser execution and remain release gates. No security acceptance beyond the local build is claimed.
