# Enterprise Object View Framework — Inventory and Coverage

Scope: Client Portal standard and custom business objects, plus applicable Platform Admin records. This inventory is based on source routes, shared-types contracts and current API-client calls in the isolated Enterprise UI branch. It is not a claim of authenticated staging acceptance.

Legend: **Shared** = uses the common `ObjectListView` / `RecordDetail` surface; **Specialized** = domain flow remains bespoke to preserve business rules; **Partial** = a list or detail surface exists but does not yet use the whole shared contract; **Missing** = no verified route or capability surfaced. `N/A` means the backend does not expose that concept for the object in the inspected DTOs.

| Object / workspace | List | Detail | Create / Edit | Related records | Activity history | Permissions | Responsive test | Regression test |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Product | Shared | Shared + specialized editor | Yes, specialized | UOM, barcode, stock and metadata panels | Partial; API audit surface not confirmed here | API + client entitlement | Pending authenticated browser | Unit baseline; new shared component regression pending |
| Customer | Shared | Shared + specialized editor | Yes | Existing customer fields only; related-record panel not confirmed | Partial | API + tenant scope | Pending | Pending object-specific coverage |
| Supplier | Shared | Shared + specialized editor | Yes | Existing supplier fields only; related-record panel not confirmed | Partial | API + tenant scope | Pending | Pending object-specific coverage |
| Product Category | Shared | Shared + specialized editor | Yes | Parent category contract exists; relation display pending | Partial | API + tenant scope | Pending | Pending |
| Brand | Shared | Shared + specialized editor | Yes | No verified related-list contract surfaced | Partial | API + tenant scope | Pending | Pending |
| Unit of Measure | Shared | Shared + specialized editor | Yes | Product UOM usage exists; generic related list pending | Partial | API + tenant scope | Pending | Pending |
| Tax Rate | Shared | Shared + specialized editor | Yes | No verified related-list contract surfaced | Partial | API + tenant scope | Pending | Pending |
| Price Book | Shared | Shared + specialized editor | Yes | Entries handled by specialized panel | Partial | API + tenant scope | Pending | Pending |
| Warehouse Location | Shared | Shared + specialized editor | Yes | Warehouse context; generic related list pending | Partial | API + branch / warehouse scope | Pending | Pending |
| Inventory Transaction | Shared list surface | Specialized detail / ledger | Controlled by inventory workflows | Product, warehouse and source document context | Immutable transaction history | API + scope + approvals | Pending | Existing inventory suite; object-view regression pending |
| Stock Transfer | Shared | Shared + specialized workflow actions | Yes, workflow-bound | Source/destination warehouses and lines | Workflow state; full audit panel pending | API + scope + approval | Pending | Existing inventory suite; object-view regression pending |
| Physical Stock Count | Shared list surface | Specialized count sheet | Yes, workflow-bound | Warehouse and count lines | Status / approval data | API + scope + approval | Pending | Existing inventory suite; object-view regression pending |
| Sales Order | Shared list/detail foundation; transactional editor retained | Specialized | Yes, transactional editor | Lines, delivery/invoice flows where API returns them | Partial | API + tenant, warehouse, approval and MFA gates | Pending | Existing sales suite; object-view regression pending |
| Sales Quotation | Shared list/detail foundation; transactional editor retained | Specialized | Yes, where enabled by existing SalesEntry | Conversion / relation coverage requires live DTO confirmation | Partial | API + existing sales checks | Pending | Existing sales suite; object-view regression pending |
| Sales Delivery | Shared list/detail foundation; transactional editor retained | Specialized | Existing delivery workflow | Sales order/invoice linkage depends on returned DTO | Partial | API + inventory transaction boundary | Pending | Existing sales suite; object-view regression pending |
| Sales Invoice | Shared list/detail foundation; transactional editor retained | Specialized | Yes, transactional editor | Delivery and returns where API returns them | Partial; no authoritative AR claim | API + financial validation + MFA | Pending | Existing sales suite; object-view regression pending |
| Sales Return | Shared list/detail foundation; transactional editor retained | Specialized | Yes, transactional editor | Original invoice and reversal allocations where returned | Partial | API + original issue-cost checks | Pending | Existing sales suite; object-view regression pending |
| Sales Credit Note | Shared list/detail foundation; transactional editor retained | Specialized | Yes, transactional editor | Original invoice / return where returned | Partial | API + financial validation | Pending | Existing sales suite; object-view regression pending |
| Purchase Order | Shared list/detail | Specialized | Yes, transactional editor | Receipts / invoices where linked | Partial | API + purchasing permissions | Pending | Existing purchase suite; object-view regression pending |
| Goods Receipt | Shared list/detail | Specialized | Yes, posting workflow | Purchase order and stock movements where returned | Partial | API + inventory transaction boundary | Pending | Existing purchase suite; object-view regression pending |
| Purchase Invoice | Shared list/detail | Specialized | Yes, matching workflow | Posted receipt matching supported by domain service | Partial | API + financial validation | Pending | Existing purchase suite; object-view regression pending |
| Purchase Return | Shared list/detail | Specialized | Yes, workflow-bound | Original receipt/invoice where returned | Partial | API + stock and finance checks | Pending | Existing purchase suite; object-view regression pending |
| Supplier Debit Note | Shared list/detail | Specialized | Yes, workflow-bound | Original purchase documents where returned | Partial | API + financial validation | Pending | Existing purchase suite; object-view regression pending |
| Custom Objects | Shared list + metadata-configured detail | Shared + dynamic layout | Yes, runtime permissions | Runtime related lists | Runtime record history where enabled | `effectiveRead` / `effectiveEdit` + server enforcement | Pending | Existing M07 suite; add FLS/detail regressions |
| Platform Tenant | Shared | Shared base + existing admin controls | Onboarding wizard + authorized admin controls | Tenant AI settings; other tenant contracts remain in panels | License history available; platform audit linkage not confirmed | Platform session + MFA + API authorization | Pending | Existing platform security suite; new list regression pending |
| Platform Subscription | Shared list with existing lifecycle actions | Partial; opens tenant inspection, not a subscription-specific workspace | Existing transition actions | Tenant association is shown; typed relation panel pending | Subscription history API exists; UI relation pending | Platform session + MFA + API authorization | Pending | Existing platform suite; shared list contract regression |
| Platform License Type | Shared | Shared | Existing create controls | Feature catalog association pending | No per-record history DTO | Platform session + MFA + API authorization | Pending | Existing platform suite; browser pending |
| Subscription Plan | Shared | Shared | Existing create controls | Subscription association pending | No per-record history DTO | Platform session + MFA + API authorization | Pending | Existing platform suite; browser pending |
| Feature Catalog | Shared | Shared | Existing controls | License type association pending | No per-record history DTO | Platform session + MFA + API authorization | Pending | Existing platform suite; browser pending |
| Platform Operator | Shared | Shared | Existing operator administration | Audit actor association pending | Audit logs separately listed | Platform session + MFA + role policy | Pending | Existing platform security suite; browser pending |
| Platform Audit Log | Shared | Shared | N/A | Actor / entity reference as returned by API | Is the history surface | Platform session + MFA + API authorization | Pending | Existing platform security suite; browser pending |
| Upgrade Request | Shared | Shared | Review actions only | Tenant / plan association pending | Review outcome fields | Platform session + MFA + API authorization | Pending | Existing platform suite; browser pending |
| Client Users / Profiles / Permission Sets | Shared list/detail primitives in Setup | Specialized setup detail | Existing setup flows | Membership and assignment panels | Partial | API-derived RBAC | Pending | Existing authorization suite |
| Organization | Shared | Shared | Existing setup create/status | Branches via loaded setup DTO; relation panel pending | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Branch | Shared | Shared | Existing setup create/status | Organization, warehouses via loaded setup DTO; relation panel pending | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Warehouse | Shared | Shared | Existing setup create/status | Branch via loaded setup DTO; relation panel pending | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Department | Shared | Shared | Existing setup create | Organization reference | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Financial Year | Shared | Shared | Existing setup create | Organization reference | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Number Sequence | Shared | Shared | Existing setup create | Organization/branch reference in API | No per-record history DTO | Tenant admin API | Pending | Pending browser |
| Accounting Account | Shared | Shared | Existing accounting workflow | Book context | Accounting event feed is separate | Accounting API/RLS | Pending | Pending browser/financial regression |
| Accounting Journal | Shared | Shared | Existing journal workflow | Lines returned by API; detail panel pending | Accounting event feed is separate | Accounting API/RLS | Pending | Pending browser/financial regression |
| Accounting Voucher | Shared | Shared | Existing approve/post workflow | Book and party context | Accounting event feed is separate | Accounting API/RLS/MFA | Pending | Pending browser/financial regression |
| Accounting Open Item | Shared | Shared | Created by posting | Customer/supplier reference | Accounting event feed is separate | Accounting API/RLS | Pending | Pending browser/financial regression |
| Accounting Allocation | Shared | Shared | Existing reverse action | Voucher/open-item reference | Accounting event feed is separate | Accounting API/RLS/MFA | Pending | Pending browser/financial regression |
| Bank Account | Shared | Shared | Existing setup flow | Accounting book context | No per-record history DTO | Accounting API/RLS | Pending | Pending browser/financial regression |
| Bank Reconciliation | Shared | Shared | Existing match/reverse flow | Bank transaction context | No per-record history DTO | Accounting API/RLS/MFA | Pending | Pending browser/financial regression |
| Accounting Period | Shared | Shared | Existing close/reopen actions | Accounting book context | Accounting event feed is separate | Accounting API/RLS/MFA | Pending | Pending browser/financial regression |
| Accounting Event | Shared | Shared | Immutable event | Organization reference | Event itself is activity evidence | Accounting API/RLS | Pending | Pending browser |
| Distribution Territory | Shared | Shared | Existing create flow | Routes through separate list API | No per-record history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Route | Shared | Shared | Existing create flow | Stops through separate list API | No per-record history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Stop | Shared | Shared | Existing create flow | Route/customer references | No per-record history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Order | Shared | Shared | Existing transition workflow | Sales/warehouse references in DTO | Status only; no common history DTO | Distribution API/RLS/approval | Pending | Pending browser/financial regression |
| Distribution Collection | Shared | Shared | Existing voucher flow | Invoice/voucher references | Status only; no common history DTO | Distribution API/RLS/financial controls | Pending | Pending browser/financial regression |
| Distribution Hierarchy Node | Shared | Shared | Existing hierarchy workflow | Assignments API exists; detail relation pending | No common history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Beat Plan | Shared | Shared | Existing plan workflow | Outlet visits API exists; detail relation pending | No common history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Scheme | Shared | Shared | Existing scheme workflow | Organization reference | No common history DTO | Distribution API/RLS/approval | Pending | Pending browser |
| Distribution Claim | Shared | Shared | Existing claim/settlement workflow | Detail API exists; panel pending | No common history DTO | Distribution API/RLS/financial controls | Pending | Pending browser |
| Distribution Target | Shared | Shared | Existing target workflow | Detail API exists; panel pending | No common history DTO | Distribution API/RLS/approval | Pending | Pending browser |
| Distribution Stock Policy | Shared | Shared | Existing create flow | Replenishments API exists; detail relation pending | No common history DTO | Distribution API/RLS | Pending | Pending browser |
| Distribution Replenishment | Specialized suggestion list | Missing shared detail | Existing approve/convert workflow | Purchase order reference | No common history DTO | Distribution API/RLS/approval | Pending | Pending browser |

## Verified framework behavior in this branch

- `ObjectListView` is the common list primitive behind the backwards-compatible `RecordList` export. It supports object metadata, record counts, caller-provided columns, local search/status filtering, sort, paging, loading/error/empty states, record navigation, and bulk actions only when a caller supplies an authorized handler.
- `RecordDetail` is the shared detail primitive behind `EnterpriseRecordDetail`. It provides highlights, collapsible field sections, a two-column desktop layout, detail/related/activity/approval/workflow tabs, and inline editing only when the caller explicitly supplies editable field names and a save callback.
- `ENTERPRISE_OBJECT_METADATA` contains standard and Platform Admin labels/icons. Custom object metadata is created from the authenticated runtime DTO, including its server-returned singular/plural labels and icon key.
- Dynamic object list/detail rendering now filters configured fields through runtime `effectiveRead`; edit-form fields retain the server-derived `effectiveEdit` checks and backend validation.
- Existing sales, purchase, POS, stock, accounting and distribution workflows remain specialized where their posting, approval, precision or recovery behavior requires it. The shared framework does not authorize operations.

## Backend / integration blockers

- No extra backend APIs were introduced. General relationship lists and audit/event histories must only be rendered where the existing runtime/API DTO returns those records. Missing relation/history payloads are marked above.
- Sales and purchase detail DTOs do not expose a single common relationship/audit schema suitable for all object kinds. Antigravity should provide typed per-object related-record and append-only activity DTOs before those panels can be marked complete.
- The visible Standard Object API union includes `sales_quotation`, but current client navigation routes and live authenticated acceptance for that object need reconciliation before claiming complete route coverage.
- Platform Admin tables for subscriptions, licenses, plans, feature catalog, operators, audit logs and upgrade requests still have distinct action semantics. Converting them to one detail workspace needs review of their typed APIs and permission contracts; this matrix records their current state explicitly.

## Evidence & Consolidated RC Update (`release/enterprise-v1-staging-rc`)

- Integrated onto Draft PR #39 (`76a78200f57673e971e945edee16284cb10635b0`) and verified in CI run `53014392414` (`Enterprise Object View & 6-Viewport Acceptance (Chromium)`, artifact `18350266780`, 15 PNG screenshots + `eov-browser.log`):
  - Authenticated Client Portal single-expand accordion, Universal Object Views (`Products`, `Customers`, `Suppliers`, `Sales Orders`, `Purchase Orders`, `Stock Ledger`), Product detail view, `Setup -> Security Center` tri-state MFA view, and 6-viewport responsive checks (`1920x1080`, `1440x900`, `1366x768`, `1024x768`, `768x1024`, `390x844`).
  - Authenticated `aal2` Platform Admin single-expand accordion, `Tenants` list & detail views, and 6-viewport responsive checks with zero console/page/4xx/5xx errors or horizontal overflow.
- Per-object related-record / append-only activity DTO gaps and remaining individual object-by-object screenshot expansion documented above and in [ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md](./ENTERPRISE-OBJECT-BACKEND-DEPENDENCIES.md) remain accurately tracked for post-RC enhancement.
