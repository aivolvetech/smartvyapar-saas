# Smart Vyapar RDMS — UI/UX & Responsive Audit

## 1. Portals & UI Modes Audited
- **Platform Admin (`apps/platform-admin`):** Overview, Tenants, Subscriptions, Licenses/Usage, Plans, Features, Operators, Audit, Health, Support, Settings.
- **Client Portal (`apps/client-web`):**
  - **Modern Mode:** Card-based workspace with global header, Setup gear, multi-tab workspace, and module sidebar.
  - **Classic Mode:** Tally-inspired high-contrast keyboard-first layout for billing & accounting operators.
  - **Setup Workspace (`SetupWorkspace.tsx`):** 17 sections (`home`, `onboarding`, `users`, `roles`, `profiles`, `permission-sets`, `effective-access`, `company`, `security`, `subscription`, `object-manager`, `page-layouts`, `record-types-rules`, `workflows`, `approvals`, `app-manager`, `branding`).

## 2. Viewport & Theme Coverage
Verified across `docs/evidence/` and `tests/qa-full-browser-audit.mjs`:
- **Desktop (`1920x1080`, `1366x768`):** Full sidebar + workspace tables render cleanly without clipping.
- **Tablet (`768x1024`):** Collapsible navigation and readable form grids.
- **Mobile (`390x844`):** Responsive stacked cards for Orders, Readiness, Schemes, Targets, and Login.
- **Light & Dark Themes:** Verified in Classic Dark (`m10-05-products-classic-dark.png`, `m10-2-05-classic-dark-inventory.png`) and Modern Dark (`m10-6-1/reports-modern-dark.png`).
