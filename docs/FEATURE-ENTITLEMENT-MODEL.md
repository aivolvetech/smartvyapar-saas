# Feature Entitlement Model — Smart Vyapar RDMS (M04)

## Separation of Commercial Entitlement vs Implementation Availability
`sv_control.feature_catalog` maintains two independent concepts for all 27 RDMS modules:
1. `implementation_available` (`boolean`): Whether the backend/UI business module has been built (`false` in M04 for future business modules).
2. `sv_control.entitlement.enabled` (`boolean`): Whether a specific tenant's subscription/override commercially entitles them to that feature.

## Dependency Enforcement
`PATCH /v1/platform/tenants/:id/feature` checks `feature_catalog.depends_on` before enabling a feature (e.g., `e_invoice` requires `gst_management` and `sales_invoices`).
