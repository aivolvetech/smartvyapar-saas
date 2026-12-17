# Client Portal V2 — Visual Preview

Branch: `feature/ui-client-portal-redesign-v2`  
Baseline: `a25903a242155cd154e3c53b10da4cefcf6d7c70`  
Status: representative prototype only; visual approval required before expanding scope.

## Design direction

This preview is a separate frontend-only workstream. It uses one restrained AIVOLVE purple/charcoal system with a compact operational sidebar, browser-style workspace tabs, dense enterprise tables, deliberate empty states and responsive entry forms. The `Modern` / `Classic` switch is a visual density reference for review only; it does not fork business logic or change backend behavior.

The workflow reference is Smart Vyapar Desktop: navigation stays close to daily operations, primary actions remain near the working table, and financial values are never invented in the browser. Salesforce Lightning-inspired record hierarchy and professional SaaS spacing are applied without decorative gradients, oversized cards or dashboard filler.

## Screens in this checkpoint

- Dashboard: live product, customer and inventory counts where the authorized API returns them; explicit review state for accounting readiness.
- Product Master: searchable live product rows with category, UOM, tax and status columns.
- Sales Order: customer, warehouse, product and quantity selectors with server-pricing/GST copy; mutation intentionally disabled in this visual checkpoint.
- Purchase Order: supplier and warehouse entry selectors, supplier reference, product/quantity/UOM line preview, server-pricing/tax handoff and warehouse-scoped document history.
- Inventory: warehouse-scoped live balances with available/reserved/valuation visibility.
- Accounting: controlled report entry points and scope context; no client-side balance calculation.

## QA evidence

Screenshots are stored under [`docs/evidence/client-portal-v2/`](./evidence/client-portal-v2/). The disposable fixture run completed real Better Auth sign-in, TOTP MFA, tenant selection, six screen captures at 1366×768 and a responsive Sales Order capture at 390×844. The fixture uses the existing isolated PostgreSQL QA database and synthetic records only; no production or staging data was accessed.

`results.json` records the authenticated run and screen set. The visual preview does not create sales or purchase documents.

## Verification

- Client Portal typecheck: passed.
- Client Portal production build: passed.
- Authenticated Chromium visual preview: passed with Better Auth + TOTP, six screens and mobile Sales Order capture.
- Classic-density Sales Order and Workspace captures: passed.
- UI/UX audit and rollout plan: [CLIENT-PORTAL-V2-UI-UX-AUDIT.md](./CLIENT-PORTAL-V2-UI-UX-AUDIT.md).
- Existing Platform Admin PR #9 is unchanged; PR #8 remains draft and unmerged.

## Deliberate limits

This checkpoint does not redesign every module, change API contracts, implement new accounting calculations, alter RBAC/RLS/MFA, or replace existing transactional workspaces. The Product Owner must approve the visual language and representative screens before the remaining Client Portal modules are migrated.
