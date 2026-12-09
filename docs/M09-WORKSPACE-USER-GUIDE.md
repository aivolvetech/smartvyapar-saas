# M09 — Application & Workspace Customization User Guide

Product: **Smart Vyapar RDMS** (Company: **AIVOLVE Tech**)

---

## 1. Switching Applications & Application Manager

1. **Switching Applications**: Use the **App Switcher** dropdown in the top header (`Switch Application`) to move between **Retail Management**, **Distribution Management**, **Sales Management**, **Inventory Management**, **Accounting**, **Service Management**, or custom applications. Selecting an app filters the Quick App Navigation sidebar and navigates to that app's default landing page.
2. **Managing Applications (Tenant Admins)**:
   - Open **Administration -> Workspace & Apps (M09) -> Application Manager**.
   - Click **Provision Starter Apps** to bootstrap the 6 pre-configured RDMS business applications.
   - Use **Create Draft App** or select an existing app and click **Configure** to update its icon, default landing route, sort order, allowed profiles, and navigation menu items (Standard modules, Custom Objects, Dashboards, Approvals, Setup).
   - Click **Publish & Activate** to deploy updates cleanly. Application visibility controls navigation convenience and never elevates underlying backend CRUD or field permissions.

---

## 2. Browser-Style Workspace Tabs

The workspace tab strip sits directly below the global header bar:

- **Open Multiple Tabs**: Open dashboards, custom objects, setup tools, approvals, and individual records side-by-side without losing unsaved form inputs when switching tabs.
- **Pin & Reorder**: Click the `•` button to pin/unpin important tabs, or drag-and-drop tabs horizontally to reorder them.
- **Unsaved Change Protection**: Tabs with active form edits display a `●` indicator and prompt for confirmation before closing.
- **Bulk Tab Actions**: Use **Tabs (N)** overflow selector, **Close Others**, or **Close All** (preserving pinned tabs). Authorized tab descriptors persist per user and tenant across refreshes without storing sensitive record field values in browser storage.

---

## 3. Configurable Dashboards & SVG Charts

- On the **Executive Dashboard**, select any **Personal** or authorized **Shared** dashboard from the selector.
- Click **+ New Dashboard** to create a personal workspace view (or shared profile-gated dashboard for admins).
- Click **Customize Widgets** to add **KPI**, **Bar Chart**, **Line Chart**, **Pie Chart**, **Table**, **Recent Records**, **Pending Approvals**, **Assigned Tasks**, or **Workflow Summary** widgets, resize cards (`1c` / `2c` / `3c`), drag/move widgets, toggle **Preview Draft**, and click **Publish Dashboard**.
- Widgets filter dynamically using your organization/branch scope dropdowns and strictly enforce backend Object CRUD & Field-Level Security (restricted widgets display explicit security notices without exposing hidden values).

---

## 4. Universal Search (`Alt+K`)

Press `Alt+K` (or `Ctrl+K` / click **Search (Alt+K)**) from anywhere in Client Portal to search authorized **Applications**, **Navigation Items**, **Custom Objects**, **Dynamic Records**, **My Tasks**, **Approvals**, and **Setup Settings** with keyboard arrow navigation and recent search quick-chips.

---

## 5. Record Page Highlights, Related Lists & Quick Actions

When opening a dynamic record (`Open` or `Open Tab`):

- **Highlights Panel**: Shows up to 6 key configured fields (configured in **Setup -> Page Layout Builder**) filtered by FLS.
- **Record Tabs**: Switch between **Details**, **Related** (reverse-lookup child lists), **Activity**, **Approvals**, and **Workflows**.
- **Quick Actions**: Controlled per layout (`EDIT`, `CLONE`, `SUBMIT_APPROVAL`, `ARCHIVE`) and enforced against your CRUD permissions.

---

## 6. Customer Branding, Themes, Density & Personal Reset

- Open **Administration -> Workspace & Apps (M09) -> Branding & Theme Settings** to configure **Application Display Name**, **Primary Brand Color**, validated raster **Logo** (PNG/JPEG/WebP ≤ 250 KB or HTTPS URL), **Default Theme**, **Default Density**, and **Default Workspace Dashboard**.
- Footer quick controls let every user switch **Light/Dark theme**, **Comfortable/Compact density**, and **Classic/Modern workspace** (persisted via `/v1/tenants/:id/workspace/preferences`).
- Click **Reset My Personal Preferences** to restore tenant defaults and reset pinned/open tabs.
