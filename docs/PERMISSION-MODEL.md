# Permission Model — Smart Vyapar RDMS (M03)

## Salesforce-Inspired Layered Access Control
1. **Tenant, Subscription & License Gate**: Membership, tenant status (`ACTIVE`), valid subscription, valid user license (`license_assignment`), and enabled feature entitlement are mandatory prerequisites (`evaluateEntitlementAccess`).
2. **Profiles (`sv_data.profile` + `profile_permission`)**: Provide baseline object/action permissions.
3. **Permission Sets (`sv_data.permission_set` + `permission_set_assignment`)**: Additive grants layered on top of profiles.
4. **Field-Level Security (`sv_data.field_permission`)**: Per-profile `can_read` / `can_edit` controls per `(object_name, field_name)`.
5. **Role Hierarchy (`sv_data.role_hierarchy`)**: Enforces acyclic DAG (`detectRoleHierarchyCycle`) for future record sharing; never bypasses object, license, or admin gates.
6. **Organization / Branch / Warehouse Scoping**: `user_branch_assignment` and `user_warehouse_assignment` constrain operational scope.
7. **Anti-Escalation**: Administrators require `aal2` MFA (`canTenantAdmin`), cannot suspend/remove themselves, and cannot self-assign permission sets.
