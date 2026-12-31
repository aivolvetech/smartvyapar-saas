# Unified Vyapar AI Capability Coverage

| Surface | Frontend status | Source of truth |
|---|---|---|
| Guide / Help / Practice / Smart Import | Preserved in existing M11 drawer | Existing M11 APIs and components |
| BI KPI summary | Implemented | `VyaparAiStructuredAnswer.kpis` |
| BI data table | Implemented with responsive overflow | `table` |
| Trend chart | Implemented with accessible table alternative | `chart` |
| Period comparison | Implemented, including partial-period and zero-denominator notes | `comparison` |
| Record references | Implemented using backend routes | `recordReferences` |
| Clarification / denied / no-data / provider unavailable | Implemented as server response text and chips | `responseType` |
| Action preview / confirm / cancel | Implemented for all discovered action IDs | M11.3 typed action plan |
| Workflow plan / progress / cancel / confirm | Implemented for workflow plans returned by the backend | M11.3 typed workflow plan |
| Capability registry | Implemented; filters to authorized and enabled capabilities | `listAiActionCapabilities` |
| Action history | Implemented | `listAiActionHistory` |
| External provider secrets | Not exposed | Server configuration only |
| Unsupported statutory, platform, or deferred operations | Not presented as executable features | Backend capability registry and matrix |

The UI is metadata-driven and does not assume a fixed count of actions. Final action coverage is the intersection of the server registry, tenant entitlements, and current user authorization.

## Acceptance evidence

The component harness exercised welcome, KPI, table, trend, comparison, product preview, sales-order preview, explicit success, cancellation, workflow plan/success, permission denial, capability registry, and action history states. It did not certify live backend DTOs, MFA, RLS, cross-tenant isolation, or financial persistence.
