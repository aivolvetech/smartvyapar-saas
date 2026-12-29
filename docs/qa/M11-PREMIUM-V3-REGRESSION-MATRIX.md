# M11 + Premium Enterprise V3 — Functional Regression Matrix

| Module | Baseline & Integrated Scope | Verification Coverage | Result | Remaining Limitation |
| :--- | :--- | :--- | :--- | :--- |
| A. Platform Admin | Overview, Tenants, Onboarding, Lifecycle, Subscriptions, Plans, Features, Licenses, Operators, Audit, Support, Health, Tenant AI Settings | `m04-platform-security`, `m05-1/2`, `m10-10`, `premium-v3-parity` | Pass | External AI LLM execution placeholder |
| B. Client Administration | Users, Invitations, Roles, Profiles, Permission Sets, Org/Dept/Branch/Warehouse/FY, Setup, M07 Objects/Fields/Layouts/Rules, M08 Approvals/Workflows, M09 App/Dashboard Builder | `m06-admin-security`, `m07-live`, `m08-live`, `m09-live`, `m09-browser` | Pass | None |
| C. Master Data & Pricing | Products, Categories, Brands, UOMs, Barcodes, Customers, Addresses, Suppliers, Supplier-Products, Taxes, Price Books, Tiers, Conversions, GST | `m10-1-live`, `m10-1-browser`, `m11-live` | Pass | None |
| D. Purchase Management | PO, Approvals, GRN, Partial Receipts, Invoices, Matching, Returns, Debit Notes, Reversals | `m10-3-live`, `purchase-browser`, `m10-5-1-exact-financial-scenario` | Pass | None |
| E. Sales & POS | Sales Orders, Search, Authoritative Pricing, Invoices, POS, Reservations, Fulfilment, Returns, Credit Notes, A4/Thermal Print | `m10-4-live`, `m10-4-sales-controls`, `sales-browser` | Pass | No live NIC e-Invoice IRN / e-Way Bill |
| F. Inventory | Opening Stock, GRN/Issue, Transfers, Adjustments, Reservations, Batches/Serials, FIFO/MWA, Physical Counts, Reconciliation | `m10-2-live`, `m10-2-browser`, `m11-live` | Pass | None |
| G. Accounting & Banking | COA, Periods, Journals, Trial Balance, P&L, Balance Sheet, Party Ledgers, Aging, Vouchers, Allocations, Reversals, Cash/Bank Books, Bank Rec, Maker-Checker | `m10-5-live`, `m10-5-1-integrity`, `m10-5-1-exact-financial-scenario`, `accounting-browser` | Pass | No live bank feed provider |
| H. Distribution | Hierarchy, Territories/Routes/Beats, Secondary Orders, Dispatch, Collections, Returns, Primary/Secondary Schemes, Budgets, Claims, Targets, Visits, Reports | `m10-6-live`, `m10-6-business`, `m10-6-1-*-live`, `distribution-browser` | Pass | None |
| I. M11 Onboarding & UI V3 | Smart Import (14 entities CSV/XLSX), Column Mapping, Dependency Resolution, History, Wizard, Tours, Practice Mode, Vyapar AI, Premium V3 Shell/Tabs/Theme | `m11-onboarding-ai-unit`, `m11-live`, `m11-premium-browser`, `premium-v3-browser`, `premium-v3-parity` | Pass | Practice Mode is sample master dataset only |
