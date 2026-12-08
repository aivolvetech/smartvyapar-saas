# Feature Entitlement Model — Smart Vyapar RDMS (M04)

## Centralized 8-Condition Evaluation (`evaluateEntitlementAccess`)
Every feature/module access check requires all 8 conditions:
1. Active authenticated user
2. Active tenant membership
3. Valid tenant subscription (`ACTIVE`, `TRIAL`, or non-expired `GRACE_PERIOD`)
4. Valid user license assignment (active, non-expired, includes requested module)
5. Enabled tenant feature (`sv_control.entitlement`)
6. Available product module (`implementation_available = true`)
7. Required user permissions (`Profile` + `PermissionSet`)
8. Authorized organizational/branch/warehouse scope

## Dependency Enforcement
`PATCH /v1/platform/tenants/:id/feature` checks `feature_catalog.depends_on` before enabling a feature (e.g., `e_invoice` requires `gst_management` and `sales_invoices`).
