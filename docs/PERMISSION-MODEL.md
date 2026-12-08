# Permission Model

## Implemented (Milestone 01)
- **Roles**: `OWNER`, `ADMIN`, `OPERATOR` on `sv_control.membership`.
- **Grants**: `text[]` permission strings evaluated by `@sv/authorization` (`decide()`).
- **Delegation Ceiling**: `canDelegate()` ensures an actor can only grant permissions they hold AND that are in the tenant's delegable boundary, only while an active seat is available.
- **Platform Operators**: Separate `sv_control.operator` table requiring `aal2` MFA.

## Planned (Future Milestones)
- **Custom Roles & Profiles**: Tenant-defined role templates bounded by tenant feature entitlements.
- **Permission Sets**: Additive, composable permission bundles.
- **Object-Level Permissions**: CRUD + Approve/Post/Export per business object.
- **Field-Level Security (FLS)**: Read/Edit visibility masks per field (e.g., cost price, margin, tax IDs).
- **Record-Level Security**: Role hierarchy, branch/warehouse scoping, and explicit sharing rules.
