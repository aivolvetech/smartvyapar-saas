# Client Portal V2 — Visual Preview

Branch: `feature/ui-client-portal-redesign-v2`  
Baseline: `a25903a242155cd154e3c53b10da4cefcf6d7c70`  
Status: representative V2 shell with secured domain workspaces embedded; visual approval is still required before expanding scope.

## Design direction

This preview is a separate frontend-only workstream. It uses one restrained AIVOLVE purple/charcoal system with a compact operational sidebar, browser-style workspace tabs, dense enterprise tables, deliberate empty states and responsive entry forms. The `Modern` / `Classic` switch is a visual density reference for review only; it does not fork business logic or change backend behavior.

The workflow reference is Smart Vyapar Desktop: navigation stays close to daily operations, primary actions remain near the working table, and financial values are never invented in the browser. Salesforce Lightning-inspired record hierarchy and professional SaaS spacing are applied without decorative gradients, oversized cards or dashboard filler.

## Screens in this checkpoint

- Dashboard: live product, customer and inventory counts where the authorized API returns them; explicit review state for accounting readiness.
- Product Master: searchable live product rows with category, UOM, tax and status columns.
- Product Master: the existing secured product master workspace, including live search and authorized record actions.
- Sales Order: the existing secured Sales workspace, embedded under the V2 shell with customer, warehouse, product and quantity selectors. Quote calculation and draft save remain server-authoritative.
- Purchase Order: the existing secured Purchase workspace, embedded under the V2 shell with supplier, warehouse, product/UOM entry and draft save.
- Inventory: the existing warehouse-scoped Inventory overview workspace with available/reserved/valuation visibility.
- Accounting: the existing secured Accounting workspace; no client-side balance calculation.

## QA evidence

Screenshots are stored under [`docs/evidence/client-portal-v2/`](./evidence/client-portal-v2/). The disposable fixture run completed real Better Auth sign-in, TOTP MFA, tenant selection, live Sales quote and draft creation, live Purchase draft creation, Inventory and Accounting workspace loads, six screen captures at 1366×768 and a responsive Sales Order capture at 390×844. The fixture uses the existing isolated PostgreSQL QA database and synthetic records only; no production or staging data was accessed. See [`native-results.json`](./evidence/client-portal-v2/native-results.json) and the native workspace captures.

`native-results.json` records the authenticated workflow run and `results.json` records the original screen set. No production or staging data was accessed.

## Verification

- Client Portal typecheck: passed.
- Client Portal production build: passed.
- Authenticated Chromium native-workspace acceptance: passed with Better Auth + TOTP, Sales quote/draft POST, Purchase draft POST, Inventory and Accounting loads, six screens and mobile Sales Order capture.
- Classic-density Sales Order and Workspace captures: passed.
- UI/UX audit and rollout plan: [CLIENT-PORTAL-V2-UI-UX-AUDIT.md](./CLIENT-PORTAL-V2-UI-UX-AUDIT.md).
- Existing Platform Admin PR #9 is unchanged; PR #8 remains draft and unmerged.

## Deliberate limits

This checkpoint does not redesign every module, change API contracts, implement new accounting calculations, alter RBAC/RLS/MFA, or replace existing transactional workspaces. The V2 shell delegates transactional behavior to those existing secured workspaces; it does not duplicate their engines. The Product Owner must approve the visual language and representative screens before the remaining Client Portal modules are migrated.
