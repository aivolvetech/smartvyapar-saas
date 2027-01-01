# Enterprise Object View: Backend Dependency Matrix

This handoff reflects the API client and DTOs currently present on `feature/enterprise-ui-layout-correction`. The shared UI renders only records and actions returned or permitted by those contracts. Antigravity can use this matrix to add explicit endpoints and typed responses without weakening tenant or platform authorization.

| Object group | Confirmed API data | Missing contract for complete record workspace |
| --- | --- | --- |
| Product, customer, supplier and catalog masters | Standard list/detail DTOs and existing edit endpoints | Per-record audit/activity feed and typed related-list summaries with field permissions. |
| Organization, branch, warehouse, department, financial year and sequence | `listOrganizations`, `listBranches`, `listWarehouses`, `listDepartments`, `listFinancialYears`, `listNumberSequences` | Per-record detail/history and permission-aware relation summaries. Existing client lists provide only setup data. |
| Sales and purchase documents | Domain list/detail DTOs with document lines and existing posting actions | Common typed related-document links and immutable activity entries for each document kind. |
| Accounting records | `listAccountingAccounts`, `listAccountingJournals`, `listAccountingVouchers`, `listAccountingOpenItems`, `listAccountingAllocations`, `listAccountingPeriods`, `listAccountingEvents`, bank transaction and reconciliation lists | Many list endpoints expose `Record<string, unknown>` rather than a stable field metadata/detail/activity contract. Supply per-record read and related-entry summaries; preserve exact decimal strings and financial posting boundaries. |
| Distribution records | Territory, route, stop, order, collection, hierarchy, beat plan, visit, scheme, claim, target, policy and replenishment list APIs | Typed per-record detail, related and activity DTOs. Specific claim/target detail and hierarchy/visit list APIs exist but are not yet wired as a uniform related panel. Preserve workflow approval and financial controls. |
| Custom objects | Runtime metadata, `effectiveRead` / `effectiveEdit`, configured layout, related lists and record history | Verify field-level output filtering with live users across permission profiles; no new generic backend contract requested for existing capabilities. |
| Platform tenants and subscriptions | Tenant detail, license history, subscription list and tenant inspection | A subscription-specific detail/history endpoint and an authorized link DTO to its tenant. |
| Platform license, plan, feature, operator, audit and upgrade request | Platform list DTOs and existing permitted control actions | Per-record detail and related/activity endpoints where meaningful; never expose operator secrets or tenant business tables to platform roles. |

All new endpoints should re-evaluate current identity, portal, MFA policy, role, tenant scope, license and row-level permissions server-side. Client metadata and visibility must remain presentation hints only.

## Live acceptance inputs

- Authorized isolated app/API URL and disposable PostgreSQL environment.
- Synthetic Client and Platform Admin accounts with distinct tenant, role, MFA and field-permission profiles.
- Permission to create and revert synthetic object data and capture screenshots. No customer data is required.
